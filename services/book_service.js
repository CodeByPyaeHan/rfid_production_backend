const xlsx = require("xlsx");
const Book = require("../models/book_model");
const BookCopy = require("../models/bookCopy_model");
const Shelf = require("../models/shelf_model");
const { buildMarcJsonFromForm } = require("../mappers/marc.maper");
const { downloadExternalImageAsCover } = require("../utils/downloadImage");
const { COL } = require("../utils/excelColumns");
const {
  buildClassNumberFilter,
  buildSearchFilter,
  buildLibrarianFilter,
  getPagination,
} = require("../utils/catalogQuery");
const {
  normalizeIsbn,
  cleanStr,
  normalizePrice,
  normalizeDate,
} = require("../utils/marcHelpers");
const { firstSub, allSubs } = require("../utils/catalogSerializer");
const { APP_TIMEZONE } = require("../utils/timezone");

async function validateShelfAndLevel(shelfId, shelfLevel) {
  if (!shelfId) return { shelfId: null, shelfLevel: null };

  const shelf = await Shelf.findOne({ _id: shelfId, is_deleted: false });
  if (!shelf) {
    const err = new Error("Selected shelf not found or has been deleted.");
    err.status = 400;
    throw err;
  }

  const cleanLevel = shelfLevel ? String(shelfLevel).trim() : null;
  if (!cleanLevel) return { shelfId: shelf._id, shelfLevel: null };

  if (shelf.levels?.length > 0 && !shelf.levels.includes(cleanLevel)) {
    const err = new Error(
      `Level "${cleanLevel}" does not exist on shelf "${shelf.shelf_code}".`,
    );
    err.status = 400;
    throw err;
  }

  return { shelfId: shelf._id, shelfLevel: cleanLevel };
}

/**
 * @param {Object} form
 * @returns {Promise<{book, copies}>}
 */

const previewAccessionNumbers = async (rawCount = 1) => {
  const count = Math.min(100, Math.max(1, parseInt(rawCount, 10) || 1));

  const allCopies = await BookCopy.find({
    accession_number: { $regex: /\d+$/ },
  })
    .select("accession_number created_at")
    .lean();

  let prefix = "";
  let maxNum = 0;
  let padLength = 6;

  if (allCopies.length > 0) {
    const latestCopy = allCopies.reduce((latest, cur) =>
      new Date(cur.created_at || 0) > new Date(latest.created_at || 0)
        ? cur
        : latest,
    );
    const latestMatch = latestCopy.accession_number.match(/^(.*?)(\d+)$/);
    if (latestMatch) {
      prefix = latestMatch[1];
      padLength = latestMatch[2].length;
    }

    for (const item of allCopies) {
      const match = item.accession_number.match(/^(.*?)(\d+)$/);
      if (match && match[1] === prefix) {
        const num = parseInt(match[2], 10);
        if (num > maxNum) {
          maxNum = num;
          padLength = Math.max(padLength, match[2].length);
        }
      }
    }
  }

  const suggestions = [];
  let nextNum = maxNum;
  while (suggestions.length < count) {
    nextNum += 1;
    const candidate = `${prefix}${String(nextNum).padStart(padLength, "0")}`;
    const exists = await BookCopy.exists({ accession_number: candidate });
    if (!exists) {
      suggestions.push(candidate);
    }
  }

  return suggestions;
};

const checkExistingAccessionNumbers = async (accessionNumbers = []) => {
  if (!Array.isArray(accessionNumbers) || accessionNumbers.length === 0) {
    return [];
  }
  const cleaned = accessionNumbers.map((a) => cleanStr(a)).filter(Boolean);
  if (cleaned.length === 0) return [];

  const existing = await BookCopy.find({
    accession_number: { $in: cleaned },
  })
    .select("accession_number")
    .lean();

  return existing.map((c) => c.accession_number);
};

const create = async (form) => {
  if (!cleanStr(form.title) || !cleanStr(form.author)) {
    throw { status: 400, message: "Title and Author are required." };
  }
  const copyCount = Number(form.copyCount);
  if (!copyCount || copyCount < 1) {
    throw { status: 400, message: "At least 1 copy is required." };
  }

  let cleanAccessionNumbers = [];
  if (
    Array.isArray(form.accessionNumbers) &&
    form.accessionNumbers.length > 0
  ) {
    if (form.accessionNumbers.length !== copyCount) {
      throw {
        status: 400,
        message: `Expected ${copyCount} accession number(s), but received ${form.accessionNumbers.length}.`,
      };
    }

    cleanAccessionNumbers = form.accessionNumbers.map((acc) => cleanStr(acc));

    if (cleanAccessionNumbers.some((acc) => !acc)) {
      throw {
        status: 400,
        message: "All copies must have a valid accession number.",
      };
    }

    // Form တစ်ခုတည်းအတွင်း တူညီနေခြင်း ရှိ/မရှိ စစ်ဆေးခြင်း
    const uniqueSet = new Set(cleanAccessionNumbers);
    if (uniqueSet.size !== cleanAccessionNumbers.length) {
      throw {
        status: 400,
        message:
          "Duplicate accession numbers are not allowed in the same entry.",
      };
    }

    // Database ထဲတွင် ရှိပြီးသား ဟုတ်/မဟုတ် စစ်ဆေးခြင်း
    const existingCopies = await BookCopy.find({
      accession_number: { $in: cleanAccessionNumbers },
    })
      .select("accession_number")
      .lean();

    if (existingCopies.length > 0) {
      const taken = existingCopies.map((c) => c.accession_number).join(", ");
      throw {
        status: 409,
        message: `Accession number already exists: ${taken}`,
      };
    }
  } else {
    cleanAccessionNumbers = await previewAccessionNumbers(copyCount);
  }

  const { shelfId, shelfLevel } = await validateShelfAndLevel(
    form.shelfId,
    form.shelfLevel,
  );
  const marcJson = buildMarcJsonFromForm(form);

  const book = new Book({
    title: cleanStr(form.title),
    author: cleanStr(form.author),
    isbn_number: cleanStr(normalizeIsbn(form.isbn_number)),
    publisher: cleanStr(form.publisher),
    pub_year: cleanStr(form.pubYear),
    class_number: cleanStr(form.classNumber),
    document_type: form.documentType || "book",
    material_type: form.materialType || "BOOK",
    loan_policy: form.loanPolicy || "LOANABLE",
    book_language: cleanStr(form.language) || "mya",
    ebook_url: cleanStr(form.ebookUrl),
    keywords: Array.isArray(form.keywords)
      ? form.keywords.map((k) => cleanStr(k)).filter(Boolean)
      : [],
    marc_json: marcJson,
  });

  if (form.cover_image_external_url) {
    try {
      book.cover_image_url = await downloadExternalImageAsCover(
        form.cover_image_external_url,
      );
    } catch (err) {
      console.error(
        "Cover download failed (book will still be created):",
        err.message,
      );
    }
  }

  const createdBook = await book.save();

  const createdCopies = [];
  for (let i = 0; i < copyCount; i++) {
    const copy = new BookCopy({
      book_id: createdBook._id,
      accession_number: cleanAccessionNumbers[i],
      copy_number: i + 1,
      shelf_id: shelfId,
      shelf_level: shelfLevel,
      price: normalizePrice(form.price) ?? null,
      acquired_date: normalizeDate(form.acquiredDate) ?? null,
      acquired_method: cleanStr(form.acquisitionMethod),
      status: "available",
      is_rfid_written: false,
    });
    createdCopies.push(await copy.save());
  }

  return { book: createdBook, copies: createdCopies };
};

const addCopy = async (bookId, req) => {
  const {
    copyCount,
    shelfId,
    shelfLevel,
    price,
    acquiredDate,
    accessionNumbers,
  } = req.body;
  const count = Number(copyCount);

  if (!count || count < 1) {
    throw { status: 400, message: "At least 1 copy is required." };
  }

  const book = await Book.findById(bookId);
  if (!book) throw { status: 404, message: "Book not found." };

  const cleanAccessionNumbers = await resolveAccessionNumbers(
    accessionNumbers,
    count,
  );

  const { shelfId: validShelfId, shelfLevel: validShelfLevel } =
    await validateShelfAndLevel(shelfId, shelfLevel);

  const createdCopies = [];
  for (let i = 0; i < count; i++) {
    const copy = new BookCopy({
      book_id: book._id,
      accession_number: cleanAccessionNumbers[i],
      shelf_id: validShelfId,
      shelf_level: validShelfLevel,
      price: normalizePrice(price) ?? null,
      acquired_method: cleanStr(req.body.acquired_method),
      acquired_date: acquiredDate ? normalizeDate(acquiredDate) : null,
      status: "available",
    });
    createdCopies.push(await copy.save());
  }

  return { book, copies: createdCopies };
};

const getAll = async (query) => {
  const page = Math.max(1, parseInt(query.page) || 1);
  const limit = Math.min(50, parseInt(query.limit) || 20);
  const search = query.search?.trim() || "";
  const documentType = query.documentType || "";
  const includeDeleted = query.includeDeleted === "true";
  const filter = includeDeleted ? { is_deleted: true } : { is_deleted: false };

  if (search) {
    Object.assign(filter, buildSearchFilter(search, query.search_by));
  }

  if (query.documentType) filter.document_type = query.documentType;
  if (query.loanPolicy) filter.loan_policy = query.loanPolicy;

  if (
    query.availability === "available" ||
    query.availability === "unavailable" ||
    query.availability === "borrowed"
  ) {
    const copyAgg = await BookCopy.aggregate([
      {
        $match: {
          is_deleted: { $ne: true },
          status: { $ne: "lost" },
        },
      },
      {
        $group: {
          _id: "$book_id",
          available: {
            $sum: {
              $cond: [
                {
                  $or: [
                    { $eq: ["$status", "available"] },
                    { $eq: ["$status", "damaged"] },
                  ],
                },
                1,
                0,
              ],
            },
          },
          borrowed: {
            $sum: {
              $cond: [{ $eq: ["$status", "borrowed"] }, 1, 0],
            },
          },
        },
      },
    ]);

    const availableBookIds = copyAgg
      .filter((c) => c.available > 0)
      .map((c) => c._id);
    const unavailableBookIds = copyAgg
      .filter((c) => c.available === 0)
      .map((c) => c._id);
    // ★ Portal အတွက် Reserve လုပ်၍ရသော (available မရှိတော့ဘဲ borrowed သာရှိသော) စာအုပ်များ
    const borrowedBookIds = copyAgg
      .filter((c) => c.available === 0 && c.borrowed > 0)
      .map((c) => c._id);

    if (query.availability === "available") {
      filter._id = { $in: availableBookIds };
    } else if (query.availability === "borrowed") {
      filter._id = { $in: borrowedBookIds }; // Portal အတွက်
    } else if (query.availability === "unavailable") {
      filter._id = { $in: unavailableBookIds }; // Admin အတွက်
    }
  }
  const [books, total] = await Promise.all([
    Book.find(filter)
      .select(
        "title author isbn_number class_number publisher pub_year document_type loan_policy material_type keywords  created_at is_deleted deleted_at created_at cover_image_url",
      )
      .sort({ created_at: -1 })
      .skip((page - 1) * limit)
      .limit(limit),

    Book.countDocuments(filter),
  ]);

  const bookIds = books.map((b) => b._id);

  const copyCounts = await BookCopy.aggregate([
    {
      $match: {
        book_id: { $in: bookIds },
        is_deleted: { $ne: true },
        status: { $nin: ["lost"] },
      },
    },
    {
      $group: {
        _id: "$book_id",
        total: { $sum: 1 },
        available: {
          $sum: {
            $cond: [
              {
                $or: [
                  { $eq: ["$status", "available"] },
                  { $eq: ["$status", "damaged"] },
                ],
              },
              1,
              0,
            ],
          },
        },
        borrowed: {
          $sum: {
            $cond: [{ $eq: ["$status", "borrowed"] }, 1, 0],
          },
        },
      },
    },
  ]);

  const countMap = Object.fromEntries(
    copyCounts.map((c) => [
      c._id.toString(),
      {
        total: c.total,
        available: c.available,
        borrowed: c.borrowed,
      },
    ]),
  );

  const data = books.map((b) => ({
    ...b.toObject(),
    copies: countMap[b._id.toString()] || {
      total: 0,
      available: 0,
      borrowed: 0,
    },
  }));

  return {
    data,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  };
};

const getDetail = async (id) => {
  const book = await Book.findById(id);

  if (!book) {
    const err = new Error("Book not found.");
    err.status = 404;
    throw err;
  }

  const copies = await BookCopy.find({ book_id: book._id, is_deleted: false })
    .populate("shelf_id", "shelf_code levels")
    .sort({ accession_number: 1 });

  return { book, copies };
};

const update = async (id, form) => {
  const book = await Book.findById(id);

  if (!book) {
    throw { status: 404, message: "Book not found." };
  }

  const title = cleanStr(form.title);
  const author = cleanStr(form.author);

  if (!title || !author) {
    throw {
      status: 400,
      message: "Title and Author are required.",
    };
  }

  // 2. Normalize ISBN
  const isbn = cleanStr(normalizeIsbn(form.isbn_number));

  // 3. Build MARC using the original form
  const marc_json = buildMarcJsonFromForm({
    ...form,
    title,
    author,
    isbn_number: isbn,
  });

  // 4. Normalize all book fields
  const updateData = {
    title,
    author,
    isbn_number: isbn,
    publisher: cleanStr(form.publisher),
    pub_year: cleanStr(form.pubYear),
    class_number: cleanStr(form.classNumber),
    document_type: cleanStr(form.documentType) || "book",
    material_type: cleanStr(form.materialType) || "BOOK",
    loan_policy: cleanStr(form.loanPolicy) || "LOANABLE",
    book_language: cleanStr(form.language) || "mya",
    ebook_url: cleanStr(form.ebookUrl),
    keywords: Array.isArray(form.keywords)
      ? form.keywords.map((k) => cleanStr(k)).filter(Boolean)
      : [],
    marc_json,
  };

  const updated = await Book.findByIdAndUpdate(
    id,
    { $set: updateData },
    {
      returnDocument: "after",
      runValidators: true,
    },
  );

  return { success: true, book: updated };
};

const hardDelete = async (id) => {
  const book = await Book.findOne({ _id: id, is_deleted: true });
  if (!book) {
    const err = new Error(
      "Book must be soft-deleted first before permanent deletion.",
    );
    err.status = 400;
    throw err;
  }

  const copyResult = await BookCopy.deleteMany({ book_id: id });

  await book.deleteOne();

  return {
    deletedId: id,
    title: book.title,
    copiesDeleted: copyResult.deletedCount,
  };
};

const softDelete = async (id) => {
  const book = await Book.findOne({ _id: id, is_deleted: false });
  if (!book) {
    const err = new Error("Book not found or already deleted.");
    err.status = 404;
    throw err;
  }

  const now = new Date();

  await Book.findByIdAndUpdate(id, {
    $set: { is_deleted: true, deleted_at: now },
  });

  const copyResult = await BookCopy.updateMany(
    { book_id: id, is_deleted: false },
    { $set: { is_deleted: true, deleted_at: now } },
  );

  return {
    deletedId: id,
    title: book.title,
    copiesDeleted: copyResult.modifiedCount,
  };
};

const restore = async (id) => {
  const book = await Book.findOne({ _id: id, is_deleted: true });
  if (!book) {
    const err = new Error("Deleted book not found.");
    err.status = 404;
    throw err;
  }

  await Book.findByIdAndUpdate(id, {
    $set: { is_deleted: false, deleted_at: null },
  });

  const copyResult = await BookCopy.updateMany(
    { book_id: id, is_deleted: true, deleted_at: book.deleted_at },
    { $set: { is_deleted: false, deleted_at: null } },
  );

  return {
    restoredId: id,
    title: book.title,
    copiesRestored: copyResult.modifiedCount,
  };
};

// ══════════════════════════════════════════════════════════════
// SHARED HELPERS
// ══════════════════════════════════════════════════════════════

const getCopyCounts = async (bookIds) => {
  const copyCounts = await BookCopy.aggregate([
    {
      $match: {
        book_id: { $in: bookIds },
        is_deleted: { $ne: true },
        status: { $nin: ["lost"] },
      },
    },
    {
      $group: {
        _id: "$book_id",
        total: { $sum: 1 },
        available: {
          $sum: {
            $cond: [
              {
                $or: [
                  { $eq: ["$status", "available"] },
                  { $eq: ["$status", "damaged"] },
                ],
              },
              1,
              0,
            ],
          },
        },
        borrowed: { $sum: { $cond: [{ $eq: ["$status", "borrowed"] }, 1, 0] } },
      },
    },
  ]);

  return Object.fromEntries(
    copyCounts.map((c) => [
      c._id.toString(),
      {
        total: c.total,
        available: c.available,
        borrowed: c.borrowed,
      },
    ]),
  );
};

const getAvailabilityBookIds = async () => {
  const copyAgg = await BookCopy.aggregate([
    { $match: { is_deleted: { $ne: true }, status: { $ne: "lost" } } },
    {
      $group: {
        _id: "$book_id",
        available: {
          $sum: {
            $cond: [
              {
                $or: [
                  { $eq: ["$status", "available"] },
                  { $eq: ["$status", "damaged"] },
                ],
              },
              1,
              0,
            ],
          },
        },
        borrowed: { $sum: { $cond: [{ $eq: ["$status", "borrowed"] }, 1, 0] } },
      },
    },
  ]);

  return {
    availableIds: copyAgg.filter((c) => c.available > 0).map((c) => c._id),
    borrowedIds: copyAgg
      .filter((c) => c.available === 0 && c.borrowed > 0)
      .map((c) => c._id),
  };
};

const runPaginatedQuery = async ({
  filter,
  page,
  limit,
  selectFields,
  sortBy = "created_at",
  sortDir = -1,
}) => {
  const [books, total] = await Promise.all([
    Book.find(filter)
      .select(selectFields)
      .sort({ [sortBy]: sortDir })
      .skip((page - 1) * limit)
      .limit(limit),
    Book.countDocuments(filter),
  ]);
  return { books, total };
};

const getAllForLibrarian = async (query) => {
  const { page, limit } = getPagination(query);
  const search = query.search?.trim() || "";
  const sortBy =
    query.sortBy === "class_number" ? "class_number" : "created_at";

  const sortDir = query.sortDir === "asc" ? 1 : -1;

  const filter = buildLibrarianFilter(query);

  const { books, total } = await runPaginatedQuery({
    filter,
    page,
    limit,
    selectFields:
      "title author isbn_number class_number publisher pub_year document_type loan_policy material_type keywords  created_at is_deleted deleted_at cover_image_url",
    sortBy,
    sortDir,
  });

  const bookIds = books.map((b) => b._id);
  const countMap = await getCopyCounts(bookIds);

  const data = books.map((b) => ({
    ...b.toObject(),
    copies: countMap[b._id.toString()] || {
      total: 0,
      available: 0,
      borrowed: 0,
    },
  }));

  return {
    data,
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  };
};

const getShelfMap = async (bookIds) => {
  if (!bookIds || bookIds.length === 0) return {};

  const copies = await BookCopy.find({
    book_id: { $in: bookIds },
    is_deleted: { $ne: true },
    status: { $ne: "lost" },
  })
    .populate("shelf_id", "shelf_code")
    .lean();

  const shelfMap = {};
  for (const copy of copies) {
    const key = copy.book_id?.toString();
    if (!key || shelfMap[key]) continue;

    const code = copy.shelf_id?.shelf_code;
    if (code) {
      shelfMap[key] = copy.shelf_level ? `${code}-${copy.shelf_level}` : code;
    }
  }
  return shelfMap;
};

const getAllForPortal = async (query) => {
  const { page, limit } = getPagination(query);
  const search = query.search?.trim() || "";

  const filter = { is_deleted: false };

  if (search) Object.assign(filter, buildSearchFilter(search, query.search_by));
  if (query.class_number) {
    const cnFilter = buildClassNumberFilter(query.class_number);
    if (cnFilter) Object.assign(filter, cnFilter);
  }
  if (["available", "borrowed"].includes(query.availability)) {
    const { availableIds, borrowedIds } = await getAvailabilityBookIds();
    filter._id = {
      $in: query.availability === "available" ? availableIds : borrowedIds,
    };
  }

  const { books, total } = await runPaginatedQuery({
    filter,
    page,
    limit,
    selectFields:
      "title author isbn_number class_number publisher pub_year document_type material_type keywords loan_policy cover_image_url",
  });

  const bookIds = books.map((b) => b._id);
  const [countMap, shelfMap] = await Promise.all([
    getCopyCounts(bookIds),
    getShelfMap(bookIds),
  ]);

  const data = books.map((b) => {
    const idStr = b._id.toString();
    const c = countMap[idStr] || {
      total: 0,
      available: 0,
      borrowed: 0,
    };
    const shelfLocation = shelfMap[idStr] || null;

    return {
      ...b.toObject(),
      shelf_location: shelfLocation,
      copies: {
        total: c.total,
        available: c.available,
        borrowed: c.borrowed,
        shelf_location: shelfLocation,
      },
    };
  });

  return {
    data,
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  };
};

async function resolveAccessionNumbers(rawAccessionNumbers, copyCount) {
  if (Array.isArray(rawAccessionNumbers) && rawAccessionNumbers.length > 0) {
    if (rawAccessionNumbers.length !== copyCount) {
      throw {
        status: 400,
        message: `Expected ${copyCount} accession number(s), but received ${rawAccessionNumbers.length}.`,
      };
    }

    const cleaned = rawAccessionNumbers.map((acc) => cleanStr(acc));

    if (cleaned.some((acc) => !acc)) {
      throw {
        status: 400,
        message: "All copies must have a valid accession number.",
      };
    }

    if (new Set(cleaned).size !== cleaned.length) {
      throw {
        status: 400,
        message:
          "Duplicate accession numbers are not allowed in the same entry.",
      };
    }

    const existingCopies = await BookCopy.find({
      accession_number: { $in: cleaned },
    })
      .select("accession_number")
      .lean();

    if (existingCopies.length > 0) {
      const taken = existingCopies.map((c) => c.accession_number).join(", ");
      throw {
        status: 409,
        message: `Accession number already exists: ${taken}`,
      };
    }

    return cleaned;
  }

  return previewAccessionNumbers(copyCount);
}

const LOAN_POLICY_MM = {
  LOANABLE: "ငှား",
  NOT_LOANABLE: "မငှား",
  STAFF_ONLY: "ဆရာများသာ",
};

function formatDateDDMMYYYY(dateVal) {
  if (!dateVal) return "";
  const d = new Date(dateVal);
  if (isNaN(d.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: APP_TIMEZONE,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).formatToParts(d);
  const get = (type) => parts.find((p) => p.type === type)?.value || "";
  return `${get("day")}/${get("month")}/${get("year")}`;
}

function joinMarcSubs(marc, tag, code, separator = "; ") {
  return allSubs(marc, tag, code)
    .map((value) => value.trim())
    .filter(Boolean)
    .join(separator);
}

const exportExcel = async (query = {}) => {
  const filter = buildLibrarianFilter(query);
  const includeDeleted = query.includeDeleted === "true";
  const headers = Object.values(COL);

  const matchingBooks = await Book.find(filter).lean();
  const bookIds = matchingBooks.map((b) => b._id);

  const copies =
    bookIds.length > 0
      ? await BookCopy.find({
          book_id: { $in: bookIds },
          ...(includeDeleted ? {} : { is_deleted: { $ne: true } }),
        })
          .populate("shelf_id", "shelf_code")
          .sort({ accession_number: 1 })
          .lean()
      : [];

  const copiesByBook = new Map();
  for (const copy of copies) {
    const key = String(copy.book_id);
    const list = copiesByBook.get(key);
    if (list) list.push(copy);
    else copiesByBook.set(key, [copy]);
  }

  const asText = (value) => (value == null ? "" : String(value));

  const buildRow = (b, c) => {
    const m =
      b.marc_json && typeof b.marc_json === "object" ? b.marc_json : {};
    const addedAuthors = allSubs(m, "700", "a")
      .map((value) => value.trim())
      .filter(Boolean);
    const topKeywords = Array.isArray(b.keywords)
      ? b.keywords
          .map((value) => asText(value).trim())
          .filter(Boolean)
          .join(", ")
      : asText(b.keywords).trim();
    const marcKeywords = allSubs(m, "650", "a")
      .map((value) => value.trim())
      .filter(Boolean)
      .join(", ");

    const shelfLoc = c?.shelf_id?.shelf_code
      ? c.shelf_level
        ? `${c.shelf_id.shelf_code}-${c.shelf_level}`
        : c.shelf_id.shelf_code
      : "";

    const priceStr = c
      ? c.price?.raw ||
        (c.price?.amount
          ? `${c.price.amount}${c.price.currency ? ` ${c.price.currency}` : ""}`
          : "")
      : "";

    const raw = {
      [COL.accession]: c?.accession_number || "",
      [COL.date]: c ? formatDateDDMMYYYY(c.acquired_date) : "",
      [COL.author]: b.author || "",
      [COL.title]: b.title || "",
      [COL.pubPlace]:
        firstSub(m, "264", "a") || firstSub(m, "260", "a") || "",
      [COL.publisher]:
        b.publisher ||
        firstSub(m, "264", "b") ||
        firstSub(m, "260", "b") ||
        "",
      [COL.edition]: firstSub(m, "250", "a") || "",
      [COL.year]:
        b.pub_year ||
        firstSub(m, "264", "c") ||
        firstSub(m, "260", "c") ||
        "",
      [COL.price]: priceStr,
      [COL.classNumber]:
        b.class_number || firstSub(m, "082", "a") || "",
      [COL.shelfLoc]: shelfLoc,
      [COL.acquired_method]: c?.acquired_method || "",
      [COL.note]: joinMarcSubs(m, "520", "a", "; "),
      [COL.genNote]: joinMarcSubs(m, "500", "a", "; "),
      [COL.subtitle]: firstSub(m, "245", "b") || "",
      [COL.authorRole]: firstSub(m, "100", "e") || "",
      [COL.author2]: addedAuthors[0] || "",
      [COL.author3]: addedAuthors[1] || "",
      [COL.pages]: firstSub(m, "300", "a") || "",
      [COL.illus]: firstSub(m, "300", "b") || "",
      [COL.dimensions]: firstSub(m, "300", "c") || "",
      [COL.seriesTitle]: firstSub(m, "490", "a") || "",
      [COL.isbn_number]: b.isbn_number || "",
      [COL.bibNote]: joinMarcSubs(m, "504", "a", "; "),
      [COL.ebook_url]: b.ebook_url || firstSub(m, "856", "u") || "",
      [COL.keywords]: topKeywords || marcKeywords,
      [COL.itemType]: b.material_type || "BOOK",
      [COL.loanPolicy]: LOAN_POLICY_MM[b.loan_policy] || b.loan_policy || "",
      [COL.seriesNumber]: firstSub(m, "490", "v") || "",
      [COL.bookLanguage]: b.book_language || "",
      [COL.documentType]: b.document_type || "book",
      [COL.otherAuthors]: addedAuthors.slice(2).join(", "),
      [COL.copyStatus]: c?.status || "",
      [COL.legacyAccession]: c?.legacy_accession || "",
      [COL.rfidWritten]: c ? (c.is_rfid_written ? "Yes" : "No") : "",
      [COL.coverImageUrl]: b.cover_image_url || "",
    };

    const row = {};
    for (const header of headers) row[header] = asText(raw[header]);
    return row;
  };

  const rows = [];
  for (const b of matchingBooks) {
    const bookCopies = copiesByBook.get(String(b._id)) || [];
    if (bookCopies.length > 0) {
      for (const c of bookCopies) rows.push(buildRow(b, c));
    } else {
      rows.push(buildRow(b, null));
    }
  }

  const ws = xlsx.utils.json_to_sheet(rows, { header: headers });
  ws["!cols"] = headers.map((h) => ({ wch: Math.max(h.length + 4, 18) }));

  // Text-sensitive columns keep leading zeros and avoid scientific notation.
  const textHeaders = [
    COL.accession,
    COL.date,
    COL.year,
    COL.price,
    COL.classNumber,
    COL.isbn_number,
    COL.legacyAccession,
  ];
  const colIndex = new Map(headers.map((h, i) => [h, i]));
  for (const header of textHeaders) {
    const c = colIndex.get(header);
    if (c === undefined) continue;
    for (let r = 0; r <= rows.length; r++) {
      const cell = ws[xlsx.utils.encode_cell({ r, c })];
      if (cell) cell.z = "@";
    }
  }

  const wb = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(wb, ws, "Catalog");
  return xlsx.write(wb, { type: "buffer", bookType: "xlsx" });
};
/**
 * @param {Buffer} fileBuffer
 * @returns {Promise<{imported:number, skipped:number, errors:number, errorDetails:string[]}>}
 */

module.exports = {
  create,
  getAll,
  getDetail,
  update,
  addCopy,
  softDelete,
  hardDelete,
  restore,
  getAllForLibrarian,
  getAllForPortal,
  validateShelfAndLevel,
  previewAccessionNumbers,
  checkExistingAccessionNumbers,
  exportExcel,
};
