const mongoose = require("mongoose");
const S = new mongoose.Schema(
  {
    user_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
      index: true,
    },
    family_id: { type: String, required: true, index: true },
    token_hash: { type: String, required: true, unique: true },
    device_id: { type: String, required: true },
    device_name: String,
    platform: String,
    app_version: String,
    ip: String,
    user_agent: String,
    last_used_at: Date,
    expires_at: { type: Date, required: true },
    family_expires_at: { type: Date, required: true },
    revoked_at: { type: Date, default: null },
    revoke_reason: String,
  },
  { timestamps: { createdAt: "created_at", updatedAt: "updated_at" } },
);
S.index({ expires_at: 1 }, { expireAfterSeconds: 7 * 86400 });
module.exports = mongoose.model("refresh_sessions", S);
