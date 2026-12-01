const mongoose = require("mongoose");
const Review = require("../models/review_model");
const Book = require("../models/book_model");
const BookCopy = require("../models/bookCopy_model");
const Circulation = require("../models/circulation_model");

function httpError(msg, status) {
  const e = new Error(msg);
  e.status = status;
  return e;
}

const PAGE_SIZE = 10;
const PATRON_ROLES = ["STUDENT", "STAFF"];
const oid = (id) => new mongoose.Types.ObjectId(id);
const stripControl = (s) =>
  String(s)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .trim();

// "Mg Pyae Han Thaw" → "Mg P. H. T." — other students must not see full names
function displayName(name) {
  const parts = String(name || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "Anonymous";
  if (parts.length === 1) return parts[0];
  return `${parts[0]} ${parts
    .slice(1)
    .map((p) => `${Array.from(p)[0]}.`)
    .join(" ")}`;
}

const assertBook = async (bookId) => {
  if (!mongoose.isValidObjectId(bookId))
    throw httpError("Book not found.", 404);
  const book = await Book.findOne({ _id: bookId, is_deleted: false }).select(
    "_id",
  );
  if (!book) throw httpError("Book not found.", 404);
};

// Any Circulation row for any copy of this book (soft-deleted copies included)
const hasBorrowed = async (userId, bookId) => {
  const copyIds = await BookCopy.find({ book_id: bookId }).distinct("_id");
  if (copyIds.length === 0) return false;
  return !!(await Circulation.exists({
    user_id: userId,
    copy_id: { $in: copyIds },
  }));
};

const getSummary = async (bookId) => {
  const rows = await Review.aggregate([
    { $match: { book_id: oid(bookId), is_hidden: { $ne: true } } },
    { $group: { _id: "$rating", n: { $sum: 1 } } },
  ]);
  const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  let count = 0,
    total = 0;
  for (const r of rows) {
    distribution[r._id] = r.n;
    count += r.n;
    total += r._id * r.n;
  }
  return {
    average: count ? Math.round((total / count) * 10) / 10 : 0,
    count,
    distribution,
  };
};

const getEligibility = async (viewer, bookId, mine) => {
  if (!PATRON_ROLES.includes(viewer.role))
    return { can_review: false, reason: "role_not_allowed" };
  if (mine?.is_hidden) return { can_review: false, reason: "removed" };
  if (mine) return { can_review: true, reason: null }; // already reviewed → borrow was proven; may edit
  return (await hasBorrowed(viewer.id, bookId))
    ? { can_review: true, reason: null }
    : { can_review: false, reason: "borrow_required" };
};

const getForBook = async (viewer, bookId, page = 1) => {
  await assertBook(bookId);
  const pageNo = Math.max(1, parseInt(page) || 1);
  const filter = { book_id: oid(bookId), is_hidden: { $ne: true } };

  const [summary, rows, total, mine] = await Promise.all([
    getSummary(bookId),
    Review.find(filter)
      .sort({ created_at: -1 })
      .skip((pageNo - 1) * PAGE_SIZE)
      .limit(PAGE_SIZE)
      .populate("user_id", "name role")
      .lean(),
    Review.countDocuments(filter),
    Review.findOne({ book_id: oid(bookId), user_id: viewer.id }).lean(),
  ]);

  return {
    summary,
    reviews: rows.map((r) => ({
      _id: r._id,
      rating: r.rating,
      comment: r.comment,
      created_at: r.created_at,
      edited: new Date(r.updated_at) - new Date(r.created_at) > 1000,
      reviewer: {
        name: displayName(r.user_id?.name),
        role: r.user_id?.role ?? null,
      },
      is_mine: String(r.user_id?._id) === String(viewer.id),
    })),
    my_review:
      mine && !mine.is_hidden
        ? { _id: mine._id, rating: mine.rating, comment: mine.comment }
        : null,
    ...(await getEligibility(viewer, bookId, mine)),
    pagination: {
      total,
      totalPages: Math.ceil(total / PAGE_SIZE),
      currentPage: pageNo,
      limit: PAGE_SIZE,
    },
  };
};

const upsert = async (viewer, bookId, { rating, comment }) => {
  await assertBook(bookId);
  const existing = await Review.findOne({
    book_id: bookId,
    user_id: viewer.id,
  }).select("is_hidden");
  if (existing?.is_hidden)
    throw httpError(
      "Your review for this book was removed by a librarian and cannot be re-posted.",
      403,
    );
  if (!existing && !(await hasBorrowed(viewer.id, bookId)))
    throw httpError("You can only review books you have borrowed.", 403);

  const filter = { book_id: bookId, user_id: viewer.id };
  const update = { $set: { rating, comment: stripControl(comment || "") } };
  const opts = {
    upsert: true,
    new: true,
    setDefaultsOnInsert: true,
    runValidators: true,
  };
  try {
    return await Review.findOneAndUpdate(filter, update, opts);
  } catch (err) {
    if (err.code !== 11000) throw err; // lost an upsert race against our own double-submit
    return await Review.findOneAndUpdate(filter, update, opts);
  }
};

const removeOwn = async (viewer, bookId) => {
  if (!mongoose.isValidObjectId(bookId))
    throw httpError("Review not found.", 404);
  const removed = await Review.findOneAndDelete({
    book_id: bookId,
    user_id: viewer.id,
    is_hidden: { $ne: true },
  });
  if (!removed) throw httpError("Review not found.", 404);
};

const hide = async (reviewId, moderatorId) => {
  if (!mongoose.isValidObjectId(reviewId))
    throw httpError("Review not found.", 404);
  const review = await Review.findOneAndUpdate(
    { _id: reviewId, is_hidden: { $ne: true } },
    {
      $set: { is_hidden: true, hidden_by: moderatorId, hidden_at: new Date() },
    },
    { new: true },
  );
  if (!review) throw httpError("Review not found.", 404);
  return review;
};

module.exports = { getForBook, upsert, removeOwn, hide };
