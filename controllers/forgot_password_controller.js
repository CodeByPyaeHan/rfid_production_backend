const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const User = require("../models/user_model");
const PasswordReset = require("../models/PasswordReset");
const { sendSmsOtp } = require("../utils/smspoh");
const { DEFAULT_PASSWORD } = require("../utils/defaultPassword");

const sha256 = (val) => crypto.createHash("sha256").update(val).digest("hex");

// DB ထဲမှာ 09..., +959..., 959... ဘယ်ပုံစံနဲ့ သိမ်းထားထား ရှာတွေ့အောင် ညှိပေးခြင်း
const getPhoneVariants = (raw) => {
  const cleaned = String(raw || "").replace(/[\s-]/g, "");
  if (!cleaned) return [];
  let local = cleaned;
  if (cleaned.startsWith("+959")) local = "0" + cleaned.slice(3);
  else if (cleaned.startsWith("959")) local = "0" + cleaned.slice(2);

  if (!/^09\d{7,9}$/.test(local)) return [];
  const intl = "95" + local.slice(1);
  return [local, intl, `+${intl}`];
};

// 1. POST /api/auth/forgot-password
const requestPasswordReset = async (req, res) => {
  try {
    const variants = getPhoneVariants(req.body.phone);
    if (variants.length === 0) {
      return res.status(400).json({
        message: "ဖုန်းနံပါတ် ပုံစံမှားယွင်းနေပါသည် (ဥပမာ - 09xxxxxxxxx)",
      });
    }

    const user = await User.findOne({
      phone: { $in: variants },
      is_deleted: { $ne: true },
    });

    if (!user) {
      return res.status(404).json({
        message: "ဤဖုန်းနံပါတ်ဖြင့် မှတ်ပုံတင်ထားသော အကောင့်မတွေ့ပါ",
      });
    }

    if (user.status === "SUSPENDED") {
      return res.status(403).json({
        message:
          "ဤအကောင့်ကို ယာယီပိတ်ထားပါသည်၊ စာကြည့်တိုက်ကောင်တာသို့ ဆက်သွယ်ပါ",
      });
    }

    const existing = await PasswordReset.findOne({ user_id: user._id });
    if (existing) {
      const elapsedSec = Math.floor(
        (Date.now() - existing.last_sent_at.getTime()) / 1000,
      );
      if (elapsedSec < 60) {
        return res.status(429).json({
          message: `OTP ထပ်ပို့ရန် ${60 - elapsedSec} စက္ကန့် စောင့်ပေးပါ`,
          retry_after: 60 - elapsedSec,
        });
      }
    }

    const otp = String(crypto.randomInt(100000, 999999));
    const sendPhone = variants[0]; // 09xxxxxxxxx

    await sendSmsOtp(sendPhone, otp);

    await PasswordReset.findOneAndUpdate(
      { user_id: user._id },
      {
        user_id: user._id,
        phone: sendPhone,
        otp_hash: sha256(otp),
        reset_token_hash: null,
        attempts: 0,
        last_sent_at: new Date(),
        expires_at: new Date(Date.now() + 5 * 60 * 1000),
      },
      { upsert: true, new: true },
    );

    return res.json({
      message: "OTP ကုဒ် ၆ လုံးကို SMS ပို့ပေးလိုက်ပါပြီ",
      phone: sendPhone,
    });
  } catch (err) {
    console.error("FORGOT_PASSWORD_ERROR:", err.response?.data || err.message);
    return res.status(500).json({
      message: "SMS ပို့ရာတွင် အခက်အခဲရှိနေပါသည်၊ ခဏနေမှ ပြန်ကြိုးစားပါ",
    });
  }
};

// 2. POST /api/auth/verify-reset-otp
const verifyResetOtp = async (req, res) => {
  try {
    const variants = getPhoneVariants(req.body.phone);
    const otp = String(req.body.otp || "").trim();

    if (variants.length === 0 || !/^\d{6}$/.test(otp)) {
      return res
        .status(400)
        .json({ message: "OTP ကုဒ် ၆ လုံး မှန်ကန်စွာ ထည့်ပါ" });
    }

    const record = await PasswordReset.findOne({
      phone: { $in: variants },
      expires_at: { $gt: new Date() },
    });

    if (!record || !record.otp_hash) {
      return res.status(400).json({
        message: "OTP သက်တမ်းကုန်သွားပါပြီ၊ ကုဒ်အသစ် ပြန်တောင်းပါ",
      });
    }

    if (record.attempts >= 5) {
      await PasswordReset.deleteOne({ _id: record._id });
      return res.status(429).json({
        message:
          "OTP မှားယွင်းမှု အကြိမ်ရေ များသွားပါပြီ၊ ကုဒ်အသစ် ပြန်တောင်းပါ",
      });
    }

    if (record.otp_hash !== sha256(otp)) {
      record.attempts += 1;
      await record.save();
      return res.status(400).json({ message: "OTP ကုဒ် မှားယွင်းနေပါသည်" });
    }

    const resetToken = crypto.randomBytes(32).toString("hex");
    record.otp_hash = null;
    record.reset_token_hash = sha256(resetToken);
    record.expires_at = new Date(Date.now() + 10 * 60 * 1000);
    await record.save();

    return res.json({ reset_token: resetToken });
  } catch (err) {
    console.error("VERIFY_OTP_ERROR:", err);
    return res
      .status(500)
      .json({ message: "OTP စစ်ဆေးရာတွင် အမှားအယွင်းဖြစ်နေပါသည်" });
  }
};

const resetPassword = async (req, res) => {
  try {
    const { reset_token, new_password } = req.body;

    if (
      !reset_token ||
      typeof new_password !== "string" ||
      new_password.length < 6
    ) {
      return res.status(400).json({
        message: "Password အသစ်သည် အနည်းဆုံး စာလုံး ၆ လုံး ရှိရပါမည်",
      });
    }

    if (new_password === DEFAULT_PASSWORD) {
      return res.status(400).json({
        message: "New password cannot be the default password.",
      });
    }

    const record = await PasswordReset.findOne({
      reset_token_hash: sha256(String(reset_token)),
      expires_at: { $gt: new Date() },
    });

    if (!record) {
      return res.status(400).json({
        message: "သက်တမ်းကုန်သွားပါပြီ၊ အစမှ ပြန်လုပ်ဆောင်ပါ",
      });
    }

    const user = await User.findOne({
      _id: record.user_id,
      is_deleted: { $ne: true },
    });

    if (!user) {
      return res.status(404).json({ message: "အသုံးပြုသူ မတွေ့ပါ" });
    }

    user.password = await bcrypt.hash(new_password, 10);
    user.failed_login_attempts = 0;
    user.lock_until = null;
    user.must_change_password = false;
    await user.save();
    await require("../services/mobile_auth_service").revokeOtherSessions(
      user._id,
    );
    await PasswordReset.deleteOne({ _id: record._id });

    return res.json({
      message: "Password အသစ် ပြောင်းလဲပြီးပါပြီ၊ ပြန်လည် Login ဝင်နိုင်ပါပြီ",
    });
  } catch (err) {
    console.error("RESET_PASSWORD_ERROR:", err);
    return res
      .status(500)
      .json({ message: "Password ပြောင်းလဲရာတွင် အမှားအယွင်းဖြစ်နေပါသည်" });
  }
};

module.exports = {
  requestPasswordReset,
  verifyResetOtp,
  resetPassword,
};
