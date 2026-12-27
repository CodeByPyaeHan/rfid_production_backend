const asyncHandler = require("express-async-handler");
const { Msg } = require(`../${process.env.FACADE_PATH}`);
const userService = require("../services/user_service");
const crypto = require("crypto");
const { activeLoginSessions } = require("../sockets/activeLoginSessions");
const loginSessionTimers = new Map();
const { publishReaderMode } = require("../services/mqtt_service");
const { logAudit } = require("../utils/audit");

const mobileSvc = require("../services/mobile_auth_service");
const isMobile = (req) => req.get("X-Client") === "mobile";
const ctxOf = (req) => ({
  ip: req.ip,
  userAgent: req.get("user-agent"),
  appVersion: req.get("X-App-Version"),
});

const {
  loginService,
  refreshTokenService,
  getMeService,
  changePasswordService,
  rfidLoginService,
  setInitialPasswordService,
  unlockAccountService,
  uploadMyProfilePictureService,
  removeMyProfilePictureService,
} = require("../services/auth_service");

function httpError(msg, status) {
  const e = new Error(msg);
  e.status = status;
  return e;
}

function getRefreshCookieOptions(req) {
  const forwardedProto = String(req.headers["x-forwarded-proto"] || "")
    .split(",")[0]
    .trim()
    .toLowerCase();
  const origin = String(req.get("origin") || "").toLowerCase();

  const isHttps =
    req.secure || forwardedProto === "https" || origin.startsWith("https://");

  return {
    httpOnly: true,
    secure: isHttps,
    sameSite: "lax",
    path: "/api/auth",
    maxAge: 7 * 24 * 60 * 60 * 1000,
  };
}

const loginHandler = asyncHandler(async (req, res) => {
  if (isMobile(req))
    return Msg(
      res,
      "Login successful.",
      await mobileSvc.mobileLogin(req.body, ctxOf(req)),
    );

  const result = await loginService(req.body);
  res.cookie("refreshToken", result.refreshToken, getRefreshCookieOptions(req));

  return Msg(res, "Login successful.", {
    accessToken: result.accessToken,
    user: result.user,
  });
});

const refreshHandler = asyncHandler(async (req, res) => {
  if (isMobile(req))
    return Msg(
      res,
      "Token refreshed.",
      await mobileSvc.mobileRefresh(req.body, ctxOf(req)),
    );

  const refreshToken = req.cookies?.refreshToken;
  const result = await refreshTokenService(refreshToken);

  return Msg(res, "Token refreshed.", {
    accessToken: result.accessToken,
    user: result.user,
  });
});

const logoutHandler = asyncHandler(async (req, res) => {
  if (isMobile(req)) {
    await mobileSvc.mobileLogout(req.body?.refreshToken);
    return Msg(res, "Logged out successfully.", null);
  }

  const { maxAge, ...clearOptions } = getRefreshCookieOptions(req);
  res.clearCookie("refreshToken", clearOptions);
  return Msg(res, "Logged out successfully.", null);
});

const meHandler = asyncHandler(async (req, res) => {
  const user = await getMeService(req.user.userId);
  return Msg(res, "Current user fetched.", { user });
});

const changePasswordHandler = asyncHandler(async (req, res) => {
  const result = await changePasswordService(req.user.userId, req.body || {});

  if (req.user.sid) {
    await mobileSvc.revokeOtherSessions(req.user.userId, req.user.sid);
  }

  return Msg(res, "Password changed successfully.", result);
});

const rfidLoginHandler = asyncHandler(async (req, res) => {
  const result = await rfidLoginService(req.body.identifier);

  if (!result.requiresPassword) {
    res.cookie(
      "refreshToken",
      result.refreshToken,
      getRefreshCookieOptions(req),
    );
    return Msg(res, "Login successful.", {
      accessToken: result.accessToken,
      user: result.user,
    });
  }
  return Msg(res, "Password required.", {
    requiresPassword: true,
    username: result.username,
  });
});

const setInitialPasswordHandler = asyncHandler(async (req, res) => {
  const result = await setInitialPasswordService(
    req.user.userId,
    req.body.newPassword,
  );
  return Msg(res, "Password set successfully.", result);
});

const updateMeHandler = asyncHandler(async (req, res) => {
  const allowed = {};
  if (req.body.email !== undefined) allowed.email = req.body.email;
  if (req.body.phone !== undefined) allowed.phone = req.body.phone;
  if (Object.keys(allowed).length === 0)
    throw httpError("No valid fields to update.", 400);

  const updated = await userService.update(req.user.userId, allowed);
  const result = updated.toObject();
  delete result.password;
  Msg(res, "Profile updated.", result);
});

const uploadMyProfilePictureHandler = asyncHandler(async (req, res) => {
  if (!req.file) throw httpError("Profile photo file is required.", 400);

  const userData = {
    user: await uploadMyProfilePictureService(req.user.userId, req.file),
  };

  return Msg(res, "Profile picture uploaded.", userData);
});

const removeMyProfilePictureHandler = asyncHandler(async (req, res) => {
  const userData = {
    user: await removeMyProfilePictureService(req.user.userId),
  };

  return Msg(res, "Profile picture removed.", userData);
});

const generateRfidLoginSession = (req, res) => {
  try {
    const { device_id } = req.query;
    if (!device_id) {
      return res
        .status(400)
        .json({ success: false, message: "Device ID is required" });
    }

    // Clear previous timer for this device
    if (loginSessionTimers.has(device_id)) {
      clearTimeout(loginSessionTimers.get(device_id));
      loginSessionTimers.delete(device_id);
    }

    const token = crypto.randomUUID();
    activeLoginSessions.set(device_id, token);

    const timer = setTimeout(
      () => {
        activeLoginSessions.delete(device_id);
        loginSessionTimers.delete(device_id);

        if (activeLoginSessions.size === 0) {
          publishReaderMode("close");
        }
      },
      5 * 60 * 1000,
    );

    loginSessionTimers.set(device_id, timer);
    publishReaderMode("start");
    return Msg(res, "RFID login session generated.", {
      session_token: token,
      device_id,
    });
  } catch (err) {
    return res
      .status(500)
      .json({ success: false, message: "Error generating session token" });
  }
};

const closeRfidLoginSession = (req, res) => {
  try {
    const { device_id } = req.query;
    if (!device_id) {
      return res
        .status(400)
        .json({ success: false, message: "Device ID is required" });
    }

    if (loginSessionTimers.has(device_id)) {
      clearTimeout(loginSessionTimers.get(device_id));
      loginSessionTimers.delete(device_id);
    }
    activeLoginSessions.delete(device_id);

    if (activeLoginSessions.size === 0) {
      publishReaderMode("close");
    }

    return Msg(res, "RFID login session closed.", { device_id });
  } catch (err) {
    return res
      .status(500)
      .json({ success: false, message: "Error closing session" });
  }
};

const unlockAccount = asyncHandler(async (req, res) => {
  const user = await unlockAccountService(req.params.userId);
  await logAudit(req, {
    action: "ACCOUNT_UNLOCKED",
    resource: `user:${user._id}`,
    severity: "INFO",
  });
  Msg(res, "Account unlocked successfully.", user);
});

module.exports = {
  loginHandler,
  refreshHandler,
  logoutHandler,
  meHandler,
  changePasswordHandler,
  rfidLoginHandler,
  setInitialPasswordHandler,
  updateMeHandler,
  uploadMyProfilePictureHandler,
  removeMyProfilePictureHandler,
  generateRfidLoginSession,
  activeLoginSessions,
  closeRfidLoginSession,
  unlockAccount,
};
