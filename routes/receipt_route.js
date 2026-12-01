const express = require("express");
const router = express.Router();
const controller = require("../controllers/receipt_controller");
const { validateToken, validateBody } = require(
  `../${process.env.FACADE_PATH}`,
);
const { receiptSchema } = require("../utils/schema");

router.post(
  "/loans",
  validateToken,
  validateBody(receiptSchema.loans),
  controller.issueLoans,
);
router.post("/fine-transactions/:id", validateToken, controller.issueFine);
router.get("/my-payments", validateToken, controller.myPayments);
router.get("/:id", validateToken, controller.getOne);

module.exports = router;
