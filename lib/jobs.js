// Registry of long-running operations. The browser starts a job, gets its id
// back immediately and polls it, so no request stays open long enough to time out.
const crypto = require("crypto");
const { AppError, describe } = require("./errors");

const RETAIN_MS = 30 * 60 * 1000;
const MAX_ERRORS = 200;
const jobs = new Map();

function create(owner, type, extra = {}) {
  const job = {
    id: crypto.randomBytes(16).toString("hex"),
    owner,
    type,
    state: "running", // waiting | running | done | error | cancelled
    done: 0,
    total: 0,
    bytesDone: 0,
    bytesTotal: 0,
    current: null,
    errors: [],
    errorCount: 0,
    error: null,
    updatedAt: Date.now(),
    controller: new AbortController(),
    onDispose: null,
    ...extra,
  };
  jobs.set(job.id, job);
  return job;
}

function get(owner, id) {
  const job = jobs.get(id);
  if (!job || job.owner !== owner) throw new AppError(404, "This operation is no longer available.");
  job.updatedAt = Date.now();
  return job;
}

function addError(job, path, err) {
  job.errorCount++;
  if (job.errors.length < MAX_ERRORS) job.errors.push({ path, error: describe(err).message });
}

// Runs work(job) in the background and records the outcome.
function run(job, work) {
  Promise.resolve()
    .then(() => work(job))
    .then(() => {
      job.state = job.controller.signal.aborted ? "cancelled" : "done";
    })
    .catch((e) => {
      if (job.controller.signal.aborted) job.state = "cancelled";
      else {
        job.state = "error";
        job.error = describe(e).message;
      }
    })
    .finally(() => {
      job.current = null;
      job.updatedAt = Date.now();
    });
  return job;
}

function cancel(job) {
  if (job.state === "done" || job.state === "error") return;
  job.state = "cancelled";
  job.controller.abort();
}

function cancelAll(owner) {
  for (const job of jobs.values()) if (job.owner === owner) cancel(job);
}

function view(job) {
  const { owner, controller, onDispose, target, updatedAt, ...rest } = job;
  return rest;
}

setInterval(() => {
  for (const [id, job] of jobs) {
    if (job.state !== "running" && Date.now() - job.updatedAt > RETAIN_MS) {
      job.onDispose?.();
      jobs.delete(id);
    }
  }
}, 60 * 1000).unref();

module.exports = { create, get, run, cancel, cancelAll, addError, view };
