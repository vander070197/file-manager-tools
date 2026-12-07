const fs = require("fs");
const path = require("path");
const { encrypt, decrypt } = require("./crypto");
const { AppError } = require("./errors");

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "..", "data");
const FILE = path.join(DATA_DIR, "sites.json");

function readRaw() {
  let text;
  try {
    text = fs.readFileSync(FILE, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
  try {
    const list = JSON.parse(text || "[]");
    if (!Array.isArray(list)) throw new Error("not a list");
    return list;
  } catch (e) {
    // Never treat a damaged file as empty: the next save would erase it.
    throw new AppError(500, "data/sites.json is damaged. Fix or remove it before saving sites.");
  }
}

function writeRaw(list) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const temp = FILE + ".tmp";
  fs.writeFileSync(temp, JSON.stringify(list, null, 2), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(temp, FILE);
}

// An encrypted empty string has an empty third ("ciphertext") part.
const hasSecret = (value) => !!String(value || "").split(":")[2];

// What the browser may see: never the password itself.
function publicView(site) {
  const { password, ...rest } = site;
  return { ...rest, hasPassword: hasSecret(password) };
}

function listSites() {
  return readRaw().map(publicView);
}

// Server-side only: the site with its password decrypted, for connecting.
function getForConnect(id) {
  const site = readRaw().find((s) => s.id === id);
  if (!site) throw new AppError(404, "Saved site not found.");
  const password = decrypt(site.password);
  if (!password && hasSecret(site.password)) {
    throw new AppError(400, "The saved password cannot be decrypted (was SESSION_SECRET changed?). Enter it again.");
  }
  return { ...site, password };
}

// A null password means "keep the stored one".
function saveSite(site) {
  const list = readRaw();
  const idx = list.findIndex((s) => s.id === site.id);
  const old = idx === -1 ? null : list[idx];
  let password;
  if (site.password === null) {
    // A stored password is only ever sent to the server it was saved for.
    const moved = old && (old.host !== site.host || old.username !== site.username || old.protocol !== site.protocol);
    if (moved && hasSecret(old.password)) {
      throw new AppError(400, "Enter the password again after changing the host, username or protocol.");
    }
    password = old ? old.password : encrypt("");
  } else {
    password = encrypt(site.password);
  }
  const stored = { ...site, password };
  if (idx === -1) list.push(stored);
  else list[idx] = stored;
  writeRaw(list);
  return publicView(stored);
}

function deleteSite(id) {
  writeRaw(readRaw().filter((s) => s.id !== id));
}

module.exports = { listSites, getForConnect, saveSite, deleteSite };
