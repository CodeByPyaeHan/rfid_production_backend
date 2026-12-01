const Book = require("../models/book_model");
const { normalizeIsbn } = require("../utils/marcHelpers");
const covers = require("../utils/coverStore");

const NO_COVER = [
  { cover_image_url: null },
  { cover_image_url: "" },
  { cover_image_url: { $exists: false } },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const missingFilter = (retryChecked) => ({
  is_deleted: false,
  isbn_number: { $nin: [null, ""] },
  $or: NO_COVER,
  ...(retryChecked ? {} : { cover_checked_at: null }),
});

const countMissing = () => Book.countDocuments(missingFilter(false));

const fetchMissingCovers = async ({
  limit = 50,
  retryChecked = false,
  onProgress = () => {},
} = {}) => {
  const delay = Number(process.env.COVER_FETCH_DELAY_MS) || 3500;

  // CHANGED: title ကိုပါ select လုပ်ထားပါတယ်။
  const books = await Book.find(missingFilter(retryChecked))
    .sort({ _id: 1 })
    .limit(limit)
    .select("title isbn_number")
    .lean();

  const r = {
    attempted: 0,
    fetched: 0,
    not_found: 0,
    failed: 0,
    stopped_reason: null,

    // ADDED: စာအုပ်တစ်အုပ်ချင်းစီရဲ့ result ကို သိမ်းရန်။
    details: [],
  };

  onProgress({ stage: "fetching", processed: 0, total: books.length });

  for (let i = 0; i < books.length; i++) {
    const book = books[i];

    // ADDED: Frontend မှာ ပြသမယ့် အခြေခံစာအုပ်အချက်အလက်။
    const detail = {
      bookId: String(book._id),
      title: book.title || "Untitled",
      isbn: book.isbn_number || null,
      status: "failed",
      coverImageUrl: null,
      message: null,
    };

    try {
      const isbn = normalizeIsbn(book.isbn_number);

      // CHANGED: Fetch စလုပ်တဲ့အချိန်မှာ attempted တိုးမယ်။
      r.attempted++;

      const url = isbn ? await covers.fetchCoverByIsbn(isbn) : null;

      if (url) {
        const updateResult = await Book.updateOne(
          { _id: book._id, $or: NO_COVER },
          {
            $set: {
              cover_image_url: url,
              cover_checked_at: new Date(),
            },
          },
        );

        // ADDED: DB ထဲမှာ တကယ် update ဖြစ်မှ fetched လို့ သတ်မှတ်မယ်။
        if (updateResult.matchedCount > 0) {
          r.fetched++;
          detail.status = "fetched";
          detail.coverImageUrl = url;
          detail.message = "Cover fetched successfully.";
        } else {
          // အခြား process တစ်ခုက cover ထည့်ပြီးသားဖြစ်နိုင်ပါတယ်။
          detail.status = "skipped";
          detail.message = "Cover was already updated by another process.";
        }
      } else {
        await Book.updateOne(
          { _id: book._id },
          { $set: { cover_checked_at: new Date() } },
        );

        r.not_found++;
        detail.status = "not_found";
        detail.message = "No cover image found for this ISBN.";
      }
    } catch (err) {
      r.failed++;

      detail.status = "failed";
      detail.message = err.message || "Failed to fetch cover image.";

      if ([403, 429].includes(err.response?.status)) {
        r.stopped_reason =
          "The cover provider is rate-limiting this server — try again later.";
      }
    }

    // ADDED: လက်ရှိစာအုပ်ရဲ့ result ကို သိမ်းမယ်။
    r.details.push(detail);

    // CHANGED: Failed ဖြစ်လည်း progress မှန်မှန်တက်မယ်။
    onProgress({ processed: i + 1 });

    // Rate limit ဖြစ်ရင် ဆက်မလုပ်တော့ပါ။
    if (r.stopped_reason) break;

    if (i < books.length - 1) {
      await sleep(delay);
    }
  }

  return r;
};

module.exports = { countMissing, fetchMissingCovers };
