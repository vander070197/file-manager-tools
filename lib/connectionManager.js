// One logical connection per web session, backed by a small pool of sockets.
// FTP allows a single command at a time per socket, so browsing and transfers
// must never share one. Dead sockets are discarded and re-opened on demand.
const { FtpAdapter } = require("./ftpAdapter");
const { SftpAdapter } = require("./sftpAdapter");
const { AppError, cancelled } = require("./errors");
const jobs = require("./jobs");

const IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const PING_AFTER_MS = 15 * 1000;
const BROWSE_WAIT_MS = 60 * 1000;
const MAX_CONNECTIONS = Math.max(1, Number(process.env.MAX_CONNECTIONS) || 4);

const sessions = new Map(); // web session id -> RemoteSession

const notConnected = () => new AppError(409, "Not connected to a server.", "NOT_CONNECTED");

class RemoteSession {
  constructor(config) {
    this.config = config;
    this.protocol = config.protocol;
    this.host = config.host;
    this.siteName = config.siteName || config.host;
    this.max = MAX_CONNECTIONS;
    this.idle = [];
    this.open = new Set();
    this.opening = 0;
    this.active = 0;
    this.transfers = 0;
    this.waiters = new Set();
    this.closed = false;
    this.lastUsed = Date.now();
  }

  _wake() {
    const waiting = [...this.waiters];
    this.waiters.clear();
    for (const wake of waiting) wake();
  }

  _wait(ms) {
    return new Promise((resolve, reject) => {
      let timer;
      const wake = () => {
        clearTimeout(timer);
        resolve();
      };
      this.waiters.add(wake);
      if (ms) {
        timer = setTimeout(() => {
          this.waiters.delete(wake);
          reject(new AppError(503, "The server connection is busy with transfers. Try again shortly."));
        }, ms);
      }
    });
  }

  _drop(adapter) {
    this.open.delete(adapter);
    try {
      adapter.close();
    } catch (e) {
      /* already closed */
    }
  }

  async _create() {
    const adapter = this.protocol === "SFTP" ? new SftpAdapter() : new FtpAdapter();
    try {
      await adapter.connect(this.config);
    } catch (e) {
      adapter.close();
      throw e;
    }
    return adapter;
  }

  async _acquire(transfer, signal) {
    for (;;) {
      if (signal?.aborted) throw cancelled();
      if (this.closed) throw notConnected();
      const idle = this.idle.pop();
      if (idle) {
        const { adapter, since } = idle;
        try {
          if (!adapter.alive) throw new Error("dead");
          if (Date.now() - since > PING_AFTER_MS) await adapter.ping();
          return adapter;
        } catch (e) {
          this._drop(adapter);
          continue;
        }
      }
      if (this.open.size + this.opening < this.max) {
        this.opening++;
        try {
          const adapter = await this._create();
          if (this.closed) {
            adapter.close();
            throw notConnected();
          }
          this.open.add(adapter);
          return adapter;
        } catch (e) {
          // Servers often cap logins per user: live within what we already have.
          if (this.closed || this.open.size === 0) throw e;
          this.max = this.open.size;
          continue;
        } finally {
          this.opening--;
          this._wake();
        }
      }
      await this._wait(transfer ? 0 : BROWSE_WAIT_MS);
    }
  }

  // Runs fn(adapter) on a pooled socket.
  //   transfer: long-running; one socket is always kept free for browsing
  //   attempts: how many tries if the socket itself dies (repeatable work only)
  //   signal:   abort closes the socket, which stops the transfer
  async run(fn, { transfer = false, attempts = 1, signal } = {}) {
    this.lastUsed = Date.now();
    this.active++;
    let counted = false;
    try {
      if (transfer) {
        while (this.transfers >= Math.max(1, this.max - 1)) {
          if (signal?.aborted) throw cancelled();
          if (this.closed) throw notConnected();
          await this._wait(1000).catch(() => {});
        }
        this.transfers++;
        counted = true;
      }
      for (let attempt = 1; ; attempt++) {
        const adapter = await this._acquire(transfer, signal);
        const onAbort = () => adapter.close();
        signal?.addEventListener("abort", onAbort, { once: true });
        try {
          return await fn(adapter, attempt);
        } catch (e) {
          if (signal?.aborted) throw cancelled();
          if (adapter.alive || attempt >= attempts || this.closed) throw e;
          await new Promise((r) => setTimeout(r, 500 * attempt));
        } finally {
          signal?.removeEventListener("abort", onAbort);
          if (adapter.alive && !this.closed && !signal?.aborted) this.idle.push({ adapter, since: Date.now() });
          else this._drop(adapter);
          this._wake();
        }
      }
    } finally {
      if (counted) this.transfers--;
      this.active--;
      this.lastUsed = Date.now();
      this._wake();
    }
  }

  close() {
    this.closed = true;
    for (const adapter of [...this.open]) this._drop(adapter);
    this.idle = [];
    this._wake();
  }
}

async function connect(sessionId, config) {
  disconnect(sessionId);
  const remote = new RemoteSession(config);
  // Opening the first socket validates host and credentials.
  let startDir;
  try {
    startDir = await remote.run(async (a) => {
      const wanted = config.startDir || "/";
      try {
        await a.list(wanted);
        return wanted;
      } catch (e) {
        const home = await a.pwd();
        await a.list(home);
        return home;
      }
    });
  } catch (e) {
    remote.close();
    throw e;
  }
  disconnect(sessionId);
  sessions.set(sessionId, remote);
  return { remote, startDir };
}

function get(sessionId) {
  return sessions.get(sessionId) || null;
}

function requireSession(sessionId) {
  const remote = sessions.get(sessionId);
  if (!remote) throw notConnected();
  remote.lastUsed = Date.now();
  return remote;
}

function disconnect(sessionId) {
  const remote = sessions.get(sessionId);
  if (!remote) return;
  sessions.delete(sessionId);
  jobs.cancelAll(sessionId);
  remote.close();
}

setInterval(() => {
  for (const [id, remote] of sessions) {
    if (!remote.active && Date.now() - remote.lastUsed > IDLE_TIMEOUT_MS) disconnect(id);
  }
}, 60 * 1000).unref();

module.exports = { connect, disconnect, get, requireSession };
