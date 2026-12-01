const fsp = require("fs").promises;
const path = require("path");
const axios = require("axios");
const { UPLOAD_ROOT, safeUploadPath } = require("./safeUploadPath");

const COVER_DIR = path.join(UPLOAD_ROOT, "books");
const COVER_MAX_BYTES = 5 * 1024 * 1024;

function detectImageType(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff)
    return { mime: "image/jpeg", ext: ".jpg" };
  if (
    buf
      .subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  )
    return { mime: "image/png", ext: ".png" };
  if (
    buf.toString("ascii", 0, 4) === "RIFF" &&
    buf.toString("ascii", 8, 12) === "WEBP"
  )
    return { mime: "image/webp", ext: ".webp" };
  return null;
}

let seq = 0;
async function saveCoverBuffer(buf, tag = "import") {
  const type = detectImageType(buf);
  if (!type) throw new Error("not a JPEG, PNG or WEBP image");
  if (buf.length > COVER_MAX_BYTES)
    throw new Error("image is larger than 1 MB");
  await fsp.mkdir(COVER_DIR, { recursive: true });
  const name = `${Date.now()}-${tag}-${++seq}${type.ext}`;
  await fsp.writeFile(path.join(COVER_DIR, name), buf, { flag: "wx" });
  return `/uploads/books/${name}`;
}

// Export — { cover } သို့ { skipped: အကြောင်းရင်း }
async function readCoverForExport(url) {
  const p = safeUploadPath(url);
  if (!p) return { skipped: "unsafe path" };
  try {
    const st = await fsp.stat(p);
    if (!st.isFile() || st.size > COVER_MAX_BYTES)
      return { skipped: "too large" };
    const buf = await fsp.readFile(p);
    const type = detectImageType(buf);
    return type
      ? {
          cover: { content_type: type.mime, data: buf.toString("base64") },
          bytes: buf.length,
        }
      : { skipped: "not an image" };
  } catch {
    return { skipped: "file missing" };
  }
}

// Import — လက်မခံနိုင်ရင် အကြောင်းရင်းနဲ့ throw
function decodeEmbeddedCover(cover) {
  const buf = Buffer.from(String(cover?.data || ""), "base64");
  if (!detectImageType(buf)) throw new Error("not a JPEG, PNG or WEBP image");
  if (buf.length > COVER_MAX_BYTES)
    throw new Error("image is larger than 1 MB");
  return buf;
}

// URL ကို ဒီမှာ validate လုပ်ထားတဲ့ ISBN ကနေ ဆောက်တာ — ဖိုင်ထဲက URL ကို ဘယ်တော့မှ မသုံး
async function fetchCoverByIsbn(isbn) {
  if (!/^(\d{9}[\dX]|\d{13})$/.test(isbn)) return null;
  const res = await axios.get(
    `https://covers.openlibrary.org/b/isbn/${isbn}-L.jpg`,
    {
      params: { default: "false" },
      responseType: "arraybuffer",
      timeout: 10000,
      maxContentLength: COVER_MAX_BYTES,
      maxRedirects: 3,
      validateStatus: (s) => s === 200 || s === 404,
    },
  );
  return res.status === 404
    ? null
    : saveCoverBuffer(Buffer.from(res.data), "isbn");
}

module.exports = {
  COVER_MAX_BYTES,
  detectImageType,
  saveCoverBuffer,
  readCoverForExport,
  decodeEmbeddedCover,
  fetchCoverByIsbn,
};
