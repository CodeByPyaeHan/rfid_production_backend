const { verifyAccessToken } = require("../utils/token");
const unauthorized = (res, message, appCode) =>
  res.status(401).json({ success: false, message, error: message, appCode });

function authenticate(req, res, next) {
  const h = req.headers.authorization;
  if (!h?.startsWith("Bearer "))
    return unauthorized(res, "Access token missing.", "TOKEN_MISSING");
  try {
    req.user = verifyAccessToken(h.split(" ")[1]);
    next();
  } catch (err) {
    if (err.name === "TokenExpiredError")
      return unauthorized(res, "Access token expired.", "TOKEN_EXPIRED");
    return unauthorized(res, "Invalid access token.", "TOKEN_INVALID");
  }
}
module.exports = { authenticate };
