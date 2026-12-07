// The transfer queue: chunked uploads, downloads and background operations.
import { $, h, icon, api, apiError, emit, fmtSize, sleep, plural, modal, baseName, parentPath, toast } from "./ui.js";

const PARALLEL_UPLOADS = 2;
const CHUNK_RETRIES = 5;
const ACTIVE = ["queued", "running", "waiting"];

const tasks = new Set();
let runningUploads = 0;

export function log(message, kind = "") {
  const list = $("#logList");
  const time = new Date().toLocaleTimeString();
  list.append(h("div", { class: "log-line " + kind }, h("time", {}, time), message));
  while (list.children.length > 500) list.firstChild.remove();
  if (!list.hidden) list.lastChild.scrollIntoView({ block: "nearest" });
}

export const hasActiveUploads = () => [...tasks].some((t) => t.upload && ACTIVE.includes(t.state));

function updateCount() {
  const n = [...tasks].filter((t) => ACTIVE.includes(t.state)).length;
  $("#activeCount").textContent = n;
  $("#activeCount").hidden = n === 0;
}

function createTask({ name, title, iconName, state = "running" }) {
  const bar = h("i");
  const status = h("span", { class: "task-status" });
  const buttons = h("span", { class: "task-buttons" });
  const el = h(
    "div",
    { class: "task" },
    icon(iconName),
    h("span", { class: "task-name", title: title || name }, name),
    h("span", { class: "bar" }, bar),
    status,
    buttons
  );
  const task = {
    name,
    state,
    el,
    cancel: null,
    retry: null,
    errors: [],
    update({ state: next = task.state, text, percent, indeterminate = false } = {}) {
      const changed = next !== task.state || !buttons.hasChildNodes();
      task.state = next;
      el.className = "task " + next + (indeterminate ? " indeterminate" : "");
      if (text !== undefined) {
        status.textContent = text;
        status.title = text;
      }
      if (percent !== undefined) bar.style.width = Math.max(0, Math.min(100, percent)) + "%";
      if (changed) drawButtons();
      updateCount();
    },
    remove() {
      // Free the server's staged copy of an upload that will not be retried.
      if (task.upload?.id && task.state !== "done") api("DELETE", "/api/uploads/" + task.upload.id).catch(() => {});
      tasks.delete(task);
      el.remove();
      if (!tasks.size) $("#taskList").append(h("div", { class: "dock-empty" }, "No transfers yet."));
      updateCount();
    },
  };

  const button = (iconName2, label, onclick) =>
    h("button", { class: "icon-btn", type: "button", title: label, "aria-label": label, onclick }, icon(iconName2));

  function drawButtons() {
    const list = [];
    if (task.errors.length) list.push(button("info", "Show errors", () => showErrors(task.name, task.errors)));
    if (task.retry && (task.state === "error" || task.state === "cancelled")) {
      list.push(button("retry", "Retry", () => task.retry()));
    }
    if (ACTIVE.includes(task.state)) {
      if (task.cancel) list.push(button("close", "Cancel", () => task.cancel()));
    } else {
      list.push(button("close", "Remove", () => task.remove()));
    }
    buttons.replaceChildren(...list);
  }

  $("#taskList .dock-empty")?.remove();
  $("#taskList").prepend(el);
  tasks.add(task);
  task.update({ state });
  return task;
}

export function clearFinished() {
  for (const task of [...tasks]) if (!ACTIVE.includes(task.state)) task.remove();
}

export function cancelAll() {
  for (const task of [...tasks]) {
    if (ACTIVE.includes(task.state)) task.cancel?.();
    task.remove();
  }
}

function showErrors(title, errors) {
  modal({
    title: `${title}: ${plural(errors.length, "problem")}`,
    body: errors.map((e) => h("div", { class: "result" }, e.path, h("span", {}, e.error))),
  });
}

export function openDock() {
  $("#dock").classList.remove("collapsed");
}

// Polls a server job until it reaches a final state.
async function pollJob(jobId, onTick, shouldStop = () => false) {
  let delay = 250;
  let misses = 0;
  while (!shouldStop()) {
    await sleep(delay);
    delay = Math.min(1000, delay + 100);
    let job;
    try {
      job = await api("GET", "/api/files/jobs/" + jobId);
      misses = 0;
    } catch (e) {
      // Ride out short network drops; the job keeps running on the server.
      if (e.status === 401 || e.status === 404 || ++misses > 15) throw e;
      delay = 2000;
      continue;
    }
    onTick(job);
    if (["done", "error", "cancelled"].includes(job.state)) return job;
  }
  return null;
}

function speedMeter() {
  let mark = performance.now();
  let markBytes = 0;
  let speed = 0;
  return (done, total) => {
    const now = performance.now();
    if (done < markBytes) markBytes = done;
    if (now - mark >= 500) {
      const current = ((done - markBytes) * 1000) / (now - mark);
      speed = speed ? speed * 0.6 + current * 0.4 : current;
      mark = now;
      markBytes = done;
    }
    let text = total ? `${fmtSize(done)} of ${fmtSize(total)}` : fmtSize(done);
    if (speed > 0) {
      text += ` · ${fmtSize(Math.round(speed))}/s`;
      const left = total ? Math.round((total - done) / speed) : 0;
      if (left > 0) text += left < 60 ? ` · ${left}s left` : ` · ${Math.floor(left / 60)}m ${left % 60}s left`;
    }
    return text;
  };
}

/* ---------- server-side operations (delete, copy, move, chmod, zip) ---------- */

export async function runOperation({ name, iconName, url, body, onDone }) {
  const task = createTask({ name, iconName });
  task.update({ text: "Starting…", indeterminate: true });
  let jobId;
  try {
    ({ jobId } = await api("POST", url, body));
    task.cancel = () => api("DELETE", "/api/files/jobs/" + jobId).catch((e) => toast(e.message, "error"));
    task.update({ state: "waiting" });
    task.update({ state: "running", indeterminate: true });
    const meter = speedMeter();
    const job = await pollJob(jobId, (j) => {
      if (j.state !== "running") return;
      const percent = j.bytesTotal ? (j.bytesDone / j.bytesTotal) * 100 : j.total ? (j.done / j.total) * 100 : 0;
      let text = j.total ? `${j.done} of ${j.total}` : "Scanning…";
      if (j.bytesTotal) text += " · " + meter(j.bytesDone, j.bytesTotal);
      else if (j.current) text += " · " + baseName(j.current);
      task.update({ text, percent, indeterminate: !j.total });
    });
    task.errors = job.errors || [];
    if (job.state === "cancelled") {
      task.update({ state: "cancelled", text: "Cancelled" });
    } else if (job.state === "error") {
      task.update({ state: "error", text: job.error });
      log(`${name} failed: ${job.error}`, "error");
      toast(`${name} failed: ${job.error}`, "error");
    } else if (job.errorCount) {
      task.update({ state: "warning", text: `Finished with ${plural(job.errorCount, "problem")}`, percent: 100 });
      log(`${name}: finished with ${plural(job.errorCount, "problem")}`, "error");
      showErrors(name, task.errors);
    } else {
      task.update({ state: "done", text: "Completed", percent: 100 });
      log(name + ": completed");
    }
    onDone?.(job, jobId);
  } catch (e) {
    task.update({ state: "error", text: e.message });
    log(`${name} failed: ${e.message}`, "error");
    toast(e.message, "error");
    onDone?.(null, jobId);
  }
}

/* ---------- downloads ---------- */

// Lets the browser's own download manager write the file to disk.
export function saveUrl(url, filename) {
  const link = h("a", { href: url, download: filename });
  document.body.append(link);
  link.click();
  link.remove();
}

export async function download(remotePath) {
  const name = baseName(remotePath);
  const task = createTask({ name, title: remotePath, iconName: "download", state: "waiting" });
  openDock();
  task.update({ text: "Preparing…", indeterminate: true });
  task.retry = () => {
    task.remove();
    download(remotePath);
  };
  try {
    const { jobId, url } = await api("POST", "/api/files/download", { path: remotePath });
    let stopped = false;
    task.cancel = () => {
      stopped = true;
      task.update({ state: "cancelled", text: "Cancelled" });
      api("DELETE", "/api/files/jobs/" + jobId).catch(() => {});
    };
    saveUrl(url, name);
    const meter = speedMeter();
    let waited = Date.now();
    const job = await pollJob(
      jobId,
      (j) => {
        if (stopped) return;
        if (j.state === "waiting") {
          task.update({ state: "waiting", text: "Waiting for the browser…", indeterminate: true });
          return;
        }
        waited = null;
        if (j.state === "running") {
          task.update({
            state: "running",
            text: meter(j.bytesDone, j.bytesTotal),
            percent: j.bytesTotal ? (j.bytesDone / j.bytesTotal) * 100 : 0,
            indeterminate: !j.bytesTotal,
          });
        }
      },
      () => stopped || (waited && Date.now() - waited > 120000)
    );
    if (stopped) return;
    if (!job) task.update({ state: "error", text: "The browser did not start the download." });
    else if (job.state === "done") {
      task.update({ state: "done", text: "Sent to your browser · " + fmtSize(job.bytesDone), percent: 100 });
      log("Downloaded " + remotePath);
    } else {
      const text = job.error || "Interrupted";
      task.update({ state: job.state, text });
      log(`Download of ${remotePath}: ${text}`, "error");
    }
  } catch (e) {
    task.update({ state: "error", text: e.message });
    toast(e.message, "error");
  }
}

/* ---------- uploads ---------- */

export function queueUpload({ file, targetDir, relPath, overwrite }) {
  const target = targetDir === "/" ? "/" + relPath : targetDir + "/" + relPath;
  const task = createTask({ name: relPath, title: target, iconName: "upload", state: "queued" });
  Object.assign(task, {
    upload: { file, targetDir, relPath, overwrite, target, id: null, xhr: null, jobId: null, run: 0 },
    cancel: () => cancelUpload(task),
    retry: () => {
      task.update({ state: "queued", text: "Queued", percent: 0 });
      pump();
    },
  });
  task.update({ text: "Queued · " + fmtSize(file.size) });
  openDock();
  pump();
}

function pump() {
  // Oldest first (the set keeps insertion order).
  for (const task of tasks) {
    if (runningUploads >= PARALLEL_UPLOADS) return;
    if (!task.upload || task.state !== "queued") continue;
    runningUploads++;
    task.update({ state: "running", indeterminate: true, text: "Starting…" });
    sendUpload(task).finally(() => {
      runningUploads--;
      pump();
    });
  }
}

function cancelUpload(task) {
  const u = task.upload;
  u.run++;
  u.xhr?.abort();
  if (u.jobId) api("DELETE", "/api/files/jobs/" + u.jobId).catch(() => {});
  else if (u.id) api("DELETE", "/api/uploads/" + u.id).catch(() => {});
  u.id = u.jobId = null;
  task.update({ state: "cancelled", text: "Cancelled" });
}

// XMLHttpRequest rather than fetch, because only it reports upload progress.
function putChunk(u, offset, blob, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    u.xhr = xhr;
    xhr.open("PUT", `/api/uploads/${u.id}?offset=${offset}`);
    xhr.setRequestHeader("X-WebFM", "1");
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.timeout = 10 * 60 * 1000;
    xhr.upload.onprogress = (e) => onProgress(offset + e.loaded);
    xhr.onload = () => {
      let data = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch (e) {
        /* proxy error page */
      }
      if (xhr.status === 200 && data) resolve(data.received);
      else if (data && data.code === "OFFSET") resolve(data.received);
      else reject(apiError(xhr.status, data));
    };
    const failed = (message) => () => reject(Object.assign(new Error(message), { status: 0 }));
    xhr.onerror = failed("Network error");
    xhr.ontimeout = failed("The upload timed out");
    xhr.onabort = failed("Cancelled");
    xhr.send(blob);
  });
}

async function sendUpload(task) {
  const u = task.upload;
  const run = ++u.run;
  const cancelled = () => u.run !== run;
  try {
    let chunkSize = 8 * 1024 * 1024;
    let received = 0;
    // Resume where a previous attempt stopped, if the server still has it.
    if (u.id) {
      try {
        ({ received } = await api("GET", "/api/uploads/" + u.id));
      } catch (e) {
        if (e.status !== 404) throw e;
        u.id = null;
      }
    }
    if (!u.id) {
      const created = await api("POST", "/api/uploads", {
        targetDir: u.targetDir,
        relPath: u.relPath,
        size: u.file.size,
        overwrite: u.overwrite,
      });
      u.id = created.id;
      chunkSize = created.chunkSize;
      received = 0;
    }
    if (cancelled()) return;

    // Overall bar: first half browser -> app, second half app -> FTP/SFTP.
    const total = u.file.size;
    let meter = speedMeter();
    let failures = 0;
    while (received < total) {
      try {
        received = await putChunk(u, received, u.file.slice(received, received + chunkSize), (sent) => {
          if (!cancelled()) {
            task.update({ text: "Sending · " + meter(sent, total), percent: (sent / total) * 50 });
          }
        });
        failures = 0;
      } catch (e) {
        if (cancelled()) return;
        const retryable = e.status === 0 || e.status >= 500;
        if (!retryable || ++failures > CHUNK_RETRIES) throw e;
        task.update({ text: `Connection problem, retrying (${failures}/${CHUNK_RETRIES})…` });
        await sleep(1000 * 2 ** (failures - 1));
        received = (await api("GET", "/api/uploads/" + u.id).catch(() => ({ received }))).received;
      }
      if (cancelled()) return;
    }

    const { jobId } = await api("POST", `/api/uploads/${u.id}/complete`);
    u.jobId = jobId;
    meter = speedMeter();
    task.update({ text: "Writing to server…", percent: 50 });
    const job = await pollJob(
      jobId,
      (j) => {
        if (cancelled() || j.state !== "running") return;
        task.update({
          text: "Writing to server · " + meter(j.bytesDone, total),
          percent: 50 + (total ? (j.bytesDone / total) * 50 : 0),
        });
      },
      cancelled
    );
    if (cancelled()) return;
    u.jobId = null;
    if (job.state !== "done") throw new Error(job.error || "Cancelled");
    u.id = null;
    task.update({ state: "done", text: "Uploaded · " + fmtSize(total), percent: 100 });
    log("Uploaded " + u.target);
    emit("changed", parentPath(u.target));
  } catch (e) {
    if (cancelled()) return;
    u.jobId = null;
    task.update({ state: "error", text: e.message });
    log(`Upload of ${u.target} failed: ${e.message}`, "error");
  }
}
