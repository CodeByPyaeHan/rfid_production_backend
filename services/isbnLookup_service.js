const Book = require("../models/book_model");
const { normalizeIsbn } = require("../utils/marcHelpers");

const {
  lookupOpenLibrary,
} = require("../integrations/books/openLibrary.client");
const {
  lookupGoogleBooks,
} = require("../integrations/books/googleBooks.client");

const { lookupLibraryOfCongress } = require("../integrations/books/loc.client");

function mergeBookSources(sources) {
  const merged = {};
  const keywordSet = new Set();

  for (const src of sources) {
    if (!src) continue;

    for (const [key, val] of Object.entries(src)) {
      if (key === "keywords") {
        if (Array.isArray(val)) {
          val.forEach((k) => {
            const clean = String(k || "").trim();
            if (clean) keywordSet.add(clean);
          });
        }
        continue;
      }

      const isEmpty =
        val === undefined ||
        val === null ||
        (typeof val === "string" && val.trim() === "");

      if (!isEmpty && !merged[key]) {
        merged[key] = val;
      }
    }
  }

  merged.keywords = Array.from(keywordSet).slice(0, 12);
  return merged;
}

const lookupIsbn = async (rawIsbn) => {
  const isbn = normalizeIsbn(rawIsbn);

  if (!isbn) {
    return { status: "invalid", message: "Invalid ISBN format." };
  }

  // 1. Check existing book (soft-deleted မဟုတ်တဲ့ စာအုပ်ကိုပဲ စစ်မယ်)
  const existing = await Book.findOne({ isbn_number: isbn, is_deleted: false });
  if (existing) {
    return { status: "existing_book", book: existing };
  }

  // 2. Fetch all 3 sources in parallel
  const [locRes, openRes, googleRes] = await Promise.allSettled([
    lookupLibraryOfCongress(isbn),
    lookupOpenLibrary(isbn),
    lookupGoogleBooks(isbn),
  ]);

  const locData = locRes.status === "fulfilled" ? locRes.value : null;
  const openData = openRes.status === "fulfilled" ? openRes.value : null;
  const googleData = googleRes.status === "fulfilled" ? googleRes.value : null;

  if (locRes.status === "rejected") {
    console.log("LibraryOfCongress error:", locRes.reason?.message);
  }
  if (openRes.status === "rejected") {
    console.log("OpenLibrary error:", openRes.reason?.message);
  }
  if (googleRes.status === "rejected") {
    console.log("GoogleBooks error:", googleRes.reason?.message);
  }

  // 3. If all failed
  if (!locData && !openData && !googleData) {
    return {
      status: "not_found",
      message:
        "ISBN not found in Library of Congress, Open Library, or Google Books.",
    };
  }

  // 4. Smart Merge (Priority: LoC -> OpenLibrary -> GoogleBooks)
  const finalData = mergeBookSources([locData, openData, googleData]);

  if (!finalData.coverImage && googleData?.coverImage) {
    finalData.coverImage = googleData.coverImage;
  }

  const sourcesUsed = [
    locData && "loc",
    openData && "openlibrary",
    googleData && "google",
  ].filter(Boolean);

  return {
    status: "found",
    source: sourcesUsed.join("+"),
    formData: finalData,
  };
};

module.exports = { lookupIsbn };
