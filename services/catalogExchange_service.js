const mongoose = require("mongoose");
const Book = require("../models/book_model");
const BookCopy = require("../models/bookCopy_model");
const Shelf = require("../models/shelf_model");
const { withTransaction } = require("./transaction_service");
const { buildLibrarianFilter } = require("../utils/catalogQuery");
const { buildMarcJson } = require("../mappers/marc.maper");
const { modelToIsoBuffer } = require("../utils/marcIsoWriter");
const {
  cleanStr,
  normalizeIsbn,
  normalizeYear,
  normalizePrice,
  parseDewey,
  normalizeAccessionNumber,
  normalizeDate,
} = require("../utils/marcHelpers");
const { catalogExchangeSchema } = require("../utils/schema");
const serializer = require("../utils/catalogSerializer");
const { planCopies } = require("../utils/accessionPlanner");
const covers = require("../utils/coverStore");
const { removeUploadedFile } = require("../utils/safeUploadPath");

const {
  key: shelfKey,
  parseShelfLocation,
  resolveLevelLabel,
  sortLevelLabels,
} = require("../utils/shelfLocation");

function httpError(msg, status) {
  const e = new Error(msg);
  e.status = status;
  return e;
}
const normKey = (s) =>
  String(s || "")
    .trim()
    .toLowerCase();
const COLLATION = { locale: "en", strength: 2 };
const NO_COVER = [
  { cover_image_url: null },
  { cover_image_url: "" },
  { cover_image_url: { $exists: false } },
];

// ═══════════════════════ EXPORT (stream) ═══════════════════════
const EXPORT_BATCH = 500;
const COVER_EXPORT_BUDGET = 30 * 1024 * 1024; // raw bytes (base64 နဲ့ ≈40 MB)၊ import size limit အောက်
const BOOK_FIELDS =
  "title author isbn_number publisher pub_year class_number shelf_location material_type loan_policy document_type book_language keywords marc_json cover_image_url created_at updated_at";

async function* iterateRecords(filter, { profile, embedCovers }, coverStats) {
  let lastId = null;
  for (;;) {
    const books = await Book.find(
      lastId ? { ...filter, _id: { $gt: lastId } } : filter,
    )
      .sort({ _id: 1 })
      .limit(EXPORT_BATCH)
      .select(BOOK_FIELDS)
      .lean();
    if (books.length === 0) return;

    const byBook = new Map();
    if (profile === "full") {
      const copies = await BookCopy.find({
        book_id: { $in: books.map((b) => b._id) },
        is_deleted: { $ne: true },
      })
        .populate("shelf_id", "shelf_code")
        .sort({ accession_number: 1 })
        .lean();
      for (const c of copies) {
        const k = String(c.book_id);
        if (!byBook.has(k)) byBook.set(k, []);
        byBook.get(k).push(c);
      }
    }
    for (const b of books) {
      let cover = null;
      if (embedCovers && b.cover_image_url) {
        if (coverStats.bytes >= COVER_EXPORT_BUDGET) coverStats.skipped++;
        else {
          const r = await covers.readCoverForExport(b.cover_image_url);

          if (r.cover) {
            cover = r.cover;
            coverStats.bytes += r.bytes;
            coverStats.embedded++;
          } else coverStats.skipped++;
        }
      }
      yield serializer.buildExportModel(
        b,
        profile === "full" ? byBook.get(String(b._id)) || [] : null,
        profile,
        cover,
      );
    }
    lastId = books[books.length - 1]._id;
  }
}

function write(res, chunk) {
  return new Promise((resolve, reject) => {
    // Response ပိတ်ပြီးသားဆိုရင် ထပ်မရေးပါနဲ့။
    if (res.destroyed || res.writableEnded) {
      return reject(new Error("Export response is already closed."));
    }

    let settled = false;

    // Promise ပြီးသွားတဲ့အခါ listener အားလုံးကို ဖယ်ရှားပါ။
    const cleanup = () => {
      res.off("drain", onDrain);
      res.off("close", onClose);
      res.off("error", onError);
    };

    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      callback(value);
    };

    const onDrain = () => finish(resolve);
    const onClose = () =>
      finish(
        reject,
        new Error("Export response closed before writing completed."),
      );
    const onError = (err) => finish(reject, err);

    try {
      if (res.write(chunk)) {
        settled = true;
        return resolve();
      }

      res.once("drain", onDrain);
      res.once("close", onClose);
      res.once("error", onError);
    } catch (err) {
      finish(reject, err);
    }
  });
}

const streamExport = async (res, format, query) => {
  const filter = buildLibrarianFilter({ ...query, includeDeleted: "false" }); // Bib Records page နဲ့ filter code တစ်ခုတည်း
  const total = await Book.countDocuments(filter);
  const exportedAt = new Date().toISOString();
  const embedCovers = format === "json" && query.includeCovers;
  const coverStats = { embedded: 0, skipped: 0, bytes: 0 };

  res.status(200);
  const contentTypes = {
    json: "application/json; charset=utf-8",
    xml: "application/xml; charset=utf-8",
    iso2709: "application/marc",
  };
  res.setHeader("Content-Type", contentTypes[format]);

  const extension = format === "iso2709" ? "mrc" : format;
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="catalog_${query.profile}_${exportedAt.slice(0, 10)}.${extension}"`,
  );

  let aborted = false;
  res.on("close", () => {
    if (!res.writableFinished) aborted = true;
  });

  try {
    if (format !== "iso2709") {
      await write(
        res,
        format === "json"
          ? serializer.jsonHeader(total, exportedAt)
          : serializer.xmlHeader(total, exportedAt),
      );
    }
    let first = true;
    for await (const model of iterateRecords(
      filter,
      { profile: query.profile, embedCovers },
      coverStats,
    )) {
      if (aborted) return { total, covers: coverStats };
      let payload;
      try {
        if (format === "iso2709") {
          payload = modelToIsoBuffer(model);
        } else if (format === "json") {
          payload =
            (first ? "" : ",") +
            JSON.stringify(serializer.richJsonRecord(model));
        } else {
          payload = serializer.marcXmlRecord(model) + "\n";
        }
      } catch (err) {
        console.error(
          `[CatalogExport] Skipped book ${model.book._id}: ${err.message}`,
        );
        continue;
      }
      await write(res, payload);
      first = false;
    }
    if (format !== "iso2709") {
      await write(
        res,
        format === "json"
          ? serializer.jsonFooter(embedCovers ? coverStats : null)
          : serializer.XML_FOOTER,
      );
    }
    res.end();
    return { total, covers: coverStats };
  } catch (err) {
    if (aborted || res.destroyed || res.writableEnded) {
      return null;
    }

    console.error("[CatalogExport] Export failed:", err);

    if (res.headersSent) {
      res.destroy(err);
      return null;
    }

    throw err;
  }
};

// ═══════════════════════ IMPORT ═══════════════════════
const CHUNK_SIZE = 500;
const MAX_ISSUES = 50000;

function toDate(v) {
  if (v == null || v === "") return null;
  if (v instanceof Date) {
    return Number.isNaN(v.getTime()) ? null : v;
  }

  if (typeof v === "string") {
    const str = v.trim();

    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str);

    if (match) {
      const year = Number(match[1]);
      const month = Number(match[2]);
      const day = Number(match[3]);

      const date = new Date(Date.UTC(year, month - 1, day));

      if (
        date.getUTCFullYear() !== year ||
        date.getUTCMonth() !== month - 1 ||
        date.getUTCDate() !== day
      ) {
        return null;
      }

      return date;
    }
  }

  const normalized = normalizeDate(v);

  return normalized instanceof Date && !Number.isNaN(normalized.getTime())
    ? normalized
    : null;
}

const toMarcInput = (rec, isbn) => ({
  title: rec.title,
  subtitle: rec.subtitle,
  author: rec.author,
  authorRole: rec.author_role,
  isbn_number: isbn,
  edition: rec.edition,
  pubPlace: rec.pub_place,
  publisher: rec.publisher,
  pubYear: rec.pub_year,
  pages: rec.pages != null ? String(rec.pages) : undefined,
  illustrations: rec.illustrations,
  dimensions: rec.dimensions,
  seriesTitle: rec.series,
  genNote: rec.notes?.[0],
  note: rec.summary,
  bibNote: rec.bibliography_note,
  classNumber: rec.class_number,
  shelfLocation: rec.shelf_location,
  author2: rec.added_authors?.[0],
  author3: rec.added_authors?.[1],
  ebook_url: rec.ebook_url,
});

const buildBookMarc = (rec, isbn) =>
  serializer.applyExtendedFields(
    buildMarcJson(toMarcInput(rec, isbn)) || {},
    rec,
  );

const importCatalog = async (
  rawRecords,
  {
    profile = "bib",
    accessionConflict = "renumber",
    dryRun = false,
    onProgress = () => {},
  } = {},
) => {
  if (rawRecords.length > serializer.MAX_IMPORT_RECORDS)
    throw httpError(
      `File has ${rawRecords.length} records; the limit is ${serializer.MAX_IMPORT_RECORDS} per import.`,
      400,
    );

  const result = {
    dry_run: dryRun,
    profile,
    accession_conflict: accessionConflict,
    total_records: rawRecords.length,
    books_created: 0,
    books_matched: 0,
    copies_created: 0,
    copies_existing: 0,
    copies_ignored: 0,
    copies_renumbered: 0,
    covers_saved: 0,
    skipped: 0,
    errors: 0,
    issues: [],
    issues_overflow: 0,
    renumbered: [],
  };
  const issue = (type, record, message) => {
    if (result.issues.length < MAX_ISSUES)
      result.issues.push({ type, record, message });
    else result.issues_overflow++;
  };

  onProgress({ stage: "validating", processed: 0, total: rawRecords.length });
  const records = [];
  rawRecords.forEach((raw, i) => {
    const label = `Record ${i + 1}`;
    if (raw?.__error) {
      result.skipped++;
      issue("SKIPPED", label, raw.__error);
      return;
    }
    const { error, value } = catalogExchangeSchema.record.validate(
      serializer.normalizeRecord(raw),
    );
    if (error) {
      result.skipped++;
      issue("SKIPPED", label, error.message);
      return;
    }
    const isbn = value.isbn_number ? normalizeIsbn(value.isbn_number) : null;
    if (value.isbn_number && !isbn) {
      result.skipped++;
      issue(
        "SKIPPED",
        `${label} ("${value.title}")`,
        `invalid ISBN "${value.isbn_number}".`,
      );
      return;
    }
    if (profile === "bib") {
      // မျှဝေတဲ့ ဖိုင်က stock မဖန်တီးရ၊ ကိုယ့် shelf/policy ကို မထိရ
      result.copies_ignored += value.copies.length;
      value.copies = [];
      delete value.shelf_location;
      delete value.loan_policy;
    }
    records.push({ label, rec: value, isbn });
  });

  // ── 2. accession counter = max(DB, file) ──
  let fileMax = 0;
  for (const { rec } of records)
    for (const c of rec.copies) {
      const n = normalizeAccessionNumber(c.accession_number);
      if (n && /^\d{6}$/.test(n)) fileMax = Math.max(fileMax, parseInt(n, 10));
    }
  const last = await BookCopy.findOne(
    { accession_number: /^\d{6}$/ },
    "accession_number",
  )
    .sort({ accession_number: -1 })
    .lean();
  let counter = Math.max(
    last ? parseInt(last.accession_number, 10) : 0,
    fileMax,
  );

  const existingShelves =
    profile === "full"
      ? await Shelf.find({}, "_id shelf_code levels is_deleted").lean()
      : [];

  const shelfMap = new Map(
    existingShelves.map((s) => [
      shelfKey(s.shelf_code),
      { ...s, levels: Array.isArray(s.levels) ? [...s.levels] : [] },
    ]),
  );

  const nextAccession = () => String(++counter).padStart(6, "0");

  // ── 3. chunk တစ်ခုချင်း ──
  for (let i = 0; i < records.length; i += CHUNK_SIZE) {
    const chunk = records.slice(i, i + CHUNK_SIZE);
    const chunkNo = Math.floor(i / CHUNK_SIZE) + 1;
    const progress = () =>
      onProgress({
        stage: "importing",
        processed: Math.min(i + CHUNK_SIZE, records.length),
        total: records.length,
      });

    const isbns = [...new Set(chunk.map((r) => r.isbn).filter(Boolean))];
    const titles = [...new Set(chunk.map((r) => r.rec.title))];

    const SEL =
      "title author isbn_number keywords is_deleted marc_json cover_image_url";

    const [byIsbn, byTitle] = await Promise.all([
      isbns.length
        ? Book.find({ isbn_number: { $in: isbns } })
            .select(SEL)
            .lean()
        : [],
      Book.find({ title: { $in: titles } })
        .collation(COLLATION)
        .select(SEL)
        .lean(),
    ]);
    const isbnMap = new Map(byIsbn.map((b) => [normKey(b.isbn_number), b]));
    const titleMap = new Map(
      byTitle.map((b) => [`${normKey(b.title)}|${normKey(b.author)}`, b]),
    );

    const shelvesToInsert = [],
      shelfRevives = [],
      revived = new Set(),
      shelfLevelUpdates = new Map();
    const booksToInsert = [],
      bookUpdateOps = [],
      copyCandidates = [],
      coverTasks = [],
      coverBooks = new Set();
    const counts = { created: 0, matched: 0 };

    const resolveShelfAndLevel = (rawCode, rawLevel, label) => {
      const { code: parsedCode, token: parsedToken } = parseShelfLocation(
        rawCode,
        rawLevel,
        shelfMap,
      );
      if (!parsedCode) return { shelfId: null, shelfLevel: null };

      const k = shelfKey(parsedCode);
      let s = shelfMap.get(k);
      if (!s) {
        s = {
          _id: new mongoose.Types.ObjectId(),
          shelf_code: parsedCode,
          levels: [],
          _isNewInChunk: true,
        };
        shelfMap.set(k, s);
        shelvesToInsert.push(s);
      } else if (s.is_deleted && !revived.has(String(s._id))) {
        revived.add(String(s._id));
        shelfRevives.push(s._id);
        s.is_deleted = false;
      }

      let shelfLevel = null;
      if (parsedToken) {
        const resolved = resolveLevelLabel(s.levels, parsedToken);
        if (resolved.label) {
          shelfLevel = resolved.label;
          if (resolved.added) {
            s.levels.push(resolved.label);
            if (!s._isNewInChunk) {
              shelfLevelUpdates.set(String(s._id), s);
            }
          }
        } else if (resolved.reason) {
          issue("INFO", label, `Shelf tier ignored (${resolved.reason})`);
        }
      }

      return { shelfId: s._id, shelfLevel };
    };

    for (const { label, rec, isbn } of chunk) {
      const author = cleanStr(rec.author);
      const key = `${normKey(rec.title)}|${normKey(author)}`;
      const existing =
        (isbn && isbnMap.get(normKey(isbn))) || titleMap.get(key) || null;

      if (existing?.is_deleted) {
        result.skipped++;
        issue(
          "SKIPPED",
          `${label} ("${rec.title}")`,
          "matches a soft-deleted record — restore it first.",
        );
        continue;
      }

      let bookId;
      if (existing) {
        bookId = existing._id;
        const set = {};
        if (rec.publisher) set.publisher = cleanStr(rec.publisher);
        if (rec.pub_year) set.pub_year = normalizeYear(rec.pub_year);
        const dewey = parseDewey(rec.class_number)?.raw;
        if (dewey) set.class_number = dewey;
        if (rec.shelf_location) set.shelf_location = rec.shelf_location;
        if (rec.book_language) set.book_language = cleanStr(rec.book_language);
        if (rec.keywords.length) {
          set.keywords = [
            ...new Set([...(existing.keywords || []), ...rec.keywords]),
          ];
          existing.keywords = set.keywords;
        }
        if (existing.marc_json?.["245"]) {
          // fill-only၊ ပြောင်းတဲ့ tag တွေကိုပဲ ရေး
          const filled = serializer.applyExtendedFields(
            JSON.parse(JSON.stringify(existing.marc_json)),
            rec,
          );
          const changed = serializer.changedTags(existing.marc_json, filled);
          for (const t of changed) set[`marc_json.${t}`] = filled[t];
          if (changed.length)
            existing.marc_json = {
              ...existing.marc_json,
              ...Object.fromEntries(changed.map((t) => [t, filled[t]])),
            };
        }
        if (Object.keys(set).length)
          bookUpdateOps.push({
            updateOne: { filter: { _id: bookId }, update: { $set: set } },
          });
        counts.matched++;
      } else {
        bookId = new mongoose.Types.ObjectId();
        const doc = {
          _id: bookId,
          isbn_number: isbn || undefined,
          title: cleanStr(rec.title),
          author,
          publisher: cleanStr(rec.publisher),
          pub_year: normalizeYear(rec.pub_year),
          class_number: parseDewey(rec.class_number)?.raw,
          shelf_location: rec.shelf_location,
          material_type: rec.material_type,
          loan_policy: rec.loan_policy,
          document_type: rec.document_type,
          book_language: cleanStr(rec.book_language) || undefined,
          keywords: rec.keywords,
          marc_json: buildBookMarc(rec, isbn),
        };
        booksToInsert.push(doc);
        titleMap.set(key, doc);
        if (isbn) isbnMap.set(normKey(isbn), doc);
        counts.created++;
      }

      if (
        rec.cover &&
        !coverBooks.has(String(bookId)) &&
        !existing?.cover_image_url
      ) {
        coverBooks.add(String(bookId));
        coverTasks.push({ bookId, cover: rec.cover, label });
      }

      for (const c of rec.copies) {
        const { shelfId, shelfLevel } = resolveShelfAndLevel(
          c.shelf_code,
          c.shelf_level,
          label,
        );
        copyCandidates.push({
          label,
          title: rec.title,
          bookId,
          accession: normalizeAccessionNumber(c.accession_number) || null,
          doc: {
            book_id: bookId,
            shelf_id: shelfId,
            shelf_level: shelfLevel, // <-- ထပ်ထည့်ရန်
            price: normalizePrice(c.price),
            acquired_date: toDate(c.acquired_date),
            acquired_method: cleanStr(c.acquired_method) || undefined,
            status: "available",
            is_rfid_written: false,
          },
        });
      }
    }

    // ── copy တွေကို transaction မတိုင်ခင် ဆုံးဖြတ် (transaction ထဲ duplicate-key ဖြစ်ရင် ပျက်သွားလို့) ──
    const wanted = [
      ...new Set(copyCandidates.map((x) => x.accession).filter(Boolean)),
    ];
    const owners = new Map();
    if (wanted.length) {
      for (const c of await BookCopy.find({ accession_number: { $in: wanted } })
        .select("accession_number book_id is_deleted")
        .lean()) {
        owners.set(c.accession_number, {
          bookId: String(c.book_id),
          deleted: !!c.is_deleted,
        });
      }
    }
    const plan = planCopies({
      candidates: copyCandidates,
      owners,
      policy: accessionConflict,
      nextAccession,
    });
    const copyDocs = plan.insert.map((c) => ({
      ...c.doc,
      accession_number: c.accession,
    }));

    for (const s of plan.skipped) {
      result.skipped++;
      issue("SKIPPED", s.label, s.reason);
    }
    for (const e of plan.existing)
      if (e.deleted)
        issue(
          "INFO",
          e.label,
          `Copy ${e.accession} already exists but is deleted — restore it in Copy Management.`,
        );

    if (!dryRun) {
      try {
        await withTransaction(async (session) => {
          if (shelvesToInsert.length) {
            const docs = shelvesToInsert.map(({ _isNewInChunk, ...s }) => ({
              ...s,
              levels: sortLevelLabels(s.levels),
            }));
            await Shelf.insertMany(docs, { session, ordered: false });
            shelvesToInsert.forEach((s) => {
              s.levels = sortLevelLabels(s.levels);
              delete s._isNewInChunk;
            });
          }
          if (shelfLevelUpdates.size > 0) {
            const levelOps = [...shelfLevelUpdates.values()].map((s) => {
              s.levels = sortLevelLabels(s.levels);
              return {
                updateOne: {
                  filter: { _id: s._id },
                  update: { $set: { levels: s.levels } },
                },
              };
            });
            await Shelf.bulkWrite(levelOps, { session, ordered: false });
          }
          if (shelfRevives.length)
            await Shelf.updateMany(
              { _id: { $in: shelfRevives } },
              { $set: { is_deleted: false, deleted_at: null } },
              { session },
            );
          if (booksToInsert.length)
            await Book.insertMany(booksToInsert, { session, ordered: false });
          if (bookUpdateOps.length)
            await Book.bulkWrite(bookUpdateOps, { session, ordered: false });
          if (copyDocs.length)
            await BookCopy.insertMany(copyDocs, { session, ordered: false });
        });
      } catch (err) {
        result.errors += chunk.length;
        issue(
          "ERROR",
          `Chunk ${chunkNo}`,
          `failed and was rolled back: ${err.message}`,
        );
        progress();
        continue;
      }
    }

    result.books_created += counts.created;
    result.books_matched += counts.matched;
    result.copies_created += copyDocs.length;
    result.copies_existing += plan.existing.length;
    result.copies_renumbered += plan.renumbered.length;
    result.renumbered.push(...plan.renumbered);

    // ── ပုံ — commit ပြီးမှသာ ရေး (rollback ဖြစ်ရင် orphan ဖိုင် မကျန်) ──
    for (const t of coverTasks) {
      try {
        const buf = covers.decodeEmbeddedCover(t.cover);

        if (!dryRun) {
          const url = await covers.saveCoverBuffer(buf);
          const r = await Book.updateOne(
            { _id: t.bookId, $or: NO_COVER },
            { $set: { cover_image_url: url } },
          );
          if (!r.modifiedCount) {
            removeUploadedFile(url);
            continue;
          }
        }
        result.covers_saved++;
      } catch (err) {
        issue("INFO", t.label, `cover skipped: ${err.message}.`);
      }
    }
    progress();
  }
  return result;
};

module.exports = { streamExport, importCatalog };
