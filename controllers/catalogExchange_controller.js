const path = require("path");
const asyncHandler = require("express-async-handler");
const { Msg } = require(`../${process.env.FACADE_PATH}`);
const exchange = require("../services/catalogExchange_service");
const coverFetch = require("../services/coverFetch_service");
const jobs = require("../services/catalogJob_service");
const serializer = require("../utils/catalogSerializer");
const { buildReportCsv } = require("../utils/csvReport");
const { catalogExchangeSchema } = require("../utils/schema");
const { logAudit } = require("../utils/audit");
const { getIO } = require("../sockets/socketServer");
const { parseIso2709 } = require("../utils/marcIsoParser");
const EXT = {
  json: [".json"],
  xml: [".xml", ".marcxml"],
  iso2709: [".mrc", ".marc", ".iso"],
};

function httpError(msg, status) {
  const e = new Error(msg);
  e.status = status;
  return e;
}
const userOf = (req) => ({
  id: req.user.id || req.user._id || req.user.userId,
  role: req.user.role,
});

const exportAs = (format) =>
  asyncHandler(async (req, res) => {
    const { error, value } = catalogExchangeSchema.exportQuery.validate(
      req.query,
    );
    if (error) throw httpError(error.message, 400);
    const out = await exchange.streamExport(res, format, value);
    if (out) {
      await logAudit(req, {
        action: "CATALOG_EXPORTED",
        resource: `profile=${value.profile}; format=${format}; books=${out.total}; covers=${out.covers.embedded}; search=${value.search || "-"}; ddc=${value.class_number || "-"}`,
      });
    }
  });

const importAs = (format) =>
  asyncHandler(async (req, res) => {
    if (!req.file)
      throw httpError(`A ${EXT[format][0]} file is required.`, 400);
    if (
      !EXT[format].includes(path.extname(req.file.originalname).toLowerCase())
    )
      throw httpError(`Expected a ${EXT[format].join(" or ")} file.`, 400);
    const { error, value: options } =
      catalogExchangeSchema.importOptions.validate(req.body);
    if (error) throw httpError(error.message, 400);
    let rawRecords;

    if (format === "json") {
      rawRecords = serializer.parseCatalogJson(req.file.buffer);
    } else if (format === "xml") {
      rawRecords = await serializer.parseCatalogXml(req.file.buffer);
    } else if (format === "iso2709") {
      rawRecords = parseIso2709(req.file.buffer);
    } else {
      throw httpError("Unsupported catalog format.", 400);
    }
    if (!rawRecords.length)
      throw httpError("No records found in the file.", 400);

    const job = jobs.startJob({
      type: options.dryRun ? "catalog-dry-run" : "catalog-import",
      userId: userOf(req).id,
      exclusive: !options.dryRun, // dry run က lock မလို
      run: async (progress) => {
        const result = await exchange.importCatalog(rawRecords, {
          ...options,
          onProgress: progress,
        });
        if (!options.dryRun) {
          try {
            await logAudit(req, {
              action: "CATALOG_IMPORTED",
              severity: "WARNING",
              resource: `format=${format}; profile=${options.profile}; created=${result.books_created}; matched=${result.books_matched}; copies=${result.copies_created}; renumbered=${result.copies_renumbered}; skipped=${result.skipped}`,
            });
          } catch {
            /* audit မအောင်လည်း job မပျက်စေ */
          }
          try {
            getIO().to("role:ADMIN").emit("dashboard:catalog-changed");
          } catch {
            /* optional */
          }
        }
        return result;
      },
    });
    Msg(
      res,
      options.dryRun ? "Validation started." : "Import started.",
      job,
      202,
    );
  });

const getJob = asyncHandler(async (req, res) => {
  Msg(res, "Job fetched.", jobs.view(jobs.getJob(req.params.id, userOf(req))));
});

const jobReport = asyncHandler(async (req, res) => {
  const job = jobs.getJob(req.params.id, userOf(req));
  if (!job.result?.issues) throw httpError("The report is not ready yet.", 409);
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="catalog-report-${job.id.slice(0, 8)}.csv"`,
  );
  res.send(buildReportCsv(job.result));
});

const missingCovers = asyncHandler(async (req, res) => {
  Msg(res, "Count fetched.", { missing: await coverFetch.countMissing() });
});

const fetchCovers = asyncHandler(async (req, res) => {
  const { error, value } = catalogExchangeSchema.coverFetch.validate(
    req.body || {},
  );
  if (error) throw httpError(error.message, 400);
  const job = jobs.startJob({
    type: "cover-fetch",
    userId: userOf(req).id,
    run: (progress) =>
      coverFetch.fetchMissingCovers({ ...value, onProgress: progress }),
  });
  Msg(res, "Cover fetch started.", job, 202);
});

module.exports = {
  exportAs,
  importAs,
  getJob,
  jobReport,
  missingCovers,
  fetchCovers,
};
