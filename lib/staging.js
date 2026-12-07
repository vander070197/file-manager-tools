// Private temp directory for upload chunks, copies and ZIP files.
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const DIR = path.join(process.env.TEMP_DIR || os.tmpdir(), "webfm-staging");
const STALE_MS = 24 * 60 * 60 * 1000;

fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });

// Leftovers from an earlier run that was stopped mid-transfer.
for (const name of fs.readdirSync(DIR)) {
  const file = path.join(DIR, name);
  try {
    if (Date.now() - fs.statSync(file).mtimeMs > STALE_MS) fs.rmSync(file, { force: true });
  } catch (e) {
    /* in use or already gone */
  }
}

const newFile = () => path.join(DIR, crypto.randomBytes(16).toString("hex"));
const remove = (file) => fs.promises.rm(file, { force: true }).catch(() => {});

module.exports = { newFile, remove };
