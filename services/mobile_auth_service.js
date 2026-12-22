const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const RefreshSession = require("../models/refresh_session_model");
const PushDevice = require("../models/push_device_model");
const User = require("../models/user_model");
const { generateAccessToken } = require("../utils/token");
const { verifyCredentials, toSessionUser } = require("./auth_service");

const PORTAL_ROLES = ["STUDENT", "STAFF"];
const DAY = 864e5;
const REFRESH_TTL = 60 * DAY,
  FAMILY_TTL = 120 * DAY,
  GRACE_MS = 30_000;

const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");

const fail = (message, status, appCode) =>
  Object.assign(new Error(message), { status, appCode });

function assertPortalUser(u) {
  if (!u || u.is_deleted || !["ACTIVE", "INACTIVE"].includes(u.status))
    throw fail("Account is not active.", 403, "ACCOUNT_DISABLED");
  if (!PORTAL_ROLES.includes(u.role))
    throw fail(
      "This account must use the web portal.",
      403,
      "ROLE_NOT_ALLOWED",
    );
}

async function createSession(user, dev, ctx, fam = {}) {
  const raw = crypto.randomBytes(48).toString("base64url");
  const now = Date.now();
  const familyExpiresAt = fam.familyExpiresAt ?? new Date(now + FAMILY_TTL);
  const doc = await RefreshSession.create({
    user_id: user._id,
    family_id: fam.familyId ?? crypto.randomUUID(),
    token_hash: sha256(raw),
    device_id: dev.deviceId,
    device_name: dev.deviceName,
    platform: dev.platform,
    app_version: ctx.appVersion ?? dev.appVersion,
    ip: ctx.ip,
    user_agent: ctx.userAgent,
    last_used_at: new Date(now),
    expires_at: new Date(
      Math.min(now + REFRESH_TTL, familyExpiresAt.getTime()),
    ),
    family_expires_at: familyExpiresAt,
  });

  const accessToken = generateAccessToken(user, { sid: String(doc._id) });

  return {
    user: toSessionUser(user),
    accessToken,
    accessTokenExpiresAt: new Date(jwt.decode(accessToken).exp * 1000),
    refreshToken: raw,
    refreshTokenExpiresAt: doc.expires_at,
  };
}

const revokeFamily = (familyId, reason) =>
  RefreshSession.updateMany(
    { family_id: familyId, revoked_at: null },
    { $set: { revoked_at: new Date(), revoke_reason: reason } },
  );

async function mobileLogin(body, ctx) {
  if (!body.deviceId)
    throw fail("deviceId is required.", 400, "VALIDATION_ERROR");
  const user = await verifyCredentials(body);
  assertPortalUser(user);
  return createSession(user, body, ctx);
}

async function mobileRefresh({ refreshToken, deviceId }, ctx) {
  if (!refreshToken || !deviceId)
    throw fail("Refresh token missing.", 401, "REFRESH_INVALID");
  const now = new Date();
  const hash = sha256(refreshToken);

  let old = await RefreshSession.findOneAndUpdate(
    { token_hash: hash, revoked_at: null, expires_at: { $gt: now } },
    { $set: { revoked_at: now, revoke_reason: "rotated", last_used_at: now } },
  );

  if (!old) {
    const seen = await RefreshSession.findOne({ token_hash: hash });
    const rotated = seen?.revoke_reason === "rotated";
    if (
      rotated &&
      seen.device_id === deviceId &&
      now - seen.revoked_at <= GRACE_MS
    ) {
      old = seen;
    } else {
      if (rotated) await revokeFamily(seen.family_id, "reuse-detected");
      throw fail(
        "Invalid or expired refresh token.",
        401,
        rotated ? "REFRESH_REUSED" : "REFRESH_INVALID",
      );
    }
  }
  if (old.device_id !== deviceId || old.family_expires_at <= now) {
    await revokeFamily(old.family_id, "invalid");
    throw fail("Invalid or expired refresh token.", 401, "REFRESH_INVALID");
  }

  const user = await User.findOne({ _id: old.user_id, is_deleted: false });
  assertPortalUser(user);

  return createSession(
    user,
    {
      deviceId,
      deviceName: old.device_name,
      platform: old.platform,
      appVersion: ctx.appVersion ?? old.app_version,
    },
    ctx,
    { familyId: old.family_id, familyExpiresAt: old.family_expires_at },
  );
}

async function mobileLogout(refreshToken) {
  if (!refreshToken) return;
  const s = await RefreshSession.findOneAndUpdate(
    { token_hash: sha256(refreshToken), revoked_at: null },
    { $set: { revoked_at: new Date(), revoke_reason: "logout" } },
  );
  if (s)
    await PushDevice.deleteMany({ user_id: s.user_id, device_id: s.device_id });
}

const revokeOtherSessions = (userId, keepSid) =>
  RefreshSession.updateMany(
    {
      user_id: userId,
      revoked_at: null,
      ...(keepSid && { _id: { $ne: keepSid } }),
    },
    { $set: { revoked_at: new Date(), revoke_reason: "password-changed" } },
  );

module.exports = {
  PORTAL_ROLES,
  assertPortalUser,
  mobileLogin,
  mobileRefresh,
  mobileLogout,
  revokeOtherSessions,
};
