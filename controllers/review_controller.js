const asyncHandler = require("express-async-handler");
const { Msg } = require(`../${process.env.FACADE_PATH}`);
const service = require("../services/review_service");
const { logAudit } = require("../utils/audit");

const viewerOf = (req) => {
  if (!req.user) return null;
  return {
    id: req.user.id || req.user._id || req.user.userId || null,
    role: req.user.role || null,
  };
};

const getForBook = asyncHandler(async (req, res) => {
  Msg(
    res,
    "Reviews fetched.",
    await service.getForBook(viewerOf(req), req.params.bookId, req.query.page),
  );
});

const upsert = asyncHandler(async (req, res) => {
  Msg(
    res,
    "Review saved.",
    await service.upsert(viewerOf(req), req.params.bookId, req.body),
  );
});

const removeOwn = asyncHandler(async (req, res) => {
  await service.removeOwn(viewerOf(req), req.params.bookId);
  Msg(res, "Review deleted.", null);
});

const hide = asyncHandler(async (req, res) => {
  const review = await service.hide(req.params.reviewId, viewerOf(req)?.id);
  await logAudit(req, {
    action: "REVIEW_HIDDEN",
    resource: `review:${review._id}`,
    severity: "WARNING",
  });
  Msg(res, "Review hidden.", null);
});

module.exports = { getForBook, upsert, removeOwn, hide };
