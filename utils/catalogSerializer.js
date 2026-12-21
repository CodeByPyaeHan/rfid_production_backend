const xml2js = require("xml2js");
const {
  getAuthorInd1,
  getNonfilingCount,
  getSubjectInd2,
  getUrlInd1,
} = require("./marcHelpers");

const MAX_IMPORT_RECORDS = 20000;
const MARCXML_NS = "http://www.loc.gov/MARC21/slim";
const MAX_FIELDS_PER_TAG = 50;
const MAX_SUBFIELD_LEN = 5000;
const LOCAL_TAGS = ["037", "090", "949", "952"];

function httpError(msg, status) {
  const e = new Error(msg);
  e.status = status;
  return e;
}

// ═══════════════════════ generic helpers ═══════════════════════
const toArray = (v) =>
  v == null || v === "" ? [] : Array.isArray(v) ? v : [v];
const isEmpty = (v) =>
  v == null || v === "" || (Array.isArray(v) && v.length === 0);
const pruneEmpty = (o) =>
  Object.fromEntries(
    Object.entries(o).filter(
      ([, v]) => v !== "" && v !== null && v !== undefined,
    ),
  );
const toISODate = (d) =>
  d instanceof Date && !isNaN(d) ? d.toISOString().slice(0, 10) : undefined;
const plain = (s) => String(s ?? "").trim();
const stripIsbd = (s) =>
  String(s ?? "")
    .replace(/[\s,:;/]+$/, "")
    .trim(); // trailing ISBD punctuation from real MARC records
const toNumber = (v) => {
  const n = parseFloat(String(v ?? "").replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) ? n : undefined;
};

// Characters that are illegal in XML 1.0 (controls, lone surrogates). Myanmar text is plain BMP and is untouched.
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;
const LONE_SURROGATES =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const stripInvalid = (s) =>
  s.replace(CONTROL_CHARS, "").replace(LONE_SURROGATES, "");
const xmlSafe = (v) =>
  typeof v === "string"
    ? stripInvalid(v)
    : Array.isArray(v)
      ? v.map(xmlSafe)
      : v && typeof v === "object"
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, xmlSafe(x)]))
        : v;

// ═══════════════════════ MARC model ═══════════════════════
const SUB_CODE = /^[a-z0-9]$/;
const cleanInd = (v) =>
  v === "#" ? " " : typeof v === "string" && /^[a-z0-9_ ]$/.test(v) ? v : " ";
const subCodes = (
  field, // letters first (alphabetical), then digits — conventional subfield order
) =>
  Object.keys(field)
    .filter((k) => SUB_CODE.test(k))
    .sort((x, y) => {
      const dx = /\d/.test(x),
        dy = /\d/.test(y);
      return dx === dy ? (x < y ? -1 : x > y ? 1 : 0) : dx ? 1 : -1;
    });

// Stored marc_json: tag → object | array. Normalizes to tag → array of { ind1, ind2, <code>: string },
// dropping anything that isn't a valid tag/subfield (prototype-pollution and injection safe).
function normalizeMarc(raw) {
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [tag, val] of Object.entries(raw)) {
    if (!/^\d{3}$/.test(tag) || tag < "010") continue; // control fields (00X) are regenerated, never trusted
    const fields = [];
    for (const f of toArray(val).slice(0, MAX_FIELDS_PER_TAG)) {
      if (!f || typeof f !== "object" || Array.isArray(f)) continue;
      const field = { ind1: cleanInd(f.ind1), ind2: cleanInd(f.ind2) };
      for (const [code, v] of Object.entries(f)) {
        if (
          !SUB_CODE.test(code) ||
          (typeof v !== "string" && typeof v !== "number")
        )
          continue;
        const s = stripInvalid(String(v)).slice(0, MAX_SUBFIELD_LEN);
        if (s.trim() !== "") field[code] = s;
      }
      if (Object.keys(field).length > 2) fields.push(field);
    }
    if (fields.length) out[tag] = fields;
  }
  return out;
}

const ALWAYS_ARRAY = new Set(["650", "700"]);
const collapse = (marc) =>
  Object.fromEntries(
    Object.entries(marc).map(([t, fs]) => [
      t,
      fs.length === 1 && !ALWAYS_ARRAY.has(t) ? fs[0] : fs,
    ]),
  );

const fieldsOf = (marc, tag) =>
  toArray(marc?.[tag]).filter((f) => f && typeof f === "object");
const firstSub = (marc, tag, code) => {
  for (const f of fieldsOf(marc, tag)) if (f[code]) return String(f[code]);
  return "";
};
const allSubs = (marc, tag, code) =>
  fieldsOf(marc, tag)
    .map((f) => f[code])
    .filter(Boolean)
    .map(String);

// Single source of truth for the extended (marc_json-only) fields — used by BOTH directions
const FIELD_MAP = [
  { key: "subtitle", tag: "245", code: "b" },
  { key: "author_role", tag: "100", code: "e" },
  { key: "pub_place", tag: "260", code: "a", alt: "264" },
  { key: "edition", tag: "250", code: "a" },
  { key: "pages", tag: "300", code: "a" },
  { key: "illustrations", tag: "300", code: "b" },
  { key: "dimensions", tag: "300", code: "c" },
  { key: "series", tag: "490", code: "a", alt: "830" },
  { key: "series_number", tag: "490", code: "v" },
  { key: "bibliography_note", tag: "504", code: "a" },
  { key: "summary", tag: "520", code: "a" },
  { key: "ebook_url", tag: "856", code: "u" },
];
const REPEAT_MAP = [
  { key: "notes", tag: "500", code: "a" },
  { key: "added_authors", tag: "700", code: "a" },
];

function extractExtended(marc, isbd) {
  const clean = isbd ? stripIsbd : plain; // ISBD punctuation is only stripped for foreign MARC, never for our own stored data
  const out = {};
  for (const { key, tag, code, alt } of FIELD_MAP) {
    const v = clean(
      firstSub(marc, tag, code) || (alt ? firstSub(marc, alt, code) : ""),
    );
    if (v) out[key] = v;
  }
  for (const { key, tag, code } of REPEAT_MAP) {
    const vs = allSubs(marc, tag, code).map(clean).filter(Boolean);
    if (vs.length) out[key] = vs;
  }
  return out;
}

// Stored marc_json + gap-fill from the top-level columns (legacy/partial records still export a complete record)
function effectiveMarc(book) {
  const marc = normalizeMarc(book.marc_json);
  const has = (tag) => (marc[tag] || []).length > 0;
  const add = (tag, field) => {
    marc[tag] = [...(marc[tag] || []), field];
  };

  if (!has("245") && book.title)
    add("245", {
      ind1: book.author ? "1" : "0",
      ind2: String(getNonfilingCount(book.title)),
      a: book.title,
    });
  if (!has("100") && book.author)
    add("100", {
      ind1: String(getAuthorInd1(book.author)),
      ind2: " ",
      a: book.author,
    });
  if (!has("020") && book.isbn_number)
    add("020", { ind1: " ", ind2: " ", a: book.isbn_number });
  if (!has("260") && (book.publisher || book.pub_year)) {
    add("260", {
      ind1: " ",
      ind2: " ",
      ...pruneEmpty({
        b: book.publisher,
        c: book.pub_year != null ? String(book.pub_year) : "",
      }),
    });
  }
  if (!has("082") && book.class_number)
    add("082", { ind1: "0", ind2: "4", a: book.class_number });
  if (!has("650"))
    for (const k of book.keywords || [])
      add("650", { ind1: "0", ind2: String(getSubjectInd2(k)), a: k });
  return marc;
}

// ═══════════════════════ EXPORT ═══════════════════════
const LANG_NAMES = {
  burmese: "bur",
  myanmar: "bur",
  english: "eng",
  pali: "pli",
  chinese: "chi",
  japanese: "jpn",
  thai: "tha",
  hindi: "hin",
  french: "fre",
  german: "ger",
  spanish: "spa",
};
const langCode = (v) => {
  const s = plain(v).toLowerCase();
  return /^[a-z]{3}$/.test(s) ? s : LANG_NAMES[s] || null;
};

const buildLeader = (documentType) =>
  `00000na${documentType === "journal" ? "s" : "m"} a2200000 a 4500`; // 24 chars, pos 09 'a' = Unicode
const build005 = (d) => {
  const dt = new Date(d);
  return (
    (isNaN(dt) ? new Date() : dt)
      .toISOString()
      .slice(0, 19)
      .replace(/[-:T]/g, "") + ".0"
  );
};

function build008(book, lang) {
  const d = new Date(book.created_at);

  const yymmdd = (isNaN(d) ? new Date() : d)
    .toISOString()
    .slice(2, 10)
    .replace(/-/g, "");

  const year = /^\d{4}$/.test(plain(book.pub_year))
    ? plain(book.pub_year)
    : null;

  const value = `${yymmdd}${year ? `s${year}    ` : "nuuuuuuuu"}xx ${"|".repeat(17)}${lang || "|||"} d `;

  return value.slice(0, 40).padEnd(40, "|");
}

function copyField(c, book, inst) {
  const priceAmount = toNumber(c.price?.amount ?? c.price?.raw ?? c.price);

  return {
    ind1: " ",
    ind2: " ",
    a: inst,
    b: inst,
    ...pruneEmpty({
      c: c.shelf_id?.shelf_code,
      j: c.shelf_level,
      d: toISODate(c.acquired_date),
      e: c.acquired_method,
      p: c.accession_number,
      y: book.material_type,
      g: priceAmount != null ? String(priceAmount) : undefined,
    }),
  };
}

function copyPriceField(c) {
  const price = c.price;

  if (!price || typeof price !== "object") return null;

  const field = pruneEmpty({
    a: c.accession_number,
    b: price.raw,
    c: price.amount != null ? String(price.amount) : undefined,
    d: price.currency,
  });

  if (!field.a) return null;

  if (!field.b && !field.c && !field.d) return null;

  return {
    ind1: " ",
    ind2: " ",
    ...field,
  };
}

function buildExportModel(book, copies, profile = "bib", cover = null) {
  const marc = effectiveMarc(book);
  if (profile === "bib") {
    for (const t of LOCAL_TAGS) delete marc[t];
    book = { ...book, shelf_location: undefined, loan_policy: undefined };
    copies = null;
  }
  return { book, marc, ext: extractExtended(marc, false), copies, cover };
}

function richJsonRecord({ book, marc, ext, copies, cover }) {
  const rec = pruneEmpty({
    title: book.title,
    author: book.author,
    isbn_number: book.isbn_number,
    publisher: book.publisher,
    pub_year: book.pub_year,
    class_number: book.class_number,
    shelf_location: book.shelf_location,
    material_type: book.material_type,
    loan_policy: book.loan_policy,
    document_type: book.document_type,
    book_language: book.book_language,
  });
  Object.assign(rec, ext);
  rec.keywords = book.keywords || [];
  if (cover) rec.cover = cover;
  rec.marc_json = collapse(marc);
  if (copies) {
    rec.copies = copies.map((c) =>
      pruneEmpty({
        accession_number: c.accession_number,
        shelf_code: c.shelf_id?.shelf_code,
        shelf_level: c.shelf_level,
        price: c.price,
        acquired_date: toISODate(c.acquired_date),
        acquired_method: c.acquired_method,
      }),
    );
  }
  return rec;
}

const recordBuilder = new xml2js.Builder({
  rootName: "record",
  headless: true,
  renderOpts: { pretty: true, indent: "  ", newline: "\n" },
});

function subfieldPairs(field) {
  return subCodes(field)
    .filter((code) => {
      const value = field[code];
      return (
        value !== undefined && value !== null && String(value).trim() !== ""
      );
    })
    .map((code) => [code, String(field[code])]);
}

// MARC indicators must be two separate characters.
function indicators(field) {
  return [cleanInd(field.ind1), cleanInd(field.ind2)];
}

// Build one common MARC representation for both MARCXML and ISO2709.
function assembleMarc({ book, marc, copies }) {
  const fields = {};

  // Copy existing normalized bibliographic fields.
  for (const [tag, values] of Object.entries(marc || effectiveMarc(book))) {
    fields[tag] = toArray(values).map((f) => ({ ...f }));
  }

  const inst = process.env.INSTITUTION_CODE || "LOCAL";

  const push = (tag, field) => {
    if (!field) return;

    if (!fields[tag]) fields[tag] = [];

    fields[tag].push(field);
  };

  // 041 - Language code
  const lang = langCode(book.book_language);

  if (lang && !fields["041"]?.length) {
    push("041", {
      ind1: "0",
      ind2: " ",
      a: lang,
    });
  }

  // 942 - Material type
  if (book.material_type) {
    push("942", {
      ind1: " ",
      ind2: " ",
      c: book.material_type,
    });
  }

  // 948 - SmartLib local metadata
  const local = pruneEmpty({
    a: book.document_type,
    b: book.loan_policy,
    c: book.book_language,
  });

  if (Object.keys(local).length) {
    push("948", {
      ind1: " ",
      ind2: " ",
      ...local,
    });
  }

  // 952 + 949 - Copy holdings and price information
  for (const c of copies || []) {
    push("952", copyField(c, book, inst));

    const priceField = copyPriceField(c);

    if (priceField) {
      push("949", priceField);
    }
  }

  // MARC control fields
  const controls = [
    ["001", String(book._id)],
    ["003", inst],
    ["005", build005(book.updated_at)],
    ["008", build008(book, lang)],
  ];

  return {
    leader: buildLeader(book.document_type),
    controls,
    fields,
  };
}

// ═══════════════════════ MARCXML EXPORT ═══════════════════════

function marcXmlRecord(model) {
  const { leader, controls, fields } = assembleMarc(model);

  const datafield = Object.keys(fields)
    .sort()
    .flatMap((tag) =>
      fields[tag]
        .filter((f) => subfieldPairs(f).length)
        .map((f) => ({
          $: {
            tag,
            ind1: cleanInd(f.ind1),
            ind2: cleanInd(f.ind2),
          },
          subfield: subfieldPairs(f).map(([code, value]) => ({
            $: { code },
            _: value,
          })),
        })),
    );

  // xml2js escapes XML special characters.
  // xmlSafe removes characters XML 1.0 cannot represent.
  return recordBuilder.buildObject(
    xmlSafe({
      leader,
      controlfield: controls.map(([tag, value]) => ({
        $: { tag },
        _: value,
      })),
      datafield,
    }),
  );
}

const jsonHeader = (total, exportedAt) =>
  `{"version":2,"format":"smartlib-rich-marcjson","entity":"catalog","exported_at":"${exportedAt}","total_books":${Number(total) || 0},"data":[`;
const jsonFooter = (c) =>
  c ? `],"covers_embedded":${c.embedded},"covers_skipped":${c.skipped}}` : "]}";
// Export metadata goes in a comment: the MARC21slim schema allows no extra attributes on <collection>
const xmlHeader = (total, exportedAt) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<!-- SmartLib MARCXML export | exported_at=${exportedAt} | total_books=${Number(total) || 0} -->\n<collection xmlns="${MARCXML_NS}">\n`;
const XML_FOOTER = "</collection>\n";

// ═══════════════════════ IMPORT ═══════════════════════
const ENUMS = {
  material_type: ["BOOK", "BOOK_CD", "BOOK_DVD"],
  loan_policy: ["LOANABLE", "STAFF_ONLY", "NOT_LOANABLE"],
  document_type: ["book", "thesis", "journal", "report"],
};

function copyFromField(f) {
  return pruneEmpty({
    accession_number: plain(f.p),
    shelf_code: plain(f.c),
    shelf_level: plain(f.j),
    price: toNumber(f.g),
    acquired_date: plain(f.d),
    acquired_method: plain(f.e),
  });
}

function copyPriceFromField(f) {
  const accession = plain(f.a);

  if (!accession) return null;

  const price = pruneEmpty({
    raw: plain(f.b),
    amount: plain(f.c),
    currency: plain(f.d),
  });

  if (!Object.keys(price).length) return null;

  return {
    accession_number: accession,
    price,
  };
}

// normalized MARC → flat record (the same shape the Joi schema validates)
function recordFromMarc(marc, controls = {}, leader = "") {
  const pubField =
    fieldsOf(marc, "264").find((f) => f.ind2 === "1") ||
    fieldsOf(marc, "260")[0] ||
    fieldsOf(marc, "264")[0] ||
    {};
  const isbn = /^\s*([0-9][0-9\- ]*[0-9Xx])/.exec(
    allSubs(marc, "020", "a")[0] || "",
  )?.[1]; // drops qualifiers like "(pbk.)"
  const dewey = (v) =>
    String(v || "")
      .replace(/\//g, "")
      .trim(); // 005.1/092 → 005.1092

  const f082 = fieldsOf(marc, "082")[0];
  const classNumber = f082
    ? [f082.a, f082.b].filter(Boolean).map(dewey).join(" ").trim()
    : "";
  const lang008 = plain(controls["008"]).slice(35, 38);

  const mt = firstSub(marc, "942", "c").toUpperCase();
  const lp = firstSub(marc, "948", "b").toUpperCase();
  let dt = firstSub(marc, "948", "a").toLowerCase();
  if (!ENUMS.document_type.includes(dt))
    dt = leader[7] === "s" ? "journal" : "";

  const keywords = [
    ...new Set(
      [...allSubs(marc, "650", "a"), ...allSubs(marc, "653", "a")]
        .map((k) => stripIsbd(k).replace(/\.$/, ""))
        .filter(Boolean),
    ),
  ];

  return {
    ...pruneEmpty({
      title: stripIsbd(firstSub(marc, "245", "a")),
      author: stripIsbd(
        firstSub(marc, "100", "a") ||
          firstSub(marc, "110", "a") ||
          firstSub(marc, "111", "a"),
      ),
      isbn_number: isbn ? isbn.trim() : "",
      publisher: stripIsbd(pubField.b),
      pub_year: /\d{4}/.exec(pubField.c || "")?.[0] || "",
      class_number: classNumber,
      book_language:
        plain(firstSub(marc, "948", "c")) ||
        plain(firstSub(marc, "041", "a")) ||
        (/^[a-z]{3}$/.test(lang008) ? lang008 : ""),
      material_type: ENUMS.material_type.includes(mt) ? mt : "", // unknown foreign values fall back to the schema defaults
      loan_policy: ENUMS.loan_policy.includes(lp) ? lp : "",
      document_type: dt,
      ...extractExtended(marc, true),
    }),
    keywords,
    copies: (() => {
      const copies = fieldsOf(marc, "952")
        .map(copyFromField)
        .filter((c) => Object.keys(c).length);

      const priceMap = new Map(
        fieldsOf(marc, "949")
          .map(copyPriceFromField)
          .filter(Boolean)
          .map((item) => [item.accession_number, item.price]),
      );

      return copies.map((copy) => {
        const fullPrice = copy.accession_number
          ? priceMap.get(copy.accession_number)
          : null;

        if (!fullPrice) return copy;

        return {
          ...copy,
          price: {
            ...(copy.price != null ? { amount: copy.price } : {}),
            ...fullPrice,
            ...(fullPrice.amount == null && copy.price != null
              ? { amount: copy.price }
              : {}),
          },
        };
      });
    })(),
  };
}

function marcFromXmlRecord(rec) {
  const marc = {},
    controls = {};
  if (!rec || typeof rec !== "object") return { marc, controls, leader: "" };

  for (const cf of toArray(rec.controlfield)) {
    const tag = cf?.$?.tag,
      txt = typeof cf === "string" ? cf : cf?._;
    if (tag && txt) controls[tag] = String(txt);
  }
  for (const df of toArray(rec.datafield)) {
    const a = df?.$;
    if (!a || !/^\d{3}$/.test(a.tag || "")) continue;
    const field = { ind1: cleanInd(a.ind1), ind2: cleanInd(a.ind2) };
    for (const sf of toArray(df.subfield)) {
      const code = sf?.$?.code,
        txt = sf?._;
      if (
        code &&
        SUB_CODE.test(code) &&
        txt != null &&
        String(txt).trim() !== "" &&
        !(code in field)
      )
        field[code] = String(txt);
    }
    (marc[a.tag] = marc[a.tag] || []).push(field);
  }
  const leader =
    typeof rec.leader === "string" ? rec.leader : rec.leader?._ || "";
  return { marc: normalizeMarc(marc), controls, leader };
}

function decodeText(buffer) {
  const text =
    buffer[0] === 0xff && buffer[1] === 0xfe
      ? buffer.toString("utf16le")
      : buffer.toString("utf8");
  return text.replace(/^\uFEFF/, "");
}

function parseCatalogJson(buffer) {
  let body;
  try {
    body = JSON.parse(decodeText(buffer));
  } catch {
    throw httpError("Invalid JSON file.", 400);
  }

  let records = null;
  if (Array.isArray(body))
    records = body; // bare array of records
  else if (body && typeof body === "object") {
    if (body.entity && body.entity !== "catalog")
      throw httpError(
        `This file contains "${body.entity}" data, not a catalog export.`,
        400,
      );
    records = [body.data, body.records, body.books].find(Array.isArray) || null;
  }
  if (!records)
    throw httpError(
      "Not a catalog file — expected an array of records or a wrapper with a data array.",
      400,
    );
  return records;
}

async function parseCatalogXml(buffer) {
  const text = decodeText(buffer);
  if (/<!(DOCTYPE|ENTITY)/i.test(text))
    throw httpError(
      "XML containing a DOCTYPE or ENTITY declaration is not accepted.",
      400,
    );
  const enc = /^\s*<\?xml[^>]*\sencoding=["']([^"']+)["']/i.exec(text);
  if (enc && !/^utf-?(8|16)$/i.test(enc[1]))
    throw httpError(
      `Unsupported XML encoding "${enc[1]}" — please export as UTF-8.`,
      400,
    );

  let parsed;
  try {
    parsed = await xml2js.parseStringPromise(text, {
      explicitArray: false,
      trim: true,
      tagNameProcessors: [xml2js.processors.stripPrefix],
    });
  } catch {
    throw httpError("Invalid XML file.", 400);
  }
  if (!parsed || typeof parsed !== "object")
    throw httpError("Invalid XML file.", 400);

  if ("catalog" in parsed) return toArray(parsed.catalog?.book); // legacy v1 canonical XML
  let records;
  if ("collection" in parsed) records = toArray(parsed.collection?.record);
  else if ("record" in parsed) records = [parsed.record];
  else
    throw httpError(
      "Not MARCXML — root element must be <collection> or <record>.",
      400,
    );

  return records.map((r) => {
    const { marc, controls, leader } = marcFromXmlRecord(r);
    return recordFromMarc(marc, controls, leader);
  });
}

function toStringList(v, split) {
  if (v == null || v === "") return [];
  if (Array.isArray(v))
    return v
      .map((x) =>
        typeof x === "string" || typeof x === "number" ? String(x).trim() : "",
      )
      .filter(Boolean);
  if (typeof v === "object")
    return toStringList(Object.values(v).flatMap(toArray), false); // legacy <keywords><keyword/></keywords>
  const s = String(v).trim();
  if (!s) return [];
  return split
    ? s
        .split(/[;,]/)
        .map((x) => x.trim())
        .filter(Boolean)
    : [s]; // only keywords are comma-split; notes are sentences
}
const toCopyArray = (v) =>
  Array.isArray(v) ? v : v && typeof v === "object" ? toArray(v.copy) : [];

function normalizeRecord(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const rec = pruneEmpty(raw);
  delete rec.marc_json;

  if (raw.marc_json && typeof raw.marc_json === "object") {
    const derived = recordFromMarc(normalizeMarc(raw.marc_json));
    for (const [k, v] of Object.entries(derived))
      if (isEmpty(rec[k])) rec[k] = v;
  }
  if (
    raw.cover &&
    typeof raw.cover === "object" &&
    typeof raw.cover.data === "string"
  )
    rec.cover = { data: raw.cover.data };
  else delete rec.cover;

  rec.keywords = [...new Set(toStringList(rec.keywords, true))];
  rec.notes = toStringList(rec.notes, false);
  rec.added_authors = toStringList(rec.added_authors, false);
  rec.copies = toCopyArray(rec.copies).map((c) =>
    c && typeof c === "object" ? pruneEmpty(c) : {},
  );
  return rec;
}

// ── marc_json rebuild helpers (run AFTER buildMarcJson) ──
const NEW_IND = {
  250: [" ", " "],
  300: [" ", " "],
  490: ["0", " "],
  500: [" ", " "],
  504: [" ", " "],
  520: [" ", " "],
  260: [" ", " "],
};

function ensureSub(marc, tag, code, value, ind) {
  // fill gaps only — never overwrite what the mapper produced
  const existing = fieldsOf(marc, tag)[0];
  if (existing) {
    if (!existing[code]) existing[code] = value;
    return;
  }
  marc[tag] = { ind1: ind[0], ind2: ind[1], [code]: value };
}

function addRepeated(marc, tag, code, values, indFor, alwaysArray = false) {
  const have = new Set(allSubs(marc, tag, code));
  for (const v of values) {
    if (have.has(v)) continue;
    have.add(v);
    const [ind1, ind2] = indFor(v);
    const field = { ind1, ind2, [code]: v };
    const cur = marc[tag];
    if (!cur) marc[tag] = alwaysArray ? [field] : field;
    else if (Array.isArray(cur)) cur.push(field);
    else marc[tag] = [cur, field];
  }
}

function applyExtendedFields(marc, rec) {
  const m = marc && typeof marc === "object" ? marc : {};
  const val = (k) => (rec[k] == null ? "" : String(rec[k]).trim());

  const fillExisting = (tag, code, v) => {
    if (v && fieldsOf(m, tag).length) ensureSub(m, tag, code, v, [" ", " "]);
  };

  if (val("subtitle") && fieldsOf(m, "245").length)
    ensureSub(m, "245", "b", val("subtitle"), [" ", " "]);

  fillExisting("100", "e", val("author_role"));

  if (val("pub_place"))
    ensureSub(m, "260", "a", val("pub_place"), NEW_IND["260"]);
  if (val("edition")) ensureSub(m, "250", "a", val("edition"), NEW_IND["250"]);
  if (val("pages")) ensureSub(m, "300", "a", val("pages"), NEW_IND["300"]);
  if (val("illustrations"))
    ensureSub(m, "300", "b", val("illustrations"), NEW_IND["300"]);
  if (val("dimensions"))
    ensureSub(m, "300", "c", val("dimensions"), NEW_IND["300"]);
  if (val("series")) ensureSub(m, "490", "a", val("series"), NEW_IND["490"]);

  fillExisting("490", "v", val("series_number"));

  if (val("bibliography_note"))
    ensureSub(m, "504", "a", val("bibliography_note"), NEW_IND["504"]);
  if (val("summary")) ensureSub(m, "520", "a", val("summary"), NEW_IND["520"]);
  if (val("ebook_url"))
    ensureSub(m, "856", "u", val("ebook_url"), [
      String(getUrlInd1(val("ebook_url"))),
      "0",
    ]);

  addRepeated(m, "500", "a", rec.notes || [], () => [" ", " "]);
  addRepeated(
    m,
    "650",
    "a",
    rec.keywords || [],
    (t) => ["0", String(getSubjectInd2(t))],
    true,
  );
  addRepeated(
    m,
    "700",
    "a",
    rec.added_authors || [],
    (n) => [String(getAuthorInd1(n)), " "],
    true,
  );

  return m;
}

const changedTags = (before, after) =>
  Object.keys(after).filter(
    (t) => JSON.stringify(after[t]) !== JSON.stringify(before?.[t]),
  );

module.exports = {
  MAX_IMPORT_RECORDS,
  buildExportModel,
  richJsonRecord,
  marcXmlRecord,
  jsonHeader,
  jsonFooter,
  xmlHeader,
  XML_FOOTER,
  parseCatalogJson,
  parseCatalogXml,
  normalizeRecord,
  applyExtendedFields,
  changedTags,
  recordFromMarc,
  normalizeMarc,
  assembleMarc,
  subfieldPairs,
  indicators,
  fieldsOf,
  firstSub,
  allSubs,
};
