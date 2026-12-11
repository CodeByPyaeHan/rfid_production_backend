const mongoose = require("mongoose");

const passwordResetSchema = new mongoose.Schema({
  user_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "users",
    required: true,
    index: true,
  },
  phone: { type: String, required: true },
  otp_hash: { type: String, default: null },
  reset_token_hash: { type: String, default: null },
  attempts: { type: Number, default: 0 },
  last_sent_at: { type: Date, default: Date.now },
  expires_at: { type: Date, required: true, index: { expires: 0 } },
});

module.exports = mongoose.model("PasswordReset", passwordResetSchema);
