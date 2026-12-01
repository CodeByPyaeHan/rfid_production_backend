const path = require("path");
const fs = require("fs");

const UPLOAD_ROOT = path.resolve(__dirname, "..", "uploads");

function safeUploadPath(url) {
  const p = path.resolve(
    __dirname,
    "..",
    String(url || "").replace(/^\/+/, ""),
  );
  return p.startsWith(UPLOAD_ROOT + path.sep) ? p : null;
}
function removeUploadedFile(url) {
  const p = safeUploadPath(url);
  if (p && fs.existsSync(p)) fs.unlinkSync(p);
}

module.exports = { UPLOAD_ROOT, safeUploadPath, removeUploadedFile };
