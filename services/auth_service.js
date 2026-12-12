const User = require("../models/user_model");
const {
  generateAccessToken,
  generateRefreshToken,
  verifyRefreshToken,
} = require("../utils/token");
const { ENCODER } = require(`../${process.env.FACADE_PATH}`);
const { parseUserCardPayload } = require("../utils/rfidPayload");
const MAX_LOGIN_ATTEMPTS = Number(process.env.MAX_LOGIN_ATTEMPTS) || 5;
const LOCK_TIME_MS =
  (Number(process.env.LOGIN_LOCK_HOURS) || 24) * 60 * 60 * 1000;
const toSessionUser = (u) => ({
  _id: u._id,
  username: u.username,
  name: u.name,
  email: u.email,
  role: u.role,
  status: u.status,
  profile_picture: u.profile_picture,
});

const verifyCredentials = async ({ username, password }) => {
  if (!username?.trim() || !password) {
    const err = new Error("Username and password are required.");
    err.status = 400;
    throw err;
  }

  const user = await User.findOne({
    username: username.trim().toLowerCase(),
    is_deleted: false,
  }).select("+password");

  if (!user) {
    const err = new Error("Invalid username or password.");
    err.status = 401;
    err.appCode = "INVALID_CREDENTIALS";
    throw err;
  }

  if (user.status === "SUSPENDED") {
    const err = new Error("Your account has been suspended. Contact admin.");
    err.status = 403;
    throw err;
  }

  if (user.status === "INACTIVE") {
    const err = new Error(
      "Your account is inactive. Contact admin to activate.",
    );
    err.status = 403;
    throw err;
  }

  if (user.status === "GRADUATED") {
    const err = new Error("This account is no longer active (graduated).");
    err.status = 403;
    throw err;
  }

  if (user.lock_until && user.lock_until > new Date()) {
    const remainingMs = user.lock_until.getTime() - Date.now();
    const remainingHours = Math.ceil(remainingMs / (1000 * 60 * 60));
    const err = new Error(
      `Account locked due to too many failed attempts. Try again in ${remainingHours} hour(s) or contact a librarian.`,
    );
    err.status = 423;
    err.appCode = "ACCOUNT_LOCKED";
    throw err;
  }

  if (!user.password) {
    const err = new Error(
      "No password is set for this account. Set one at the library kiosk first.",
    );
    err.status = 403;
    err.appCode = "PASSWORD_NOT_SET";
    throw err;
  }

  const isMatch = await ENCODER.compare(password, user.password);

  if (!isMatch) {
    const isExpiredLock = user.lock_until && user.lock_until <= new Date();
    const attempts = isExpiredLock ? 1 : (user.failed_login_attempts || 0) + 1;

    const update = { failed_login_attempts: attempts };
    if (attempts >= MAX_LOGIN_ATTEMPTS) {
      update.lock_until = new Date(Date.now() + LOCK_TIME_MS);
    } else if (isExpiredLock) {
      update.lock_until = null;
    }

    await User.updateOne({ _id: user._id }, { $set: update });

    if (attempts >= MAX_LOGIN_ATTEMPTS) {
      const err = new Error(
        "Too many failed login attempts. Account locked for 24 hours.",
      );
      err.status = 423;
      err.appCode = "ACCOUNT_LOCKED";
      throw err;
    }

    const left = MAX_LOGIN_ATTEMPTS - attempts;
    const err = new Error(
      `Invalid username or password. ${left} attempt(s) remaining.`,
    );
    err.status = 401;
    err.appCode = "INVALID_CREDENTIALS";
    throw err;
  }

  if (user.failed_login_attempts > 0 || user.lock_until) {
    await User.updateOne(
      { _id: user._id },
      { $set: { failed_login_attempts: 0, lock_until: null } },
    );
  }

  return user;
};

const loginService = async (body) => {
  const user = await verifyCredentials(body);

  return {
    accessToken: generateAccessToken(user),
    refreshToken: generateRefreshToken(user),
    user: toSessionUser(user),
  };
};

const refreshTokenService = async (refreshToken) => {
  if (!refreshToken) {
    const err = new Error("Refresh token missing.");
    err.status = 401;
    throw err;
  }

  let payload;
  try {
    payload = verifyRefreshToken(refreshToken);
  } catch {
    const err = new Error("Invalid or expired refresh token.");
    err.status = 401;
    throw err;
  }

  const user = await User.findOne({
    _id: payload.userId,
    is_deleted: false,
  });

  if (!user || user.status !== "ACTIVE") {
    const err = new Error("User not found or inactive.");
    err.status = 401;
    throw err;
  }

  const accessToken = generateAccessToken(user);

  return {
    accessToken,
    user: {
      _id: user._id,
      username: user.username,
      name: user.name,
      email: user.email,
      role: user.role,
      status: user.status,
      profile_picture: user.profile_picture,
    },
  };
};

const changePasswordService = async (
  userId,
  { currentPassword, newPassword },
) => {
  if (!newPassword || newPassword.length < 6) {
    const err = new Error("New password must be at least 6 characters.");
    err.status = 400;
    throw err;
  }

  const user = await User.findById(userId).select("+password");

  if (!user) {
    const err = new Error("User not found.");
    err.status = 404;
    throw err;
  }

  if (!user.password) {
    const err = new Error("No password is currently set.");
    err.status = 400;
    throw err;
  }

  const isMatch = await ENCODER.compare(currentPassword, user.password);

  if (!isMatch) {
    const err = new Error("Current password is incorrect.");
    err.status = 400;
    throw err;
  }

  // Use ENCODER instead of bcrypt
  user.password = ENCODER.encode(newPassword);

  await user.save();

  return { success: true };
};

const rfidLoginService = async (rawCardIdentifier) => {
  if (!rawCardIdentifier?.trim()) {
    const err = new Error("RFID identifier is required.");
    err.status = 400;
    throw err;
  }

  const { institutionCode, username } = parseUserCardPayload(
    rawCardIdentifier.trim(),
  );

  if (institutionCode && institutionCode !== process.env.INSTITUTION_CODE) {
    const err = new Error(
      "This card belongs to another institution and cannot be used to log in here.",
    );
    err.status = 403;
    throw err;
  }

  const user = await User.findOne({
    username: username.toLowerCase(),
    is_deleted: false,
  }).select("+password");

  if (!user) {
    const err = new Error("No account associated with this card.");
    err.status = 404;
    throw err;
  }

  if (user.status === "SUSPENDED") {
    const err = new Error("Account suspended.");
    err.status = 403;
    throw err;
  }
  if (user.status === "INACTIVE") {
    const err = new Error("Account inactive.");
    err.status = 403;
    throw err;
  }
  if (user.status === "GRADUATED") {
    const err = new Error("Account graduated.");
    err.status = 403;
    throw err;
  }

  if (["ADMIN", "LIBRARIAN"].includes(user.role)) {
    return { requiresPassword: true, username: user.username };
  }

  if (!user.password) {
    const accessToken = generateAccessToken(user);
    const refreshToken = generateRefreshToken(user);
    return {
      requiresPassword: false,
      accessToken,
      refreshToken,
      user: {
        _id: user._id,
        username: user.username,
        name: user.name,
        email: user.email,
        role: user.role,
        status: user.status,
      },
    };
  }

  return { requiresPassword: true, username: user.username };
};

const setInitialPasswordService = async (userId, newPassword) => {
  if (!newPassword || newPassword.length < 6) {
    const err = new Error("Password must be at least 6 characters.");
    err.status = 400;
    throw err;
  }
  const user = await User.findById(userId).select("+password");
  if (!user) {
    const err = new Error("User not found.");
    err.status = 404;
    throw err;
  }
  if (user.password) {
    const err = new Error("Password already set. Use change password instead.");
    err.status = 400;
    throw err;
  }
  user.password = ENCODER.encode(newPassword);
  await user.save();
  return { success: true };
};

const getMeService = async (userId) => {
  const user = await User.findOne({ _id: userId, is_deleted: false })
    .select("+password")
    .populate({
      path: "student",
      populate: [
        {
          path: "semester",
          select: "name",
        },
        {
          path: "major",
          select: "name short_name",
        },
      ],
    })
    .populate({
      path: "staff",
      populate: {
        path: "department",
        select: "name short_name",
      },
    });
  if (!user) {
    const err = new Error("User not found.");
    err.status = 404;
    throw err;
  }

  const result = user.toObject();
  result.has_password = !!result.password;
  delete result.password;
  return result;
};

const unlockAccountService = async (userId) => {
  const user = await User.findOneAndUpdate(
    { _id: userId, is_deleted: false },
    { $set: { failed_login_attempts: 0, lock_until: null } },
    { new: true },
  );

  if (!user) {
    const err = new Error("User not found.");
    err.status = 404;
    throw err;
  }

  return toSessionUser(user);
};

module.exports = {
  loginService,
  refreshTokenService,
  getMeService,
  changePasswordService,
  rfidLoginService,
  setInitialPasswordService,
  verifyCredentials,
  toSessionUser,
  unlockAccountService,
};
