const asyncHandler = require("express-async-handler");
const service = require("../services/publicAccountDeletion_service");

function publicResponse(res, message, result) {
  return res.status(200).json({
    success: true,
    con: true,
    message,
    result,
  });
}

const sendOtp = asyncHandler(async (req, res) => {
  const result = await service.sendOtp(req.body || {});
  const message =
    result?.contact_type === "PHONE"
      ? "If the details are valid, a 6-digit verification code has been sent to your phone by SMS. The code expires in 10 minutes."
      : "If the details are valid, a 6-digit verification code has been sent to your email. The code expires in 10 minutes.";
  return publicResponse(res, message, result);
});

const submitRequest = asyncHandler(async (req, res) => {
  const result = await service.submitRequest(req.body || {});
  const message =
    result?.contact_type === "PHONE"
      ? "Your account deletion request has been submitted. A confirmation SMS has been sent to your phone."
      : "Your account deletion request has been submitted. A confirmation email has been sent to your contact email.";
  return publicResponse(res, message, result);
});

module.exports = {
  sendOtp,
  submitRequest,
};
