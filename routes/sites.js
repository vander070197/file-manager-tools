const express = require("express");
const crypto = require("crypto");
const store = require("../lib/sitesStore");
const { parseConfig } = require("../lib/siteConfig");

const router = express.Router();

router.get("/", (req, res) => {
  res.json(store.listSites());
});

router.post("/", (req, res) => {
  const body = req.body || {};
  const config = parseConfig(body);
  const typed = typeof body.password === "string" && body.password !== "";
  res.json(
    store.saveSite({
      id: typeof body.id === "string" && body.id ? body.id : "s" + crypto.randomBytes(8).toString("hex"),
      name: String(body.name || "").trim() || config.host,
      host: config.host,
      port: config.port,
      protocol: config.protocol,
      username: config.username,
      password: typed ? body.password : body.clearPassword ? "" : null,
      defaultRemoteDir: config.startDir,
      secure: config.secure,
      allowSelfSigned: config.allowSelfSigned,
    })
  );
});

router.delete("/:id", (req, res) => {
  store.deleteSite(req.params.id);
  res.json({ ok: true });
});

module.exports = router;
