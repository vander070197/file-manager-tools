require("dotenv").config();
const express = require("express");
const session = require("express-session");
const crypto = require("crypto");
const path = require("path");

const { router: authRouter, requireLogin } = require("./routes/auth");
const sitesRouter = require("./routes/sites");
const filesRouter = require("./routes/files");
const uploadsRouter = require("./routes/uploads");
const { describe } = require("./lib/errors");

const app = express();
const PORT = process.env.PORT || 3000;

let sessionSecret = process.env.SESSION_SECRET;
if (!sessionSecret || sessionSecret === "change-me-to-a-long-random-string") {
  console.warn(
    "\n[WARN] SESSION_SECRET is missing or a placeholder. Set a long random string in .env.\n" +
      "       Using a temporary one: logins reset on restart and sites cannot be saved.\n"
  );
  sessionSecret = crypto.randomBytes(48).toString("hex");
}
if (!process.env.ADMIN_PASSWORD_HASH) {
  console.warn("[WARN] ADMIN_PASSWORD_HASH is not set, so nobody can log in. See README.md.");
}

app.disable("x-powered-by");
// Trust X-Forwarded-* only from a reverse proxy on this machine.
app.set("trust proxy", process.env.TRUST_PROXY || "loopback");

app.use((req, res, next) => {
  res.set({
    "Content-Security-Policy":
      "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
  });
  next();
});

app.use("/api", (req, res, next) => {
  res.set("Cache-Control", "no-store");
  // Browsers will not add a custom header cross-site without a CORS preflight.
  if (!["GET", "HEAD"].includes(req.method) && req.get("X-WebFM") !== "1") {
    return res.status(403).json({ error: "Request blocked (missing X-WebFM header)." });
  }
  next();
});

app.use("/api", express.json({ limit: "5mb", type: "application/json" }));
app.use(
  "/api",
  session({
    name: "connect.sid",
    secret: sessionSecret,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.COOKIE_SECURE === "true",
      maxAge: 12 * 60 * 60 * 1000,
    },
  })
);

app.use("/api/auth", authRouter);
app.use("/api/sites", requireLogin, sitesRouter);
app.use("/api/files", requireLogin, filesRouter);
app.use("/api/uploads", requireLogin, uploadsRouter);
app.use("/api", (req, res) => res.status(404).json({ error: "Unknown API endpoint." }));

app.use(express.static(path.join(__dirname, "public")));
app.get("*", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (res.headersSent || res.destroyed) return res.destroy();
  if (err.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid request body." });
  const info = describe(err);
  if (info.status === 500) console.error(err);
  res.status(info.status).json({ error: info.message, code: info.code });
});

// A stray socket error from an FTP/SSH library must not take the server down.
process.on("unhandledRejection", (e) => console.error("[unhandled rejection]", e));

app.listen(PORT, () => console.log("Web File Manager listening on http://localhost:" + PORT));
