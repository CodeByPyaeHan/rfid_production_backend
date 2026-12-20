const axios = require("axios");
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const asyncHandler = require("express-async-handler");
const User = require("../models/user_model");
const WelcomeGuestOtp = require("../models/WelcomeGuestOtp");
const { sendSms } = require("../utils/smspoh");
const {
  signBridgeToken,
  normalizeMyanmarPhone,
  mapAcademicLevel,
} = require("../utils/welcome_bridge");
const { Msg } = require(`../${process.env.FACADE_PATH}`);

const sha256 = (val) => crypto.createHash("sha256").update(val).digest("hex");

const getWelcomeApiUrl = () => {
  const base = String(process.env.WELCOME_API_URL || "")
    .trim()
    .replace(/\/+$/, "");
  if (!base) {
    throw new Error("WELCOME_API_URL is missing in environment");
  }
  return base;
};

const isValidEmail = (email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

const transferUsersToWelcome = asyncHandler(async (req, res) => {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const { userIds } = body;
  let { roles, status } = body;

  const hasUserIds = Array.isArray(userIds) && userIds.length > 0;

  // Safe defaults: when not targeting explicit users, only transfer active students/staff.
  if (!hasUserIds) {
    if (!Array.isArray(roles) || roles.length === 0) {
      roles = ["STUDENT", "STAFF"];
    }
    if (typeof status !== "string" || !status.trim()) {
      status = "ACTIVE";
    }
  }

  const filter = { is_deleted: { $ne: true } };

  if (hasUserIds) {
    filter._id = { $in: userIds };
  }

  if (Array.isArray(roles) && roles.length > 0) {
    const allowed = roles
      .map((r) => String(r || "").toUpperCase())
      .filter((r) => ["STUDENT", "STAFF"].includes(r));
    if (allowed.length > 0) filter.role = { $in: allowed };
  }

  if (typeof status === "string" && status.trim()) {
    filter.status = status.trim().toUpperCase();
  }

  const users = await User.find(filter)
    .select("name email role status student staff is_deleted")
    .populate({
      path: "student",
      populate: {
        path: "semester",
        select: "name short_name order degree_level",
      },
    })
    .populate("staff");

  const skipped = [];
  const seenEmails = new Set();
  const validUsers = [];

  for (const user of users) {
    const email = String(user.email || "")
      .trim()
      .toLowerCase();
    if (!email || !isValidEmail(email)) {
      skipped.push({
        id: String(user._id),
        name: user.name || null,
        email: user.email || null,
        reason: "missing_or_invalid_email",
      });
      continue;
    }
    if (seenEmails.has(email)) {
      skipped.push({
        id: String(user._id),
        name: user.name || null,
        email,
        reason: "duplicate_email",
      });
      continue;
    }
    seenEmails.add(email);
    validUsers.push({
      name: (String(user.name || "").trim() || email).slice(0, 100),
      email,
      academicLevel: mapAcademicLevel(user),
    });
  }

  let inserted = 0;
  let updated = 0;
  let transferred = 0;

  if (validUsers.length > 0) {
    const baseUrl = getWelcomeApiUrl();
    const token = signBridgeToken({ type: "welcome_admin_sync" }, "2m");

    for (let i = 0; i < validUsers.length; i += 500) {
      const chunk = validUsers.slice(i, i + 500);
      const response = await axios.post(
        `${baseUrl}/internal/users/sync`,
        { users: chunk },
        {
          headers: { "X-Bridge-Token": token },
          timeout: 15000,
        },
      );

      const syncRes = response?.data?.result || response?.data || {};
      const chunkInserted = Number(syncRes.inserted || 0);
      const chunkUpdated = Number(syncRes.updated || 0);
      const transferredRaw =
        syncRes.transferred != null
          ? Number(syncRes.transferred)
          : syncRes.total != null
            ? Number(syncRes.total)
            : chunk.length;
      const chunkTransferred = Number.isFinite(transferredRaw)
        ? transferredRaw
        : chunk.length;

      inserted += Number.isFinite(chunkInserted) ? chunkInserted : 0;
      updated += Number.isFinite(chunkUpdated) ? chunkUpdated : 0;
      transferred += chunkTransferred;
    }
  }

  return Msg(res, "Welcome users transferred.", {
    totalMatched: users.length,
    transferred,
    inserted,
    updated,
    skippedCount: skipped.length,
    skipped,
  });
});

const issueUserSsoToken = asyncHandler(async (req, res) => {
  const userId = req.user?._id || req.userId;
  const user = await User.findOne({
    _id: userId,
    is_deleted: { $ne: true },
  }).select("email role status is_deleted");

  if (!user) {
    return res.status(404).json({
      success: false,
      message: "အသုံးပြုသူ အကောင့်မတွေ့ပါ",
    });
  }

  const email = String(user.email || "")
    .trim()
    .toLowerCase();
  if (!email || !isValidEmail(email)) {
    return res.status(400).json({
      success: false,
      message:
        "ဤအကောင့်တွင် မှန်ကန်သော email မရှိပါ။ email ထည့်သွင်းပြီးမှ ထပ်မံကြိုးစားပါ။",
    });
  }

  const ssoToken = signBridgeToken({ type: "welcome_user_sso", email }, "2m");
  return Msg(res, "Welcome SSO token issued.", { ssoToken, email });
});

const requestGuestOtp = asyncHandler(async (req, res) => {
  const phone = normalizeMyanmarPhone(req.body?.phone);
  if (!phone) {
    return res.status(400).json({
      success: false,
      message: "ဖုန်းနံပါတ် ပုံစံမှားယွင်းနေပါသည် (ဥပမာ - 09xxxxxxxxx)",
    });
  }

  const baseUrl = getWelcomeApiUrl();

  try {
    await axios.post(`${baseUrl}/guests/lookup`, { phone }, { timeout: 10000 });
  } catch (err) {
    const status = err?.response?.status;
    if (status === 404) {
      return res.status(404).json({
        success: false,
        message: "ဤဖုန်းနံပါတ်ဖြင့် Welcome guest အကောင့်မတွေ့ပါ",
      });
    }
    console.error(
      "WELCOME_GUEST_LOOKUP_ERROR:",
      err?.response?.data || err.message,
    );
    return res.status(502).json({
      success: false,
      message:
        "Welcome စနစ်နှင့် ချိတ်ဆက်ရာတွင် အခက်အခဲရှိနေပါသည်၊ ခဏနေမှ ပြန်ကြိုးစားပါ",
    });
  }

  const existing = await WelcomeGuestOtp.findOne({ phone });
  if (existing?.last_sent_at) {
    const elapsedSec = Math.floor(
      (Date.now() - existing.last_sent_at.getTime()) / 1000,
    );
    if (elapsedSec < 60) {
      return res.status(429).json({
        success: false,
        message: `OTP ထပ်ပို့ရန် ${60 - elapsedSec} စက္ကန့် စောင့်ပေးပါ`,
        retry_after: 60 - elapsedSec,
      });
    }
  }

  const otp = String(crypto.randomInt(100000, 999999));
  const message = `Fresher Welcome Event ဝင်ရောက်ရန် သင်၏ OTP ကုဒ်မှာ ${otp} ဖြစ်ပါသည်။ ဤကုဒ်သည် ၅ မိနစ်သာ အကျုံးဝင်ပါသည်။`;

  await sendSms(phone, message, "welcome_otp");

  await WelcomeGuestOtp.findOneAndUpdate(
    { phone },
    {
      phone,
      otp_hash: sha256(otp),
      attempts: 0,
      last_sent_at: new Date(),
      expires_at: new Date(Date.now() + 5 * 60 * 1000),
    },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );

  return Msg(res, "OTP ကုဒ် ၆ လုံးကို SMS ပို့ပေးလိုက်ပါပြီ", { phone });
});

const verifyGuestOtp = asyncHandler(async (req, res) => {
  const phone = normalizeMyanmarPhone(req.body?.phone);
  const otp = String(req.body?.otp || "").trim();

  if (!phone || !/^\d{6}$/.test(otp)) {
    return res.status(400).json({
      success: false,
      message: "ဖုန်းနံပါတ်နှင့် OTP ကုဒ် ၆ လုံးကို မှန်ကန်စွာ ထည့်ပါ",
    });
  }

  const record = await WelcomeGuestOtp.findOne({
    phone,
    expires_at: { $gt: new Date() },
  });

  if (!record) {
    return res.status(400).json({
      success: false,
      message: "OTP သက်တမ်းကုန်သွားပါပြီ၊ ကုဒ်အသစ် ပြန်တောင်းပါ",
    });
  }

  if (record.attempts >= 5) {
    await WelcomeGuestOtp.deleteOne({ _id: record._id });
    return res.status(429).json({
      success: false,
      message: "OTP မှားယွင်းမှု အကြိမ်ရေ များသွားပါပြီ၊ ကုဒ်အသစ် ပြန်တောင်းပါ",
    });
  }

  if (record.otp_hash !== sha256(otp)) {
    record.attempts += 1;
    await record.save();
    return res.status(400).json({
      success: false,
      message: "OTP ကုဒ် မှားယွင်းနေပါသည်",
    });
  }

  await WelcomeGuestOtp.deleteOne({ _id: record._id });

  const proofToken = signBridgeToken(
    { type: "welcome_guest_sso", phone },
    "2m",
  );
  return Msg(res, "Guest OTP verified.", { phone, proofToken });
});

const sendInternalWelcomeOtp = asyncHandler(async (req, res) => {
  const secret = process.env.WELCOME_BRIDGE_SECRET;
  const token = String(
    req.headers["x-bridge-token"] || req.headers["X-Bridge-Token"] || "",
  ).trim();

  if (!secret || !token) {
    return res.status(401).json({
      success: false,
      message: "Unauthorized bridge token",
    });
  }

  let payload;
  try {
    payload = jwt.verify(token, secret);
  } catch (err) {
    return res.status(401).json({
      success: false,
      message: "Invalid or expired bridge token",
    });
  }

  if (payload?.type !== "welcome_sms_otp") {
    return res.status(401).json({
      success: false,
      message: "Invalid bridge token type",
    });
  }

  const phone = normalizeMyanmarPhone(req.body?.phone);
  const code = String(req.body?.code || "").trim();
  if (!phone || !/^\d{6}$/.test(code)) {
    return res.status(400).json({
      success: false,
      message: "Valid Myanmar phone and 6-digit code are required",
    });
  }

  const message = `UCSMGY Welcome ဝင်ရောက်ရန် OTP ကုဒ်မှာ ${code} ဖြစ်ပါသည်။ ဤကုဒ်သည် ၃ မိနစ်အတွင်းသာ အကျုံးဝင်ပါသည်။`;

  try {
    await sendSms(phone, message, "welcome_login");
  } catch (err) {
    console.error(
      "WELCOME_INTERNAL_SMS_OTP_ERROR:",
      err?.response?.data || err.message,
    );
    return res.status(502).json({
      success: false,
      message: "Failed to send OTP SMS",
    });
  }

  return res.status(200).json({ con: true, message: "OTP sent." });
});

module.exports = {
  transferUsersToWelcome,
  issueUserSsoToken,
  requestGuestOtp,
  verifyGuestOtp,
  sendInternalWelcomeOtp,
};
