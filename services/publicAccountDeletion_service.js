const AccountDeletionRequest = require("../models/accountDeletionRequest_model");
const otpService = require("./accountDeletionOtp_service");
const mailService = require("./mail_service");
const smsService = require("./sms_service");
const { maskEmail, maskPhone } = require("../utils/privacy");
const { normalizeLocalPhone } = require("../utils/smspoh");

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PROCESSING_TIMELINE = "7 business days";
const INVALID_PHONE_MESSAGE =
  "Please enter a valid Myanmar phone number (for example, 09xxxxxxxxx or +959xxxxxxxxx). SMS verification supports Myanmar phone numbers only — international users please select Email instead.";
const EMPTY_PHONE_MESSAGE =
  "Please enter your Myanmar phone number (for example, 09xxxxxxxxx or +959xxxxxxxxx). International users please select Email instead.";

function httpError(message, status, appCode) {
  const err = new Error(message);
  err.status = status;
  if (appCode) err.appCode = appCode;
  return err;
}

function normalizeIdentifier(raw) {
  if (typeof raw !== "string") {
    throw httpError(
      "Please enter your username or student ID.",
      400,
      "VALIDATION_ERROR",
    );
  }
  const identifier = raw.trim();
  if (!identifier) {
    throw httpError(
      "Please enter your username or student ID.",
      400,
      "VALIDATION_ERROR",
    );
  }
  if (identifier.length > 120) {
    throw httpError(
      "Username or student ID must be 120 characters or fewer.",
      400,
      "VALIDATION_ERROR",
    );
  }
  return identifier;
}

function normalizeContactEmail(raw) {
  if (typeof raw !== "string") {
    throw httpError(
      "Please enter a valid contact email address.",
      400,
      "VALIDATION_ERROR",
    );
  }
  const email = raw.trim().toLowerCase();
  if (!email || email.length > 254 || !EMAIL_REGEX.test(email)) {
    throw httpError(
      "Please enter a valid contact email address.",
      400,
      "VALIDATION_ERROR",
    );
  }
  return email;
}

function normalizeContactPhone(raw) {
  if (
    raw === undefined ||
    raw === null ||
    (typeof raw === "string" && raw.trim() === "")
  ) {
    throw httpError(EMPTY_PHONE_MESSAGE, 400, "VALIDATION_ERROR");
  }
  if (typeof raw !== "string") {
    throw httpError(INVALID_PHONE_MESSAGE, 400, "VALIDATION_ERROR");
  }
  // Reuse the project's SMSPoh Myanmar normalization/validation helper.
  const phone = normalizeLocalPhone(raw);
  if (!phone) {
    throw httpError(INVALID_PHONE_MESSAGE, 400, "VALIDATION_ERROR");
  }
  return phone;
}

function hasText(value) {
  return value !== undefined && value !== null && String(value).trim() !== "";
}

/**
 * Resolve the requested contact channel from the request body.
 *
 * Accepted shapes:
 *   { contactType: "EMAIL", contactEmail }
 *   { contactType: "PHONE", contactPhone }
 *   { contactEmail }                              (legacy default)
 *   { contactPhone }                              (implies PHONE)
 *   { contact }                                   (alias; type inferred if omitted)
 *   { contactType, contact: value }               (alias mapped to channel)
 */
function resolveContact(body = {}) {
  let contactType = null;
  if (hasText(body.contactType)) {
    const normalized = String(body.contactType).trim().toUpperCase();
    if (normalized !== "EMAIL" && normalized !== "PHONE") {
      throw httpError(
        "Contact method must be EMAIL or PHONE.",
        400,
        "VALIDATION_ERROR",
      );
    }
    contactType = normalized;
  }

  const emailProvided = hasText(body.contactEmail);
  const phoneProvided = hasText(body.contactPhone);
  const aliasProvided = hasText(body.contact);

  if (!contactType) {
    if (phoneProvided && !emailProvided) {
      contactType = "PHONE";
    } else if (emailProvided) {
      contactType = "EMAIL";
    } else if (aliasProvided) {
      contactType = String(body.contact).includes("@") ? "EMAIL" : "PHONE";
    } else {
      // Preserve the legacy default (email validation error message).
      contactType = "EMAIL";
    }
  }

  if (contactType === "EMAIL") {
    const source = emailProvided
      ? body.contactEmail
      : aliasProvided
        ? body.contact
        : body.contactEmail;
    const email = normalizeContactEmail(source);
    return { type: "EMAIL", email, phone: null };
  }

  const source = phoneProvided
    ? body.contactPhone
    : aliasProvided
      ? body.contact
      : body.contactPhone;
  const phone = normalizeContactPhone(source);
  return { type: "PHONE", email: null, phone };
}

function normalizeOtp(raw) {
  const otp = typeof raw === "string" ? raw.trim() : String(raw ?? "").trim();
  if (!/^\d{6}$/.test(otp)) {
    throw httpError(
      "Please enter the 6-digit verification code.",
      400,
      "OTP_INVALID_FORMAT",
    );
  }
  return otp;
}

function normalizeReason(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") {
    throw httpError("Reason must be text.", 400, "VALIDATION_ERROR");
  }
  const reason = raw.trim();
  if (reason.length > 500) {
    throw httpError(
      "Reason must be 500 characters or fewer.",
      400,
      "VALIDATION_ERROR",
    );
  }
  return reason || null;
}

/**
 * Step 1: validate the contact channel, rate-limit, generate and deliver a
 * 6-digit OTP (email via Spacemail or SMS via SMSPoh). Never checks or reveals
 * whether the identifier belongs to a user.
 */
async function sendOtp(body = {}) {
  const identifier = normalizeIdentifier(body.identifier);
  const contact = resolveContact(body);

  const result = await otpService.issueOtp({
    identifier,
    contactType: contact.type,
    contactEmail: contact.email,
    contactPhone: contact.phone,
    sendCode: async (otp) => {
      if (contact.type === "PHONE") {
        await smsService.sendDeletionOtpSms({
          to: contact.phone,
          otp,
          expiresMinutes: 10,
        });
      } else {
        await mailService.sendOtpEmail({
          to: contact.email,
          otp,
          expiresMinutes: 10,
          identifier,
        });
      }
    },
  });

  return {
    contact_type: contact.type,
    cooldown_seconds: result.cooldownSeconds,
    expires_in_seconds: result.expiresInSeconds,
  };
}

/**
 * Step 2: verify the OTP (invalidating it on success), create the unified
 * deletion request as PENDING / WEB_PUBLIC, send the request-received
 * confirmation via the chosen channel, and return a generic response that
 * never reveals account existence.
 */
async function submitRequest(body = {}) {
  const identifier = normalizeIdentifier(body.identifier);
  const contact = resolveContact(body);
  const otp = normalizeOtp(body.otp);
  const reason = normalizeReason(body.reason);

  await otpService.verifyOtp({
    identifier,
    contactType: contact.type,
    contactEmail: contact.email,
    contactPhone: contact.phone,
    otp,
  });

  const now = new Date();
  const request = await AccountDeletionRequest.create({
    user_id: null,
    source: "WEB_PUBLIC",
    identifier,
    contactType: contact.type,
    contactEmail: contact.email ?? null,
    contactPhone: contact.phone ?? null,
    reason,
    status: "PENDING",
    clearance_snapshot: {
      active_loans_count: 0,
      unpaid_fines_amount: 0,
      checked_at: now,
    },
  });

  const requestId = String(request._id);

  if (contact.type === "PHONE") {
    try {
      await smsService.sendDeletionRequestReceivedSms({
        to: contact.phone,
        requestId,
        identifier,
      });
    } catch (err) {
      // The request is already saved; do not fail the submission because a
      // confirmation SMS could not be delivered. Log with masked recipient.
      console.error(
        `Failed to send deletion request received SMS to ${maskPhone(contact.phone)}:`,
        err.message,
      );
    }
  } else {
    try {
      await mailService.sendDeletionRequestReceivedEmail({
        to: contact.email,
        requestId,
        identifier,
        reason,
        submittedAt: request.created_at || now,
      });
    } catch (err) {
      // The request is already saved; do not fail the submission because a
      // notification email could not be delivered. Log with masked recipient.
      console.error(
        `Failed to send deletion request received email to ${maskEmail(contact.email)}:`,
        err.message,
      );
    }
  }

  return {
    contact_type: contact.type,
    request_id: requestId,
    status: "PENDING",
    processing_timeframe: PROCESSING_TIMELINE,
  };
}

module.exports = {
  PROCESSING_TIMELINE,
  sendOtp,
  submitRequest,
};
