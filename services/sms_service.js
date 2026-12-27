/**
 * Account deletion SMS notifications via the project's existing SMSPoh client.
 *
 * Required environment variables (already used by the phone OTP flow):
 *   SMSPOH_API_KEY
 *   SMSPOH_API_SECRET
 *   SMSPOH_SENDER
 *
 * All messages are concise English SMS suitable for Myanmar mobile numbers.
 * Delivery failures are wrapped in a safe 502 error so internal configuration
 * details are never exposed to public API callers.
 */

const { sendSms } = require("../utils/smspoh");

const MAX_REASON_LENGTH = 120;

function truncate(value, maxLength) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  if (text.length <= maxLength) return text;
  return `${text.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

function wrapDeliveryError(err) {
  const wrapped = new Error(
    "Could not send SMS right now. Please try again later.",
  );
  wrapped.status = 502;
  wrapped.appCode = "SMS_DELIVERY_FAILED";
  wrapped.cause = err;
  return wrapped;
}

async function deliver(phone, message, refPrefix, context) {
  try {
    return await sendSms(phone, message, refPrefix);
  } catch (err) {
    console.error(
      `SMSPoh ${context} SMS failed:`,
      err?.message || err,
    );
    throw wrapDeliveryError(err);
  }
}

async function sendDeletionOtpSms({ to, otp, expiresMinutes = 10 }) {
  const message = `UCSMGY Library: ${otp} is your account deletion verification code. It expires in ${expiresMinutes} minutes. Never share this code with anyone.`;
  return deliver(to, message, "acctdel_otp", "OTP");
}

async function sendDeletionRequestReceivedSms({ to, requestId }) {
  const message = `UCSMGY Library: We received your account deletion request. Request ID: ${requestId}. We review requests within 7 business days.`;
  return deliver(to, message, "acctdel_recv", "request received");
}

async function sendDeletionApprovedSms({ to, requestId }) {
  const message = `UCSMGY Library: Your account deletion request (${requestId}) was approved and your account has been permanently deleted.`;
  return deliver(to, message, "acctdel_ok", "approval");
}

async function sendDeletionRejectedSms({ to, requestId, reason }) {
  const safeReason =
    truncate(reason, MAX_REASON_LENGTH) ||
    "Please contact the library counter for details.";
  const message = `UCSMGY Library: Your account deletion request (${requestId}) was not approved. Reason: ${safeReason} Contact the library counter for help.`;
  return deliver(to, message, "acctdel_rej", "rejection");
}

module.exports = {
  sendDeletionOtpSms,
  sendDeletionRequestReceivedSms,
  sendDeletionApprovedSms,
  sendDeletionRejectedSms,
};
