const {
  normalizeIsbn,
  cleanStr,
  getAuthorInd1,
  getNonfilingCount,
  getUrlInd1,
  getSubjectInd2,
  parseDewey,
  normalizeYear,
} = require("../utils/marcHelpers");

// 020 - ISBN Number (10 or 13)
function build020(isbn) {
  const isbnVal = cleanStr(normalizeIsbn(isbn));
  if (!isbnVal) return null;
  return { ind1: " ", ind2: " ", a: isbnVal };
}

// 082 - Class Number
function build082(classNumber, { useParseDewey = false } = {}) {
  if (useParseDewey) {
    const parsed = parseDewey(classNumber);
    if (!parsed) return null;
    return {
      ind1: "0",
      ind2: "4",
      a: parsed.number,
      ...(parsed.suffix && { b: parsed.suffix }),
      raw: parsed.raw,
    };
  }

  const val = cleanStr(classNumber);
  if (!val) return null;
  return { ind1: "0", ind2: "4", a: val };
}

// 100 - Main Author
function build100(author, authorRole) {
  const name = cleanStr(author);
  if (!name) return null;

  const f = {
    ind1: getAuthorInd1(name),
    ind2: " ",
    a: name,
  };
  if (cleanStr(authorRole)) f.e = cleanStr(authorRole);
  return f;
}

// 245 - Title
function build245(title, subtitle, hasAuthor) {
  const titleVal = cleanStr(title);
  if (!titleVal) return null;

  const f = {
    ind1: hasAuthor ? "1" : "0",
    ind2: getNonfilingCount(titleVal),
    a: titleVal,
  };
  if (cleanStr(subtitle)) f.b = cleanStr(subtitle);
  return f;
}

// 250 - Edition
function build250(edition) {
  const val = cleanStr(edition);
  if (!val) return null;
  return { ind1: " ", ind2: " ", a: val };
}

//  260 - Publication
function build260(
  pubPlace,
  publisher,
  pubYear,
  { normalizeYearFn = false } = {},
) {
  const place = cleanStr(pubPlace);
  const pub = cleanStr(publisher);
  const year = normalizeYearFn ? normalizeYear(pubYear) : cleanStr(pubYear);

  if (!place && !pub && !year) return null;

  const f = { ind1: " ", ind2: " " };
  if (place) f.a = place;
  if (pub) f.b = pub;
  if (year) f.c = year;
  return f;
}

// 300 - Physical Description
function build300(pages, illustrations, dimensions) {
  const illus = cleanStr(illustrations);
  const dim = cleanStr(dimensions);

  if (!pages && !illus && !dim) return null;

  const f = { ind1: " ", ind2: " " };
  if (pages) f.a = pages;
  if (illus) f.b = illus;
  if (dim) f.c = dim;
  return f;
}

// 490 - Series Statement
function build490(seriesTitle, seriesNo) {
  const title = cleanStr(seriesTitle);
  if (!title) return null;

  const f = { ind1: "0", ind2: " ", a: title };
  if (cleanStr(seriesNo)) f.v = cleanStr(seriesNo);
  return f;
}

// 500 - General Note
function build500(note) {
  const val = cleanStr(note);
  if (!val) return null;
  return { ind1: " ", ind2: " ", a: val };
}

// 504 - Bibliography Note
function build504(note) {
  const val = cleanStr(note);
  if (!val) return null;
  return { ind1: " ", ind2: " ", a: val };
}

// 520 - Summary Note
function build520(note) {
  const val = cleanStr(note);
  if (!val) return null;
  return { ind1: " ", ind2: " ", a: val };
}

// 650 - Keywords
function build650(keywords) {
  let terms = [];

  if (Array.isArray(keywords)) {
    terms = keywords.map((k) => cleanStr(k)).filter(Boolean);
  } else {
    const str = cleanStr(keywords);
    if (str) {
      terms = str
        .split(/[,;၊]/)
        .map((k) => k.trim())
        .filter(Boolean);
    }
  }

  if (!terms.length) return null;

  return terms.map((term) => ({
    ind1: "0",
    ind2: getSubjectInd2(term),
    a: term,
  }));
}

// 700 - Added Author
function build700(author2, author3) {
  const added = [];
  const a2 = cleanStr(author2);
  const a3 = cleanStr(author3);

  if (a2) added.push({ ind1: getAuthorInd1(a2), ind2: " ", a: a2 });
  if (a3) added.push({ ind1: getAuthorInd1(a3), ind2: " ", a: a3 });

  return added.length ? added : null;
}

// 856 - URL
function build856(url) {
  const val = cleanStr(url);
  if (!val) return null;
  return { ind1: getUrlInd1(val), ind2: "0", u: val };
}

module.exports = {
  build020,
  build082,
  build100,
  build245,
  build250,
  build260,
  build300,
  build490,
  build500,
  build504,
  build520,
  build650,
  build700,
  build856,
};
