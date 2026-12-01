const {
  cleanStr,
  normalizeDate,
  normalizeItemType,
  normalizeLoanPolicy,
  normalizeIsbn,
  normalizePrice,
  normalizeYear,
  normalizeDimension,
} = require("./marcHelpers");

function normalizeHeader(str) {
  return String(str || "")
    .replace(/\r\n|\n|\r/g, "")
    .replace(/[\s_\-–—\t\u200B-\u200D\uFEFF]/g, "")
    .replace(/[၊။,./\\()]/g, "")
    .trim()
    .toLowerCase();
}

function buildNormalizedMap(row) {
  const map = Object.create(null);

  for (const [header, value] of Object.entries(row || {})) {
    const key = normalizeHeader(header);
    if (key) {
      map[key] = value;
    }
  }

  return map;
}

const normalizeRow = (row, COL) => {
  const normalized = buildNormalizedMap(row);

  const get = (colLabel) => normalized[normalizeHeader(colLabel)];

  return {
    title: cleanStr(get(COL.title)),
    author: cleanStr(get(COL.author)),
    isbn_number: normalizeIsbn(get(COL.isbn_number)),
    publisher: cleanStr(get(COL.publisher)),
    pubYear: normalizeYear(get(COL.year)),
    classNumber: cleanStr(get(COL.classNumber)),
    shelfLocation: cleanStr(get(COL.shelfLoc)),
    materialType: normalizeItemType(get(COL.itemType)),
    loanPolicy: normalizeLoanPolicy(get(COL.loanPolicy)),
    accession_number: cleanStr(get(COL.accession)),
    price: normalizePrice(get(COL.price)),

    // marc fields
    subtitle: cleanStr(get(COL.subtitle)),
    authorRole: cleanStr(get(COL.authorRole)),
    author2: cleanStr(get(COL.author2)),
    author3: cleanStr(get(COL.author3)),
    pages: cleanStr(get(COL.pages)),
    illustrations: cleanStr(get(COL.illus)),
    edition: cleanStr(get(COL.edition)),
    dimensions: normalizeDimension(get(COL.dimensions)),
    seriesTitle: cleanStr(get(COL.seriesTitle)),
    genNote: cleanStr(get(COL.genNote)),
    note: cleanStr(get(COL.note)),
    bibNote: cleanStr(get(COL.bibNote)),
    ebook_url: cleanStr(get(COL.ebook_url)),
    keywords: cleanStr(get(COL.keywords)),
    acquired_method: cleanStr(get(COL.acquired_method)),
    acquiredDate: normalizeDate(get(COL.date)),

    documentType: "book",
    copyCount: 1,
  };
};

module.exports = { normalizeRow, normalizeHeader };
