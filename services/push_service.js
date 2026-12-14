const PushDevice = require("../models/push_device_model");
const { getMessaging } = require("../utils/firebase");

const DEAD_TOKEN_CODES = new Set([
  "messaging/registration-token-not-registered",
  "messaging/invalid-registration-token",
]);
const clip = (s, n) => {
  const str = String(s ?? "");
  return str.length > n ? `${str.slice(0, n - 1)}…` : str;
};

const sendToUser = async (userId, notif) => {
  const messaging = getMessaging();
  if (!messaging) return;

  const devices = await PushDevice.find({ user_id: userId })
    .select("fcm_token")
    .lean();
  const tokens = devices.map((d) => d.fcm_token).filter(Boolean);
  console.log("[push] sendToUser:", String(userId), "tokens:", tokens.length);
  if (tokens.length === 0) return;

  const res = await messaging.sendEachForMulticast({
    tokens,
    notification: {
      title: clip(notif.title, 120),
      body: clip(notif.message, 240),
    },
    data: {
      type: String(notif.type),
      reference_type: String(notif.reference_type || "NONE"),
      reference_id: notif.reference_id ? String(notif.reference_id) : "",
      notification_id: String(notif._id),
    },
    android: {
      priority: "high",
      notification: { channelId: "library_alerts" },
    },
  });

  const dead = [];
  res.responses.forEach((r, i) => {
    if (r.success) return;
    if (DEAD_TOKEN_CODES.has(r.error?.code)) dead.push(tokens[i]);
    else console.warn("[push] send failed:", r.error?.code, r.error?.message);
  });
  if (dead.length) await PushDevice.deleteMany({ fcm_token: { $in: dead } });
};

module.exports = { sendToUser };
