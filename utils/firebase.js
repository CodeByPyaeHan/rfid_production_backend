const {
  initializeApp,
  cert,
  applicationDefault,
} = require("firebase-admin/app");
const {
  getMessaging: getFirebaseMessaging,
} = require("firebase-admin/messaging");
const fs = require("fs");

let app = null;
let tried = false;

function getMessaging() {
  if (app) return getFirebaseMessaging(app);
  if (tried) return null;
  tried = true;
  try {
    const p = process.env.FIREBASE_SERVICE_ACCOUNT_PATH;
    if (!p && !process.env.GOOGLE_APPLICATION_CREDENTIALS) {
      console.warn("[push] Firebase credentials not set — push disabled.");
      return null;
    }
    const credential = p
      ? cert(JSON.parse(fs.readFileSync(p, "utf8")))
      : applicationDefault();
    app = initializeApp({ credential });
    return getFirebaseMessaging(app);
  } catch (err) {
    console.error("[push] Firebase init failed:", err.message);
    return null;
  }
}

module.exports = { getMessaging };
