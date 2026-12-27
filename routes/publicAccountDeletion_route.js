const express = require("express");
const rateLimit = require("express-rate-limit");
const controller = require("../controllers/publicAccountDeletion_controller");

const router = express.Router();

// Per-IP limits. Per-target cooldown (60s) and per-target send limits (email:
// 5 per 15 minutes, Myanmar phone: 3 per 15 minutes to protect SMSPoh credits)
// are additionally enforced in accountDeletionOtp_service.
const sendOtpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    con: false,
    message:
      "Too many verification code requests from this network. Please try again later.",
    code: "RATE_LIMITED",
  },
});

const submitLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    con: false,
    message:
      "Too many account deletion attempts from this network. Please try again later.",
    code: "RATE_LIMITED",
  },
});

router.post("/send-otp", sendOtpLimiter, controller.sendOtp);
router.post("/submit", submitLimiter, controller.submitRequest);

module.exports = router;
