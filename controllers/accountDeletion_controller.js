const asyncHandler = require("express-async-handler");
const { Msg } = require(`../${process.env.FACADE_PATH}`);
const service = require("../services/accountDeletion_service");
const { logAudit } = require("../utils/audit");

function getUserId(req) {
  return req.user?._id || req.user?.id || req.user?.userId || req.userId;
}

const getMyRequest = asyncHandler(async (req, res) => {
  const result = await service.getMyDeletionStatus(getUserId(req));
  Msg(res, "Account deletion status fetched.", result);
});

const createRequest = asyncHandler(async (req, res) => {
  const userId = getUserId(req);
  const result = await service.createRequest(userId, req.body || {});
  await logAudit(req, {
    action: "ACCOUNT_DELETION_REQUESTED",
    resource: `user:${userId}`,
    severity: "WARNING",
  });
  Msg(
    res,
    result.request.status === "ON_HOLD"
      ? "Account deletion request submitted. It is on hold until outstanding loans and fines are cleared."
      : "Account deletion request submitted.",
    result,
  );
});

const cancelMyRequest = asyncHandler(async (req, res) => {
  const userId = getUserId(req);
  const result = await service.cancelMyRequest(userId);
  await logAudit(req, {
    action: "ACCOUNT_DELETION_CANCELLED",
    resource: `account_deletion_request:${result.request._id}`,
    severity: "INFO",
  });
  Msg(res, "Account deletion request cancelled.", result);
});

const listRequests = asyncHandler(async (req, res) => {
  const result = await service.listRequests(req.query || {});
  Msg(res, "Account deletion requests fetched.", result);
});

const updateRequest = asyncHandler(async (req, res) => {
  const adminId = getUserId(req);
  const action = String(req.body?.action || "").trim().toUpperCase();
  const result = await service.updateRequest(
    req.params.id,
    adminId,
    req.body || {},
  );

  const auditByAction = {
    COMPLETE: {
      action: "ACCOUNT_DELETION_COMPLETED",
      severity: "CRITICAL",
      message: "Account deletion completed and user data anonymized.",
    },
    APPROVE: {
      action: "ACCOUNT_DELETION_COMPLETED",
      severity: "CRITICAL",
      message: "Account deletion approved, completed, and user data anonymized.",
    },
    HOLD: {
      action: "ACCOUNT_DELETION_ON_HOLD",
      severity: "WARNING",
      message: "Account deletion request placed on hold.",
    },
    REJECT: {
      action: "ACCOUNT_DELETION_REJECTED",
      severity: "WARNING",
      message: "Account deletion request rejected.",
    },
  };
  const audit = auditByAction[action];
  if (audit) {
    await logAudit(req, {
      action: audit.action,
      resource: `account_deletion_request:${req.params.id}`,
      severity: audit.severity,
    });
  }

  Msg(
    res,
    audit?.message || "Account deletion request updated.",
    result,
  );
});

module.exports = {
  getMyRequest,
  createRequest,
  cancelMyRequest,
  listRequests,
  updateRequest,
};
