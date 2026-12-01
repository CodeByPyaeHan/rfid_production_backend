const mongoose = require("mongoose");
const { Schema } = mongoose;
const ItemSchema = new Schema(
  {
    circulation_id: { type: Schema.Types.ObjectId, ref: "circulations" },
    title: String,
    author: { type: String, default: null },
    accession_number: String,
    checkout_date: Date,
    due_date: Date,
    return_date: { type: Date, default: null },
    loan_status: String,
    fines: [{ _id: false, fine_type: String, amount: Number }],
  },
  { _id: false },
);

const PaymentSchema = new Schema(
  {
    fine_transaction_id: Schema.Types.ObjectId,
    fine_id: Schema.Types.ObjectId,
    fine_type: String,
    book_title: { type: String, default: null },
    accession_number: { type: String, default: null },
    fine_total: Number,
    amount_paid: Number,
    payment_method: String,
    transaction_date: Date,
    remaining_after: Number,
  },
  { _id: false },
);

const ReceiptSchema = new Schema(
  {
    receipt_no: { type: String, required: true, unique: true }, // the visible "Transaction ID"
    type: {
      type: String,
      enum: ["BORROW", "RETURN", "FINE_PAYMENT"],
      required: true,
    },
    source: { type: String, enum: ["KIOSK", "DESK", "PORTAL"], required: true },
    user_id: {
      type: Schema.Types.ObjectId,
      ref: "users",
      required: true,
      index: true,
    },
    user: {
      name: String,
      username: String,
      role: String,
      roll_number: String,
      department: String,
    }, // snapshot
    institution: { name: String, logo_url: { type: String, default: null } },
    items: [ItemSchema],
    payment: { type: PaymentSchema, default: undefined },
    issued_by: { type: Schema.Types.ObjectId, ref: "users", default: null },
    dedupe_key: { type: String, required: true, unique: true }, // makes issuing idempotent (reprints return the same receipt)
  },
  { timestamps: { createdAt: "issued_at", updatedAt: false } },
);

// Receipts are immutable records
ReceiptSchema.pre(["updateOne", "updateMany", "findOneAndUpdate"], function () {
  throw new Error("Receipts are immutable.");
});

module.exports = mongoose.model("receipts", ReceiptSchema);
