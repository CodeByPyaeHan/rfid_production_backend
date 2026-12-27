const express = require("express");
const router = express.Router();
const {
  loginHandler,
  refreshHandler,
  logoutHandler,
  meHandler,
  changePasswordHandler,
  rfidLoginHandler,
  setInitialPasswordHandler,
  updateMeHandler,
  uploadMyProfilePictureHandler,
  removeMyProfilePictureHandler,
  generateRfidLoginSession,
  closeRfidLoginSession,
  unlockAccount,
} = require("../controllers/auth_controller");
const {
  requestPasswordReset,
  verifyResetOtp,
  resetPassword,
} = require("../controllers/forgot_password_controller");
const { authenticate } = require("../middleware/authenticate");
const { createImageUpload } = require("../middleware/imageUpload");
const profileUpload = createImageUpload("profiles");
const { authSchema } = require("../utils/schema");
const { validateToken, validateManager, validateBody } = require(
  `../${process.env.FACADE_PATH}`,
);
const rateLimit = require("express-rate-limit");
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
router.post("/login", loginHandler);
router.post("/refresh", refreshHandler);
router.post("/logout", logoutHandler);
router.get("/me", authenticate, meHandler);
router.post("/change-password", authenticate, changePasswordHandler);

router.post(
  "/rfid-login",
  validateBody(authSchema.rfidLogin),
  rfidLoginHandler,
);

router.post(
  "/set-initial-password",
  authenticate,
  validateBody(authSchema.setInitialPassword),
  setInitialPasswordHandler,
);

router.put(
  "/me",
  authenticate,
  validateBody(authSchema.updateMe),
  updateMeHandler,
);

router.post(
  "/me/profile-picture",
  authenticate,
  profileUpload.single("photo"),
  uploadMyProfilePictureHandler,
);

router.delete(
  "/me/profile-picture",
  authenticate,
  removeMyProfilePictureHandler,
);

router.patch(
  "/unlock/:userId",
  validateToken,
  validateManager(),
  unlockAccount,
);

router.get("/rfid-session", generateRfidLoginSession);
router.post("/rfid-session/close", closeRfidLoginSession);

router.post("/forgot-password", otpLimiter, requestPasswordReset);
router.post("/verify-reset-otp", otpLimiter, verifyResetOtp);
router.post("/reset-password", otpLimiter, resetPassword);
module.exports = router;
