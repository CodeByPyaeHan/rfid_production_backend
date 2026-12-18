const jwt = require("jsonwebtoken");

const signBridgeToken = (payload, expiresIn = "2m") => {
  const secret = process.env.WELCOME_BRIDGE_SECRET;
  if (!secret) {
    throw new Error("WELCOME_BRIDGE_SECRET is missing in environment");
  }
  return jwt.sign(payload, secret, { expiresIn });
};

const normalizeMyanmarPhone = (raw) => {
  const cleaned = String(raw || "").replace(/[\s-]/g, "");
  if (!cleaned) return null;

  let local = cleaned;
  if (cleaned.startsWith("+959")) local = `0${cleaned.slice(3)}`;
  else if (cleaned.startsWith("959")) local = `0${cleaned.slice(2)}`;

  return /^09\d{7,9}$/.test(local) ? local : null;
};

const YEAR_LABELS = [
  "First-Year",
  "Second-Year",
  "Third-Year",
  "Fourth-Year",
  "Fifth-Year",
];

const mapAcademicLevel = (user) => {
  const role = String(user?.role || "").toUpperCase();
  if (["STAFF", "LIBRARIAN", "ADMIN"].includes(role)) return "Staff";

  const student =
    user?.student && typeof user.student === "object" ? user.student : null;
  const semester =
    student?.semester && typeof student.semester === "object"
      ? student.semester
      : null;

  const degree = String(
    semester?.degree_level || student?.degree_level || "",
  ).toUpperCase();

  if (degree === "PHD") return "PhD";
  if (degree === "MASTER") return "Master";

  if (degree === "BACHELOR") {
    const order = Number(semester?.order);
    if (Number.isInteger(order) && order > 0) {
      const yearIdx = Math.ceil(order / 2) - 1;
      const yearLabel = YEAR_LABELS[yearIdx] || `Year-${yearIdx + 1}`;
      const suffix = order % 2 === 1 ? "(Jr)" : "(Sr)";
      return `${yearLabel}${suffix}`;
    }
  }

  const semesterName = String(semester?.name || "").trim();
  if (semesterName) return semesterName.slice(0, 50);

  return "Student";
};

module.exports = {
  signBridgeToken,
  normalizeMyanmarPhone,
  mapAcademicLevel,
};
