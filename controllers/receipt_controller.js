const asyncHandler = require("express-async-handler");
const { Msg } = require(`../${process.env.FACADE_PATH}`);
const service = require("../services/receipt_service");

const meId = (req) => req.user.id || req.user._id || req.user.userId;
const isStaff = (req) => service.STAFF_ROLES.includes(req.user.role);
const sourceOf = (req) => (isStaff(req) ? "DESK" : "PORTAL");

const issueLoans = asyncHandler(async (req, res) => {
  const { receipt, created } = await service.issueForLoans({
    type: req.body.type,
    circulationIds: req.body.circulation_ids,
    source: sourceOf(req),
    issuedBy: meId(req),
    onlyForUserId: isStaff(req) ? null : meId(req),
  });
  Msg(
    res,
    created ? "Receipt issued." : "Receipt retrieved.",
    receipt,
    created ? 201 : 200,
  );
});

const issueFine = asyncHandler(async (req, res) => {
  const { receipt, created } = await service.issueForFineTransaction({
    transactionId: req.params.id,
    source: sourceOf(req),
    issuedBy: meId(req),
    onlyForUserId: isStaff(req) ? null : meId(req),
  });
  Msg(
    res,
    created ? "Receipt issued." : "Receipt retrieved.",
    receipt,
    created ? 201 : 200,
  );
});

const getOne = asyncHandler(async (req, res) => {
  Msg(
    res,
    "Receipt fetched.",
    await service.getById(req.params.id, {
      id: meId(req),
      role: req.user.role,
    }),
  );
});
const myPayments = asyncHandler(async (req, res) => {
  Msg(
    res,
    "Payments fetched.",
    await service.myPayments(meId(req), req.query.page),
  );
});

module.exports = { issueLoans, issueFine, getOne, myPayments };
