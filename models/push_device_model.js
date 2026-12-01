const mongoose = require("mongoose");

const PushDeviceSchema = new mongoose.Schema(
  {
    user_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    device_id: { type: String, required: true },
    fcm_token: { type: String, unique: true, sparse: true },
    platform: String,
    app_version: String,
    locale: { type: String, enum: ["my", "en"], default: "my" },
    last_seen_at: Date,
  },
  { timestamps: { createdAt: "created_at", updatedAt: "updated_at" } },
);
PushDeviceSchema.index({ user_id: 1, device_id: 1 }, { unique: true });

module.exports = mongoose.model("push_devices", PushDeviceSchema);
