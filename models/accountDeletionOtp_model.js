const mongoose = require("mongoose");

const { Schema } = mongoose;

/**
 * Fallback OTP store used when Redis is not available.
 * The OTP itself is valid for 10 minutes (checked explicitly before
 * verification). Documents are cleaned up by the TTL index on purge_at after
 * the 15-minute send-limit window so resend counts stay accurate.
 *
 * Supports both normalized email and normalized Myanmar phone targets.
 */
const AccountDeletionOtpSchema = new Schema(
  {
    // sha256(identifierNormalized + "|" + targetKey), where targetKey is
    // "email:<normalized email>" or "phone:<normalized phone>".
    key: { type: String, required: true, unique: true },
    identifier: { type: String, required: true, trim: true },
    identifier_norm: { type: String, required: true, trim: true, lowercase: true },
    contact_type: {
      type: String,
      enum: ["EMAIL", "PHONE"],
      default: "EMAIL",
    },
    // Only one of contactEmail / contactPhone is populated for new records.
    contactEmail: { type: String, trim: true, lowercase: true, default: null },
    contactPhone: { type: String, trim: true, default: null },
    // "email:<normalized>" | "phone:<normalized>" used for per-target rate limits.
    target_key: { type: String, trim: true, default: null },
    otp_hash: { type: String, required: true },
    attempts: { type: Number, default: 0, min: 0 },
    last_sent_at: { type: Date, default: Date.now },
    send_window_started_at: { type: Date, default: Date.now },
    send_count: { type: Number, default: 1, min: 0 },
    // OTP validity deadline (10 minutes). Checked explicitly before verifying;
    // kept longer than purge_at so expired rows cannot be used.
    expires_at: { type: Date, required: true },
    // TTL cleanup happens after the 15-minute resend/rate-limit window so
    // send counts remain accurate in the event Redis is unavailable.
    purge_at: { type: Date, required: true, index: { expires: 0 } },
  },
  {
    timestamps: { createdAt: "created_at", updatedAt: "updated_at" },
  },
);

AccountDeletionOtpSchema.index({ target_key: 1, last_sent_at: -1 });
AccountDeletionOtpSchema.index({ contactEmail: 1, last_sent_at: -1 });
AccountDeletionOtpSchema.index({ contactPhone: 1, last_sent_at: -1 });

module.exports = mongoose.model(
  "account_deletion_otps",
  AccountDeletionOtpSchema,
);
