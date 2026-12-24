const express = require("express");
const router = express.Router();
const { validateToken, validateRole } = require(
  `../${process.env.FACADE_PATH}`,
);
const controller = require("../controllers/accountDeletion_controller");

const adminOnly = validateRole("ADMIN");

router.get("/", validateToken, adminOnly, controller.listRequests);
router.patch("/:id", validateToken, adminOnly, controller.updateRequest);

module.exports = router;
