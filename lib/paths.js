const { AppError } = require("./errors");

// CR/LF/NUL in a path would let a request inject extra FTP commands.
const FORBIDDEN = /[\r\n\0]/;

// Normalises a client-supplied remote path to an absolute POSIX path.
function clean(p) {
  if (typeof p !== "string" || !p) throw new AppError(400, "A path is required.");
  if (FORBIDDEN.test(p)) throw new AppError(400, "Path contains invalid characters.");
  const out = [];
  for (const part of p.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return "/" + out.join("/");
}

function isSafeName(n) {
  return typeof n === "string" && n.trim() !== "" && n !== "." && n !== ".." && !n.includes("/") && !FORBIDDEN.test(n);
}

// Validates a single file or folder name.
function cleanName(n) {
  if (!isSafeName(n)) throw new AppError(400, "Invalid name: " + JSON.stringify(n == null ? "" : n));
  return n;
}

const join = (dir, name) => (dir === "/" ? "/" + name : dir + "/" + name);
const parent = (p) => p.slice(0, p.lastIndexOf("/")) || "/";
const base = (p) => p.slice(p.lastIndexOf("/") + 1);
const isInside = (child, dir) => child === dir || child.startsWith(dir === "/" ? "/" : dir + "/");

// "report.txt" -> "report (1).txt" until the name is not in `taken`.
function uniqueName(name, taken) {
  if (!taken.has(name)) return name;
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  let i = 1;
  while (taken.has(`${stem} (${i})${ext}`)) i++;
  return `${stem} (${i})${ext}`;
}

module.exports = { clean, cleanName, isSafeName, join, parent, base, isInside, uniqueName };
