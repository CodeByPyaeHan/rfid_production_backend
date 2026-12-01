const guard = (s) => (/^[=+\-@\t\r]/.test(s) ? `'${s}` : s); // Excel က import လုပ်ထားတဲ့ title ကို formula အဖြစ် မ run အောင်
const esc = (v) => {
  const s = guard(String(v ?? ""));
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

function buildReportCsv(result) {
  const rows = [
    ["type", "record", "message", "old_accession", "new_accession"],
  ];
  for (const i of result.issues || [])
    rows.push([i.type, i.record, i.message, "", ""]);
  for (const r of result.renumbered || [])
    rows.push(["RENUMBERED", r.label, r.title, r.from, r.to]);
  return "\uFEFF" + rows.map((r) => r.map(esc).join(",")).join("\r\n") + "\r\n";
}

module.exports = { buildReportCsv };
