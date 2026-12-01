const asyncHandler = require("express-async-handler");
const { Msg } = require(`../${process.env.FACADE_PATH}`);
const svc = require("../services/push_device_service");

const upsert = asyncHandler(async (req, res) => {
  const doc = await svc.upsert(req.user.userId, req.body);
  Msg(res, "Device registered.", { _id: doc._id });
});

const remove = asyncHandler(async (req, res) => {
  await svc.remove(req.user.userId, req.params.deviceId);
  Msg(res, "Device removed.", null);
});
module.exports = { upsert, remove };
