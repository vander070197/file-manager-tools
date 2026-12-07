const express = require("express");
const { PassThrough } = require("stream");

const connections = require("../lib/connectionManager");
const sitesStore = require("../lib/sitesStore");
const jobs = require("../lib/jobs");
const ops = require("../lib/operations");
const staging = require("../lib/staging");
const paths = require("../lib/paths");
const { parseConfig } = require("../lib/siteConfig");
const { AppError, describe } = require("../lib/errors");
const { countingStream } = require("../lib/progressStream");

const router = express.Router();

// Express 4 does not catch rejected promises on its own.
const handle = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (e) {
    next(e);
  }
};
const remoteFor = (req) => connections.requireSession(req.sessionID);

function parseItems(body) {
  const items = body && body.items;
  if (!Array.isArray(items) || !items.length) throw new AppError(400, "No items selected.");
  return items.map((item) => {
    const path = paths.clean(item && item.path);
    if (path === "/") throw new AppError(400, "The root folder cannot be modified.");
    return { path, type: item.type === "folder" || item.type === "link" ? item.type : "file" };
  });
}

function startJob(req, res, type, work) {
  const job = jobs.create(req.sessionID, type);
  jobs.run(job, work);
  res.status(202).json({ jobId: job.id });
}

/* ---------- connection ---------- */

router.post(
  "/connect",
  handle(async (req, res) => {
    const body = req.body || {};
    const source = body.siteId ? sitesStore.getForConnect(body.siteId) : body;
    const config = { ...parseConfig(source), siteName: source.name };
    let result;
    try {
      result = await connections.connect(req.sessionID, config);
    } catch (e) {
      throw new AppError(502, "Could not connect: " + describe(e).message);
    }
    const { remote, startDir } = result;
    res.json({ protocol: remote.protocol, host: remote.host, siteName: remote.siteName, secure: config.secure, startDir });
  })
);

router.post("/disconnect", (req, res) => {
  connections.disconnect(req.sessionID);
  res.json({ ok: true });
});

router.get("/status", (req, res) => {
  const s = connections.get(req.sessionID);
  if (!s) return res.json({ connected: false });
  res.json({ connected: true, protocol: s.protocol, host: s.host, siteName: s.siteName, secure: s.config.secure });
});

/* ---------- browsing and simple changes ---------- */

router.get(
  "/list",
  handle(async (req, res) => {
    const dir = paths.clean(req.query.path || "/");
    const entries = await remoteFor(req).run((a) => a.list(dir), { attempts: 2 });
    res.json({ path: dir, entries });
  })
);

router.post(
  "/mkdir",
  handle(async (req, res) => {
    const { dir, name, path } = req.body || {};
    const remote = remoteFor(req);
    // `path` is used by folder uploads: create it and any missing parents.
    if (path) {
      const full = paths.clean(path);
      await remote.run((a) => a.ensureDir(full), { attempts: 2 });
      return res.json({ ok: true, path: full });
    }
    const full = paths.join(paths.clean(dir), paths.cleanName(name));
    await remote.run(async (a) => {
      if (await a.stat(full)) throw new AppError(409, "A file or folder with that name already exists.");
      await a.mkdir(full);
    });
    res.json({ ok: true, path: full });
  })
);

router.post(
  "/rename",
  handle(async (req, res) => {
    const [item] = parseItems({ items: [{ path: req.body && req.body.path }] });
    const target = paths.join(paths.parent(item.path), paths.cleanName(req.body.newName));
    await remoteFor(req).run(async (a) => {
      if (target === item.path) return;
      const caseOnly = target.toLowerCase() === item.path.toLowerCase();
      if (!caseOnly && (await a.stat(target))) throw new AppError(409, "A file or folder with that name already exists.");
      await a.rename(item.path, target);
    });
    res.json({ ok: true, path: target });
  })
);

/* ---------- background operations ---------- */

router.post(
  "/delete",
  handle((req, res) => {
    const items = parseItems(req.body);
    const remote = remoteFor(req);
    startJob(req, res, "delete", (job) => ops.remove(remote, items, job));
  })
);

router.post(
  "/chmod",
  handle((req, res) => {
    const items = parseItems(req.body).filter((i) => i.type !== "link");
    const { mode, recursive, apply } = req.body;
    if (!/^[0-7]{3,4}$/.test(String(mode))) throw new AppError(400, "Permissions must be an octal value such as 644.");
    if (!items.length) throw new AppError(400, "Permissions cannot be set on symbolic links.");
    const options = { recursive: !!recursive, apply: apply === "files" || apply === "folders" ? apply : "all" };
    const remote = remoteFor(req);
    startJob(req, res, "chmod", (job) => ops.chmod(remote, items, String(mode), options, job));
  })
);

for (const kind of ["copy", "move"]) {
  router.post(
    "/" + kind,
    handle((req, res) => {
      const items = parseItems(req.body);
      const destDir = paths.clean(req.body.destDir);
      const conflict = ["overwrite", "skip"].includes(req.body.conflict) ? req.body.conflict : "rename";
      const remote = remoteFor(req);
      startJob(req, res, kind, (job) => ops[kind](remote, items, destDir, conflict, job));
    })
  );
}

/* ---------- ZIP download ---------- */

function zipName(items) {
  if (items.length === 1) return paths.base(items[0].path).replace(/\.zip$/i, "") + ".zip";
  const folder = paths.base(paths.parent(items[0].path)) || "files";
  return `${folder}-${items.length}-items.zip`;
}

router.post(
  "/zip",
  handle((req, res) => {
    const items = parseItems(req.body);
    const remote = remoteFor(req);
    const zipPath = staging.newFile();
    const job = jobs.create(req.sessionID, "zip", { filename: zipName(items) });
    job.target = zipPath;
    job.onDispose = () => staging.remove(zipPath);
    jobs.run(job, () => ops.zip(remote, items, zipPath, job));
    res.status(202).json({ jobId: job.id });
  })
);

router.get(
  "/zip/:id",
  handle((req, res) => {
    const job = jobs.get(req.sessionID, req.params.id);
    if (job.type !== "zip" || job.state !== "done") throw new AppError(404, "The ZIP is not available.");
    // res.download handles Range requests (resume) and non-ASCII names.
    res.download(job.target, job.filename, { dotfiles: "allow" }, (err) => {
      if (err && !res.headersSent) res.status(410).json({ error: "The ZIP is no longer available." });
    });
  })
);

/* ---------- single file download (streamed, resumable) ---------- */

router.post(
  "/download",
  handle(async (req, res) => {
    const remotePath = paths.clean(req.body && req.body.path);
    const info = await remoteFor(req).run((a) => a.stat(remotePath), { attempts: 2 });
    if (!info || info.type === "folder") throw new AppError(404, "File not found.");
    // A link's listed size is that of the link itself, so leave it unknown.
    const size = info.type === "file" ? info.size : null;
    const job = jobs.create(req.sessionID, "download", {
      state: "waiting",
      filename: paths.base(remotePath),
      bytesTotal: size || 0,
      size,
    });
    job.target = remotePath;
    res.json({ jobId: job.id, url: "/api/files/download/" + job.id });
  })
);

router.get(
  "/download/:id",
  handle(async (req, res) => {
    const job = jobs.get(req.sessionID, req.params.id);
    if (job.type !== "download") throw new AppError(404, "Download not found.");
    const remote = remoteFor(req);
    const { size } = job;

    let start = 0;
    const range = /^bytes=(\d+)-$/.exec(req.headers.range || "");
    if (range && size !== null) {
      start = Number(range[1]);
      if (start >= size) return res.status(416).set("Content-Range", "bytes */" + size).end();
      res.status(206).set("Content-Range", `bytes ${start}-${size - 1}/${size}`);
    }
    res.attachment(job.filename);
    res.type("application/octet-stream");
    if (size !== null) {
      res.set("Accept-Ranges", "bytes");
      res.set("Content-Length", String(size - start));
    }

    const controller = new AbortController();
    job.controller = controller;
    job.state = "running";
    job.error = null;
    job.bytesDone = start;
    res.on("close", () => {
      if (!res.writableFinished) controller.abort();
    });

    const counter = countingStream((n) => {
      job.bytesDone = start + n;
      job.updatedAt = Date.now();
    });
    const source = new PassThrough();
    source.pipe(counter).pipe(res);

    try {
      await remote.run((a) => a.download(job.target, source, start), { transfer: true, signal: controller.signal });
      job.state = "done";
    } catch (e) {
      const aborted = controller.signal.aborted;
      job.state = aborted ? "cancelled" : "error";
      job.error = aborted ? null : describe(e).message;
      // Break the connection so the browser never saves a partial file as complete.
      source.destroy();
      counter.destroy();
      res.destroy();
    }
  })
);

/* ---------- job status ---------- */

router.get(
  "/jobs/:id",
  handle((req, res) => {
    res.json(jobs.view(jobs.get(req.sessionID, req.params.id)));
  })
);

router.delete(
  "/jobs/:id",
  handle((req, res) => {
    jobs.cancel(jobs.get(req.sessionID, req.params.id));
    res.json({ ok: true });
  })
);

module.exports = router;
