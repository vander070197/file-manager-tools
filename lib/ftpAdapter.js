const { Client } = require("basic-ftp");
const { BaseAdapter } = require("./baseAdapter");
const paths = require("./paths");

const TIMEOUT_MS = 60000;

class FtpAdapter extends BaseAdapter {
  constructor() {
    super();
    this.protocol = "FTP";
    this.client = new Client(TIMEOUT_MS);
  }

  async connect({ host, port, username, password, secure, allowSelfSigned }) {
    await this.client.access({
      host,
      port: port ? Number(port) : 21,
      user: username,
      password,
      secure: !!secure, // explicit FTPS (AUTH TLS)
      secureOptions: secure ? { rejectUnauthorized: !allowSelfSigned } : undefined,
    });
  }

  get alive() {
    return !this.client.closed;
  }

  async ping() {
    await this.client.send("NOOP");
  }

  async pwd() {
    return this.client.pwd();
  }

  async list(remotePath) {
    // CWD first: many servers answer LIST on a missing folder with an empty
    // listing instead of an error, and LIST mis-parses some path names.
    await this.client.cd(remotePath);
    const raw = await this.client.list();
    return raw
      .filter((f) => paths.isSafeName(f.name))
      .map((f) => {
        const type = f.isSymbolicLink ? "link" : f.isDirectory ? "folder" : "file";
        return {
          name: f.name,
          type,
          size: type === "folder" ? null : f.size,
          modified: f.modifiedAt ? f.modifiedAt.toISOString() : f.rawModifiedAt || null,
          perms: permsToOctal(f.permissions),
          owner: f.user || null,
          group: f.group || null,
        };
      });
  }

  async mkdir(remotePath) {
    await this.client.send("MKD " + (await this.client.protectWhitespace(remotePath)));
  }

  async ensureDir(remotePath) {
    await this.client.ensureDir(remotePath);
  }

  async removeFile(remotePath) {
    await this.client.remove(remotePath);
  }

  async removeDir(remotePath) {
    await this.client.cd("/").catch(() => {}); // cannot remove the working directory
    await this.client.removeEmptyDir(remotePath);
  }

  async rename(fromPath, toPath) {
    await this.client.rename(fromPath, toPath);
  }

  async chmod(remotePath, mode) {
    await this.client.send("SITE CHMOD " + mode + " " + remotePath);
  }

  async upload(localPath, remotePath, onBytes) {
    await this.client.uploadFrom(this.localSource(localPath, onBytes), remotePath);
  }

  async download(remotePath, writable, startAt = 0) {
    await this.client.downloadTo(writable, remotePath, startAt);
  }

  close() {
    this.client.close();
  }
}

function permsToOctal(p) {
  if (!p) return null; // server did not report permissions
  return "" + (p.user & 7) + (p.group & 7) + (p.world & 7);
}

module.exports = { FtpAdapter };
