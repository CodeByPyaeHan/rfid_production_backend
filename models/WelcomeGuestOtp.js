const mongoose = require("mongoose");

const WelcomeGuestOtpSchema = new mongoose.Schema({
  phone: { type: String, required: true, unique: true, index: true },
  otp_hash: { type: String, required: true },
  attempts: { type: Number, default: 0 },
  last_sent_at: { type: Date, default: Date.now },
  expires_at: { type: Date, required: true, index: { expires: 0 } },
});

module.exports = mongoose.model("WelcomeGuestOtp", WelcomeGuestOtpSchema);
