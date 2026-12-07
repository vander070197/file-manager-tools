const fs = require("fs");
const { pipeline } = require("stream");
const paths = require("./paths");
const { countingStream } = require("./progressStream");

// Behaviour shared by the FTP and SFTP adapters.
class BaseAdapter {
  // Returns the entry for a path, or null if it does not exist.
  async stat(remotePath) {
    if (remotePath === "/") return { name: "/", type: "folder", size: null };
    const name = paths.base(remotePath);
    const siblings = await this.list(paths.parent(remotePath));
    return siblings.find((e) => e.name === name) || null;
  }

  // A local file wrapped in a byte counter; errors reach whoever reads it.
  localSource(localPath, onBytes) {
    const counter = countingStream(onBytes);
    pipeline(fs.createReadStream(localPath), counter, () => {});
    return counter;
  }
}

module.exports = { BaseAdapter };
