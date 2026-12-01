const { Marc } = require("marcjs");
const { normalizeMarc, recordFromMarc } = require("./catalogSerializer");

const SKIP_LEADING = new Set([0x00, 0x0a, 0x0d, 0x20]); // record ကြားက CRLF / padding

function splitRecords(buf) {
  const out = [];
  let start = 0;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] !== 0x1d) continue;
    let s = start;
    while (s < i && SKIP_LEADING.has(buf[s])) s++;
    if (i - s >= 25) out.push(buf.subarray(s, i + 1));
    start = i + 1;
  }
  return out;
}

function parseIso2709(buffer) {
  return splitRecords(buffer).map((raw, i) => {
    try {
      const rec = Marc.parse(raw, "iso2709");
      const marc = {},
        controls = {};
      for (const f of rec.fields) {
        const tag = f[0];
        if (!/^\d{3}$/.test(tag)) continue;
        if (tag < "010") {
          controls[tag] = String(f[1] ?? "");
          continue;
        }
        const ind = String(f[1] ?? "");
        const field = { ind1: ind[0] ?? " ", ind2: ind[1] ?? " " };
        for (let j = 2; j + 1 < f.length; j += 2)
          if (f[j] && !(f[j] in field) && f[j + 1] != null)
            field[f[j]] = f[j + 1];
        (marc[tag] = marc[tag] || []).push(field);
      }
      if (JSON.stringify([marc, controls]).includes("\uFFFD")) {
        return {
          __error: `Record ${i + 1}: not valid UTF-8 (MARC-8 files are not supported — re-export as UTF-8).`,
        };
      }
      return recordFromMarc(normalizeMarc(marc), controls, rec.leader);
    } catch (e) {
      return { __error: `Record ${i + 1}: unreadable (${e.message}).` };
    }
  });
}

module.exports = { parseIso2709 };
