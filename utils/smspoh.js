const axios = require("axios");
const crypto = require("crypto");

// DB ထဲရှိ 09..., 959..., +959... ပုံစံများကို 09xxxxxxxxx သို့ ညှိပေးခြင်း
const normalizeLocalPhone = (raw) => {
  const cleaned = String(raw || "").replace(/[\s-]/g, "");
  if (!cleaned) return null;
  let local = cleaned;
  if (cleaned.startsWith("+959")) local = "0" + cleaned.slice(3);
  else if (cleaned.startsWith("959")) local = "0" + cleaned.slice(2);
  return /^09\d{7,9}$/.test(local) ? local : null;
};

const sendSms = async (phone, message, refPrefix = "sms") => {
  const apiKey = process.env.SMSPOH_API_KEY;
  const apiSecret = process.env.SMSPOH_API_SECRET;
  const sender = (process.env.SMSPOH_SENDER || "").trim();

  if (!apiKey || !apiSecret) {
    throw new Error("SMSPOH_API_KEY or SMSPOH_API_SECRET is missing in .env");
  }
  if (!sender) {
    throw new Error("SMSPOH_SENDER is missing in .env");
  }

  const normalizedPhone = normalizeLocalPhone(phone);
  if (!normalizedPhone) {
    throw new Error(`Invalid Myanmar phone number for SMS: ${phone}`);
  }

  const text = String(message || "").trim();
  if (!text) {
    throw new Error("SMS message cannot be empty");
  }

  const basicAuth = Buffer.from(`${apiKey}:${apiSecret}`).toString("base64");
  const clientReference = `${refPrefix}_${crypto.randomBytes(6).toString("hex")}`;

  const payload = {
    to: normalizedPhone,
    message: text,
    from: sender,
    clientReference,
  };

  const res = await axios.post("https://v3.smspoh.com/api/rest/send", payload, {
    headers: {
      Authorization: `Basic ${basicAuth}`,
      "Content-Type": "application/json",
    },
    timeout: 10000,
  });

  if (res.data && res.data.status === false) {
    throw new Error(res.data.message || "SMSPoh rejected the SMS request");
  }

  return res.data;
};

const sendSmsOtp = async (phone, otp) => {
  const msg = `UCSMGY အကောင့်ဝင်ရန်အတွက် သင်၏ တစ်ခါသုံးစကားဝှက် (OTP) မှာ ${otp} ဖြစ်ပါသည်။\n\nဤကုဒ်သည် ၅ မိနစ်သာ အကျုံးဝင်ပါသည်။ သင့်အကောင့်လုံခြုံရေးအတွက် ယခု OTP ကို မည်သူ့ကိုမျှ မဝေမျှပါနှင့်။`;
  return sendSms(phone, msg, "otp");
};

module.exports = { sendSms, sendSmsOtp, normalizeLocalPhone };
