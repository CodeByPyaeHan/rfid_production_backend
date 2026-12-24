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
const { withTransaction } = require("./transaction_service");
const { buildUserCardPayload } = require("../utils/rfidPayload");
const { removeUploadedFile } = require("../utils/safeUploadPath");
const { ENCODER } = require(`../${process.env.FACADE_PATH}`);

const ACTIVE_STATUSES = ["PENDING", "ON_HOLD"];
const DELETION_STATUSES = [
  "PENDING",
  "ON_HOLD",
  "COMPLETED",
  "REJECTED",
  "CANCELLED",
];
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

function serializeRequest(doc) {
  if (!doc) return null;
  const r = typeof doc.toObject === "function" ? doc.toObject() : doc;
  const snap = r.clearance_snapshot || {};
  return {
    _id: r._id,
    user_id: r.user_id,
    source: r.source,
    status: r.status,
    reason: r.reason ?? null,
    clearance_snapshot: {
      active_loans_count: snap.active_loans_count ?? 0,
      unpaid_fines_amount: snap.unpaid_fines_amount ?? 0,
      checked_at: snap.checked_at ?? null,
    },
    admin_note: r.admin_note ?? null,
    processed_by: r.processed_by ?? null,
    processed_at: r.processed_at ?? null,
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
  if (isReviewerDemoUser(userId)) {
    throw httpError(
      "This reviewer/demo account is protected and its deletion cannot be completed.",
      409,
      "REVIEWER_DEMO_ACCOUNT",
    );
  }
}

const getClearance = async (userId, session = null) => {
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
  const [request, clearance] = await Promise.all([
    AccountDeletionRequest.findOne({ user_id: userId }).sort({
      created_at: -1,
      _id: -1,
    }),
    getClearance(userId),
  ]);
  return { request: serializeRequest(request), clearance };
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
  const source = normalizeSource(body?.source);
  const clearance = await getClearance(userId);
  const status = clearance.can_delete_now ? "PENDING" : "ON_HOLD";

  let request;
  try {
    request = await AccountDeletionRequest.create({
      user_id: userId,
      source,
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

  return { request: serializeRequest(request), clearance };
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

  const clearance = await getClearance(userId);
  return { request: serializeRequest(request), clearance };
};

const enrichRequest = async (doc) => {
  const plain = typeof doc?.toObject === "function" ? doc.toObject() : doc;
  if (!plain) return null;
  const [user, clearance] = await Promise.all([
    User.findById(plain.user_id).select(USER_SUMMARY_FIELDS).lean(),
    getClearance(plain.user_id),
  ]);
  return {
    ...serializeRequest(plain),
    user: toUserSummary(user),
    clearance,
  };
};

const listRequests = async (query = {}) => {
  const rawStatus =
    typeof query.status === "string" ? query.status.trim().toUpperCase() : "";
  const filter = {};
  if (rawStatus && rawStatus !== "ALL") {
    if (!DELETION_STATUSES.includes(rawStatus)) {
      throw httpError(
        "Invalid account deletion status filter.",
        400,
        "VALIDATION_ERROR",
      );
    }
    filter.status = rawStatus;
  }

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

  const userIds = docs.map((d) => d.user_id);
  const users = userIds.length
    ? await User.find({ _id: { $in: userIds } })
        .select(USER_SUMMARY_FIELDS)
        .lean()
    : [];
  const userMap = new Map(users.map((u) => [String(u._id), u]));

  const requests = await Promise.all(
    docs.map(async (doc) => {
      const clearance = await getClearance(doc.user_id);
      return {
        ...serializeRequest(doc),
        user: toUserSummary(userMap.get(String(doc.user_id))),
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

      const userId = request.user_id;
      assertNotReviewerDemoUser(userId);

      // Re-check live clearance BEFORE cancelling any reservations.
      const clearance = await getClearance(userId, session);
      if (!clearance.can_delete_now) {
        request.status = "ON_HOLD";
        request.clearance_snapshot = snapshotFromClearance(clearance);
        if (note.provided) request.admin_note = note.value;
        await saveWithSession(request, session);
        holdClearance = clearance;
        return;
      }

      const user = await withSession(
        User.findById(userId).select(
          "username profile_picture role is_deleted",
        ),
        session,
      );

      // Safe to cancel only after the live clearance check passed.
      await reservationService.cancelActiveForUserDeletion(
        userId,
        session,
        registerAfterCommit,
      );

      // Delete personal records that depend on the old username BEFORE the
      // username tombstone is written. Every step is idempotent for retries.
      if (user?.username) {
        const cardCodes = [
          ...new Set([
            user.username,
            buildUserCardPayload(user.username),
          ]),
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

      profilePictureToRemove = user?.profile_picture || null;
      const now = new Date();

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

      await runSessionlessSafeDelete(
        () =>
          AccountDeletionRequest.updateMany(
            { user_id: userId },
            { $set: { reason: null, admin_note: null } },
          ),
        session,
      );

      let finishQuery = AccountDeletionRequest.findByIdAndUpdate(
        request._id,
        {
          $set: {
            status: "COMPLETED",
            clearance_snapshot: snapshotFromClearance(clearance),
            processed_by: adminId,
            processed_at: now,
          },
        },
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

  return completedDoc;
};

const updateRequest = async (requestId, adminId, body = {}) => {
  if (!mongoose.isValidObjectId(requestId)) {
    throw httpError(
      "Account deletion request not found.",
      404,
      "ACCOUNT_DELETION_REQUEST_NOT_FOUND",
    );
  }

  const action =
    typeof body?.action === "string"
      ? body.action.trim().toUpperCase()
      : "";
  if (!["COMPLETE", "HOLD", "REJECT"].includes(action)) {
    throw httpError(
      "Action must be COMPLETE, HOLD, or REJECT.",
      400,
      "VALIDATION_ERROR",
    );
  }
  const note = normalizeAdminNote(body?.admin_note);

  if (action === "COMPLETE") {
    const completed = await completeRequest(requestId, adminId, note);
    return { request: await enrichRequest(completed) };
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

  return { request: await enrichRequest(updated) };
};

module.exports = {
  ACTIVE_STATUSES,
  DELETION_STATUSES,
  getClearance,
  getMyDeletionStatus,
  createRequest,
  cancelMyRequest,
  listRequests,
  updateRequest,
  serializeRequest,
};
