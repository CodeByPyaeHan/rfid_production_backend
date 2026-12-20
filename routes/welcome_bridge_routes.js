const express = require("express");
const router = express.Router();
const rateLimit = require("express-rate-limit");
const { validateToken, validateRole } = require(`../${process.env.FACADE_PATH}`);
const {
  transferUsersToWelcome,
  issueUserSsoToken,
  requestGuestOtp,
  verifyGuestOtp,
  sendInternalWelcomeOtp,
} = require("../controllers/welcome_bridge_controller");

const otpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many attempts. Please try again after 15 minutes.",
  },
});

router.post(
  "/admin/transfer-users",
  validateToken,
  validateRole("ADMIN"),
  transferUsersToWelcome,
);

router.post("/sso-token", validateToken, issueUserSsoToken);
router.post("/internal/send-otp", sendInternalWelcomeOtp);

router.post("/guest/request-otp", otpLimiter, requestGuestOtp);
router.post("/guest/verify-otp", otpLimiter, verifyGuestOtp);

module.exports = router;
