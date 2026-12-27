/**
 * HTML + plain-text email templates for the UCSMGY Integrated Library System.
 * Keep all dynamic values escaped before inserting them into HTML.
 */

const APP_NAME = "UCSMGY Integrated Library System";
const LIBRARY_NAME = "University of Computer Studies, Magway";

function getAppUrl() {
  return String(process.env.PUBLIC_APP_URL || "https://ils.ucsmgy.com")
    .trim()
    .replace(/\/+$/, "");
}

function getSupportEmail() {
  return String(
    process.env.LIBRARY_SUPPORT_EMAIL || "magway.computer@gmail.com",
  ).trim();
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeText(value) {
  return String(value ?? "");
}

function formatDate(value) {
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) return "";
  return date
    .toLocaleString("en-GB", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
      timeZone: "Asia/Yangon",
    })
    .replace(/\b(am|pm)\b/gi, (m) => m.toUpperCase());
}

function renderButton(href, label, background = "#4f46e5") {
  return `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin: 24px 0 8px;">
      <tr>
        <td style="border-radius: 10px; background-color: ${background};">
          <a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer"
             style="display: inline-block; padding: 12px 22px; font-family: Arial, Helvetica, sans-serif; font-size: 14px; font-weight: 700; color: #ffffff; text-decoration: none; border-radius: 10px;">
            ${escapeHtml(label)}
          </a>
        </td>
      </tr>
    </table>`;
}

/**
 * Wraps body HTML into a responsive, email-client-friendly layout.
 */
function renderLayout({ preheader, eyebrow, title, bodyHtml }) {
  const appUrl = getAppUrl();
  const supportEmail = getSupportEmail();
  const safePreheader = escapeHtml(preheader || title);
  const logoUrl = `${appUrl}/ucsmgy-logo-remake.png`;

  return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="x-apple-disable-message-reformatting" />
  <title>${escapeHtml(title)}</title>
</head>
<body style="margin: 0; padding: 0; background-color: #f1f5f9; -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%;">
  <div style="display: none; max-height: 0; overflow: hidden; opacity: 0; color: transparent;">
    ${safePreheader}
  </div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color: #f1f5f9; padding: 24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width: 600px; background-color: #ffffff; border-radius: 16px; overflow: hidden; border: 1px solid #e2e8f0;">
          <tr>
            <td style="background-color: #1e1b4b; background-image: linear-gradient(135deg, #1e1b4b 0%, #312e81 55%, #4338ca 100%); padding: 26px 28px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td width="52" valign="middle" style="width: 52px;">
                    <div style="width: 44px; height: 44px; border-radius: 12px; background-color: #ffffff; text-align: center; line-height: 44px; overflow: hidden;">
                      <img src="${escapeHtml(logoUrl)}" alt="UCSMGY" width="36" height="36" style="width: 36px; height: 36px; object-fit: contain; vertical-align: middle; margin-top: 4px;" />
                    </div>
                  </td>
                  <td valign="middle" style="padding-left: 12px; font-family: Arial, Helvetica, sans-serif;">
                    <div style="font-size: 16px; font-weight: 700; color: #ffffff; line-height: 1.3;">${escapeHtml(APP_NAME)}</div>
                    <div style="font-size: 11px; font-weight: 600; color: #c7d2fe; letter-spacing: 0.08em; text-transform: uppercase; margin-top: 2px;">${escapeHtml(LIBRARY_NAME)}</div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding: 30px 28px 24px; font-family: Arial, Helvetica, sans-serif; color: #0f172a;">
              ${
                eyebrow
                  ? `<div style="font-size: 11px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: #4f46e5; margin-bottom: 8px;">${escapeHtml(eyebrow)}</div>`
                  : ""
              }
              <h1 style="margin: 0 0 16px; font-size: 22px; line-height: 1.3; font-weight: 700; color: #0f172a;">${escapeHtml(title)}</h1>
              <div style="font-size: 14px; line-height: 1.7; color: #334155;">
                ${bodyHtml}
              </div>
            </td>
          </tr>
          <tr>
            <td style="padding: 18px 28px 24px; border-top: 1px solid #e2e8f0; font-family: Arial, Helvetica, sans-serif; font-size: 12px; line-height: 1.6; color: #64748b;">
              <p style="margin: 0 0 6px;">This is an automated message from ${escapeHtml(APP_NAME)}. Please do not reply directly to this email if it was sent from an unmonitored mailbox.</p>
              <p style="margin: 0 0 6px;">Need help? Contact the UCSMGY Library at <a href="mailto:${escapeHtml(supportEmail)}" style="color: #4f46e5; text-decoration: underline;">${escapeHtml(supportEmail)}</a> or visit the library counter.</p>
              <p style="margin: 0;">&copy; ${new Date().getFullYear()} UCSMGY Library &middot; ${escapeHtml(LIBRARY_NAME)}</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function renderInfoBox(rowsHtml) {
  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin: 16px 0; background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px;">
      <tr>
        <td style="padding: 14px 16px; font-family: Arial, Helvetica, sans-serif; font-size: 13px; line-height: 1.7; color: #334155;">
          ${rowsHtml}
        </td>
      </tr>
    </table>`;
}

function buildOtpEmail({ otp, expiresMinutes = 10, identifier }) {
  const appUrl = getAppUrl();
  const deletionUrl = `${appUrl}/delete-account`;
  const securityUrl = `${appUrl}/privacy-policy`;
  const safeOtp = escapeHtml(otp);
  const safeIdentifier = identifier ? escapeHtml(identifier) : "";
  const subject = `Your ${APP_NAME} verification code`;
  const text = [
    `${APP_NAME} — Email Verification`,
    "",
    `Your 6-digit verification code is: ${escapeText(otp)}`,
    "",
    `This code expires in ${expiresMinutes} minutes. It can be used only once.`,
    identifier
      ? `Requested for account identifier: ${escapeText(identifier)}`
      : "",
    "",
    "If you did not request this code, you can safely ignore this email. Never share this code with anyone, including library staff.",
    "",
    `Account deletion page: ${deletionUrl}`,
    `Privacy Policy: ${securityUrl}`,
    "",
    `Need help? Contact ${getSupportEmail()} or the UCSMGY Library counter.`,
  ]
    .filter((line) => line !== null)
    .join("\n");

  const html = renderLayout({
    preheader: `Your verification code is ${otp}. It expires in ${expiresMinutes} minutes.`,
    eyebrow: "Email verification",
    title: "Verify your email address",
    bodyHtml: `
      <p style="margin: 0 0 12px;">Use the one-time verification code below to continue with your UCSMGY Library account deletion request.</p>
      ${
        safeIdentifier
          ? `<p style="margin: 0 0 4px; font-size: 13px; color: #64748b;">Account identifier: <strong style="color: #0f172a;">${safeIdentifier}</strong></p>`
          : ""
      }
      <div style="margin: 20px 0; padding: 20px 16px; text-align: center; background-color: #eef2ff; border: 1px solid #c7d2fe; border-radius: 14px;">
        <div style="font-size: 11px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: #4338ca; margin-bottom: 8px;">Your verification code</div>
        <div style="font-family: 'Courier New', Courier, monospace; font-size: 34px; line-height: 1.2; font-weight: 700; letter-spacing: 10px; color: #1e1b4b;">${safeOtp}</div>
        <div style="margin-top: 10px; font-size: 12px; color: #475569;">Expires in <strong>${Number(expiresMinutes)} minutes</strong> &middot; single use</div>
      </div>
      <p style="margin: 0 0 12px;">Enter this code on the Account Deletion page to verify your email and submit your request.</p>
      ${renderButton(deletionUrl, "Open Account Deletion Page")}
      <p style="margin: 16px 0 0; font-size: 12px; line-height: 1.6; color: #64748b;">
        If you did not request this code, no action is needed. You can safely ignore this email. For your security, never share this code with anyone, including library staff.
      </p>`,
  });

  return { subject, html, text };
}

function buildDeletionRequestReceivedEmail({
  requestId,
  identifier,
  reason,
  submittedAt,
}) {
  const appUrl = getAppUrl();
  const safeRequestId = escapeHtml(requestId);
  const safeIdentifier = escapeHtml(identifier || "");
  const safeReason = reason ? escapeHtml(reason) : "";
  const submitted = formatDate(submittedAt);
  const subject = `Account deletion request received — ${requestId}`;

  const text = [
    `${APP_NAME} — Account Deletion Request Received`,
    "",
    "We received your account deletion request.",
    "",
    `Request ID: ${escapeText(requestId)}`,
    identifier ? `Account identifier: ${escapeText(identifier)}` : null,
    submitted ? `Submitted: ${escapeText(submitted)}` : null,
    "",
    "What happens next:",
    "1. The UCSMGY Library team will review your request and verify the account details.",
    "2. Requests are reviewed and processed within 7 business days.",
    "3. We will email you again once your request is approved or rejected.",
    "",
    "Important: If your account has unreturned library books or unsettled fines, you must clear them with the library before final deletion. Outstanding items may cause the request to be put on hold or rejected.",
    "If approved, your account profile, login credentials, and push notification (FCM) tokens will be permanently deleted. De-identified circulation and financial records may be retained as described in the Privacy Policy.",
    "",
    `Privacy Policy: ${appUrl}/privacy-policy`,
    `Account Deletion page: ${appUrl}/delete-account`,
    `Need help? Contact ${getSupportEmail()} or the UCSMGY Library counter.`,
    "",
    "Please keep your Request ID for future reference.",
  ]
    .filter((line) => line !== null)
    .join("\n");

  const detailRows = [
    `<div><span style="color: #64748b;">Request ID:</span> <strong style="color: #0f172a; font-family: 'Courier New', Courier, monospace;">${safeRequestId}</strong></div>`,
    safeIdentifier
      ? `<div><span style="color: #64748b;">Account identifier:</span> <strong style="color: #0f172a;">${safeIdentifier}</strong></div>`
      : "",
    submitted
      ? `<div><span style="color: #64748b;">Submitted:</span> ${escapeHtml(submitted)}</div>`
      : "",
    safeReason
      ? `<div style="margin-top: 6px;"><span style="color: #64748b;">Reason provided:</span><br />${safeReason}</div>`
      : "",
  ]
    .filter(Boolean)
    .join("");

  const html = renderLayout({
    preheader: `Your account deletion request (${requestId}) was received. We review requests within 7 business days.`,
    eyebrow: "Account deletion",
    title: "We received your deletion request",
    bodyHtml: `
      <p style="margin: 0 0 12px;">Thank you for contacting ${escapeHtml(APP_NAME)}. Your request has been recorded and will be reviewed by the UCSMGY Library team.</p>
      ${renderInfoBox(detailRows)}
      <p style="margin: 0 0 8px; font-weight: 700; color: #0f172a;">What happens next</p>
      <ol style="margin: 0 0 14px; padding-left: 20px;">
        <li style="margin-bottom: 6px;">Our team reviews your request and verifies the account details.</li>
        <li style="margin-bottom: 6px;">Requests are reviewed and processed within <strong>7 business days</strong>.</li>
        <li>We will email you again once your request is approved or rejected.</li>
      </ol>
      <div style="margin: 16px 0; padding: 14px 16px; background-color: #fffbeb; border: 1px solid #fde68a; border-radius: 12px; font-size: 13px; line-height: 1.65; color: #78350f;">
        <strong>Important:</strong> Accounts with unreturned library books or unsettled fines must clear them with the library before final deletion. Outstanding items may place your request on hold or lead to rejection.
      </div>
      <p style="margin: 0 0 12px; font-size: 13px; color: #475569;">If approved, your account profile, login credentials, and push notification (FCM) tokens will be permanently deleted. De-identified circulation and financial records may be retained as described in our Privacy Policy.</p>
      ${renderButton(`${appUrl}/privacy-policy`, "Read our Privacy Policy", "#334155")}
      <p style="margin: 8px 0 0; font-size: 12px; color: #64748b;">Please keep your Request ID for future reference. Need help? Contact <a href="mailto:${escapeHtml(getSupportEmail())}" style="color: #4f46e5;">${escapeHtml(getSupportEmail())}</a> or visit the library counter.</p>`,
  });

  return { subject, html, text };
}

function buildDeletionApprovedEmail({ requestId, identifier, processedAt }) {
  const appUrl = getAppUrl();
  const safeRequestId = escapeHtml(requestId || "");
  const safeIdentifier = escapeHtml(identifier || "");
  const processed = formatDate(processedAt);
  const subject = "Your UCSMGY Library account deletion request was approved";

  const text = [
    `${APP_NAME} — Account Deletion Approved`,
    "",
    "Your account deletion request has been approved and completed.",
    "",
    requestId ? `Request ID: ${escapeText(requestId)}` : null,
    identifier ? `Account identifier: ${escapeText(identifier)}` : null,
    processed ? `Processed on: ${escapeText(processed)}` : null,
    "",
    "The following have been permanently deleted:",
    "- Your account and profile details (name, contact fields, profile photo, and linked student/staff profile records)",
    "- Your login credentials and active sign-in sessions",
    "- Your push notification (FCM) tokens and registered devices",
    "- Personal auxiliary records such as reservations, bookmarks, notifications, reviews, and password reset records",
    "",
    "This action is permanent and the deleted account cannot be restored.",
    "",
    "Some de-identified circulation, fine, and receipt records may be retained for financial reconciliation, audit integrity, and library statistical reporting as described in our Privacy Policy. These records are not linked to a usable account.",
    "",
    `Privacy Policy: ${appUrl}/privacy-policy`,
    `Need help? Contact ${getSupportEmail()} or the UCSMGY Library counter.`,
  ]
    .filter((line) => line !== null)
    .join("\n");

  const detailRows = [
    safeRequestId
      ? `<div><span style="color: #64748b;">Request ID:</span> <strong style="color: #0f172a; font-family: 'Courier New', Courier, monospace;">${safeRequestId}</strong></div>`
      : "",
    safeIdentifier
      ? `<div><span style="color: #64748b;">Account identifier:</span> <strong style="color: #0f172a;">${safeIdentifier}</strong></div>`
      : "",
    processed
      ? `<div><span style="color: #64748b;">Processed on:</span> ${escapeHtml(processed)}</div>`
      : "",
  ]
    .filter(Boolean)
    .join("");

  const html = renderLayout({
    preheader:
      "Your UCSMGY Library account deletion request has been approved and completed.",
    eyebrow: "Account deletion approved",
    title: "Your account has been permanently deleted",
    bodyHtml: `
      <p style="margin: 0 0 12px;">Your account deletion request has been approved and completed. This email confirms that the following data has been permanently deleted:</p>
      <ul style="margin: 0 0 14px; padding-left: 20px;">
        <li style="margin-bottom: 6px;"><strong>Account profile:</strong> display name, contact fields, profile photo, and linked student/staff profile details</li>
        <li style="margin-bottom: 6px;"><strong>Login credentials:</strong> password and active sign-in sessions</li>
        <li style="margin-bottom: 6px;"><strong>Push notification (FCM) tokens:</strong> all registered devices removed</li>
        <li>Personal auxiliary records such as reservations, bookmarks, notifications, reviews, and password reset records</li>
      </ul>
      ${detailRows ? renderInfoBox(detailRows) : ""}
      <div style="margin: 16px 0; padding: 14px 16px; background-color: #ecfdf5; border: 1px solid #a7f3d0; border-radius: 12px; font-size: 13px; line-height: 1.65; color: #065f46;">
        <strong>This action is permanent.</strong> Your deleted account and credentials cannot be restored.
      </div>
      <p style="margin: 0 0 12px; font-size: 13px; color: #475569;">Some de-identified circulation, fine, and receipt records may be retained for financial reconciliation, audit integrity, and library statistical reporting as described in our Privacy Policy. These records are not linked to a usable account.</p>
      ${renderButton(`${appUrl}/privacy-policy`, "Read our Privacy Policy", "#334155")}
      <p style="margin: 8px 0 0; font-size: 12px; color: #64748b;">Need help? Contact <a href="mailto:${escapeHtml(getSupportEmail())}" style="color: #4f46e5;">${escapeHtml(getSupportEmail())}</a> or visit the UCSMGY Library counter.</p>`,
  });

  return { subject, html, text };
}

function buildDeletionRejectedEmail({
  requestId,
  identifier,
  reason,
  processedAt,
}) {
  const appUrl = getAppUrl();
  const safeRequestId = escapeHtml(requestId || "");
  const safeIdentifier = escapeHtml(identifier || "");
  const rejectionReason =
    String(reason || "").trim() ||
    "The account details provided did not match our records or the request could not be verified.";
  const safeReason = escapeHtml(rejectionReason);
  const processed = formatDate(processedAt);
  const supportEmail = getSupportEmail();
  const subject = "Update on your UCSMGY Library account deletion request";

  const text = [
    `${APP_NAME} — Account Deletion Request Not Approved`,
    "",
    "We reviewed your account deletion request, but we were unable to approve it at this time.",
    "",
    requestId ? `Request ID: ${escapeText(requestId)}` : null,
    identifier ? `Account identifier: ${escapeText(identifier)}` : null,
    processed ? `Reviewed on: ${escapeText(processed)}` : null,
    "",
    "Reason from the library administrator:",
    escapeText(rejectionReason),
    "",
    "Common reasons include:",
    "- Active unreturned library books or unsettled fines",
    "- Account identifier or contact details that do not match our records",
    "- Missing or unclear ownership verification",
    "",
    "What you can do next:",
    "1. Visit the UCSMGY Library counter to return any borrowed books and settle outstanding fines.",
    "2. Ask library staff to verify or update your account details if they are incorrect.",
    "3. Once the issue is resolved, you may submit a new account deletion request.",
    "",
    `Account Deletion page: ${appUrl}/delete-account`,
    `Privacy Policy: ${appUrl}/privacy-policy`,
    `Questions? Contact ${supportEmail} or speak with library staff at the UCSMGY Library counter.`,
  ]
    .filter((line) => line !== null)
    .join("\n");

  const detailRows = [
    safeRequestId
      ? `<div><span style="color: #64748b;">Request ID:</span> <strong style="color: #0f172a; font-family: 'Courier New', Courier, monospace;">${safeRequestId}</strong></div>`
      : "",
    safeIdentifier
      ? `<div><span style="color: #64748b;">Account identifier:</span> <strong style="color: #0f172a;">${safeIdentifier}</strong></div>`
      : "",
    processed
      ? `<div><span style="color: #64748b;">Reviewed on:</span> ${escapeHtml(processed)}</div>`
      : "",
  ]
    .filter(Boolean)
    .join("");

  const html = renderLayout({
    preheader:
      "Your UCSMGY Library account deletion request could not be approved. See the administrator's reason inside.",
    eyebrow: "Account deletion update",
    title: "Your deletion request was not approved",
    bodyHtml: `
      <p style="margin: 0 0 12px;">We reviewed your account deletion request, but we were unable to approve it at this time. Your account has <strong>not</strong> been deleted.</p>
      ${detailRows ? renderInfoBox(detailRows) : ""}
      <div style="margin: 16px 0; padding: 16px; background-color: #fef2f2; border: 1px solid #fecaca; border-radius: 12px;">
        <div style="font-size: 11px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: #b91c1c; margin-bottom: 6px;">Reason from the library administrator</div>
        <div style="font-size: 14px; line-height: 1.65; color: #7f1d1d; white-space: pre-wrap;">${safeReason}</div>
      </div>
      <p style="margin: 0 0 8px; font-weight: 700; color: #0f172a;">Common reasons include</p>
      <ul style="margin: 0 0 14px; padding-left: 20px;">
        <li style="margin-bottom: 5px;">Active unreturned library books or unsettled fines</li>
        <li style="margin-bottom: 5px;">Account identifier or contact details that do not match our records</li>
        <li>Missing or unclear ownership verification</li>
      </ul>
      <p style="margin: 0 0 8px; font-weight: 700; color: #0f172a;">What you can do next</p>
      <ol style="margin: 0 0 14px; padding-left: 20px;">
        <li style="margin-bottom: 6px;">Visit the <strong>UCSMGY Library counter</strong> to return any borrowed books and settle outstanding fines.</li>
        <li style="margin-bottom: 6px;">Ask library staff to verify or update your account details if they are incorrect.</li>
        <li>Once the issue is resolved, you may submit a new account deletion request.</li>
      </ol>
      ${renderButton(`${appUrl}/delete-account`, "Submit a New Request", "#334155")}
      <p style="margin: 8px 0 0; font-size: 12px; color: #64748b;">Questions? Contact <a href="mailto:${escapeHtml(supportEmail)}" style="color: #4f46e5;">${escapeHtml(supportEmail)}</a> or speak with library staff at the UCSMGY Library counter.</p>`,
  });

  return { subject, html, text };
}

module.exports = {
  escapeHtml,
  formatDate,
  buildOtpEmail,
  buildDeletionRequestReceivedEmail,
  buildDeletionApprovedEmail,
  buildDeletionRejectedEmail,
};
