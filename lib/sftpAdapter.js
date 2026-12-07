const { pipeline } = require("stream/promises");
const SftpClient = require("ssh2-sftp-client");
const { BaseAdapter } = require("./baseAdapter");
const paths = require("./paths");

class SftpAdapter extends BaseAdapter {
  constructor() {
    super();
    this.protocol = "SFTP";
    this.client = new SftpClient();
    this.closed = false;
  }

  async connect({ host, port, username, password }) {
    await this.client.connect({
      host,
      port: port ? Number(port) : 22,
      username,
      password,
      readyTimeout: 20000,
      keepaliveInterval: 15000,
    });
  }

  get alive() {
    return !this.closed && !!this.client.sftp;
  }

  async ping() {
    await this.client.realPath(".");
  }

  async pwd() {
    return this.client.realPath(".");
  }

  async list(remotePath) {
    const raw = await this.client.list(remotePath);
    return raw
      .filter((f) => paths.isSafeName(f.name))
      .map((f) => {
        const type = f.type === "l" ? "link" : f.type === "d" ? "folder" : "file";
        return {
          name: f.name,
          type,
          size: type === "folder" ? null : f.size,
          modified: f.modifyTime ? new Date(f.modifyTime).toISOString() : null,
          perms: rightsToOctal(f.rights),
          owner: f.owner != null ? String(f.owner) : null,
          group: f.group != null ? String(f.group) : null,
        };
      });
  }

  async mkdir(remotePath) {
    await this.client.mkdir(remotePath, false);
  }

  async ensureDir(remotePath) {
    try {
      await this.client.mkdir(remotePath, true);
    } catch (e) {
      // Another transfer may have created it a moment earlier.
      if ((await this.client.exists(remotePath)) !== "d") throw e;
    }
  }

  async removeFile(remotePath) {
    await this.client.delete(remotePath);
  }

  async removeDir(remotePath) {
    await this.client.rmdir(remotePath, false);
  }

  async rename(fromPath, toPath) {
    await this.client.rename(fromPath, toPath);
  }

  async chmod(remotePath, mode) {
    await this.client.chmod(remotePath, parseInt(mode, 8));
  }

  async upload(localPath, remotePath, onBytes) {
    await this.client.put(this.localSource(localPath, onBytes), remotePath);
  }

  async download(remotePath, writable, startAt = 0) {
    await pipeline(this.client.createReadStream(remotePath, { start: startAt, autoClose: true }), writable);
  }

  close() {
    this.closed = true;
    // Drop the socket so an in-flight transfer stops immediately.
    this.client.client.end();
    this.client.client.destroy?.();
  }
}

function rightsToOctal(rights) {
  if (!rights) return null;
  const digit = (s = "") => (s.includes("r") ? 4 : 0) + (s.includes("w") ? 2 : 0) + (/[xst]/.test(s) ? 1 : 0);
  return "" + digit(rights.user) + digit(rights.group) + digit(rights.other);
}

module.exports = { SftpAdapter };
