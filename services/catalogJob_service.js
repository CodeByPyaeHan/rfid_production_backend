const crypto = require("crypto");
const { getIO } = require("../sockets/socketServer");

function httpError(msg, status) {
  const e = new Error(msg);
  e.status = status;
  return e;
}

const jobs = new Map();
const running = new Set();
const TTL_MS = 6 * 60 * 60 * 1000;
const INLINE_ISSUES = 200;

const trim = (r) =>
  r.issues
    ? {
        ...r,
        issues: r.issues.slice(0, INLINE_ISSUES),
        issues_total: r.issues.length + (r.issues_overflow || 0),
      }
    : r;
const view = (j) => ({
  id: j.id,
  type: j.type,
  status: j.status,
  stage: j.stage,
  processed: j.processed,
  total: j.total,
  error: j.error,
  result: j.result ? trim(j.result) : null,
});

function sweep() {
  for (const [id, j] of jobs)
    if (j.status !== "running" && Date.now() - j.created_at > TTL_MS)
      jobs.delete(id);
}

function startJob({
  type,
  userId,
  exclusive = true,
  lockKey = "catalog-write",
  run,
}) {
  if (exclusive && running.has(lockKey))
    throw httpError(
      "Another catalog import or cover fetch is already running — please wait for it to finish.",
      409,
    );
  sweep();

  const job = {
    id: crypto.randomUUID(),
    type,
    user_id: String(userId),
    status: "running",
    stage: "queued",
    processed: 0,
    total: 0,
    result: null,
    error: null,
    created_at: Date.now(),
  };
  jobs.set(job.id, job);
  if (exclusive) running.add(lockKey);

  const emit = (event) => {
    try {
      getIO().to(`user:${job.user_id}`).emit(event, view(job));
    } catch {
      /* socket မရှိလည်း client က poll လုပ်မယ် */
    }
  };
  const progress = (p) => {
    Object.assign(job, p);
    emit("catalog:job_progress");
  };

  setImmediate(async () => {
    try {
      job.result = await run(progress);
      job.status = "done";
    } catch (err) {
      job.status = "failed";
      job.error = err.message || "Job failed.";
      console.error(`[CatalogJob:${type}]`, err);
    } finally {
      if (exclusive) running.delete(lockKey);
      job.stage = "finished";
      emit("catalog:job_done");
    }
  });
  return view(job);
}

function getJob(id, requester) {
  // ပိုင်ရှင် (သို့) ADMIN ပဲ
  const job = jobs.get(id);
  if (
    !job ||
    (job.user_id !== String(requester.id) && requester.role !== "ADMIN")
  )
    throw httpError("Job not found.", 404);
  return job;
}

module.exports = { startJob, getJob, view };
