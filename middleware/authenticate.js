const User = require("../models/user_model");
const { verifyAccessToken } = require("../utils/token");

const unauthorized = (res, message, appCode) =>
  res.status(401).json({
    success: false,
    message,
    error: message,
    appCode,
    code: appCode,
  });

async function authenticate(req, res, next) {
  const h = req.headers.authorization;
  if (!h?.startsWith("Bearer "))
    return unauthorized(res, "Access token missing.", "TOKEN_MISSING");

  let decoded;
  try {
    decoded = verifyAccessToken(h.split(" ")[1]);
  } catch (err) {
    if (err.name === "TokenExpiredError")
      return unauthorized(res, "Access token expired.", "TOKEN_EXPIRED");
    return unauthorized(res, "Invalid access token.", "TOKEN_INVALID");
  }

  if (!decoded?.userId)
    return unauthorized(res, "Invalid access token.", "TOKEN_INVALID");

  try {
    const account = await User.findById(decoded.userId)
      .select("_id is_deleted status")
      .lean();
    if (!account)
      return unauthorized(res, "User not found.", "USER_NOT_FOUND");
    if (account.is_deleted)
      return unauthorized(res, "This account has been deleted.", "ACCOUNT_DELETED");

    // Preserve decoded JWT claims (userId, sid, role, ...) used by auth routes.
    req.user = decoded;
    next();
  } catch (err) {
    next(err);
  }
}

module.exports = { authenticate };
