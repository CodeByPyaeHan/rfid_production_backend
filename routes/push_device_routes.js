const express = require("express");
const router = express.Router();
const pushDeviceController = require("../controllers/push_device_controller");
const { validateToken } = require(`../${process.env.FACADE_PATH}`);

router.put("/", validateToken, pushDeviceController.upsert);
router.post("/", validateToken, pushDeviceController.upsert);

router.delete("/:deviceId", validateToken, pushDeviceController.remove);

module.exports = router;
