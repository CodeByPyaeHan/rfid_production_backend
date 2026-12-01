const express = require("express");
const router = express.Router();
const controller = require("../controllers/bookmark_controller");
const { validateToken, validateRole, validateBody } = require(
  `../${process.env.FACADE_PATH}`,
);
const { bookmarkSchema } = require("../utils/schema");

const patron = validateRole("STUDENT", "STAFF");

router.get("/", validateToken, patron, controller.list);
router.get("/ids", validateToken, patron, controller.getIds);
router.post(
  "/toggle",
  validateToken,
  patron,
  validateBody(bookmarkSchema.toggle),
  controller.toggle,
);

module.exports = router;
