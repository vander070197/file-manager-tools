// Main application: session, connection, browsing and file actions.
import {
  $, $$, h, icon, api, events, toast, modal, confirmDialog, promptDialog, showMenu, closeMenu,
  joinPath, parentPath, baseName, fmtSize, fmtDate, rwx, plural,
} from "./ui.js";
import * as transfers from "./transfers.js";
import { openSiteManager } from "./sites.js";

const PAGE_SIZE = 500;
const { log } = transfers;

const state = {
  connected: false,
  info: null,
  lastConnect: null, // kept in memory only, to reconnect after a drop
  path: "/",
  entries: [],
  selection: new Set(), // names in the current folder
  anchor: null,
  sort: { key: "name", dir: 1 },
  filter: "",
  limit: PAGE_SIZE,
  history: [],
  historyAt: -1,
  clipboard: null, // {mode: "copy" | "cut", items}
  tree: new Map(), // path -> folder names
  expanded: new Set(["/"]),
  sites: [],
};

/* ===================== icons and theme ===================== */

for (const el of $$("[data-icon]")) el.prepend(icon(el.dataset.icon));

function drawThemeButtons() {
  const choice = document.documentElement.dataset.themeChoice;
  const name = { system: "auto", light: "sun", dark: "moon" }[choice];
  for (const button of $$(".theme-toggle")) {
    button.replaceChildren(icon(name));
    button.title = `Theme: ${choice} (click to change)`;
    button.setAttribute("aria-label", button.title);
  }
}
for (const button of $$(".theme-toggle")) {
  button.addEventListener("click", () => {
    window.cycleTheme();
    drawThemeButtons();
  });
}
drawThemeButtons();

/* ===================== login ===================== */

function showLogin() {
  $("#appView").hidden = true;
  $("#loginView").hidden = false;
  for (const dialog of $$("dialog")) dialog.close();
  closeMenu();
  transfers.cancelAll();
  setDisconnected();
  state.lastConnect = null;
  state.clipboard = null;
  $("#loginPass").value = "";
  $("#loginUser").focus();
}

async function showApp() {
  $("#loginView").hidden = true;
  $("#appView").hidden = false;
  await loadSites();
  const status = await api("GET", "/api/files/status").catch(() => ({ connected: false }));
  if (status.connected) {
    setConnected(status);
    await navigate(sessionStorage.getItem("webfm-path") || "/");
  } else {
    setDisconnected();
  }
}

$("#loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const error = $("#loginError");
  const button = $("#loginBtn");
  error.hidden = true;
  button.disabled = true;
  try {
    await api("POST", "/api/auth/login", { username: $("#loginUser").value.trim(), password: $("#loginPass").value });
    await showApp();
  } catch (err) {
    error.textContent = err.message;
    error.hidden = false;
  } finally {
    button.disabled = false;
  }
});

$("#btnLogout").addEventListener("click", async () => {
  if (transfers.hasActiveUploads() && !(await confirmDialog("Log out?", "Uploads are still running and will be cancelled.", "Log out", true))) return;
  await api("POST", "/api/auth/logout").catch(() => {});
  showLogin();
});

events.addEventListener("login-required", () => {
  if ($("#appView").hidden) return;
  showLogin();
  toast("Your session has ended. Log in again.", "error");
});

/* ===================== connection ===================== */

function setChip(text, mode) {
  $("#connChip").className = "conn " + mode;
  $("#connChip").title = text;
  $("#connLabel").textContent = text;
}

function setConnected(info) {
  state.connected = true;
  state.info = info;
  const scheme = info.protocol === "SFTP" ? "sftp" : info.secure ? "ftps" : "ftp";
  setChip(`${info.siteName} · ${scheme}://${info.host}`, "on");
  showConnectedUI(true);
}

function setDisconnected() {
  state.connected = false;
  state.info = null;
  state.entries = [];
  state.selection.clear();
  state.history = [];
  state.historyAt = -1;
  state.tree.clear();
  state.expanded = new Set(["/"]);
  setChip("Not connected", "");
  showConnectedUI(false);
  renderSavedSites();
}

function showConnectedUI(on) {
  $("#listing").hidden = !on;
  $("#tree").hidden = !on;
  $("#pathbar").hidden = !on;
  $("#actions").hidden = !on;
  $("#btnTree").hidden = !on;
  $("#btnDisconnect").hidden = !on;
  $("#welcome").hidden = on;
}

// request: {siteId} for a saved site, or the quick-connect fields.
async function connect(request, resumePath) {
  // Queued uploads belong to the current server and must not follow to another.
  const switching = JSON.stringify(request) !== JSON.stringify(state.lastConnect);
  if (switching && transfers.hasActiveUploads() && !(await confirmDialog("Switch server?", "Uploads are still running and will be cancelled.", "Switch", true))) return false;
  if (switching) transfers.cancelAll();
  setChip("Connecting…", "busy");
  log("Connecting…");
  try {
    const info = await api("POST", "/api/files/connect", request);
    state.lastConnect = request;
    state.clipboard = null;
    setDisconnected();
    setConnected(info);
    log(`Connected to ${info.host} (${info.protocol})`);
    await navigate(resumePath || info.startDir);
    return true;
  } catch (e) {
    setDisconnected();
    log(e.message, "error");
    toast(e.message, "error");
    return false;
  }
}

let reconnecting = null;

// The server dropped the session (restart, idle timeout): reconnect once.
function recover() {
  if (reconnecting) return reconnecting;
  const path = state.path;
  const request = state.lastConnect;
  log("Connection lost", "error");
  if (!request) {
    setDisconnected();
    toast("The server connection was closed. Connect again.", "error");
    return Promise.resolve(false);
  }
  toast("Connection lost. Reconnecting…");
  reconnecting = connect(request, path).finally(() => (reconnecting = null));
  return reconnecting;
}

function reportError(e) {
  if (e.code === "NOT_CONNECTED") return recover();
  if (e.code === "LOGIN_REQUIRED") return;
  log(e.message, "error");
  toast(e.message, "error");
}

$("#btnDisconnect").addEventListener("click", async () => {
  if (transfers.hasActiveUploads() && !(await confirmDialog("Disconnect?", "Uploads are still running and will be cancelled.", "Disconnect", true))) return;
  transfers.cancelAll();
  await api("POST", "/api/files/disconnect").catch(() => {});
  state.lastConnect = null;
  setDisconnected();
  log("Disconnected");
});

const quickForm = $("#quickForm");
quickForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(quickForm));
  data.secure = quickForm.elements.secure.checked;
  data.allowSelfSigned = quickForm.elements.allowSelfSigned.checked;
  const button = quickForm.querySelector("[type=submit]");
  button.disabled = true;
  if (await connect(data)) quickForm.reset();
  button.disabled = false;
});
quickForm.elements.protocol.addEventListener("change", (e) => {
  const sftp = e.target.value === "SFTP";
  quickForm.elements.port.placeholder = sftp ? "22" : "21";
  for (const el of $$(".ftp-only", quickForm)) el.hidden = sftp;
});

/* ===================== sites ===================== */

async function loadSites() {
  try {
    state.sites = await api("GET", "/api/sites");
  } catch (e) {
    state.sites = [];
    reportError(e);
  }
  renderSavedSites();
}

function renderSavedSites() {
  $("#savedSites").replaceChildren(
    ...(state.sites.length
      ? state.sites.map((site) =>
          h(
            "button",
            { class: "site-btn", type: "button", onclick: () => connect({ siteId: site.id }) },
            h("b", {}, site.name),
            h("small", {}, `${site.protocol} · ${site.username}@${site.host}`)
          )
        )
      : [h("p", { class: "hint" }, "No saved sites yet.")])
  );
}

const manageSites = () =>
  openSiteManager({ sites: state.sites, reload: async () => (await loadSites(), state.sites), connect });
$("#btnSites").addEventListener("click", manageSites);
$("#btnManageSites").addEventListener("click", manageSites);

/* ===================== navigation and listing ===================== */

const fetchList = (path) => api("GET", "/api/files/list?path=" + encodeURIComponent(path));

let navigation = 0;

async function navigate(path, { history = true, keepSelection = false, quiet = false } = {}) {
  if (!state.connected) return false;
  const ticket = ++navigation;
  $("#loadbar").hidden = false;
  try {
    const result = await fetchList(path);
    if (ticket !== navigation) return false; // a newer click wins
    const moved = result.path !== state.path;
    state.path = result.path;
    state.entries = result.entries;
    sessionStorage.setItem("webfm-path", state.path);
    if (history && state.history[state.historyAt] !== state.path) {
      state.history = state.history.slice(0, state.historyAt + 1);
      state.history.push(state.path);
      state.historyAt = state.history.length - 1;
    }
    const names = new Set(state.entries.map((e) => e.name));
    state.selection = new Set(keepSelection && !moved ? [...state.selection].filter((n) => names.has(n)) : []);
    if (moved) {
      state.filter = $("#filterInput").value = "";
      state.limit = PAGE_SIZE;
      state.anchor = null;
      $("#tableWrap").scrollTop = 0;
    }
    state.tree.set(state.path, folderNames(state.entries));
    for (let p = state.path; p !== "/"; ) state.expanded.add((p = parentPath(p)));
    render();
    loadTreeAncestors();
    return true;
  } catch (e) {
    if (ticket !== navigation) return false;
    if (!quiet) reportError(e);
    // Never leave a blank screen if the very first folder cannot be read.
    if (!state.entries.length && path !== "/" && e.code !== "NOT_CONNECTED" && state.historyAt === -1) navigate("/");
    return false;
  } finally {
    if (ticket === navigation) $("#loadbar").hidden = true;
  }
}

function refresh() {
  state.tree.clear();
  return navigate(state.path, { history: false, keepSelection: true });
}

let refreshTimer;
// Called when a transfer or operation changed something on the server.
function changed(dir) {
  state.tree.delete(dir);
  if (!state.connected) return;
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(refresh, 400);
}
events.addEventListener("changed", (e) => {
  if (e.detail === state.path || e.detail.startsWith(state.path === "/" ? "/" : state.path + "/")) changed(e.detail);
});

function visibleEntries() {
  const needle = state.filter.toLowerCase();
  const { key, dir } = state.sort;
  const value = (e) =>
    key === "size" ? e.size || 0 : key === "modified" ? Date.parse(e.modified) || 0 : String(e[key] || "");
  const compare = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
  return state.entries
    .filter((e) => !needle || e.name.toLowerCase().includes(needle))
    .sort((a, b) => {
      if ((a.type === "folder") !== (b.type === "folder")) return a.type === "folder" ? -1 : 1;
      const x = value(a);
      const y = value(b);
      return dir * ((typeof x === "number" ? x - y : compare(x, y)) || compare(a.name, b.name));
    });
}

function render() {
  renderCrumbs();
  renderRows();
  renderTree();
  $("#btnBack").disabled = state.historyAt <= 0;
  $("#btnForward").disabled = state.historyAt >= state.history.length - 1;
  $("#btnUp").disabled = state.path === "/";
}

function renderCrumbs() {
  const parts = state.path.split("/").filter(Boolean);
  const nodes = [h("button", { type: "button", onclick: () => navigate("/") }, "/")];
  let path = "";
  parts.forEach((part, i) => {
    path += "/" + part;
    const target = path;
    if (i) nodes.push(h("i", {}, "/"));
    nodes.push(h("button", { type: "button", onclick: () => navigate(target) }, part));
  });
  $("#crumbs").replaceChildren(...nodes);
  $("#crumbs").scrollLeft = $("#crumbs").scrollWidth;
}

const entryIcon = (entry) => icon(entry.type === "folder" ? "folder" : entry.type === "link" ? "link" : "file", entry.type === "folder" ? "is-folder" : "");

function renderRows() {
  const list = visibleEntries();
  const rows = list.slice(0, state.limit).map((entry) => {
    const sub = [entry.type === "folder" ? "Folder" : fmtSize(entry.size), fmtDate(entry.modified), entry.perms].filter(Boolean);
    const row = h(
      "tr",
      { draggable: true },
      h("td", { class: "c-check" }, h("input", { type: "checkbox", "aria-label": "Select " + entry.name })),
      h(
        "td",
        { class: "c-name", title: entry.name },
        h("div", { class: "name" }, entryIcon(entry), h("span", { class: "label" }, entry.name), entry.type === "link" && h("span", { class: "tag" }, "link")),
        h("div", { class: "sub" }, sub.join(" · "))
      ),
      h("td", { class: "c-size" }, entry.type === "folder" ? "—" : fmtSize(entry.size)),
      h("td", { class: "c-perms" }, entry.perms ? [h("code", {}, rwx(entry.perms)), entry.perms] : "—"),
      h("td", { class: "c-owner" }, [entry.owner, entry.group].filter(Boolean).join(":") || "—"),
      h("td", { class: "c-date" }, fmtDate(entry.modified)),
      h("td", { class: "c-more" }, h("button", { class: "icon-btn", type: "button", "aria-label": "Actions for " + entry.name }, icon("more")))
    );
    row.dataset.name = entry.name;
    return row;
  });
  $("#rows").replaceChildren(...rows);

  $("#showMore").hidden = list.length <= state.limit;
  $("#showMore").textContent = `Show more (${list.length - state.limit} remaining)`;

  const empty = $("#empty");
  empty.hidden = list.length > 0;
  if (!list.length) {
    empty.replaceChildren(
      h("b", {}, state.filter ? "No matches" : "This folder is empty"),
      state.filter ? "Nothing here matches the filter." : "Drop files here or use Upload."
    );
  }
  for (const th of $$("th[data-sort]")) {
    th.classList.toggle("asc", th.dataset.sort === state.sort.key && state.sort.dir === 1);
    th.classList.toggle("desc", th.dataset.sort === state.sort.key && state.sort.dir === -1);
  }
  paintSelection();
}

function paintSelection() {
  const cut = state.clipboard?.mode === "cut" ? new Set(state.clipboard.items.map((i) => i.path)) : null;
  for (const row of $("#rows").children) {
    const selected = state.selection.has(row.dataset.name);
    row.classList.toggle("selected", selected);
    row.classList.toggle("cut", !!cut?.has(joinPath(state.path, row.dataset.name)));
    row.querySelector("input").checked = selected;
  }
  const count = state.selection.size;
  const shown = visibleEntries().length;
  $("#selectAll").checked = shown > 0 && count >= shown;
  $("#selectAll").indeterminate = count > 0 && count < shown;

  const size = state.entries.reduce((sum, e) => sum + (state.selection.has(e.name) ? e.size || 0 : 0), 0);
  $("#selectionSummary").textContent = !state.connected
    ? ""
    : count
      ? `${plural(count, "item")} selected${size ? " · " + fmtSize(size) : ""}`
      : plural(state.entries.length, "item");

  for (const button of $$("#actions [data-needs]")) {
    const needs = button.dataset.needs;
    button.disabled = needs === "one" ? count !== 1 : needs === "some" ? !count : !state.clipboard;
  }
}

function select(names, anchor) {
  state.selection = new Set(names);
  if (anchor !== undefined) state.anchor = anchor;
  paintSelection();
}

const entryByName = (name) => state.entries.find((e) => e.name === name);
const selectedItems = () =>
  state.entries
    .filter((e) => state.selection.has(e.name))
    .map((e) => ({ path: joinPath(state.path, e.name), name: e.name, type: e.type, perms: e.perms }));

async function openEntry(entry) {
  const path = joinPath(state.path, entry.name);
  if (entry.type === "folder") return navigate(path);
  // A link may point at a folder or a file; the listing does not say which.
  if (entry.type === "link" && (await navigate(path, { quiet: true }))) return;
  transfers.download(path);
}

/* ===================== tree ===================== */

const folderNames = (entries) =>
  entries.filter((e) => e.type === "folder").map((e) => e.name).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

const loading = new Set();

async function loadTree(path) {
  if (state.tree.has(path) || loading.has(path)) return;
  loading.add(path);
  const session = state.info;
  try {
    const result = await fetchList(path);
    if (session === state.info) state.tree.set(path, folderNames(result.entries));
  } catch (e) {
    if (session === state.info) state.tree.set(path, []);
    log(e.message, "error");
  } finally {
    loading.delete(path);
  }
  if (session === state.info) renderTree();
}

// One at a time, so deep paths do not open a burst of connections.
async function loadTreeAncestors() {
  for (const path of [...state.expanded]) await loadTree(path);
}

function renderTree() {
  const node = (path, label, depth) => {
    const open = state.expanded.has(path);
    const toggle = h(
      "button",
      {
        class: "twist" + (open ? " open" : ""),
        type: "button",
        "aria-label": (open ? "Collapse " : "Expand ") + label,
        onclick: (e) => {
          e.stopPropagation();
          if (open) state.expanded.delete(path);
          else state.expanded.add(path);
          renderTree();
          if (!open) loadTree(path);
        },
      },
      icon("right")
    );
    const row = h(
      "div",
      { class: "tree-row" + (path === state.path ? " active" : ""), onclick: () => (closeDrawer(), navigate(path)) },
      toggle,
      icon("folder"),
      label
    );
    row.style.paddingLeft = depth * 14 + "px";
    row.dataset.path = path;
    const out = [row];
    if (open) {
      const children = state.tree.get(path);
      if (!children) {
        const note = h("div", { class: "tree-note" }, "Loading…");
        note.style.paddingLeft = depth * 14 + 40 + "px";
        out.push(note);
      } else {
        for (const name of children) out.push(...node(joinPath(path, name), name, depth + 1));
      }
    }
    return out;
  };
  const scroll = $("#tree").scrollTop;
  $("#tree").replaceChildren(...node("/", "/", 0));
  $("#tree").scrollTop = scroll;
}

const closeDrawer = () => $("#tree").classList.remove("open");
$("#btnTree").addEventListener("click", () => $("#tree").classList.toggle("open"));
$("#scrim").addEventListener("click", closeDrawer);

/* ===================== file actions ===================== */

// Starts a background operation and refreshes the listing when it ends.
function operation(name, iconName, endpoint, body, after) {
  const dir = state.path;
  transfers.openDock();
  transfers.runOperation({
    name,
    iconName,
    url: "/api/files/" + endpoint,
    body,
    onDone: (job, jobId) => {
      after?.(job, jobId);
      if (endpoint !== "zip") {
        state.tree.clear();
        changed(dir);
      }
    },
  });
}

const describeItems = (items) => (items.length === 1 ? baseName(items[0].path) : plural(items.length, "item"));

async function newFolder() {
  const name = await promptDialog("New folder", "Folder name", "", "Create");
  if (!name) return;
  try {
    await api("POST", "/api/files/mkdir", { dir: state.path, name });
    log("Created folder " + joinPath(state.path, name));
    state.tree.delete(state.path);
    await refresh();
    select([name], name);
  } catch (e) {
    reportError(e);
  }
}

async function rename() {
  const [item] = selectedItems();
  if (!item) return;
  const newName = await promptDialog("Rename", "New name", item.name, "Rename");
  if (!newName || newName === item.name) return;
  try {
    await api("POST", "/api/files/rename", { path: item.path, newName });
    log(`Renamed ${item.path} to ${newName}`);
    state.tree.clear();
    await refresh();
    select([newName], newName);
  } catch (e) {
    reportError(e);
  }
}

async function remove() {
  const items = selectedItems();
  if (!items.length) return;
  const folders = items.some((i) => i.type === "folder") ? " Folders are deleted with everything inside them." : "";
  const ok = await confirmDialog("Delete " + describeItems(items) + "?", "This cannot be undone." + folders, "Delete", true);
  if (ok) operation("Delete " + describeItems(items), "trash", "delete", { items });
}

function download() {
  const items = selectedItems();
  if (!items.length) return;
  if (items.length === 1 && items[0].type === "file") transfers.download(items[0].path);
  else downloadZip();
}

function downloadZip() {
  const items = selectedItems();
  if (!items.length) return;
  operation("ZIP " + describeItems(items), "zip", "zip", { items }, (job, jobId) => {
    if (job?.state !== "done") return;
    transfers.saveUrl("/api/files/zip/" + jobId, job.filename);
    toast("ZIP ready. The download is starting.", "ok");
  });
}

function toClipboard(mode) {
  const items = selectedItems();
  if (!items.length) return;
  state.clipboard = { mode, items };
  paintSelection();
  toast(`${plural(items.length, "item")} ${mode === "cut" ? "cut" : "copied"}. Open a folder and paste.`);
}

// Asks what to do about name clashes; returns null if the user cancels.
async function conflictPolicy(names) {
  const shown = names.slice(0, 5).join(", ") + (names.length > 5 ? `, and ${names.length - 5} more` : "");
  return modal({
    title: plural(names.length, "item") + " already exist" + (names.length === 1 ? "s" : ""),
    body: h("p", {}, shown),
    buttons: [
      { label: "Cancel", value: null },
      { label: "Skip", value: "skip" },
      { label: "Overwrite", value: "overwrite", class: "danger" },
      { label: "Keep both", value: "rename", class: "primary" },
    ],
  });
}

async function transferItems(mode, items, destDir) {
  const moving = mode === "cut";
  try {
    const existing = new Set((await fetchList(destDir)).entries.map((e) => e.name));
    const clashes = items.filter((i) => parentPath(i.path) !== destDir && existing.has(baseName(i.path)));
    let conflict = "rename";
    if (clashes.length) {
      conflict = await conflictPolicy(clashes.map((i) => baseName(i.path)));
      if (!conflict) return false;
    }
    operation(
      `${moving ? "Move" : "Copy"} ${describeItems(items)} to ${destDir}`,
      moving ? "move" : "copy",
      moving ? "move" : "copy",
      { items, destDir, conflict }
    );
    return true;
  } catch (e) {
    reportError(e);
    return false;
  }
}

async function paste() {
  const clip = state.clipboard;
  if (!clip) return;
  if ((await transferItems(clip.mode, clip.items, state.path)) && clip.mode === "cut") {
    state.clipboard = null;
    paintSelection();
  }
}

// A folder browser used by "Copy to" and "Move to".
async function pickFolder(title, okLabel) {
  const input = h("input", { value: state.path, spellcheck: false, "aria-label": "Destination folder" });
  const list = h("div", { class: "picker" });
  let ticket = 0;
  async function show(path) {
    const mine = ++ticket;
    input.value = path;
    list.replaceChildren(h("p", { class: "hint" }, "Loading…"));
    try {
      const result = await fetchList(path);
      if (mine !== ticket) return;
      const row = (label, target) =>
        h("button", { type: "button", onclick: () => show(target) }, icon("folder"), label);
      list.replaceChildren(
        ...(path === "/" ? [] : [row("..", parentPath(path))]),
        ...folderNames(result.entries).map((name) => row(name, joinPath(result.path, name)))
      );
    } catch (e) {
      if (mine === ticket) list.replaceChildren(h("p", { class: "hint" }, e.message));
    }
  }
  input.addEventListener("change", () => show(input.value || "/"));
  show(state.path);
  const ok = await modal({
    title,
    body: [h("label", { class: "field" }, h("span", {}, "Destination folder"), input), list],
    buttons: [
      { label: "Cancel", value: null },
      { label: okLabel, value: true, class: "primary" },
    ],
  });
  return ok ? "/" + input.value.split("/").filter(Boolean).join("/") : null;
}

async function transferTo(mode) {
  const items = selectedItems();
  if (!items.length) return;
  const label = mode === "cut" ? "Move" : "Copy";
  const dest = await pickFolder(`${label} ${describeItems(items)}`, label + " here");
  if (dest) transferItems(mode, items, dest);
}

async function permissions() {
  const items = selectedItems().filter((i) => i.type !== "link");
  if (!items.length) return toast("Permissions cannot be set on symbolic links.", "error");
  const hasFolder = items.some((i) => i.type === "folder");

  const boxes = [];
  const grid = h("div", { class: "perm-grid" }, h("span"), h("b", {}, "Read"), h("b", {}, "Write"), h("b", {}, "Execute"));
  ["Owner", "Group", "Public"].forEach((who, digit) => {
    grid.append(h("b", {}, who));
    for (const bit of [4, 2, 1]) {
      const box = h("input", { type: "checkbox", "aria-label": `${who} ${bit === 4 ? "read" : bit === 2 ? "write" : "execute"}` });
      boxes.push({ box, digit, bit });
      grid.append(box);
    }
  });
  const octal = h("input", { value: items[0].perms || (hasFolder ? "755" : "644"), maxLength: 4, inputMode: "numeric", "aria-label": "Octal value" });
  const symbolic = h("code");
  const fromOctal = () => {
    const digits = octal.value.slice(-3);
    for (const { box, digit, bit } of boxes) box.checked = !!(digits[digit] & bit);
    symbolic.textContent = rwx(digits);
  };
  const fromBoxes = () => {
    const digits = [0, 0, 0];
    for (const { box, digit, bit } of boxes) if (box.checked) digits[digit] += bit;
    // Keep a leading special-bits digit if one was typed.
    octal.value = (octal.value.length === 4 ? octal.value[0] : "") + digits.join("");
    symbolic.textContent = rwx(digits.join(""));
  };
  for (const { box } of boxes) box.addEventListener("change", fromBoxes);
  octal.addEventListener("input", () => {
    octal.value = octal.value.replace(/[^0-7]/g, "");
    if (octal.value.length >= 3) fromOctal();
  });
  fromOctal();

  const recursive = h("input", { type: "checkbox" });
  const apply = h(
    "select",
    { disabled: true },
    h("option", { value: "all" }, "Files and folders"),
    h("option", { value: "files" }, "Files only"),
    h("option", { value: "folders" }, "Folders only")
  );
  recursive.addEventListener("change", () => (apply.disabled = !recursive.checked));

  const ok = await modal({
    title: "Permissions: " + describeItems(items),
    body: [
      grid,
      h("div", { class: "octal" }, octal, symbolic),
      hasFolder && h("label", { class: "check" }, recursive, "Apply to everything inside folders"),
      hasFolder && h("label", { class: "field" }, h("span", {}, "Apply recursively to"), apply),
    ],
    buttons: [
      { label: "Cancel", value: null },
      { label: "Apply", value: true, class: "primary" },
    ],
    validate: () => {
      if (/^[0-7]{3,4}$/.test(octal.value)) return true;
      toast("Enter an octal value such as 644.", "error");
      return false;
    },
  });
  if (ok) {
    operation(`Permissions ${octal.value} on ${describeItems(items)}`, "lock", "chmod", {
      items,
      mode: octal.value,
      recursive: recursive.checked,
      apply: apply.value,
    });
  }
}

async function copyPath() {
  const text = selectedItems().map((i) => i.path).join("\n") || state.path;
  try {
    await navigator.clipboard.writeText(text);
    toast("Path copied.", "ok");
  } catch (e) {
    // The clipboard API needs HTTPS; show the text instead.
    modal({ title: "Path", body: h("p", {}, text) });
  }
}

const actions = {
  uploadFiles: () => $("#fileInput").click(),
  uploadFolder: () => $("#folderInput").click(),
  newFolder,
  download,
  rename,
  copy: () => toClipboard("copy"),
  cut: () => toClipboard("cut"),
  paste,
  chmod: permissions,
  delete: remove,
};
$("#actions").addEventListener("click", (e) => {
  const button = e.target.closest("[data-action]");
  if (button && !button.disabled) actions[button.dataset.action]();
});

/* ===================== uploads ===================== */

// files: [{file, relPath}], emptyDirs: relative folder paths with no files.
async function startUploads(files, emptyDirs = [], targetDir = state.path) {
  if (!state.connected || (!files.length && !emptyDirs.length)) return;
  try {
    // Look up each destination folder once to find files that would be replaced.
    const listings = new Map();
    const clashes = new Set();
    const topLevel = new Set((await fetchList(targetDir)).entries.map((e) => e.name));
    for (const { relPath } of files) {
      if (!topLevel.has(relPath.split("/")[0])) continue;
      const full = joinPath(targetDir, relPath);
      const dir = parentPath(full);
      if (!listings.has(dir)) {
        const entries = await fetchList(dir).then((r) => r.entries, () => []);
        listings.set(dir, new Map(entries.map((e) => [e.name, e])));
      }
      if (listings.get(dir).has(baseName(full))) clashes.add(relPath);
    }

    let policy = "overwrite";
    if (clashes.size) {
      policy = await conflictPolicy([...clashes]);
      if (!policy) return;
    }

    for (const dir of emptyDirs) await api("POST", "/api/files/mkdir", { path: joinPath(targetDir, dir) });
    if (emptyDirs.length) changed(targetDir);

    const planned = new Set();
    for (const { file, relPath } of files) {
      let name = relPath;
      const clash = clashes.has(relPath);
      if (clash && policy === "skip") continue;
      if (clash && policy === "rename") {
        const full = joinPath(targetDir, relPath);
        const taken = listings.get(parentPath(full));
        const base = baseName(relPath);
        const dot = base.lastIndexOf(".");
        let next = base;
        for (let i = 1; taken.has(next) || planned.has(parentPath(full) + "/" + next); i++) {
          next = dot > 0 ? `${base.slice(0, dot)} (${i})${base.slice(dot)}` : `${base} (${i})`;
        }
        planned.add(parentPath(full) + "/" + next);
        name = relPath.slice(0, relPath.length - base.length) + next;
      }
      transfers.queueUpload({ file, targetDir, relPath: name, overwrite: clash && policy === "overwrite" });
    }
  } catch (e) {
    reportError(e);
  }
}

for (const input of [$("#fileInput"), $("#folderInput")]) {
  input.addEventListener("change", () => {
    const files = [...input.files].map((file) => ({ file, relPath: file.webkitRelativePath || file.name }));
    input.value = "";
    startUploads(files);
  });
}

// Reads a dropped file/folder tree. readEntries() returns results in batches.
async function walkDropped(entry, prefix, out) {
  if (entry.isFile) {
    const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
    out.files.push({ file, relPath: prefix + entry.name });
    return;
  }
  const reader = entry.createReader();
  const children = [];
  for (;;) {
    const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    if (!batch.length) break;
    children.push(...batch);
  }
  if (!children.length) out.dirs.push(prefix + entry.name);
  for (const child of children) await walkDropped(child, prefix + entry.name + "/", out);
}

const ROW_DRAG = "application/x-webfm";
let dragDepth = 0;
const listing = $("#listing");

const hideDropHint = () => {
  dragDepth = 0;
  $("#dropHint").hidden = true;
};

// Stop the browser from opening a file dropped outside the listing.
for (const type of ["dragover", "drop"]) document.addEventListener(type, (e) => e.preventDefault());

listing.addEventListener("dragenter", (e) => {
  if (!e.dataTransfer.types.includes("Files")) return;
  dragDepth++;
  $("#dropPath").textContent = state.path;
  $("#dropHint").hidden = false;
});
listing.addEventListener("dragleave", (e) => {
  if (e.dataTransfer.types.includes("Files") && --dragDepth <= 0) hideDropHint();
});
listing.addEventListener("drop", async (e) => {
  hideDropHint();
  const data = e.dataTransfer;
  if (!data.types.includes("Files")) return;
  const targetDir = state.path;
  // Entries must be taken synchronously; the list is emptied after the event.
  const roots = [...data.items].map((item) => item.webkitGetAsEntry?.()).filter(Boolean);
  const plain = [...data.files].map((file) => ({ file, relPath: file.name }));
  try {
    const out = { files: [], dirs: [] };
    for (const root of roots) await walkDropped(root, "", out);
    await startUploads(roots.length ? out.files : plain, out.dirs, targetDir);
  } catch (err) {
    toast("Could not read the dropped items: " + err.message, "error");
  }
});

/* ---------- dragging rows onto folders moves them ---------- */

$("#rows").addEventListener("dragstart", (e) => {
  const row = e.target.closest("tr");
  if (!row) return;
  if (!state.selection.has(row.dataset.name)) select([row.dataset.name], row.dataset.name);
  e.dataTransfer.setData(ROW_DRAG, "move");
  e.dataTransfer.effectAllowed = "move";
});

function dropFolder(e) {
  if (!e.dataTransfer.types.includes(ROW_DRAG)) return null;
  const treeRow = e.target.closest(".tree-row");
  if (treeRow) return { el: treeRow, path: treeRow.dataset.path };
  const row = e.target.closest("#rows tr");
  const entry = row && entryByName(row.dataset.name);
  if (!entry || entry.type !== "folder" || state.selection.has(entry.name)) return null;
  return { el: row, path: joinPath(state.path, entry.name) };
}

for (const area of [$("#rows"), $("#tree")]) {
  area.addEventListener("dragover", (e) => dropFolder(e)?.el.classList.add("drag-over"));
  area.addEventListener("dragleave", (e) => e.target.closest(".drag-over")?.classList.remove("drag-over"));
  area.addEventListener("drop", (e) => {
    const target = dropFolder(e);
    for (const el of $$(".drag-over")) el.classList.remove("drag-over");
    const items = selectedItems();
    if (target && items.length && target.path !== state.path) transferItems("cut", items, target.path);
  });
}

/* ===================== listing interaction ===================== */

function rowMenu(x, y) {
  const items = selectedItems();
  const one = items.length === 1 ? items[0] : null;
  showMenu(x, y, [
    one && one.type !== "file" && { label: "Open", icon: "folder", run: () => openEntry(entryByName(one.name)) },
    { label: one && one.type === "file" ? "Download" : "Download as ZIP", icon: "download", run: download },
    one && one.type === "file" && { label: "Download as ZIP", icon: "zip", run: downloadZip },
    null,
    one && { label: "Rename", icon: "edit", run: rename },
    { label: "Copy", icon: "copy", run: () => toClipboard("copy") },
    { label: "Cut", icon: "cut", run: () => toClipboard("cut") },
    { label: "Copy to…", icon: "copy", run: () => transferTo("copy") },
    { label: "Move to…", icon: "move", run: () => transferTo("cut") },
    { label: "Permissions", icon: "lock", run: permissions },
    { label: "Copy path", icon: "link", run: copyPath },
    null,
    { label: "Delete", icon: "trash", run: remove, danger: true },
  ].filter((i) => i === null || i));
}

function folderMenu(x, y) {
  showMenu(x, y, [
    { label: "Upload files", icon: "upload", run: actions.uploadFiles },
    { label: "Upload folder", icon: "folderUp", run: actions.uploadFolder },
    { label: "New folder", icon: "folderPlus", run: newFolder },
    state.clipboard && { label: "Paste", icon: "paste", run: paste },
    null,
    { label: "Refresh", icon: "refresh", run: refresh },
    { label: "Copy path", icon: "link", run: copyPath },
  ].filter((i) => i === null || i));
}

$("#rows").addEventListener("click", (e) => {
  const row = e.target.closest("tr");
  if (!row) return;
  const name = row.dataset.name;
  if (e.target.closest(".c-more")) {
    e.stopPropagation();
    if (!state.selection.has(name)) select([name], name);
    const box = e.target.closest("button")?.getBoundingClientRect() || { right: e.clientX, bottom: e.clientY };
    return rowMenu(box.right, box.bottom);
  }
  if (e.target.matches(".label")) return openEntry(entryByName(name));

  const toggle = e.ctrlKey || e.metaKey || e.target.closest(".c-check");
  if (e.shiftKey && state.anchor) {
    const names = visibleEntries().map((x) => x.name);
    const [from, to] = [names.indexOf(state.anchor), names.indexOf(name)].sort((a, b) => a - b);
    if (from >= 0) return select(names.slice(from, to + 1));
  }
  if (toggle) {
    const next = new Set(state.selection);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    return select(next, name);
  }
  select([name], name);
});

$("#rows").addEventListener("dblclick", (e) => {
  const row = e.target.closest("tr");
  if (row && !e.target.closest(".c-check, .c-more, .label")) openEntry(entryByName(row.dataset.name));
});

$("#tableWrap").addEventListener("contextmenu", (e) => {
  if (e.target.closest("thead")) return;
  e.preventDefault();
  const row = e.target.closest("#rows tr");
  if (row) {
    if (!state.selection.has(row.dataset.name)) select([row.dataset.name], row.dataset.name);
    rowMenu(e.clientX, e.clientY);
  } else {
    select([]);
    folderMenu(e.clientX, e.clientY);
  }
});

$("#selectAll").addEventListener("change", (e) => select(e.target.checked ? visibleEntries().map((x) => x.name) : []));

for (const th of $$("th[data-sort]")) {
  th.addEventListener("click", () => {
    const key = th.dataset.sort;
    state.sort = { key, dir: state.sort.key === key ? -state.sort.dir : 1 };
    renderRows();
  });
}

$("#showMore").addEventListener("click", () => {
  state.limit += PAGE_SIZE;
  renderRows();
});

$("#filterInput").addEventListener("input", (e) => {
  state.filter = e.target.value;
  state.limit = PAGE_SIZE;
  // Hidden items must not stay selected, or Delete would hit them unseen.
  const shown = new Set(visibleEntries().map((x) => x.name));
  state.selection = new Set([...state.selection].filter((n) => shown.has(n)));
  renderRows();
});

/* ===================== path bar ===================== */

function go(step) {
  const at = state.historyAt + step;
  if (at < 0 || at >= state.history.length) return;
  state.historyAt = at;
  navigate(state.history[at], { history: false });
}
$("#btnBack").addEventListener("click", () => go(-1));
$("#btnForward").addEventListener("click", () => go(1));
$("#btnUp").addEventListener("click", () => navigate(parentPath(state.path)));
$("#btnRefresh").addEventListener("click", refresh);

const pathInput = $("#pathInput");
const editPath = (on) => {
  pathInput.hidden = !on;
  $("#crumbs").hidden = on;
  if (on) {
    pathInput.value = state.path;
    pathInput.focus();
    pathInput.select();
  }
};
$("#crumbs").addEventListener("click", (e) => {
  if (e.target.id === "crumbs") editPath(true);
});
pathInput.addEventListener("blur", () => editPath(false));
pathInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    const path = pathInput.value.trim() || "/";
    editPath(false);
    navigate(path);
  } else if (e.key === "Escape") editPath(false);
});

/* ===================== dock ===================== */

$("#btnDock").addEventListener("click", () => $("#dock").classList.toggle("collapsed"));
$("#btnClearDone").addEventListener("click", () => {
  if ($("#logList").hidden) transfers.clearFinished();
  else $("#logList").replaceChildren();
});
for (const tab of $$(".tab")) {
  tab.addEventListener("click", () => {
    for (const other of $$(".tab")) other.classList.toggle("active", other === tab);
    $("#taskList").hidden = tab.dataset.tab !== "transfers";
    $("#logList").hidden = tab.dataset.tab !== "log";
    $("#btnClearDone").textContent = tab.dataset.tab === "log" ? "Clear log" : "Clear finished";
    transfers.openDock();
  });
}

/* ===================== keyboard and window ===================== */

document.addEventListener("click", (e) => {
  if (!e.target.closest("#menu")) closeMenu();
});
window.addEventListener("resize", closeMenu);
window.addEventListener("blur", closeMenu);

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("#menu").hidden) return closeMenu();
  if (!state.connected || $("#appView").hidden || $("dialog[open]")) return;
  if (e.target.closest("input:not([type=checkbox]), select, textarea")) return;

  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  let handled = true;
  if (mod && key === "a") select(visibleEntries().map((x) => x.name));
  else if (mod && key === "c" && state.selection.size && !String(getSelection())) toClipboard("copy");
  else if (mod && key === "x" && state.selection.size) toClipboard("cut");
  else if (mod && key === "v" && state.clipboard) paste();
  else if (mod) handled = false;
  else if (e.altKey && e.key === "ArrowLeft") go(-1);
  else if (e.altKey && e.key === "ArrowRight") go(1);
  else if (e.key === "Delete") remove();
  else if (e.key === "F2" && state.selection.size === 1) rename();
  else if (e.key === "Backspace" && state.path !== "/") navigate(parentPath(state.path));
  else if (e.key === "Escape") select([]);
  else if (e.key === "Enter" && state.selection.size === 1 && !e.target.closest("button")) openEntry(entryByName([...state.selection][0]));
  else handled = false;
  if (handled) e.preventDefault();
});

window.addEventListener("beforeunload", (e) => {
  if (transfers.hasActiveUploads()) e.preventDefault();
});
window.addEventListener("offline", () => toast("You are offline.", "error"));
window.addEventListener("online", () => toast("Back online.", "ok"));

/* ===================== start ===================== */

api("GET", "/api/auth/session")
  .then((session) => (session.loggedIn ? showApp() : showLogin()))
  .catch((e) => {
    showLogin();
    toast(e.message, "error");
  });
