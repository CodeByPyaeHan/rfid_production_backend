const asyncHandler = require("express-async-handler");
const { Msg } = require(`../${process.env.FACADE_PATH}`);
const { getVersionConfig } = require("../utils/appVersion");

// GET /api/app/version  (public)
const getVersion = asyncHandler(async (req, res) => {
  res.set("Cache-Control", "no-store");
  Msg(res, "App version.", getVersionConfig());
});

module.exports = { getVersion };
