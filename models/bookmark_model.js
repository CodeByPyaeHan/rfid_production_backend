const mongoose = require("mongoose");

const BookmarkSchema = new mongoose.Schema(
  {
    user_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    book_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "books",
      required: true,
    },
  },
  { timestamps: { createdAt: "created_at", updatedAt: false } },
);

BookmarkSchema.index({ user_id: 1, book_id: 1 }, { unique: true }); // one bookmark per user per book, DB-enforced
BookmarkSchema.index({ user_id: 1, created_at: -1 });

module.exports = mongoose.model("bookmarks", BookmarkSchema);
