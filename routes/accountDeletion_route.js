const express = require("express");
const router = express.Router();
const rateLimit = require("express-rate-limit");
const { validateToken } = require(`../${process.env.FACADE_PATH}`);
const controller = require("../controllers/accountDeletion_controller");

const submitLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many account deletion attempts. Please try again later.",
    code: "RATE_LIMITED",
  },
});

router.get("/me", validateToken, controller.getMyRequest);
router.post("/", validateToken, submitLimiter, controller.createRequest);
router.post("/me/cancel", validateToken, controller.cancelMyRequest);

module.exports = router;
