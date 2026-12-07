// Chunked uploads: browser -> staging file (resumable) -> remote server (job).
const express = require("express");
const crypto = require("crypto");
const fs = require("fs");
const { pipeline } = require("stream/promises");
const { Transform } = require("stream");

const connections = require("../lib/connectionManager");
const jobs = require("../lib/jobs");
const staging = require("../lib/staging");
const paths = require("../lib/paths");
const { AppError } = require("../lib/errors");

const router = express.Router();
const CHUNK_SIZE = 8 * 1024 * 1024;
const STALE_MS = 2 * 60 * 60 * 1000;
const MAX_UPLOAD_BYTES = Number(process.env.MAX_UPLOAD_BYTES) || Infinity;
const uploads = new Map();

const handle = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (e) {
    next(e);
  }
};

const serverKey = ({ config: c }) => [c.protocol, c.host, c.port, c.username].join("|");

function find(req) {
  const upload = uploads.get(req.params.id);
  if (!upload || upload.owner !== req.sessionID) throw new AppError(404, "Upload not found. Start it again.");
  upload.updatedAt = Date.now();
  return upload;
}

function discard(upload) {
  uploads.delete(upload.id);
  staging.remove(upload.file);
}

router.post(
  "/",
  handle(async (req, res) => {
    const remote = connections.requireSession(req.sessionID);
    const { targetDir, relPath, size, overwrite } = req.body || {};
    if (!Number.isSafeInteger(size) || size < 0) throw new AppError(400, "Invalid file size.");
    if (size > MAX_UPLOAD_BYTES) throw new AppError(413, "File is larger than the configured upload limit.");
    const parts = String(relPath || "").split("/").filter(Boolean).map(paths.cleanName);
    if (!parts.length) throw new AppError(400, "A file name is required.");
    const upload = {
      id: crypto.randomBytes(16).toString("hex"),
      owner: req.sessionID,
      server: serverKey(remote),
      target: paths.join(paths.clean(targetDir), parts.join("/")),
      size,
      overwrite: !!overwrite,
      received: 0,
      writing: false,
      sending: false,
      file: staging.newFile(),
      updatedAt: Date.now(),
    };
    await fs.promises.writeFile(upload.file, "", { mode: 0o600 });
    uploads.set(upload.id, upload);
    res.json({ id: upload.id, chunkSize: CHUNK_SIZE, received: 0 });
  })
);

router.get(
  "/:id",
  handle((req, res) => {
    res.json({ received: find(req).received });
  })
);

router.put(
  "/:id",
  handle(async (req, res) => {
    const upload = find(req);
    const offset = Number(req.query.offset);
    if (upload.writing || upload.sending || offset !== upload.received) {
      req.resume();
      return res.status(409).json({ error: "Chunk out of order.", code: "OFFSET", received: upload.received });
    }
    upload.writing = true;
    let written = 0;
    const limit = new Transform({
      transform(chunk, enc, cb) {
        written += chunk.length;
        if (written > CHUNK_SIZE || offset + written > upload.size) cb(new AppError(413, "Chunk is too large."));
        else cb(null, chunk);
      },
    });
    try {
      await pipeline(req, limit, fs.createWriteStream(upload.file, { flags: "r+", start: offset }));
      // Only a fully received chunk counts; a broken one is simply sent again.
      upload.received = offset + written;
      res.json({ received: upload.received });
    } finally {
      upload.writing = false;
    }
  })
);

router.post(
  "/:id/complete",
  handle((req, res) => {
    const upload = find(req);
    const remote = connections.requireSession(req.sessionID);
    if (upload.server !== serverKey(remote)) throw new AppError(409, "This upload was started on a different server.");
    if (upload.received !== upload.size) throw new AppError(409, "The file has not been fully received.");
    if (upload.sending) throw new AppError(409, "This upload is already being sent.");
    upload.sending = true;
    const job = jobs.create(req.sessionID, "upload", { bytesTotal: upload.size, total: 1, current: upload.target });

    jobs.run(job, async () => {
      const signal = job.controller.signal;
      try {
        await remote.run(
          async (a) => {
            const dir = paths.parent(upload.target);
            if (dir !== "/") await a.ensureDir(dir);
            const existing = await a.stat(upload.target);
            if (existing && existing.type === "folder") throw new AppError(409, "A folder with this name already exists.");
            if (existing && !upload.overwrite) throw new AppError(409, "The file already exists on the server.");
            // From here on a retry is replacing our own partial file.
            upload.overwrite = true;
            await a.upload(upload.file, upload.target, (n) => {
              job.bytesDone = n;
              upload.updatedAt = Date.now();
            });
            const after = await a.stat(upload.target);
            if (after && after.type === "file" && after.size !== upload.size) {
              throw new AppError(502, `Size mismatch after upload (${after.size} of ${upload.size} bytes).`);
            }
          },
          { transfer: true, attempts: 3, signal }
        );
        job.done = 1;
        discard(upload);
      } finally {
        // On failure the staged file stays, so retrying skips the browser half.
        upload.sending = false;
        upload.updatedAt = Date.now();
        if (signal.aborted) discard(upload);
      }
    });
    res.status(202).json({ jobId: job.id });
  })
);

router.delete("/:id", (req, res) => {
  const upload = uploads.get(req.params.id);
  if (upload && upload.owner === req.sessionID && !upload.sending) discard(upload);
  res.json({ ok: true });
});

setInterval(() => {
  for (const upload of uploads.values()) {
    if (!upload.sending && !upload.writing && Date.now() - upload.updatedAt > STALE_MS) discard(upload);
  }
}, 10 * 60 * 1000).unref();

module.exports = router;
