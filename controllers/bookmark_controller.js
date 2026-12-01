const asyncHandler = require("express-async-handler");
const { Msg } = require(`../${process.env.FACADE_PATH}`);
const service = require("../services/bookmark_service");

function getUserId(req) {
  return req.user.id || req.user._id;
}

const toggle = asyncHandler(async (req, res) => {
  const result = await service.toggle(getUserId(req), req.body.book_id);
  Msg(res, result.bookmarked ? "Book saved." : "Bookmark removed.", result);
});
const getIds = asyncHandler(async (req, res) => {
  Msg(res, "Bookmarked ids fetched.", {
    ids: await service.getIds(getUserId(req)),
  });
});
const list = asyncHandler(async (req, res) => {
  Msg(
    res,
    "Saved books fetched.",
    await service.list(getUserId(req), req.query),
  );
});

module.exports = { toggle, getIds, list };
