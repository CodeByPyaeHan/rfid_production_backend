const { Marc, Record } = require("marcjs");
const serializer = require("./catalogSerializer");

const MAX_RECORD_BYTES = 99999; // ISO 2709 ရဲ့ record အရှည်က ဂဏန်း ၅ လုံးပဲ

// MARCXML နဲ့ field အတူတူ (leader, 001/003/005/008, 949/952/942/948 …)
function modelToRecord(model) {
  const { leader, controls, fields } = serializer.assembleMarc(model);
  const rec = new Record();
  rec.leader = leader;
  for (const [tag, value] of controls) rec.append([tag, value]);
  for (const tag of Object.keys(fields).sort()) {
    for (const f of fields[tag]) {
      const subs = serializer.subfieldPairs(f);

      if (!subs.length) continue;

      const indicator = serializer.indicators(f).join("");

      rec.append([tag, indicator, ...subs.flat()]);
    }
  }
  return rec;
}

function modelToIsoBuffer(model) {
  const out = Marc.format(modelToRecord(model), "iso2709");
  const buf = Buffer.isBuffer(out) ? out : Buffer.from(out, "utf-8");
  if (buf.length > MAX_RECORD_BYTES)
    throw new Error(
      `record is ${buf.length} bytes — over the ISO 2709 limit (use the JSON or MARCXML export for books with very many copies)`,
    );
  return buf;
}

module.exports = { modelToRecord, modelToIsoBuffer };
