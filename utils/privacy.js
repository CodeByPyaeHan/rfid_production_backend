/**
 * Privacy helpers for masking contact details in completed deletion logs.
 */

function maskEmail(email) {
  const raw = String(email || "").trim();
  if (!raw) return null;
  const at = raw.lastIndexOf("@");
  if (at <= 0 || at === raw.length - 1) return "***";
  const local = raw.slice(0, at);
  const domain = raw.slice(at + 1);
  const first = local.slice(0, 1);
  return `${first}***@${domain}`;
}

/**
 * Mask a phone number while keeping the leading prefix and last 3 digits.
 * Examples:
 *   09123456789   -> 09******789
 *   +959123456789 -> +959******789
 */
function maskPhone(phone) {
  const raw = String(phone || "").trim();
  if (!raw) return null;
  const hasPlus = raw.startsWith("+");
  const digits = raw.replace(/\D/g, "");
  if (!digits) return "***";
  if (digits.length <= 4) return "***";

  if (hasPlus && digits.startsWith("959") && digits.length >= 10) {
    const stars = Math.max(3, digits.length - 6);
    return `+959${"*".repeat(stars)}${digits.slice(-3)}`;
  }

  let local = digits;
  if (local.startsWith("959")) local = `0${local.slice(2)}`;
  if (local.length <= 5) return `***${local.slice(-2)}`;
  return `${local.slice(0, 2)}${"*".repeat(local.length - 5)}${local.slice(-3)}`;
}

module.exports = { maskEmail, maskPhone };
