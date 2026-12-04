const express = require("express");
const router = express.Router();
const controller = require("../controllers/review_controller");
const {
  validateToken,
  validateRole,
  optionalToken,
  validateManager,
  validateBody,
} = require(`../${process.env.FACADE_PATH}`);
const { reviewSchema } = require("../utils/schema");

const patron = validateRole("STUDENT", "STAFF");

router.get("/book/:bookId", optionalToken, controller.getForBook);
router.put(
  "/book/:bookId",
  validateToken,
  patron,
  validateBody(reviewSchema.upsert),
  controller.upsert,
);
router.delete("/book/:bookId", validateToken, patron, controller.removeOwn);
router.patch(
  "/:reviewId/hide",
  validateToken,
  validateManager(),
  controller.hide,
); // moderation

module.exports = router;
