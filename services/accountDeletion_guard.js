const AccountDeletionRequest = require("../models/accountDeletionRequest_model");

const ACTIVE_STATUSES = ["PENDING", "ON_HOLD"];

function pendingDeletionError() {
  const err = new Error(
    "A deletion request is pending for this account. Cancel it before borrowing or reserving books.",
  );
  err.status = 403;
  err.appCode = "ACCOUNT_DELETION_PENDING";
  return err;
}

async function hasActiveRequest(userId, session = null) {
  if (!userId) return false;
  let query = AccountDeletionRequest.exists({
    user_id: userId,
    status: { $in: ACTIVE_STATUSES },
  });
  if (session) query = query.session(session);
  return !!(await query);
}

async function assertCanBorrow(userId, session = null) {
  if (await hasActiveRequest(userId, session)) throw pendingDeletionError();
}

module.exports = {
  ACTIVE_STATUSES,
  hasActiveRequest,
  assertCanBorrow,
  pendingDeletionError,
};
