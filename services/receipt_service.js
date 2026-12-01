const crypto = require("crypto");
const mongoose = require("mongoose");
const Receipt = require("../models/receipt_model");
const Circulation = require("../models/circulation_model");
const Fine = require("../models/fine_model");
const FineTransaction = require("../models/fineTransaction_model");
const User = require("../models/user_model");
const Student = require("../models/student_model");
const Staff = require("../models/staff_model");
const systemSettingService = require("./systemSetting_service");

function httpError(msg, status) {
  const e = new Error(msg);
  e.status = status;
  return e;
}

const APP_TIMEZONE = process.env.APP_TIMEZONE || "Asia/Yangon";
const STAFF_ROLES = ["LIBRARIAN", "ADMIN"];
const MAX_LOANS = 50;
const PREFIX = { BORROW: "BRW", RETURN: "RTN", FINE_PAYMENT: "FIN" };

const dayStamp = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: APP_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
    .format(new Date())
    .replace(/-/g, "");
const newReceiptNo = (type) =>
  `RC-${PREFIX[type]}-${dayStamp()}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
const dedupeKey = (type, ids) =>
  crypto
    .createHash("sha1")
    .update(`${type}:${[...ids].map(String).sort().join(",")}`)
    .digest("hex");

async function snapshotUser(userId) {
  const user = await User.findById(userId).select("name username role").lean();
  if (!user) throw httpError("User not found.", 404);
  const snap = { name: user.name, username: user.username, role: user.role };
  if (user.role === "STUDENT")
    snap.roll_number = (
      await Student.findOne({ user_id: userId }).select("roll_number").lean()
    )?.roll_number;
  if (user.role === "STAFF")
    snap.department = (
      await Staff.findOne({ user_id: userId })
        .populate("department", "name")
        .lean()
    )?.department?.name;
  return snap;
}

async function snapshotInstitution() {
  const s = await systemSettingService.getSettings();
  return { name: s.university_name, logo_url: s.university_logo_url || null };
}

async function persist(doc) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const created = await Receipt.create({
        ...doc,
        receipt_no: newReceiptNo(doc.type),
      });
      return { receipt: created.toObject(), created: true };
    } catch (err) {
      if (err.code !== 11000) throw err;
      if (
        err.keyPattern?.dedupe_key ||
        String(err.message).includes("dedupe_key")
      ) {
        // concurrent identical request won the race
        const existing = await Receipt.findOne({
          dedupe_key: doc.dedupe_key,
        }).lean();
        if (existing) return { receipt: existing, created: false };
      }
      // otherwise a receipt_no collision → loop and generate a new number
    }
  }
  throw httpError("Could not allocate a receipt number. Please retry.", 500);
}

// ═══════════ BORROW / RETURN ═══════════
const issueForLoans = async ({
  type,
  circulationIds,
  source,
  issuedBy = null,
  onlyForUserId = null,
}) => {
  if (!["BORROW", "RETURN"].includes(type))
    throw httpError("Invalid receipt type.", 400);
  const ids = [...new Set((circulationIds || []).map(String))];
  if (
    ids.length === 0 ||
    ids.length > MAX_LOANS ||
    !ids.every((id) => mongoose.isValidObjectId(id))
  ) {
    throw httpError(`Provide between 1 and ${MAX_LOANS} valid loan ids.`, 400);
  }

  const loans = await Circulation.find({ _id: { $in: ids } })
    .populate({
      path: "copy_id",
      select: "accession_number book_id",
      populate: { path: "book_id", select: "title author" },
    })
    .lean();
  if (loans.length !== ids.length)
    throw httpError("Some loans were not found.", 404);

  const userId = String(loans[0].user_id);
  if (loans.some((l) => String(l.user_id) !== userId))
    throw httpError(
      "A receipt can only cover the loans of a single borrower.",
      400,
    );
  if (onlyForUserId && String(onlyForUserId) !== userId)
    throw httpError("You can only generate receipts for your own loans.", 403);
  if (type === "RETURN" && loans.some((l) => l.status !== "RETURNED"))
    throw httpError(
      "Return receipts are only available for returned loans.",
      400,
    );

  const key = dedupeKey(type, ids);
  const existing = await Receipt.findOne({ dedupe_key: key }).lean();
  if (existing) return { receipt: existing, created: false };

  // Fines raised by these returns — filtered in JS as well so a mismatched field name can never leak other fines
  const finesByLoan = new Map();
  if (type === "RETURN") {
    const wanted = new Set(ids);
    const fines = await Fine.find({
      user_id: userId,
      circulation_id: { $in: ids },
    })
      .select("circulation_id fine_type amount")
      .lean();
    for (const f of fines) {
      const k = f.circulation_id && String(f.circulation_id);
      if (!k || !wanted.has(k)) continue;
      finesByLoan.set(k, [
        ...(finesByLoan.get(k) || []),
        { fine_type: f.fine_type, amount: f.amount },
      ]);
    }
  }

  const byId = new Map(loans.map((l) => [String(l._id), l]));
  const items = ids.map((id) => {
    const l = byId.get(id);
    return {
      circulation_id: l._id,
      title: l.copy_id?.book_id?.title ?? "Unknown title",
      author: l.copy_id?.book_id?.author ?? null,
      accession_number: l.copy_id?.accession_number ?? "—",
      checkout_date: l.checkout_date,
      due_date: l.due_date,
      return_date: l.return_date ?? null,
      loan_status: l.status,
      fines: finesByLoan.get(id) || [],
    };
  });

  return persist({
    type,
    source,
    user_id: userId,
    user: await snapshotUser(userId),
    institution: await snapshotInstitution(),
    items,
    issued_by: issuedBy,
    dedupe_key: key,
  });
};

// ═══════════ FINE PAYMENT ═══════════
const issueForFineTransaction = async ({
  transactionId,
  source,
  issuedBy = null,
  onlyForUserId = null,
}) => {
  if (!mongoose.isValidObjectId(transactionId))
    throw httpError("Payment not found.", 404);
  const tx = await FineTransaction.findById(transactionId).lean();
  if (!tx) throw httpError("Payment not found.", 404);
  if (tx.payment_method === "WAIVER")
    throw httpError("Waivers do not have payment receipts.", 400);

  const fine = await Fine.findById(tx.fine_id).lean();
  if (!fine) throw httpError("Fine not found.", 404);
  if (onlyForUserId && String(fine.user_id) !== String(onlyForUserId))
    throw httpError(
      "You can only generate receipts for your own payments.",
      403,
    );

  const key = dedupeKey("FINE_PAYMENT", [tx._id]);
  const existing = await Receipt.findOne({ dedupe_key: key }).lean();
  if (existing) return { receipt: existing, created: false };

  // Ledger-based: balance after THIS payment = fine amount − everything collected/waived up to and including it
  const [agg] = await FineTransaction.aggregate([
    { $match: { fine_id: fine._id, _id: { $lte: tx._id } } },
    { $group: { _id: null, total: { $sum: "$amount_collected" } } },
  ]);

  let bookTitle = null,
    accession = null;
  if (fine.circulation_id) {
    const loan = await Circulation.findById(fine.circulation_id)
      .populate({
        path: "copy_id",
        select: "accession_number book_id",
        populate: { path: "book_id", select: "title" },
      })
      .lean();
    bookTitle = loan?.copy_id?.book_id?.title ?? null;
    accession = loan?.copy_id?.accession_number ?? null;
  }

  return persist({
    type: "FINE_PAYMENT",
    source,
    user_id: fine.user_id,
    user: await snapshotUser(fine.user_id),
    institution: await snapshotInstitution(),
    items: [],
    issued_by: issuedBy,
    dedupe_key: key,
    payment: {
      fine_transaction_id: tx._id,
      fine_id: fine._id,
      fine_type: fine.fine_type,
      book_title: bookTitle,
      accession_number: accession,
      fine_total: fine.amount,
      amount_paid: tx.amount_collected,
      payment_method: tx.payment_method,
      transaction_date: tx.transaction_date,
      remaining_after: Math.max(0, fine.amount - (agg?.total || 0)),
    },
  });
};

// ═══════════ READ ═══════════
const getById = async (id, requester) => {
  if (!mongoose.isValidObjectId(id)) throw httpError("Receipt not found.", 404);
  const receipt = await Receipt.findById(id).lean();
  if (!receipt) throw httpError("Receipt not found.", 404);
  if (
    !STAFF_ROLES.includes(requester.role) &&
    String(receipt.user_id) !== String(requester.id)
  )
    throw httpError("Receipt not found.", 404);
  return receipt;
};

const myPayments = async (userId, page = 1) => {
  const limit = 10,
    pageNo = Math.max(1, parseInt(page) || 1);
  const fineIds = await Fine.find({ user_id: userId }).distinct("_id");
  const filter = {
    fine_id: { $in: fineIds },
    payment_method: { $ne: "WAIVER" },
  };
  const [rows, total] = await Promise.all([
    FineTransaction.find(filter)
      .sort({ transaction_date: -1 })
      .skip((pageNo - 1) * limit)
      .limit(limit)
      .lean(),
    FineTransaction.countDocuments(filter),
  ]);
  const fines = await Fine.find({ _id: { $in: rows.map((r) => r.fine_id) } })
    .select("fine_type")
    .lean();
  const typeOf = new Map(fines.map((f) => [String(f._id), f.fine_type]));
  return {
    payments: rows.map((r) => ({
      transaction_id: r._id,
      fine_type: typeOf.get(String(r.fine_id)) ?? "FINE",
      amount_collected: r.amount_collected,
      payment_method: r.payment_method,
      transaction_date: r.transaction_date,
    })),
    pagination: {
      total,
      totalPages: Math.ceil(total / limit),
      currentPage: pageNo,
    },
  };
};

module.exports = {
  issueForLoans,
  issueForFineTransaction,
  getById,
  myPayments,
  STAFF_ROLES,
};
