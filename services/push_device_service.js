const PushDevice = require("../models/push_device_model");

const upsert = async (
  userId,
  { deviceId, fcmToken, platform, appVersion, locale },
) => {
  await PushDevice.deleteMany({
    fcm_token: fcmToken,
    $or: [{ user_id: { $ne: userId } }, { device_id: { $ne: deviceId } }],
  });
  return PushDevice.findOneAndUpdate(
    { user_id: userId, device_id: deviceId },
    {
      $set: {
        fcm_token: fcmToken,
        platform,
        app_version: appVersion,
        locale,
        last_seen_at: new Date(),
      },
    },
    { upsert: true, new: true },
  );
};

const remove = (userId, deviceId) =>
  PushDevice.deleteOne({ user_id: userId, device_id: deviceId });

module.exports = { upsert, remove };
