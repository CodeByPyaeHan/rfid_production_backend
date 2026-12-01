const express = require("express");
const multer = require("multer");
const router = express.Router();
const controller = require("../controllers/catalogExchange_controller");
const { validateToken, validateManager } = require(
  `../${process.env.FACADE_PATH}`,
);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 60 * 1024 * 1024 },
});

const guard = [validateToken, validateManager()];

router.get("/export/json", ...guard, controller.exportAs("json"));
router.get("/export/xml", ...guard, controller.exportAs("xml"));

router.post(
  "/import/json",
  ...guard,
  upload.single("file"),
  controller.importAs("json"),
);
router.post(
  "/import/xml",
  ...guard,
  upload.single("file"),
  controller.importAs("xml"),
);
router.get("/import/jobs/:id", ...guard, controller.getJob);
router.get("/import/jobs/:id/report.csv", ...guard, controller.jobReport);

router.get("/covers/missing-count", ...guard, controller.missingCovers);
router.post("/covers/fetch-missing", ...guard, controller.fetchCovers);

router.get("/export/iso2709", ...guard, controller.exportAs("iso2709"));
router.post(
  "/import/iso2709",
  ...guard,
  upload.single("file"),
  controller.importAs("iso2709"),
);

module.exports = router;
