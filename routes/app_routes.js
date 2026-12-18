const express = require("express");
const router = express.Router();
const { getVersion } = require("../controllers/app_controller");

router.get("/version", getVersion);

module.exports = router;
