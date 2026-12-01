const mongoose = require("mongoose");
const Bookmark = require("../models/bookmark_model");
const Book = require("../models/book_model");
const BookCopy = require("../models/bookCopy_model");

function httpError(msg, status) {
  const e = new Error(msg);
  e.status = status;
  return e;
}
const MAX_IDS = 2000;

const toggle = async (userId, bookId) => {
  // Remove first: lets users clear a bookmark even if the book was later deleted
  const removed = await Bookmark.findOneAndDelete({
    user_id: userId,
    book_id: bookId,
  });
  if (removed) return { bookmarked: false, book_id: bookId };

  const book = await Book.findOne({ _id: bookId, is_deleted: false }).select(
    "_id",
  );
  if (!book) throw httpError("Book not found.", 404);

  try {
    await Bookmark.create({ user_id: userId, book_id: bookId });
  } catch (err) {
    if (err.code !== 11000) throw err;
  } // concurrent request already created it
  return { bookmarked: true, book_id: bookId };
};

const getIds = async (userId) => {
  const rows = await Bookmark.find({ user_id: userId })
    .sort({ created_at: -1 })
    .limit(MAX_IDS)
    .select("book_id")
    .lean();
  return rows.map((r) => String(r.book_id));
};

const list = async (userId, query = {}) => {
  const page = Math.max(1, parseInt(query.page) || 1);
  const limit = Math.min(50, Number(process.env.PAGE_LIMIT) || 20);

  const [result] = await Bookmark.aggregate([
    { $match: { user_id: new mongoose.Types.ObjectId(userId) } },
    { $sort: { created_at: -1 } },
    {
      $lookup: {
        from: "books",
        localField: "book_id",
        foreignField: "_id",
        as: "book",
      },
    },
    { $unwind: "$book" }, // drops orphans (hard-deleted books)
    { $match: { "book.is_deleted": { $ne: true } } }, // hides soft-deleted books
    {
      $facet: {
        data: [
          { $skip: (page - 1) * limit },
          { $limit: limit },
          {
            $project: {
              _id: 0,
              bookmarked_at: "$created_at",
              book: {
                _id: 1,
                title: 1,
                author: 1,
                publisher: 1,
                pub_year: 1,
                class_number: 1,
                material_type: 1,
                loan_policy: 1,
                document_type: 1,
                cover_image_url: 1,
              },
            },
          },
        ],
        total: [{ $count: "n" }],
      },
    },
  ]);

  const data = result.data;
  const total = result.total[0]?.n || 0;

  const counts = new Map();
  if (data.length) {
    const agg = await BookCopy.aggregate([
      {
        $match: {
          book_id: { $in: data.map((d) => d.book._id) },
          is_deleted: { $ne: true },
        },
      },
      {
        $group: {
          _id: "$book_id",
          total: { $sum: 1 },
          available: {
            $sum: { $cond: [{ $eq: ["$status", "available"] }, 1, 0] },
          },
        },
      },
    ]);
    agg.forEach((a) =>
      counts.set(String(a._id), { total: a.total, available: a.available }),
    );
  }

  return {
    books: data.map((d) => ({
      ...d.book,
      bookmarked_at: d.bookmarked_at,
      copies: counts.get(String(d.book._id)) || { total: 0, available: 0 },
    })),
    pagination: {
      total,
      totalPages: Math.ceil(total / limit),
      currentPage: page,
      limit,
    },
  };
};

module.exports = { toggle, getIds, list };
