const mongoose = require("mongoose");

const { Schema } = mongoose;
const ACTIVE_STATUSES = ["PENDING", "ON_HOLD"];
const DELETION_STATUSES = [
  "PENDING",
  "ON_HOLD",
  "COMPLETED",
  "REJECTED",
  "CANCELLED",
];
// Canonical sources stored for new records. Legacy "APP" / "WEB" values are
// retained in the enum so existing rows keep validating after migration.
const REQUEST_SOURCES = ["APP_AUTH", "WEB_PUBLIC", "APP", "WEB"];

const AccountDeletionRequestSchema = new Schema(
  {
    // Present for authenticated (in-app / signed-in web) requests. Public web
    // requests are matched to an account by `identifier` during admin review
    // and only receive a user_id when the request is approved and completed.
    user_id: {
      type: Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    source: {
      type: String,
      enum: REQUEST_SOURCES,
      default: "WEB_PUBLIC",
    },
    // Preserves the legacy source value ("APP" | "WEB") returned to existing
    // authenticated clients so their API contract stays unchanged.
    legacy_source: {
      type: String,
      enum: ["APP", "WEB", null],
      default: null,
    },
    // Username / student ID (roll number) / phone submitted by the requester.
    identifier: {
      type: String,
      trim: true,
      maxlength: 191,
      default: null,
    },
    // Verification/notification channel chosen by the requester. Optional for
    // legacy records created before phone verification existed.
    contactType: {
      type: String,
      enum: ["EMAIL", "PHONE", null],
      default: null,
    },
    // Contact email used for OTP verification and status notifications. Masked
    // (e.g. p***@gmail.com) once the deletion request is completed.
    contactEmail: {
      type: String,
      trim: true,
      lowercase: true,
      maxlength: 254,
      default: null,
    },
    // Normalized Myanmar phone (09xxxxxxxxx) used for SMS OTP verification and
    // status notifications. Masked (e.g. 09******789) on completion.
    contactPhone: {
      type: String,
      trim: true,
      maxlength: 32,
      default: null,
    },
    status: {
      type: String,
      enum: DELETION_STATUSES,
      default: "PENDING",
    },
    reason: {
      type: String,
      trim: true,
      maxlength: 500,
      default: null,
    },
    clearance_snapshot: {
      active_loans_count: { type: Number, default: 0, min: 0 },
      unpaid_fines_amount: { type: Number, default: 0, min: 0 },
      checked_at: { type: Date, default: Date.now },
    },
    admin_note: {
      type: String,
      trim: true,
      maxlength: 500,
      default: null,
    },
    processed_by: {
      type: Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    processed_at: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: { createdAt: "created_at", updatedAt: "updated_at" },
  },
);

// Camel-case virtual aliases for the review metadata fields.
AccountDeletionRequestSchema.virtual("adminNote")
  .get(function () {
    return this.admin_note ?? null;
  })
  .set(function (value) {
    this.admin_note = value;
  });
AccountDeletionRequestSchema.virtual("processedAt")
  .get(function () {
    return this.processed_at ?? null;
  })
  .set(function (value) {
    this.processed_at = value;
  });
AccountDeletionRequestSchema.virtual("processedBy")
  .get(function () {
    return this.processed_by ?? null;
  })
  .set(function (value) {
    this.processed_by = value;
  });

// Only one active request per linked user account. Public web requests start
// with user_id = null and are therefore not constrained by this index.
AccountDeletionRequestSchema.index(
  { user_id: 1 },
  {
    unique: true,
    partialFilterExpression: {
      user_id: { $type: "objectId" },
      status: { $in: ACTIVE_STATUSES },
    },
  },
);

AccountDeletionRequestSchema.index({ status: 1, created_at: -1 });
AccountDeletionRequestSchema.index({ source: 1, status: 1, created_at: -1 });

module.exports = mongoose.model(
  "account_deletion_requests",
  AccountDeletionRequestSchema,
);
module.exports.ACTIVE_STATUSES = ACTIVE_STATUSES;
module.exports.DELETION_STATUSES = DELETION_STATUSES;
module.exports.REQUEST_SOURCES = REQUEST_SOURCES;
