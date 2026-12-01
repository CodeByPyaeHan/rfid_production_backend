const mongoose = require("mongoose");

const ReviewSchema = new mongoose.Schema(
  {
    book_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "books",
      required: true,
    },
    user_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    rating: {
      type: Number,
      required: true,
      min: 1,
      max: 5,
      validate: {
        validator: Number.isInteger,
        message: "Rating must be a whole number.",
      },
    },
    comment: { type: String, trim: true, maxlength: 1000, default: "" },
    is_hidden: { type: Boolean, default: false },
    hidden_by: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    hidden_at: { type: Date, default: null },
  },
  { timestamps: { createdAt: "created_at", updatedAt: "updated_at" } },
);

ReviewSchema.index({ book_id: 1, user_id: 1 }, { unique: true }); // one review per user per book
ReviewSchema.index({ book_id: 1, is_hidden: 1, created_at: -1 });

module.exports = mongoose.model("reviews", ReviewSchema);
