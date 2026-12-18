const { isLower, getVersionConfig } = require("../utils/appVersion");

// login မလိုတဲ့၊ version မစစ်ရတဲ့ path များ
const EXEMPT = new Set(["/api/app/version", "/api/health"]);

function mobileVersionGuard(req, res, next) {
  if (req.get("X-Client") !== "mobile") return next(); // web / kiosk မထိ

  const path = req.originalUrl.split("?")[0].replace(/\/+$/, "") || "/";
  if (EXEMPT.has(path)) return next();

  const appVersion = req.get("X-App-Version");
  if (!appVersion) return next(); // header မပါရင် မဖြတ်

  const { minVersion, storeUrl } = getVersionConfig();
  if (isLower(appVersion, minVersion)) {
    return res.status(426).json({
      success: false,
      message:
        "This app version is no longer supported. Please update to continue.",
      code: "APP_UPDATE_REQUIRED",
      minVersion,
      storeUrl,
    });
  }
  return next();
}

module.exports = { mobileVersionGuard };
