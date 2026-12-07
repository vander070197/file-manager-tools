const express = require("express");
const bcrypt = require("bcryptjs");
const connections = require("../lib/connectionManager");

const router = express.Router();

const MAX_FAILURES = 10;
const WINDOW_MS = 15 * 60 * 1000;
const failures = new Map(); // ip -> { count, resetAt }
// Compared against when the username is wrong, so timing does not reveal it.
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", 12);

router.post("/login", async (req, res, next) => {
  try {
    const { username, password } = req.body || {};
    if (typeof username !== "string" || typeof password !== "string" || !username || !password) {
      return res.status(400).json({ error: "Username and password are required." });
    }
    const now = Date.now();
    for (const [ip, f] of failures) if (f.resetAt < now) failures.delete(ip);
    const record = failures.get(req.ip) || { count: 0, resetAt: now + WINDOW_MS };
    if (record.count >= MAX_FAILURES) {
      return res.status(429).json({ error: "Too many failed attempts. Try again in a few minutes." });
    }
    // Count before the slow compare so parallel guesses cannot slip through.
    record.count++;
    failures.set(req.ip, record);

    const configured = process.env.ADMIN_PASSWORD_HASH;
    const okUser = username === process.env.ADMIN_USERNAME;
    const okPass = await bcrypt.compare(password, (okUser && configured) || DUMMY_HASH).catch(() => false);
    if (!okUser || !okPass || !configured) {
      return res.status(401).json({ error: "Invalid username or password." });
    }
    failures.delete(req.ip);
    req.session.regenerate((err) => {
      if (err) return next(err);
      req.session.user = { username };
      res.json({ ok: true, username });
    });
  } catch (e) {
    next(e);
  }
});

router.post("/logout", (req, res) => {
  connections.disconnect(req.sessionID);
  req.session.destroy(() => {
    res.clearCookie("connect.sid");
    res.json({ ok: true });
  });
});

router.get("/session", (req, res) => {
  const user = req.session && req.session.user;
  res.json(user ? { loggedIn: true, username: user.username } : { loggedIn: false });
});

function requireLogin(req, res, next) {
  if (req.session && req.session.user) return next();
  res.status(401).json({ error: "Your session has ended. Log in again.", code: "LOGIN_REQUIRED" });
}

module.exports = { router, requireLogin };
