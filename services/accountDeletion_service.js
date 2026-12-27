const mongoose = require("mongoose");
const AccountDeletionRequest = require("../models/accountDeletionRequest_model");
const User = require("../models/user_model");
const Student = require("../models/student_model");
const Staff = require("../models/staff_model");
const RefreshSession = require("../models/refresh_session_model");
const PushDevice = require("../models/push_device_model");
const PasswordReset = require("../models/PasswordReset");
const Bookmark = require("../models/bookmark_model");
const Notification = require("../models/notification_model");
const Review = require("../models/review_model");
const ExternalLoanLog = require("../models/externalLoanLog_model");
const ScanLog = require("../models/scanLog_model");
const Receipt = require("../models/receipt_model");
const Circulation = require("../models/circulation_model");
const fineService = require("./fine_service");
const reservationService = require("./reservation_service");
const mailService = require("./mail_service");
const smsService = require("./sms_service");
const { withTransaction } = require("./transaction_service");
const { buildUserCardPayload } = require("../utils/rfidPayload");
const { removeUploadedFile } = require("../utils/safeUploadPath");
const { maskEmail, maskPhone } = require("../utils/privacy");
const { normalizeLocalPhone } = require("../utils/smspoh");
const { ENCODER } = require(`../${process.env.FACADE_PATH}`);

const ACTIVE_STATUSES = ["PENDING", "ON_HOLD"];
const DELETION_STATUSES = [
  "PENDING",
  "ON_HOLD",
  "COMPLETED",
  "REJECTED",
  "CANCELLED",
];
// Sources used by authenticated deletion requests (including legacy rows).
const AUTH_SOURCES = ["APP_AUTH", "APP", "WEB"];
const USER_SUMMARY_FIELDS =
  "username name email phone role status is_deleted profile_picture";

function httpError(message, status, appCode) {
  const err = new Error(message);
  err.status = status;
  if (appCode) err.appCode = appCode;
  return err;
}

function withSession(query, session) {
  return session ? query.session(session) : query;
}

async function saveWithSession(doc, session) {
  if (session) await doc.save({ session });
  else await doc.save();
}

function canonicalSource(source) {
  return source === "WEB_PUBLIC" ? "WEB_PUBLIC" : "APP_AUTH";
}

function legacySourceFor(r) {
  if (r.legacy_source === "APP" || r.legacy_source === "WEB") {
    return r.legacy_source;
  }
  if (r.source === "APP" || r.source === "WEB") return r.source;
  return "APP";
}

function emptyClearance() {
  return {
    active_loans_count: 0,
    unpaid_fines_amount: 0,
    can_delete_now: true,
  };
}

function escapeRegex(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getPhoneVariants(raw) {
  const cleaned = String(raw || "").replace(/[\s-]/g, "");
  if (!cleaned) return [];
  let local = cleaned;
  if (cleaned.startsWith("+959")) local = "0" + cleaned.slice(3);
  else if (cleaned.startsWith("959")) local = "0" + cleaned.slice(2);

  if (!/^09\d{7,9}$/.test(local)) return [];
  const intl = "95" + local.slice(1);
  return [local, intl, `+${intl}`];
}

/**
 * Resolve a user account from a public deletion identifier.
 * Supports username, registered email, phone (local/international variants),
 * student roll number, and staff national registration number.
 */
async function resolveUserByIdentifier(rawIdentifier) {
  const identifier = String(rawIdentifier || "").trim();
  if (!identifier) return null;
  const lower = identifier.toLowerCase();
  // Accept usernames typed with or without a leading "@".
  const usernameVariants = lower.startsWith("@")
    ? [lower, lower.slice(1)]
    : [lower, `@${lower}`];

  const or = [
    ...usernameVariants.map((username) => ({ username })),
    { email: lower },
  ];
  const phoneVariants = getPhoneVariants(identifier);
  if (phoneVariants.length) or.push({ phone: { $in: phoneVariants } });

  let user = await User.findOne({
    $or: or,
    is_deleted: { $ne: true },
  })
    .select("_id username email")
    .lean();
  if (user) return user;

  const exactRegex = new RegExp(`^\\s*${escapeRegex(identifier)}\\s*$`, "i");

  const student = await Student.findOne({ roll_number: exactRegex })
    .select("user_id")
    .lean();
  if (student?.user_id) {
    user = await User.findOne({
      _id: student.user_id,
      is_deleted: { $ne: true },
    })
      .select("_id username email")
      .lean();
    if (user) return user;
  }

  const staff = await Staff.findOne({ national_reg_no: exactRegex })
    .select("user_id")
    .lean();
  if (staff?.user_id) {
    user = await User.findOne({
      _id: staff.user_id,
      is_deleted: { $ne: true },
    })
      .select("_id username email")
      .lean();
    if (user) return user;
  }

  return null;
}

/**
 * Serialize a deletion request document.
 *
 * `options.legacySource` preserves the historical "APP" | "WEB" source value
 * returned by the existing authenticated mobile/portal endpoints.
 * `options.user` is an optional resolved user summary used for identifier /
 * contactEmail fallbacks on legacy rows.
 */
function serializeRequest(doc, options = {}) {
  if (!doc) return null;
  const r = typeof doc.toObject === "function" ? doc.toObject() : doc;
  const snap = r.clearance_snapshot || {};
  const user = options.user || null;
  const source = canonicalSource(r.source);
  const identifier = r.identifier ?? user?.username ?? null;
  const contactEmail = r.contactEmail ?? user?.email ?? null;
  const contactPhone = r.contactPhone ?? null;
  const contactType =
    r.contactType === "PHONE" || r.contactType === "EMAIL"
      ? r.contactType
      : contactPhone
        ? "PHONE"
        : contactEmail
          ? "EMAIL"
          : null;
  return {
    _id: r._id,
    request_id: r._id ? String(r._id) : null,
    user_id: r.user_id ?? null,
    source: options.legacySource ? legacySourceFor(r) : source,
    identifier,
    contactType,
    contactEmail,
    contactPhone,
    status: r.status,
    reason: r.reason ?? null,
    clearance_snapshot: {
      active_loans_count: snap.active_loans_count ?? 0,
      unpaid_fines_amount: snap.unpaid_fines_amount ?? 0,
      checked_at: snap.checked_at ?? null,
    },
    admin_note: r.admin_note ?? null,
    adminNote: r.admin_note ?? null,
    processed_by: r.processed_by ?? null,
    processedBy: r.processed_by ?? null,
    processed_at: r.processed_at ?? null,
    processedAt: r.processed_at ?? null,
    created_at: r.created_at ?? null,
    updated_at: r.updated_at ?? null,
  };
}

function toUserSummary(user) {
  if (!user) return null;
  return {
    _id: user._id,
    username: user.username,
    name: user.name,
    email: user.email ?? null,
    phone: user.phone ?? null,
    role: user.role,
    status: user.status,
    is_deleted: !!user.is_deleted,
    profile_picture: user.profile_picture ?? null,
  };
}

function snapshotFromClearance(clearance) {
  return {
    active_loans_count: clearance.active_loans_count,
    unpaid_fines_amount: clearance.unpaid_fines_amount,
    checked_at: new Date(),
  };
}

function normalizeReason(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string")
    throw httpError("Reason must be text.", 400, "VALIDATION_ERROR");
  const reason = raw.trim();
  if (reason.length > 500)
    throw httpError(
      "Reason must be 500 characters or fewer.",
      400,
      "VALIDATION_ERROR",
    );
  return reason || null;
}

function normalizeSource(raw) {
  if (raw === undefined || raw === null || raw === "") return "WEB";
  if (typeof raw !== "string")
    throw httpError("Source must be APP or WEB.", 400, "VALIDATION_ERROR");
  const source = raw.trim().toUpperCase();
  if (!["APP", "WEB"].includes(source))
    throw httpError("Source must be APP or WEB.", 400, "VALIDATION_ERROR");
  return source;
}

function normalizeAdminNote(raw) {
  if (raw === undefined)
    return { provided: false, value: undefined };
  if (raw === null) return { provided: true, value: null };
  if (typeof raw !== "string")
    throw httpError("Admin note must be text.", 400, "VALIDATION_ERROR");
  const note = raw.trim();
  if (note.length > 500)
    throw httpError(
      "Admin note must be 500 characters or fewer.",
      400,
      "VALIDATION_ERROR",
    );
  return { provided: true, value: note || null };
}

function isReviewerDemoUser(userId) {
  const raw = String(process.env.REVIEWER_DEMO_USER_IDS || "");
  if (!raw.trim()) return false;
  const ids = raw
    .split(",")
    .map((id) => id.trim().toLowerCase())
    .filter(Boolean);
  return ids.includes(String(userId).toLowerCase());
}

function assertNotReviewerDemoUser(userId) {
  if (userId && isReviewerDemoUser(userId)) {
    throw httpError(
      "This reviewer/demo account is protected and its deletion cannot be completed.",
      409,
      "REVIEWER_DEMO_ACCOUNT",
    );
  }
}

const getClearance = async (userId, session = null) => {
  if (!userId) return emptyClearance();
  const activeLoans = await withSession(
    Circulation.countDocuments({
      user_id: userId,
      status: "BORROWED",
    }),
    session,
  );
  const unpaidFines = await fineService.getOutstandingBalance(userId, session);
  const activeLoansCount = Number(activeLoans) || 0;
  const unpaidFinesAmount = Number(unpaidFines) || 0;
  return {
    active_loans_count: activeLoansCount,
    unpaid_fines_amount: unpaidFinesAmount,
    can_delete_now: activeLoansCount === 0 && unpaidFinesAmount <= 0,
  };
};

const getMyDeletionStatus = async (userId) => {
  const [request, clearance, user] = await Promise.all([
    AccountDeletionRequest.findOne({
      user_id: userId,
      source: { $in: AUTH_SOURCES },
    }).sort({
      created_at: -1,
      _id: -1,
    }),
    getClearance(userId),
    User.findById(userId).select("username email").lean(),
  ]);
  return {
    request: serializeRequest(request, { legacySource: true, user }),
    clearance,
  };
};

const createRequest = async (userId, body = {}) => {
  const user = await User.findOne({ _id: userId, is_deleted: false }).select(
    "+password",
  );
  if (!user)
    throw httpError("User not found.", 404, "USER_NOT_FOUND");

  if (!["ACTIVE", "INACTIVE"].includes(user.status)) {
    throw httpError(
      `Account status ${user.status} is not eligible to request account deletion.`,
      403,
      "ACCOUNT_STATUS_NOT_ALLOWED",
    );
  }

  const existing = await AccountDeletionRequest.findOne({
    user_id: userId,
    status: { $in: ACTIVE_STATUSES },
  });
  if (existing) {
    throw httpError(
      "An account deletion request is already active.",
      409,
      "ACCOUNT_DELETION_ALREADY_PENDING",
    );
  }

  const currentPassword = body?.currentPassword;
  if (typeof currentPassword !== "string" || currentPassword.length === 0) {
    throw httpError(
      "Current password is required.",
      400,
      "VALIDATION_ERROR",
    );
  }

  if (!user.password) {
    throw httpError(
      "No password is set for this account. Set a password before requesting account deletion.",
      400,
      "PASSWORD_NOT_SET",
    );
  }

  const passwordMatches = await ENCODER.compare(
    currentPassword,
    user.password,
  );
  if (!passwordMatches) {
    throw httpError(
      "Current password is incorrect.",
      400,
      "INVALID_PASSWORD",
    );
  }

  const reason = normalizeReason(body?.reason);
  const legacySource = normalizeSource(body?.source);
  const clearance = await getClearance(userId);
  const status = clearance.can_delete_now ? "PENDING" : "ON_HOLD";

  const userEmail = user.email ? String(user.email).toLowerCase() : null;
  // Authenticated requests keep email as the primary channel (existing
  // behavior); only phone-only accounts use SMS as their contact channel.
  const userPhone = userEmail ? null : normalizeLocalPhone(user.phone);
  const contactType = userEmail ? "EMAIL" : userPhone ? "PHONE" : null;

  let request;
  try {
    request = await AccountDeletionRequest.create({
      user_id: userId,
      // Store the unified canonical source while preserving the legacy value
      // for the existing authenticated endpoint response.
      source: "APP_AUTH",
      legacy_source: legacySource,
      identifier: user.username ?? null,
      contactType,
      contactEmail: userEmail,
      contactPhone: userPhone,
      status,
      reason,
      clearance_snapshot: snapshotFromClearance(clearance),
    });
  } catch (err) {
    if (err.code === 11000) {
      throw httpError(
        "An account deletion request is already active.",
        409,
        "ACCOUNT_DELETION_ALREADY_PENDING",
      );
    }
    throw err;
  }

  return {
    request: serializeRequest(request, { legacySource: true }),
    clearance,
  };
};

const cancelMyRequest = async (userId) => {
  const request = await AccountDeletionRequest.findOneAndUpdate(
    { user_id: userId, status: { $in: ACTIVE_STATUSES } },
    { $set: { status: "CANCELLED" } },
    { returnDocument: "after" },
  );

  if (!request) {
    const existing = await AccountDeletionRequest.exists({ user_id: userId });
    if (existing) {
      throw httpError(
        "Only pending or on-hold account deletion requests can be cancelled.",
        409,
        "ACCOUNT_DELETION_NOT_ACTIVE",
      );
    }
    throw httpError(
      "No account deletion request found.",
      404,
      "ACCOUNT_DELETION_REQUEST_NOT_FOUND",
    );
  }

  const [clearance, user] = await Promise.all([
    getClearance(userId),
    User.findById(userId).select("username email").lean(),
  ]);
  return {
    request: serializeRequest(request, { legacySource: true, user }),
    clearance,
  };
};

async function resolveUserSummaryForRequest(plain, userMap) {
  if (plain.user_id) {
    const linked =
      (userMap && userMap.get(String(plain.user_id))) ||
      (await User.findById(plain.user_id).select(USER_SUMMARY_FIELDS).lean());
    return linked || null;
  }
  if (canonicalSource(plain.source) === "WEB_PUBLIC" && plain.identifier) {
    const matched = await resolveUserByIdentifier(plain.identifier);
    if (!matched?._id) return null;
    return (
      (userMap && userMap.get(String(matched._id))) ||
      (await User.findById(matched._id).select(USER_SUMMARY_FIELDS).lean())
    );
  }
  return null;
}

const enrichRequest = async (doc) => {
  const plain = typeof doc?.toObject === "function" ? doc.toObject() : doc;
  if (!plain) return null;
  const user = await resolveUserSummaryForRequest(plain, null);
  const clearance = user?._id ? await getClearance(user._id) : emptyClearance();
  return {
    ...serializeRequest(plain, { user }),
    user: toUserSummary(user),
    clearance,
  };
};

function buildListFilter(query = {}) {
  const filter = {};

  const rawStatus =
    typeof query.status === "string" ? query.status.trim().toUpperCase() : "";
  if (rawStatus && rawStatus !== "ALL") {
    // "APPROVED" is accepted as an alias for the existing COMPLETED state.
    const mappedStatus = rawStatus === "APPROVED" ? "COMPLETED" : rawStatus;
    if (!DELETION_STATUSES.includes(mappedStatus)) {
      throw httpError(
        "Invalid account deletion status filter.",
        400,
        "VALIDATION_ERROR",
      );
    }
    filter.status = mappedStatus;
  }

  const rawSource =
    typeof query.source === "string" ? query.source.trim().toUpperCase() : "";
  if (rawSource && rawSource !== "ALL") {
    // Legacy "APP" / "WEB" values were both authenticated flows (mobile app
    // and signed-in web portal), so they map to APP_AUTH. Only requests created
    // through the public web flow use the canonical WEB_PUBLIC source.
    if (
      rawSource === "APP_AUTH" ||
      rawSource === "APP" ||
      rawSource === "WEB"
    ) {
      filter.source = { $in: AUTH_SOURCES };
    } else if (rawSource === "WEB_PUBLIC") {
      filter.source = "WEB_PUBLIC";
    } else {
      throw httpError(
        "Invalid account deletion source filter.",
        400,
        "VALIDATION_ERROR",
      );
    }
  }

  return filter;
}

const listRequests = async (query = {}) => {
  const filter = buildListFilter(query);

  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const rawLimit = parseInt(query.limit, 10);
  const limit = Math.min(
    100,
    Math.max(
      1,
      Number.isFinite(rawLimit)
        ? rawLimit
        : Number(process.env.PAGE_LIMIT) || 20,
    ),
  );
  const skip = (page - 1) * limit;

  const [docs, total] = await Promise.all([
    AccountDeletionRequest.find(filter)
      .sort({ created_at: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    AccountDeletionRequest.countDocuments(filter),
  ]);

  const userIds = docs.map((d) => d.user_id).filter(Boolean);
  const users = userIds.length
    ? await User.find({ _id: { $in: userIds } })
        .select(USER_SUMMARY_FIELDS)
        .lean()
    : [];
  const userMap = new Map(users.map((u) => [String(u._id), u]));

  // Resolve public (unlinked) identifiers to matching accounts for admin
  // visibility. Cache by normalized identifier to avoid duplicate lookups.
  const identifierCache = new Map();
  const resolvedByIdentifier = await Promise.all(
    docs.map(async (doc) => {
      if (doc.user_id) return null;
      if (canonicalSource(doc.source) !== "WEB_PUBLIC" || !doc.identifier) {
        return null;
      }
      const cacheKey = String(doc.identifier).trim().toLowerCase();
      if (!identifierCache.has(cacheKey)) {
        const matched = await resolveUserByIdentifier(doc.identifier);
        let summary = null;
        if (matched?._id) {
          summary =
            userMap.get(String(matched._id)) ||
            (await User.findById(matched._id)
              .select(USER_SUMMARY_FIELDS)
              .lean());
        }
        identifierCache.set(cacheKey, summary || null);
      }
      return identifierCache.get(cacheKey);
    }),
  );

  const requests = await Promise.all(
    docs.map(async (doc, index) => {
      const user = doc.user_id
        ? userMap.get(String(doc.user_id)) || null
        : resolvedByIdentifier[index] || null;
      const clearance = user?._id
        ? await getClearance(user._id)
        : emptyClearance();
      return {
        ...serializeRequest(doc, { user }),
        user: toUserSummary(user),
        clearance,
      };
    }),
  );

  return {
    requests,
    pagination: {
      total,
      totalPages: Math.ceil(total / limit),
      currentPage: page,
      limit,
    },
  };
};

const runSessionlessSafeDelete = async (makeQuery, session) => {
  let query = makeQuery();
  if (session) query = query.session(session);
  await query;
};

const completeRequest = async (requestId, adminId, note) => {
  let profilePictureToRemove = null;
  let holdClearance = null;
  let completedDoc = null;
  let notification = null;

  await withTransaction(
    async (session, registerAfterCommit) => {
      const request = await withSession(
        AccountDeletionRequest.findById(requestId),
        session,
      );
      if (!request) {
        throw httpError(
          "Account deletion request not found.",
          404,
          "ACCOUNT_DELETION_REQUEST_NOT_FOUND",
        );
      }
      if (!ACTIVE_STATUSES.includes(request.status)) {
        throw httpError(
          "This account deletion request is no longer active.",
          409,
          "ACCOUNT_DELETION_NOT_ACTIVE",
        );
      }

      const isPublic = canonicalSource(request.source) === "WEB_PUBLIC";
      let userId = request.user_id || null;
      if (!userId && isPublic && request.identifier) {
        const matched = await resolveUserByIdentifier(request.identifier);
        if (matched?._id) userId = matched._id;
      }
      assertNotReviewerDemoUser(userId);

      // Capture notification recipients into memory BEFORE any anonymization.
      const requestedContactEmail = request.contactEmail
        ? String(request.contactEmail).trim().toLowerCase()
        : null;
      const requestedContactPhone = request.contactPhone
        ? normalizeLocalPhone(request.contactPhone) ||
          String(request.contactPhone).trim()
        : null;
      const requestedContactType =
        request.contactType === "PHONE" || request.contactType === "EMAIL"
          ? request.contactType
          : requestedContactPhone
            ? "PHONE"
            : "EMAIL";

      const user = userId
        ? await withSession(
            User.findById(userId).select(
              "username email phone profile_picture role is_deleted",
            ),
            session,
          )
        : null;
      const registeredEmail = user?.email
        ? String(user.email).trim().toLowerCase()
        : null;
      const registeredPhone = user?.phone
        ? normalizeLocalPhone(user.phone) || String(user.phone).trim()
        : null;

      // Re-check live clearance BEFORE cancelling any reservations.
      const clearance = userId
        ? await getClearance(userId, session)
        : emptyClearance();
      if (userId && !clearance.can_delete_now) {
        request.status = "ON_HOLD";
        request.clearance_snapshot = snapshotFromClearance(clearance);
        if (note.provided) request.admin_note = note.value;
        await saveWithSession(request, session);
        holdClearance = clearance;
        return;
      }

      let username = user?.username || null;
      if (!username && userId) {
        // User record may have been anonymized earlier; recipe remains idempotent.
        username = null;
      }

      if (userId) {
        // Safe to cancel only after the live clearance check passed.
        await reservationService.cancelActiveForUserDeletion(
          userId,
          session,
          registerAfterCommit,
        );

        // Delete personal records that depend on the old username BEFORE the
        // username tombstone is written. Every step is idempotent for retries.
        if (username) {
          const cardCodes = [
            ...new Set([username, buildUserCardPayload(username)]),
          ].filter(Boolean);
          await runSessionlessSafeDelete(
            () =>
              ScanLog.deleteMany({
                scan_type: "user",
                rfid_code: { $in: cardCodes },
              }),
            session,
          );
        }

        const deletions = [
          () => Student.deleteMany({ user_id: userId }),
          () => Staff.deleteMany({ user_id: userId }),
          () => RefreshSession.deleteMany({ user_id: userId }),
          () => PushDevice.deleteMany({ user_id: userId }),
          () => PasswordReset.deleteMany({ user_id: userId }),
          () => Bookmark.deleteMany({ user_id: userId }),
          () => Notification.deleteMany({ user_id: userId }),
          () => Review.deleteMany({ user_id: userId }),
          () => ExternalLoanLog.deleteMany({ user_id: userId }),
        ];
        for (const makeQuery of deletions) {
          await runSessionlessSafeDelete(makeQuery, session);
        }

        // Receipts are immutable at the Mongoose layer; use the narrow raw
        // update here to redact only the embedded borrower snapshot while
        // retaining the financial/transaction rows.
        await Receipt.collection.updateMany(
          { user_id: userId },
          {
            $set: { "user.name": "Deleted User" },
            $unset: {
              "user.username": "",
              "user.roll_number": "",
              "user.department": "",
            },
          },
          session ? { session } : {},
        );
      }

      profilePictureToRemove = user?.profile_picture || null;
      const now = new Date();

      if (user) {
        let anonymizeUser = User.updateOne(
          { _id: userId },
          {
            $set: {
              name: "Deleted User",
              username: `deleted_${String(userId)}`,
              status: "INACTIVE",
              is_deleted: true,
              deleted_at: now,
              must_change_password: false,
              failed_login_attempts: 0,
              lock_until: null,
            },
            $unset: {
              email: "",
              phone: "",
              nrc_number: "",
              address: "",
              profile_picture: "",
              home_institution: "",
              home_username: "",
              password: "",
            },
          },
        );
        if (session) anonymizeUser = anonymizeUser.session(session);
        await anonymizeUser;
      }

      if (userId) {
        await runSessionlessSafeDelete(
          () =>
            AccountDeletionRequest.updateMany(
              { user_id: userId },
              {
                $set: {
                  reason: null,
                  admin_note: null,
                  contactEmail: null,
                  contactPhone: null,
                },
              },
            ),
          session,
        );
      }

      const maskedContactEmail = maskEmail(
        requestedContactEmail || registeredEmail,
      );
      const maskedContactPhone = maskPhone(requestedContactPhone);
      const finishSet = {
        status: "COMPLETED",
        clearance_snapshot: snapshotFromClearance(clearance),
        processed_by: adminId,
        processed_at: now,
        contactType: requestedContactType,
        contactEmail: maskedContactEmail,
        contactPhone: maskedContactPhone,
        reason: null,
        admin_note: null,
      };
      if (userId) finishSet.user_id = userId;
      if (!request.identifier && username) finishSet.identifier = username;

      let finishQuery = AccountDeletionRequest.findByIdAndUpdate(
        request._id,
        { $set: finishSet },
        { returnDocument: "after" },
      );
      if (session) finishQuery = finishQuery.session(session);
      completedDoc = await finishQuery;

      if (!completedDoc) {
        throw httpError(
          "Account deletion request not found.",
          404,
          "ACCOUNT_DELETION_REQUEST_NOT_FOUND",
        );
      }

      notification = {
        requestId: String(completedDoc._id),
        identifier: completedDoc.identifier || username || null,
        contactType: requestedContactType,
        contactEmail: requestedContactEmail,
        contactPhone: requestedContactPhone,
        registeredEmail,
        registeredPhone,
        processedAt: now,
      };

      if (profilePictureToRemove) {
        registerAfterCommit(() => {
          try {
            removeUploadedFile(profilePictureToRemove);
          } catch (err) {
            console.error("Failed to remove deleted profile photo:", err.message);
          }
        });
      }
    },
    { standaloneFallback: true },
  );

  if (holdClearance) {
    throw httpError(
      `Outstanding items remain: ${holdClearance.active_loans_count} active loan(s) and ${holdClearance.unpaid_fines_amount} MMK unpaid fines. Resolve them before completing deletion.`,
      409,
      "ACCOUNT_DELETION_HOLD",
    );
  }

  // Notify captured recipients only AFTER the deletion transaction commits.
  if (completedDoc && notification) {
    const recipients = [
      ...new Set(
        [notification.contactEmail, notification.registeredEmail].filter(
          Boolean,
        ),
      ),
    ];
    for (const recipient of recipients) {
      try {
        await mailService.sendDeletionApprovedEmail({
          to: recipient,
          requestId: notification.requestId,
          identifier: notification.identifier,
          processedAt: notification.processedAt,
        });
      } catch (err) {
        console.error(
          `Failed to send deletion approved email to ${maskEmail(recipient)}:`,
          err.message,
        );
      }
    }
    if (notification.contactPhone) {
      try {
        await smsService.sendDeletionApprovedSms({
          to: notification.contactPhone,
          requestId: notification.requestId,
          identifier: notification.identifier,
          processedAt: notification.processedAt,
        });
      } catch (err) {
        console.error(
          `Failed to send deletion approved SMS to ${maskPhone(notification.contactPhone)}:`,
          err.message,
        );
      }
    }
  }

  return completedDoc;
};

async function resolveNotificationTargets(request) {
  let contactEmail = request.contactEmail
    ? String(request.contactEmail).trim().toLowerCase()
    : null;
  const contactPhone = request.contactPhone
    ? normalizeLocalPhone(request.contactPhone) ||
      String(request.contactPhone).trim()
    : null;
  let username = null;

  if (request.user_id) {
    const user = await User.findById(request.user_id)
      .select("email phone username")
      .lean();
    username = user?.username || null;
    if (!contactEmail && user?.email) {
      contactEmail = String(user.email).trim().toLowerCase();
    }
  }
  return { contactEmail, contactPhone, username };
}

const updateRequest = async (requestId, adminId, body = {}) => {
  if (!mongoose.isValidObjectId(requestId)) {
    throw httpError(
      "Account deletion request not found.",
      404,
      "ACCOUNT_DELETION_REQUEST_NOT_FOUND",
    );
  }

  const rawAction =
    typeof body?.action === "string"
      ? body.action.trim().toUpperCase()
      : "";
  // APPROVE is accepted as an alias for the existing COMPLETE action.
  const action = rawAction === "APPROVE" ? "COMPLETE" : rawAction;
  if (!["COMPLETE", "HOLD", "REJECT"].includes(action)) {
    throw httpError(
      "Action must be COMPLETE (or APPROVE), HOLD, or REJECT.",
      400,
      "VALIDATION_ERROR",
    );
  }

  let note = normalizeAdminNote(body?.admin_note);
  if (!note.provided && body?.adminNote !== undefined) {
    note = normalizeAdminNote(body.adminNote);
  }
  if (!note.provided && body?.reason !== undefined) {
    note = normalizeAdminNote(body.reason);
  }

  if (action === "COMPLETE") {
    const completed = await completeRequest(requestId, adminId, note);
    return { request: await enrichRequest(completed) };
  }

  if (action === "REJECT" && (!note.provided || !note.value)) {
    throw httpError(
      "A rejection reason is required so it can be included in the notification message.",
      400,
      "VALIDATION_ERROR",
    );
  }

  const existing = await AccountDeletionRequest.findById(requestId);
  if (!existing) {
    throw httpError(
      "Account deletion request not found.",
      404,
      "ACCOUNT_DELETION_REQUEST_NOT_FOUND",
    );
  }
  if (!ACTIVE_STATUSES.includes(existing.status)) {
    throw httpError(
      "This account deletion request is no longer active.",
      409,
      "ACCOUNT_DELETION_NOT_ACTIVE",
    );
  }

  const update = {
    status: action === "HOLD" ? "ON_HOLD" : "REJECTED",
  };
  if (note.provided) update.admin_note = note.value;
  if (action === "REJECT") {
    update.processed_by = adminId;
    update.processed_at = new Date();
  }

  const updated = await AccountDeletionRequest.findOneAndUpdate(
    { _id: requestId, status: { $in: ACTIVE_STATUSES } },
    { $set: update },
    { returnDocument: "after" },
  );
  if (!updated) {
    throw httpError(
      "This account deletion request is no longer active.",
      409,
      "ACCOUNT_DELETION_NOT_ACTIVE",
    );
  }

  if (action === "REJECT") {
    const targets = await resolveNotificationTargets(updated);
    const rejectionIdentifier = updated.identifier || targets.username || null;
    const rejectionReason = updated.admin_note || note.value || null;
    if (targets.contactEmail) {
      try {
        await mailService.sendDeletionRejectedEmail({
          to: targets.contactEmail,
          requestId: String(updated._id),
          identifier: rejectionIdentifier,
          reason: rejectionReason,
          processedAt: updated.processed_at,
        });
      } catch (err) {
        console.error(
          `Failed to send deletion rejected email to ${maskEmail(targets.contactEmail)}:`,
          err.message,
        );
      }
    }
    if (targets.contactPhone) {
      try {
        await smsService.sendDeletionRejectedSms({
          to: targets.contactPhone,
          requestId: String(updated._id),
          identifier: rejectionIdentifier,
          reason: rejectionReason,
          processedAt: updated.processed_at,
        });
      } catch (err) {
        console.error(
          `Failed to send deletion rejected SMS to ${maskPhone(targets.contactPhone)}:`,
          err.message,
        );
      }
    }
  }

  return { request: await enrichRequest(updated) };
};

module.exports = {
  ACTIVE_STATUSES,
  DELETION_STATUSES,
  AUTH_SOURCES,
  canonicalSource,
  getClearance,
  getMyDeletionStatus,
  createRequest,
  cancelMyRequest,
  listRequests,
  updateRequest,
  serializeRequest,
  resolveUserByIdentifier,
};
