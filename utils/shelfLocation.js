// utils/shelfLocation.js
const MM_DIGITS = /[၀-၉]/g;
const MM_CONSONANTS = "ကခဂဃငစဆဇဈညဋဌဍဎဏတထဒဓနပဖဗဘမယရလဝသဟဠအ";
const MAX_LEVELS = 12;

const norm = (s) =>
  String(s ?? "")
    .normalize("NFC")
    .replace(MM_DIGITS, (d) => String(d.charCodeAt(0) - 0x1040))
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim();

const key = (s) => norm(s).toLowerCase();
const isMm = (t) =>
  t.length > 0 && [...t].every((c) => MM_CONSONANTS.includes(c));
const script = (t) =>
  /^\d+$/.test(t)
    ? "num"
    : /^[A-Za-z]+$/.test(t)
      ? "latin"
      : isMm(t)
        ? "mm"
        : "other";
const isLevelToken = (t) =>
  /^[A-Za-z]$/.test(t) || (t.length === 1 && MM_CONSONANTS.includes(t));

function aliasIndex(token) {
  if (/^[A-Za-z]$/.test(token)) return token.toLowerCase().charCodeAt(0) - 96;
  if (token.length === 1 && MM_CONSONANTS.includes(token))
    return MM_CONSONANTS.indexOf(token) + 1;
  if (/^\d{1,2}$/.test(token)) return parseInt(token, 10);
  return null;
}

function resolveLevelLabel(levels, rawToken) {
  const token = norm(rawToken);
  if (!token) return { label: null };

  const found = levels.find((l) => key(l) === key(token));
  if (found) return { label: found };

  const idx = aliasIndex(token);
  if (idx && levels[idx - 1]) return { label: levels[idx - 1] };

  if (!isLevelToken(token) && !/^\d{1,2}$/.test(token)) {
    return { label: null, reason: `"${token}" is not a tier label` };
  }
  if (levels.length >= MAX_LEVELS) {
    return {
      label: null,
      reason: `a shelf can have at most ${MAX_LEVELS} tiers`,
    };
  }
  if (levels.length === 0 || levels.every((l) => script(l) === script(token))) {
    return { label: token, added: true };
  }
  return {
    label: null,
    reason: `"${token}" does not fit this shelf's tiers (${levels.join(", ")})`,
  };
}

function parseShelfLocation(rawLoc, rawLevel, shelves) {
  const loc = norm(rawLoc),
    lvl = norm(rawLevel);
  if (!loc) return { code: null, token: null };
  if (lvl) return { code: loc, token: lvl };
  if (shelves?.has(key(loc))) return { code: loc, token: null };

  const m = /^(.+)[-/_:.\s]([^-/_:.\s]+)$/.exec(loc);
  if (!m) return { code: loc, token: null };

  const head = m[1].replace(/[-/_:.\s]+$/, ""),
    tail = m[2];
  const known = shelves?.get(key(head));
  if (known) {
    return resolveLevelLabel(known.levels || [], tail).label
      ? { code: head, token: tail }
      : { code: loc, token: null };
  }
  if (isLevelToken(tail)) return { code: head, token: tail };
  return { code: loc, token: null };
}

const RANK = { num: 0, latin: 1, mm: 2, other: 3 };
const sortLevelLabels = (labels) =>
  [...labels].sort((a, b) => {
    const sa = script(a),
      sb = script(b);
    if (sa !== sb) return RANK[sa] - RANK[sb];
    if (sa === "num") return Number(a) - Number(b);
    if (sa === "mm")
      return MM_CONSONANTS.indexOf(a[0]) - MM_CONSONANTS.indexOf(b[0]);
    return a.toLowerCase() < b.toLowerCase()
      ? -1
      : a.toLowerCase() > b.toLowerCase()
        ? 1
        : 0;
  });

const formatShelfLocation = (code, level) =>
  code ? (level ? `${code}-${level}` : String(code)) : "";

module.exports = {
  MAX_LEVELS,
  key,
  parseShelfLocation,
  resolveLevelLabel,
  sortLevelLabels,
  formatShelfLocation,
};
