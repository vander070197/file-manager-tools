// Multi-step remote operations: recursive delete / chmod / copy / move / zip.
const fs = require("fs");
const archiver = require("archiver");
const jobs = require("./jobs");
const staging = require("./staging");
const paths = require("./paths");
const { AppError, cancelled } = require("./errors");

const check = (job) => {
  if (job.controller.signal.aborted) throw cancelled();
};

// Lists everything below `root`. Symlinks are reported but never followed.
async function walk(remote, root, job) {
  const dirs = [root];
  const files = [];
  const links = [];
  for (let i = 0; i < dirs.length; i++) {
    check(job);
    const dir = dirs[i];
    job.current = dir;
    let entries;
    try {
      entries = await remote.run((a) => a.list(dir), { attempts: 3 });
    } catch (e) {
      if (e.code === "NOT_CONNECTED") throw e;
      jobs.addError(job, dir, e);
      continue;
    }
    for (const entry of entries) {
      const full = paths.join(dir, entry.name);
      if (entry.type === "folder") dirs.push(full);
      else if (entry.type === "link") links.push(full);
      else files.push({ path: full, size: entry.size || 0 });
    }
  }
  return { dirs, files, links }; // dirs are in parent-before-child order
}

// Runs action(target) for each one, recording failures without stopping.
async function each(job, targets, action) {
  for (const target of targets) {
    check(job);
    job.current = target.path;
    try {
      await action(target);
    } catch (e) {
      check(job);
      if (e.code === "NOT_CONNECTED") throw e;
      jobs.addError(job, target.path, e);
    }
    job.done++;
  }
}

async function remove(remote, items, job) {
  const targets = [];
  for (const item of items) {
    if (item.type !== "folder") {
      targets.push({ path: item.path, dir: false });
      continue;
    }
    const tree = await walk(remote, item.path, job);
    for (const f of tree.files) targets.push({ path: f.path, dir: false });
    for (const l of tree.links) targets.push({ path: l, dir: false });
    for (const d of tree.dirs.reverse()) targets.push({ path: d, dir: true });
  }
  job.total = targets.length;
  await each(job, targets, (t) => remote.run((a) => (t.dir ? a.removeDir(t.path) : a.removeFile(t.path))));
}

async function chmod(remote, items, mode, { recursive, apply }, job) {
  const targets = [];
  const wanted = (isDir) => apply === "all" || (apply === "folders") === isDir;
  for (const item of items) {
    if (item.type === "folder" && recursive) {
      const tree = await walk(remote, item.path, job);
      // Children first, so a restrictive mode on a parent cannot lock us out.
      if (wanted(false)) for (const f of tree.files) targets.push({ path: f.path });
      if (wanted(true)) for (const d of tree.dirs.reverse()) targets.push({ path: d });
    } else {
      targets.push({ path: item.path });
    }
  }
  job.total = targets.length;
  await each(job, targets, (t) => remote.run((a) => a.chmod(t.path, mode), { attempts: 2 }));
}

// Downloads a remote file completely into a staging file and returns its path.
async function fetchToTemp(remote, remotePath, job, onBytes) {
  const temp = staging.newFile();
  try {
    await remote.run(
      async (a) => {
        const out = fs.createWriteStream(temp);
        const closed = new Promise((resolve) => out.once("close", resolve));
        out.on("error", () => {});
        const timer = onBytes && setInterval(() => onBytes(out.bytesWritten), 200);
        try {
          await a.download(remotePath, out);
        } finally {
          clearInterval(timer);
          out.end();
          await closed;
        }
        if (out.errored) throw out.errored;
      },
      { transfer: true, attempts: 3, signal: job.controller.signal }
    );
    return temp;
  } catch (e) {
    await staging.remove(temp);
    throw e;
  }
}

async function copyFile(remote, from, to, job) {
  const base = job.bytesDone;
  const temp = await fetchToTemp(remote, from, job);
  try {
    await remote.run((a) => a.upload(temp, to, (n) => (job.bytesDone = base + n)), {
      transfer: true,
      attempts: 3,
      signal: job.controller.signal,
    });
  } finally {
    await staging.remove(temp);
  }
}

async function listByName(remote, dir) {
  const entries = await remote.run((a) => a.list(dir), { attempts: 3 });
  return new Map(entries.map((e) => [e.name, e]));
}

// Decides the destination name for one item, or null to skip it.
function resolveTarget(item, destDir, existing, conflict, copying) {
  const name = paths.base(item.path);
  const samePlace = paths.parent(item.path) === destDir;
  if (item.type === "folder" && paths.isInside(destDir, item.path)) {
    throw new AppError(400, "A folder cannot be " + (copying ? "copied" : "moved") + " into itself.");
  }
  if (samePlace && !copying) return null;
  if (!existing.has(name)) return name;
  // Duplicating in place always keeps both.
  if (samePlace || conflict === "rename") return paths.uniqueName(name, existing);
  if (conflict === "skip") return null;
  if ((existing.get(name).type === "folder") !== (item.type === "folder")) {
    throw new AppError(409, "A " + existing.get(name).type + " with this name already exists.");
  }
  return name;
}

async function copy(remote, items, destDir, conflict, job) {
  const existing = await listByName(remote, destDir);
  const plan = [];
  for (const item of items) {
    check(job);
    try {
      if (item.type === "link") throw new AppError(400, "Symbolic links cannot be copied.");
      const name = resolveTarget(item, destDir, existing, conflict, true);
      if (name === null) continue;
      existing.set(name, item);
      const target = paths.join(destDir, name);
      if (item.type === "folder") {
        const tree = await walk(remote, item.path, job);
        const rebase = (p) => target + p.slice(item.path.length);
        for (const d of tree.dirs) plan.push({ path: d, to: rebase(d), dir: true });
        for (const f of tree.files) plan.push({ path: f.path, to: rebase(f.path), size: f.size });
        for (const l of tree.links) jobs.addError(job, l, new AppError(400, "Symbolic link skipped."));
      } else {
        const info = await remote.run((a) => a.stat(item.path), { attempts: 3 });
        if (!info) throw new AppError(404, "File no longer exists.");
        plan.push({ path: item.path, to: target, size: info.size || 0 });
      }
    } catch (e) {
      check(job);
      if (e.code === "NOT_CONNECTED") throw e;
      jobs.addError(job, item.path, e);
    }
  }
  job.total = plan.length;
  job.bytesTotal = plan.reduce((sum, p) => sum + (p.size || 0), 0);
  let finished = 0;
  await each(job, plan, async (step) => {
    try {
      if (step.dir) await remote.run((a) => a.ensureDir(step.to));
      else await copyFile(remote, step.path, step.to, job);
    } finally {
      finished += step.size || 0;
      job.bytesDone = finished;
    }
  });
}

async function move(remote, items, destDir, conflict, job) {
  const existing = await listByName(remote, destDir);
  job.total = items.length;
  await each(job, items, async (item) => {
    const name = resolveTarget(item, destDir, existing, conflict, false);
    if (name === null) return;
    const target = paths.join(destDir, name);
    const clash = existing.get(name);
    if (clash && clash.type === "folder") {
      throw new AppError(409, "The folder already exists at the destination. Choose “Keep both” instead.");
    }
    await remote.run(async (a) => {
      if (!clash) return a.rename(item.path, target);
      // Keep the old file until the new one is in place.
      const backup = target + ".webfm-bak-" + Date.now();
      await a.rename(target, backup);
      try {
        await a.rename(item.path, target);
      } catch (e) {
        await a.rename(backup, target).catch(() => {});
        throw e;
      }
      await a.removeFile(backup);
    });
    existing.set(name, item);
  });
}

// Builds the ZIP on disk. Each file is fetched completely before it is added,
// so a failed transfer is reported instead of leaving a truncated entry.
async function zip(remote, items, zipPath, job) {
  const dirs = [];
  const files = [];
  for (const item of items) {
    const name = paths.base(item.path);
    if (item.type === "folder") {
      const tree = await walk(remote, item.path, job);
      const entry = (p) => name + p.slice(item.path.length);
      for (const d of tree.dirs) dirs.push(entry(d));
      for (const f of tree.files) files.push({ ...f, entry: entry(f.path) });
      for (const l of tree.links) jobs.addError(job, l, new AppError(400, "Symbolic link skipped."));
    } else {
      try {
        const info = await remote.run((a) => a.stat(item.path), { attempts: 3 });
        if (!info) throw new AppError(404, "File no longer exists.");
        files.push({ path: item.path, size: info.size || 0, entry: name });
      } catch (e) {
        if (e.code === "NOT_CONNECTED") throw e;
        jobs.addError(job, item.path, e);
      }
    }
  }
  if (!dirs.length && !files.length) throw new AppError(404, "Nothing could be added to the ZIP.");

  job.total = files.length;
  job.bytesTotal = files.reduce((sum, f) => sum + f.size, 0);

  const archive = archiver("zip", { zlib: { level: 5 } });
  const out = fs.createWriteStream(zipPath);
  const written = new Promise((resolve, reject) => {
    out.once("close", resolve);
    out.once("error", reject);
    archive.once("error", reject);
  });
  written.catch(() => {});
  archive.pipe(out);

  // Windows treats "\" as a separator, which could escape the extract folder.
  const safe = (n) => n.replace(/\\/g, "_");
  const append = (add) =>
    new Promise((resolve, reject) => {
      const onEntry = () => {
        archive.off("error", onError);
        resolve();
      };
      const onError = (e) => {
        archive.off("entry", onEntry);
        reject(e);
      };
      archive.once("entry", onEntry);
      archive.once("error", onError);
      add();
    });

  try {
    for (const dir of dirs) {
      await append(() => archive.append(Buffer.alloc(0), { name: safe(dir) + "/" }));
    }
    let finished = 0;
    await each(job, files, async (file) => {
      let temp;
      try {
        temp = await fetchToTemp(remote, file.path, job, (n) => (job.bytesDone = finished + n));
        await append(() => archive.file(temp, { name: safe(file.entry) }));
      } finally {
        if (temp) await staging.remove(temp);
        finished += file.size;
        job.bytesDone = finished;
      }
    });
    job.current = "Finalising archive";
    await archive.finalize();
    await written;
    const { size } = await fs.promises.stat(zipPath);
    if (size !== archive.pointer()) throw new AppError(500, "The ZIP file was not written completely.");
    job.size = size;
  } catch (e) {
    archive.abort();
    out.destroy();
    await staging.remove(zipPath);
    throw e;
  }
}

module.exports = { walk, remove, chmod, copy, move, zip };
