/**
 * Reusable transactional mail service configured for Spacemail SMTP.
 *
 * Required environment variables:
 *   SMTP_HOST   e.g. mail.spacemail.com
 *   SMTP_PORT   e.g. 465 (SSL/TLS) or 587 (STARTTLS)
 *   SMTP_SECURE "true" for port 465, "false" for port 587
 *   SMTP_USER   mailbox address, e.g. noreply@ils.ucsmgy.com
 *   SMTP_PASS   mailbox password (never commit real credentials)
 *   SMTP_FROM   e.g. "UCSMGY Integrated Library System <noreply@ils.ucsmgy.com>"
 */

const nodemailer = require("nodemailer");
const templates = require("../utils/emailTemplates");

const DEFAULT_HOST = "mail.spacemail.com";
const DEFAULT_PORT = 465;

let cachedTransporter = null;
let cachedTransportKey = "";

function parseBool(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return fallback;
}

function getMailConfig() {
  const host = String(process.env.SMTP_HOST || DEFAULT_HOST).trim();
  const parsedPort = Number.parseInt(process.env.SMTP_PORT, 10);
  const port = Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : DEFAULT_PORT;
  const secure = parseBool(process.env.SMTP_SECURE, port === 465);
  const user = String(process.env.SMTP_USER || "").trim();
  const pass = String(process.env.SMTP_PASS || "");
  const from =
    String(process.env.SMTP_FROM || "").trim() ||
    (user ? `UCSMGY Integrated Library System <${user}>` : "");

  return { host, port, secure, user, pass, from };
}

function isMailConfigured() {
  const cfg = getMailConfig();
  return Boolean(cfg.host && cfg.port && cfg.user && cfg.pass && cfg.from);
}

function getTransporter() {
  const cfg = getMailConfig();
  if (!isMailConfigured()) {
    const err = new Error(
      "Email service is not configured. Please set SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS, and SMTP_FROM.",
    );
    err.status = 503;
    err.appCode = "MAIL_NOT_CONFIGURED";
    throw err;
  }

  const key = [cfg.host, cfg.port, cfg.secure, cfg.user, cfg.pass, cfg.from].join("|");
  if (!cachedTransporter || cachedTransportKey !== key) {
    cachedTransporter = nodemailer.createTransport({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure,
      // Spacemail supports implicit TLS on 465 and STARTTLS on 587.
      requireTLS: !cfg.secure && cfg.port === 587,
      auth: {
        user: cfg.user,
        pass: cfg.pass,
      },
      tls: {
        minVersion: "TLSv1.2",
      },
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
      socketTimeout: 30_000,
    });
    cachedTransportKey = key;
  }
  return cachedTransporter;
}

/**
 * Low-level send helper. Accepts html and/or text bodies.
 */
async function sendMail({ to, subject, html, text, replyTo }) {
  const recipients = Array.isArray(to) ? to : [to];
  const cleaned = [
    ...new Set(
      recipients
        .map((value) => String(value || "").trim())
        .filter(Boolean),
    ),
  ];
  if (!cleaned.length) {
    const err = new Error("At least one email recipient is required.");
    err.status = 400;
    err.appCode = "MAIL_RECIPIENT_REQUIRED";
    throw err;
  }

  const cfg = getMailConfig();
  const transporter = getTransporter();
  const info = await transporter.sendMail({
    from: cfg.from,
    to: cleaned.join(", "),
    subject,
    text: text || "",
    html: html || undefined,
    ...(replyTo ? { replyTo } : {}),
  });

  return {
    messageId: info.messageId || null,
    accepted: info.accepted || [],
    rejected: info.rejected || [],
    response: info.response || null,
  };
}

async function sendOtpEmail({ to, otp, expiresMinutes = 10, identifier }) {
  const content = templates.buildOtpEmail({
    otp,
    expiresMinutes,
    identifier,
  });
  return sendMail({ to, ...content });
}

async function sendDeletionRequestReceivedEmail({
  to,
  requestId,
  identifier,
  reason,
  submittedAt,
}) {
  const content = templates.buildDeletionRequestReceivedEmail({
    requestId,
    identifier,
    reason,
    submittedAt,
  });
  return sendMail({ to, ...content });
}

async function sendDeletionApprovedEmail({
  to,
  requestId,
  identifier,
  processedAt,
}) {
  const content = templates.buildDeletionApprovedEmail({
    requestId,
    identifier,
    processedAt,
  });
  return sendMail({ to, ...content });
}

async function sendDeletionRejectedEmail({
  to,
  requestId,
  identifier,
  reason,
  processedAt,
}) {
  const content = templates.buildDeletionRejectedEmail({
    requestId,
    identifier,
    reason,
    processedAt,
  });
  return sendMail({ to, ...content });
}

module.exports = {
  getMailConfig,
  isMailConfigured,
  sendMail,
  sendOtpEmail,
  sendDeletionRequestReceivedEmail,
  sendDeletionApprovedEmail,
  sendDeletionRejectedEmail,
};
