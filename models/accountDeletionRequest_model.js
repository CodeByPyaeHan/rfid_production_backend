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

const AccountDeletionRequestSchema = new Schema(
  {
    user_id: {
      type: Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    source: {
      type: String,
      enum: ["APP", "WEB"],
      default: "WEB",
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

// Only one active request per user. Terminal requests may be followed by a new one.
AccountDeletionRequestSchema.index(
  { user_id: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ACTIVE_STATUSES } },
  },
);

AccountDeletionRequestSchema.index({ status: 1, created_at: -1 });

module.exports = mongoose.model(
  "account_deletion_requests",
  AccountDeletionRequestSchema,
);
module.exports.ACTIVE_STATUSES = ACTIVE_STATUSES;
module.exports.DELETION_STATUSES = DELETION_STATUSES;
