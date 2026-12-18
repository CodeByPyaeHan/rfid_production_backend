const DEFAULT_STORE_URL =
  "https://play.google.com/store/apps/details?id=com.ucsmgy.integrated_lib_portal";

const warned = new Set();
const warnOnce = (key, msg) => {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(`[app-version] ${msg}`);
};

/** "1.2.3" / "v1.2" / "1.2.3+4" / "1.2.3-beta" → [1,2,3]၊ မမှန်ရင် null */
const parseVersion = (raw) => {
  const m = /^\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(String(raw ?? ""));
  if (!m) return null;
  return [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)];
};

/** a < b ? (ဂဏန်းချင်းနှိုင်းယှဉ်၊ string မဟုတ်)။ ပုံစံမမှန်ရင် false (မသေချာရင် ပိတ်မထား) */
const isLower = (a, b) => {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return false;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] < pb[i];
  }
  return false;
};

const getVersionConfig = () => {
  let min = String(process.env.MOBILE_MIN_VERSION || "1.0.0").trim();
  let latest = String(process.env.MOBILE_LATEST_VERSION || "1.0.0").trim();

  if (!parseVersion(min)) {
    warnOnce(
      "min",
      `MOBILE_MIN_VERSION "${min}" is invalid — force update disabled.`,
    );
    min = "0.0.0";
  }
  if (!parseVersion(latest)) {
    warnOnce(
      "latest",
      `MOBILE_LATEST_VERSION "${latest}" is invalid — using min version.`,
    );
    latest = min;
  }
  if (isLower(latest, min)) {
    warnOnce(
      "order",
      "MOBILE_LATEST_VERSION is lower than MOBILE_MIN_VERSION — using min.",
    );
    latest = min;
  }

  return {
    minVersion: min,
    latestVersion: latest,
    storeUrl: String(process.env.MOBILE_STORE_URL || DEFAULT_STORE_URL).trim(),
    releaseNotes: String(process.env.MOBILE_RELEASE_NOTES || "")
      .replace(/\\n/g, "\n")
      .trim(),
  };
};

module.exports = { parseVersion, isLower, getVersionConfig };
