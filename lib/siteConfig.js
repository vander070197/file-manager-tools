const paths = require("./paths");
const { AppError } = require("./errors");

// Validates connection settings from a form or a saved site.
function parseConfig(input) {
  const text = (v) => String(v == null ? "" : v).trim();
  const host = text(input.host).replace(/^s?ftps?:\/\//i, "").replace(/\/+$/, "");
  const username = text(input.username);
  const port = text(input.port);
  if (!host || !username) throw new AppError(400, "Host and username are required.");
  if (/[\s/]/.test(host)) throw new AppError(400, "Host must be a server name or IP address.");
  if (port && !(Number.isInteger(+port) && +port > 0 && +port < 65536)) {
    throw new AppError(400, "Port must be a number between 1 and 65535.");
  }
  if (/[\r\n\0]/.test(username + String(input.password || ""))) {
    throw new AppError(400, "Username or password contains invalid characters.");
  }
  const protocol = input.protocol === "SFTP" ? "SFTP" : "FTP";
  return {
    host,
    port,
    protocol,
    username,
    password: String(input.password == null ? "" : input.password),
    secure: protocol === "FTP" && !!input.secure,
    allowSelfSigned: protocol === "FTP" && !!input.allowSelfSigned,
    startDir: paths.clean(text(input.defaultRemoteDir) || "/"),
  };
}

module.exports = { parseConfig };
