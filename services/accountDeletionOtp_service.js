/**
 * OTP service for public account deletion requests.
 *
 * - 6-digit numeric OTP, stored hashed with bcrypt.
 * - 10 minute expiry, max 5 verification attempts.
 * - 60 second resend cooldown per target.
 * - Max 5 sends per 15 minutes per email; max 3 sends per 15 minutes per
 *   Myanmar phone number to protect SMSPoh credits.
 * - Supports both normalized email ("email:<email>") and normalized Myanmar
 *   phone ("phone:<09xxxxxxxxx>") targets.
 * - Uses Redis when reachable (REDIS_URL or localhost), otherwise falls back
 *   transparently to the MongoDB TTL collection AccountDeletionOtp.
 */

const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const AccountDeletionOtp = require("../models/accountDeletionOtp_model");

const OTP_TTL_SECONDS = 10 * 60;
const OTP_TTL_MS = OTP_TTL_SECONDS * 1000;
const RESEND_COOLDOWN_SECONDS = 60;
const MAX_SENDS_PER_WINDOW = 5;
const MAX_PHONE_SENDS_PER_WINDOW = 3;
const SEND_WINDOW_SECONDS = 15 * 60;
const SEND_WINDOW_MS = SEND_WINDOW_SECONDS * 1000;
const MAX_VERIFY_ATTEMPTS = 5;
const REDIS_PREFIX = "ucsmgy:acctdel:";

function httpError(message, status, appCode, extra = {}) {
  const err = new Error(message);
  err.status = status;
  if (appCode) err.appCode = appCode;
  Object.assign(err, extra);
  return err;
}

function normalizeContactType(contactType) {
  return String(contactType || "EMAIL").trim().toUpperCase() === "PHONE"
    ? "PHONE"
    : "EMAIL";
}

function maxSendsFor(contactType) {
  return normalizeContactType(contactType) === "PHONE"
    ? MAX_PHONE_SENDS_PER_WINDOW
    : MAX_SENDS_PER_WINDOW;
}

function targetKeyFor({ contactType, contactEmail, contactPhone }) {
  const type = normalizeContactType(contactType);
  if (type === "PHONE") {
    return `phone:${String(contactPhone || "").trim()}`;
  }
  return `email:${String(contactEmail || "").trim().toLowerCase()}`;
}

function buildKey(identifierNorm, targetKey) {
  return crypto
    .createHash("sha256")
    .update(`${identifierNorm}|${targetKey}`)
    .digest("hex");
}

// Legacy email records created before target prefixes were introduced used
// sha256(identifierNorm + "|" + email). Keep accepting them until they expire.
function legacyEmailKey(identifierNorm, contactEmail) {
  return crypto
    .createHash("sha256")
    .update(`${identifierNorm}|${String(contactEmail || "").trim().toLowerCase()}`)
    .digest("hex");
}

function cooldownError(retryAfter) {
  const seconds = Math.max(1, Math.ceil(retryAfter));
  return httpError(
    `Please wait ${seconds} second${seconds === 1 ? "" : "s"} before requesting another verification code.`,
    429,
    "OTP_COOLDOWN",
    { isOtpRateError: true, retry_after: seconds },
  );
}

function rateLimitError(contactType, retryAfter) {
  const seconds = Math.max(1, Math.ceil(retryAfter || SEND_WINDOW_SECONDS));
  const channel =
    normalizeContactType(contactType) === "PHONE" ? "phone number" : "email address";
  return httpError(
    `Too many verification codes requested for this ${channel}. Please try again later.`,
    429,
    "RATE_LIMITED",
    { isOtpRateError: true, retry_after: seconds },
  );
}

function invalidOtpError() {
  return httpError(
    "Invalid or expired verification code. Please check the code or request a new one.",
    400,
    "OTP_INVALID",
  );
}

function attemptsExceededError() {
  return httpError(
    "Too many incorrect verification attempts. Please request a new verification code.",
    429,
    "OTP_ATTEMPTS_EXCEEDED",
  );
}

// ---------------------------------------------------------------------------
// Optional Redis client (fail-open to MongoDB when unavailable)
// ---------------------------------------------------------------------------

let redisClient = null;
let redisDisabledUntil = 0;
let redisWarned = false;
const redisListened = new WeakSet();

function redisAllowed() {
  if (String(process.env.OTP_REDIS_DISABLED || "").toLowerCase() === "true") {
    return false;
  }
  return Date.now() >= redisDisabledUntil;
}

function markRedisUnavailable(err) {
  redisDisabledUntil = Date.now() + 60_000;
  if (!redisWarned) {
    redisWarned = true;
    console.warn(
      "OTP Redis unavailable, falling back to MongoDB:",
      err?.message || err,
    );
  }
}

function getRedisClient() {
  if (!redisAllowed()) return null;
  if (redisClient) return redisClient;
  try {
    // async-redis is already a project dependency.
    const AsyncRedis = require("async-redis");
    const url = process.env.REDIS_URL || "redis://127.0.0.1:6379";
    redisClient = AsyncRedis.createClient({ url });
    const raw = redisClient.__redisClient || redisClient;
    if (raw && typeof raw.on === "function" && !redisListened.has(raw)) {
      redisListened.add(raw);
      raw.on("error", (err) => markRedisUnavailable(err));
      raw.on("end", () =>
        markRedisUnavailable(new Error("Redis connection closed")),
      );
    }
    return redisClient;
  } catch (err) {
    redisClient = null;
    markRedisUnavailable(err);
    return null;
  }
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Redis OTP timeout")), ms);
    if (typeof timer.unref === "function") timer.unref();
    Promise.resolve(promise).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

async function withRedis(operation) {
  const client = getRedisClient();
  if (!client) return { ok: false };
  try {
    const value = await withTimeout(operation(client), 1500);
    return { ok: true, value };
  } catch (err) {
    if (err && err.isOtpRateError) throw err;
    markRedisUnavailable(err);
    return { ok: false };
  }
}

function redisKeys(recordKey, targetKey) {
  return {
    record: `${REDIS_PREFIX}rec:${recordKey}`,
    cooldown: `${REDIS_PREFIX}cd:${targetKey}`,
    count: `${REDIS_PREFIX}count:${targetKey}`,
  };
}

// ---------------------------------------------------------------------------
// MongoDB persistence helpers
// ---------------------------------------------------------------------------

function targetMatchOr(target) {
  const or = [{ target_key: target.targetKey }];
  // Legacy email rows (before contact_type/target_key existed).
  if (target.type === "EMAIL" && target.email) {
    or.push({ target_key: null, contactEmail: target.email });
  }
  if (target.type === "PHONE" && target.phone) {
    or.push({ target_key: null, contactPhone: target.phone });
  }
  return or;
}

async function assertDbSendAllowed(target, now) {
  const maxSends = maxSendsFor(target.type);
  const targetOr = targetMatchOr(target);

  // Global per-target cooldown (covers resends across identifiers).
  const latest = await AccountDeletionOtp.findOne({ $or: targetOr })
    .sort({ last_sent_at: -1 })
    .select("last_sent_at")
    .lean();
  if (latest?.last_sent_at) {
    const elapsedSec =
      (now.getTime() - new Date(latest.last_sent_at).getTime()) / 1000;
    if (elapsedSec < RESEND_COOLDOWN_SECONDS) {
      throw cooldownError(RESEND_COOLDOWN_SECONDS - elapsedSec);
    }
  }

  // Max sends per 15 minute window per target.
  const windowStart = new Date(now.getTime() - SEND_WINDOW_MS);
  const recent = await AccountDeletionOtp.find({
    $or: targetOr,
    send_window_started_at: { $gt: windowStart },
  })
    .select("send_count send_window_started_at")
    .lean();
  let total = 0;
  let earliest = null;
  for (const doc of recent) {
    total += Number(doc.send_count) || 0;
    const started = new Date(doc.send_window_started_at).getTime();
    if (earliest === null || started < earliest) earliest = started;
  }
  if (total >= maxSends) {
    const resetAt = (earliest ?? now.getTime()) + SEND_WINDOW_MS;
    throw rateLimitError(target.type, (resetAt - now.getTime()) / 1000);
  }
}

async function persistOtpDb({
  key,
  identifier,
  identifierNorm,
  target,
  otpHash,
  now,
}) {
  const existing = await AccountDeletionOtp.findOne({ key })
    .select("send_count send_window_started_at")
    .lean();
  const windowActive =
    existing?.send_window_started_at &&
    new Date(existing.send_window_started_at).getTime() >
      now.getTime() - SEND_WINDOW_MS;
  const sendCount = windowActive ? (Number(existing.send_count) || 0) + 1 : 1;
  const windowStartedAt = windowActive ? existing.send_window_started_at : now;

  await AccountDeletionOtp.findOneAndUpdate(
    { key },
    {
      $set: {
        key,
        identifier,
        identifier_norm: identifierNorm,
        contact_type: target.type,
        contactEmail: target.email || null,
        contactPhone: target.phone || null,
        target_key: target.targetKey,
        otp_hash: otpHash,
        attempts: 0,
        last_sent_at: now,
        send_window_started_at: windowStartedAt,
        send_count: sendCount,
        expires_at: new Date(now.getTime() + OTP_TTL_MS),
        // Keep the row a little past the 15-minute send window for rate
        // limiting even though the OTP itself expires after 10 minutes.
        purge_at: new Date(now.getTime() + SEND_WINDOW_MS + 60_000),
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
}

function buildTarget({ contactType, contactEmail, contactPhone }) {
  const type = normalizeContactType(contactType);
  if (type === "PHONE") {
    const phone = String(contactPhone || "").trim();
    return { type, email: null, phone, targetKey: targetKeyFor({ contactType: type, contactPhone: phone }) };
  }
  const email = String(contactEmail || "").trim().toLowerCase();
  return { type, email, phone: null, targetKey: targetKeyFor({ contactType: type, contactEmail: email }) };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Generate, deliver, and persist a new OTP.
 *
 * @param {object} params
 * @param {string} params.identifier raw identifier (already validated)
 * @param {"EMAIL"|"PHONE"} [params.contactType]
 * @param {string} [params.contactEmail] normalized email (EMAIL flow)
 * @param {string} [params.contactPhone] normalized phone 09xxxxxxxxx (PHONE flow)
 * @param {(otp: string) => Promise<void>} [params.sendCode] delivery callback
 * @param {(otp: string) => Promise<void>} [params.sendEmail] legacy alias
 * @returns {Promise<{cooldownSeconds: number, expiresInSeconds: number}>}
 */
async function issueOtp({
  identifier,
  contactType,
  contactEmail,
  contactPhone,
  sendCode,
  sendEmail,
}) {
  const target = buildTarget({ contactType, contactEmail, contactPhone });
  const identifierNorm = String(identifier || "").toLowerCase();
  const key = buildKey(identifierNorm, target.targetKey);
  const maxSends = maxSendsFor(target.type);
  const now = new Date();
  const otp = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  const otpHash = await bcrypt.hash(otp, 10);
  const redisK = redisKeys(key, target.targetKey);
  const deliver = sendCode || sendEmail;
  if (typeof deliver !== "function") {
    throw new Error("OTP delivery callback is required");
  }

  // 1) Try Redis limit checks + storage first.
  const redisCheck = await withRedis(async (client) => {
    const cdTtl = Number(await client.ttl(redisK.cooldown));
    if (cdTtl > 0) throw cooldownError(cdTtl);

    const count = Number(await client.get(redisK.count)) || 0;
    if (count >= maxSends) {
      const countTtl = Number(await client.ttl(redisK.count));
      throw rateLimitError(
        target.type,
        countTtl > 0 ? countTtl : SEND_WINDOW_SECONDS,
      );
    }
    return true;
  });

  if (redisCheck.ok) {
    // Only send after limits pass. If SMS/SMTP fails, nothing is persisted/blocked.
    await deliver(otp);

    const record = {
      identifier,
      identifier_norm: identifierNorm,
      contact_type: target.type,
      contactEmail: target.email,
      contactPhone: target.phone,
      target_key: target.targetKey,
      otp_hash: otpHash,
      attempts: 0,
      last_sent_at: now.toISOString(),
      expires_at: new Date(now.getTime() + OTP_TTL_MS).toISOString(),
      send_count: 1,
      send_window_started_at: now.toISOString(),
    };

    const persisted = await withRedis(async (client) => {
      await client.setex(redisK.record, OTP_TTL_SECONDS, JSON.stringify(record));
      await client.setex(redisK.cooldown, RESEND_COOLDOWN_SECONDS, "1");
      const count = Number(await client.incr(redisK.count));
      if (count === 1) await client.expire(redisK.count, SEND_WINDOW_SECONDS);
      return true;
    });

    if (persisted.ok) {
      return {
        cooldownSeconds: RESEND_COOLDOWN_SECONDS,
        expiresInSeconds: OTP_TTL_SECONDS,
      };
    }

    // OTP was already delivered; mirror it into MongoDB so verification works.
    await persistOtpDb({
      key,
      identifier,
      identifierNorm,
      target,
      otpHash,
      now,
    });
    return {
      cooldownSeconds: RESEND_COOLDOWN_SECONDS,
      expiresInSeconds: OTP_TTL_SECONDS,
    };
  }

  // 2) MongoDB fallback.
  await assertDbSendAllowed(target, now);
  await deliver(otp);
  await persistOtpDb({
    key,
    identifier,
    identifierNorm,
    target,
    otpHash,
    now,
  });

  return {
    cooldownSeconds: RESEND_COOLDOWN_SECONDS,
    expiresInSeconds: OTP_TTL_SECONDS,
  };
}

/**
 * Verify an OTP and invalidate it on success. Rejects invalid, expired, or
 * exhausted codes. Enforces a maximum of 5 verification attempts.
 */
async function verifyOtp({
  identifier,
  contactType,
  contactEmail,
  contactPhone,
  otp,
}) {
  const target = buildTarget({ contactType, contactEmail, contactPhone });
  const identifierNorm = String(identifier || "").toLowerCase();
  const key = buildKey(identifierNorm, target.targetKey);
  const candidateKeys = [key];
  if (target.type === "EMAIL" && target.email) {
    const legacyKey = legacyEmailKey(identifierNorm, target.email);
    if (legacyKey !== key) candidateKeys.push(legacyKey);
  }
  const redisK = redisKeys(key, target.targetKey);
  const nowMs = Date.now();

  const redisResult = await withRedis(async (client) => {
    let recordKey = null;
    let raw = null;
    for (const candidate of candidateKeys) {
      const candidateKey = `${REDIS_PREFIX}rec:${candidate}`;
      const value = await client.get(candidateKey);
      if (value) {
        recordKey = candidateKey;
        raw = value;
        break;
      }
    }
    if (!raw) return "missing";
    let record;
    try {
      record = JSON.parse(raw);
    } catch {
      await client.del(recordKey);
      return "missing";
    }
    if (new Date(record.expires_at).getTime() <= nowMs) {
      await client.del(recordKey);
      return "missing";
    }
    if ((Number(record.attempts) || 0) >= MAX_VERIFY_ATTEMPTS) {
      await client.del(recordKey);
      return "attempts";
    }

    const matches = await bcrypt.compare(otp, record.otp_hash);
    if (!matches) {
      const nextAttempts = (Number(record.attempts) || 0) + 1;
      if (nextAttempts >= MAX_VERIFY_ATTEMPTS) {
        await client.del(recordKey);
        return "attempts";
      }
      const ttl = Number(await client.ttl(recordKey));
      record.attempts = nextAttempts;
      await client.setex(
        recordKey,
        ttl > 0 ? ttl : OTP_TTL_SECONDS,
        JSON.stringify(record),
      );
      return "invalid";
    }

    // Invalidate OTP immediately upon successful verification.
    await client.del(recordKey);
    return "ok";
  });

  if (redisResult.ok) {
    switch (redisResult.value) {
      case "ok":
        return true;
      case "attempts":
        throw attemptsExceededError();
      case "invalid":
        throw invalidOtpError();
      default:
        throw invalidOtpError();
    }
  }

  // MongoDB fallback.
  const record =
    candidateKeys.length === 1
      ? await AccountDeletionOtp.findOne({ key: candidateKeys[0] })
      : await AccountDeletionOtp.findOne({ key: { $in: candidateKeys } });
  if (
    !record ||
    !record.otp_hash ||
    new Date(record.expires_at).getTime() <= nowMs
  ) {
    if (record) await AccountDeletionOtp.deleteOne({ _id: record._id });
    throw invalidOtpError();
  }
  if ((Number(record.attempts) || 0) >= MAX_VERIFY_ATTEMPTS) {
    await AccountDeletionOtp.deleteOne({ _id: record._id });
    throw attemptsExceededError();
  }

  const matches = await bcrypt.compare(otp, record.otp_hash);
  if (!matches) {
    const nextAttempts = (Number(record.attempts) || 0) + 1;
    if (nextAttempts >= MAX_VERIFY_ATTEMPTS) {
      await AccountDeletionOtp.deleteOne({ _id: record._id });
      throw attemptsExceededError();
    }
    await AccountDeletionOtp.updateOne(
      { _id: record._id },
      { $set: { attempts: nextAttempts } },
    );
    throw invalidOtpError();
  }

  const deleted = await AccountDeletionOtp.deleteOne({
    _id: record._id,
    otp_hash: record.otp_hash,
  });
  if (deleted.deletedCount === 0) throw invalidOtpError();
  return true;
}

module.exports = {
  OTP_TTL_SECONDS,
  OTP_TTL_MS,
  RESEND_COOLDOWN_SECONDS,
  MAX_SENDS_PER_WINDOW,
  MAX_PHONE_SENDS_PER_WINDOW,
  SEND_WINDOW_SECONDS,
  MAX_VERIFY_ATTEMPTS,
  issueOtp,
  verifyOtp,
};
