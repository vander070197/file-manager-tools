// Small DOM, formatting, API and dialog helpers shared by the app.

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

// h("button", {class: "btn", onclick}, "Text") — text is never parsed as HTML.
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") el.className = value;
    else if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else if (key in el) el[key] = value;
    else el.setAttribute(key, value);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

const ICONS = {
  folder: "M3 6a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  file: "M6 3h8l5 5v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM14 3v5h5",
  link: "M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1",
  server: "M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01",
  unplug: "M9 2v5M15 2v5M6 7h12v4a6 6 0 0 1-12 0zM12 17v5",
  logout: "M9 4H5v16h4M15 8l4 4-4 4M19 12H9",
  menu: "M4 6h16M4 12h16M4 18h16",
  back: "M19 12H5M11 6l-6 6 6 6",
  forward: "M5 12h14M13 6l6 6-6 6",
  up: "M12 19V5M6 11l6-6 6 6",
  refresh: "M20 12a8 8 0 1 1-2.3-5.6M20 4v4h-4",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4",
  upload: "M12 16V4M7 9l5-5 5 5M4 20h16",
  folderUp: "M3 6a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM12 17v-6M9 14l3-3 3 3",
  folderPlus: "M3 6a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM12 11v6M9 14h6",
  download: "M12 4v12M7 11l5 5 5-5M4 20h16",
  zip: "M4 4h16v5H4zM5 9v11h14V9M10 13h4",
  edit: "M4 20h4L19 9l-4-4L4 16zM13 7l4 4",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
  cut: "M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM8.2 8L20 20M8.2 16L20 4",
  paste: "M9 4h6v3H9zM9 5H5v16h14V5h-4",
  lock: "M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6",
  move: "M4 6h6l2 3h8v11H4zM9 15h7M13 12l3 3-3 3",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  chevron: "M6 9l6 6 6-6",
  right: "M9 6l6 6-6 6",
  close: "M6 6l12 12M18 6L6 18",
  retry: "M4 12a8 8 0 1 0 2.3-5.6M4 4v4h4",
  info: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v6M12 7h.01",
  sun: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M19 5l-1.5 1.5M6.5 17.5L5 19",
  moon: "M20 14A8 8 0 0 1 10 4a8 8 0 1 0 10 10z",
  auto: "M3 5h18v12H3zM9 21h6M12 17v4",
};

export function icon(name, className) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  if (className) svg.setAttribute("class", className);
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", ICONS[name] || ICONS.file);
  svg.append(path);
  return svg;
}

/* ---------- paths and formatting ---------- */

export const joinPath = (dir, name) => (dir === "/" ? "/" + name : dir + "/" + name);
export const parentPath = (p) => p.slice(0, p.lastIndexOf("/")) || "/";
export const baseName = (p) => p.slice(p.lastIndexOf("/") + 1);

export function fmtSize(n) {
  if (n === null || n === undefined) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return (i === 0 ? n : n.toFixed(1)) + " " + units[i];
}

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export function fmtDate(value) {
  if (!value) return "—";
  // Some FTP servers only give a raw string such as "Jul 20 06:02".
  const isIso = /^\d{4}-\d\d-\d\dT/.test(value);
  return isIso ? dateFormat.format(new Date(value)) : value;
}

export function rwx(octal) {
  return String(octal)
    .slice(-3)
    .split("")
    .map((d) => (d & 4 ? "r" : "-") + (d & 2 ? "w" : "-") + (d & 1 ? "x" : "-"))
    .join("");
}

export const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ---------- API ---------- */

export const events = new EventTarget();
export const emit = (type, detail) => events.dispatchEvent(new CustomEvent(type, { detail }));

export function apiError(status, data) {
  const err = new Error((data && data.error) || `Request failed (${status})`);
  err.status = status;
  err.code = data && data.code;
  err.data = data;
  if (err.code === "LOGIN_REQUIRED") emit("login-required");
  return err;
}

export async function api(method, url, body) {
  const options = { method, credentials: "same-origin", headers: { "X-WebFM": "1" } };
  if (body !== undefined) {
    options.headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(url, options);
  } catch (e) {
    const err = new Error("Cannot reach the file manager server. Check your network.");
    err.status = 0;
    throw err;
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) throw apiError(response.status, data);
  return data;
}

/* ---------- toasts, dialogs, menu ---------- */

export function toast(message, kind = "") {
  const el = h("div", { class: "toast " + kind }, message);
  $("#toasts").append(el);
  while ($("#toasts").children.length > 4) $("#toasts").firstChild.remove();
  setTimeout(() => el.remove(), kind === "error" ? 7000 : 3500);
}

// Opens a modal. `buttons` are {label, value, class}; submitting the form
// (Enter) picks the button marked primary. `validate` may veto a value.
export function modal({ title, body, buttons = [{ label: "Close", value: null }], wide, validate }) {
  return new Promise((resolve) => {
    let result = null;
    const finish = async (value) => {
      if (value !== null && validate && !(await validate(value))) return;
      result = value;
      dialog.close();
    };
    const foot = buttons.map((b) =>
      h(
        "button",
        {
          class: "btn " + (b.class || ""),
          type: b.class && b.class.includes("primary") ? "submit" : "button",
          onclick: (e) => {
            e.preventDefault();
            finish(b.value);
          },
        },
        b.label
      )
    );
    const dialog = h(
      "dialog",
      { class: wide ? "wide" : "" },
      h(
        "form",
        { method: "dialog", novalidate: true, onsubmit: (e) => e.preventDefault() },
        h(
          "div",
          { class: "dlg-head" },
          h("h2", {}, title),
          h("button", { class: "icon-btn", type: "button", "aria-label": "Close", onclick: () => dialog.close() }, icon("close"))
        ),
        h("div", { class: "dlg-body" }, body),
        h("div", { class: "dlg-foot" }, foot)
      )
    );
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(result);
    });
    document.body.append(dialog);
    dialog.showModal();
    const first = dialog.querySelector(".dlg-body input, .dlg-body select") || foot[foot.length - 1];
    first?.focus();
  });
}

export async function confirmDialog(title, message, label = "OK", danger = false) {
  const value = await modal({
    title,
    body: h("p", {}, message),
    buttons: [
      { label: "Cancel", value: null },
      { label, value: true, class: danger ? "danger solid primary" : "primary" },
    ],
  });
  return value === true;
}

export async function promptDialog(title, label, initial = "", okLabel = "OK") {
  const input = h("input", { value: initial, spellcheck: false, autocomplete: "off" });
  const done = modal({
    title,
    body: h("label", { class: "field" }, h("span", {}, label), input),
    buttons: [
      { label: "Cancel", value: null },
      { label: okLabel, value: true, class: "primary" },
    ],
    validate: () => {
      const name = input.value;
      if (name.trim() && !name.includes("/") && name !== "." && name !== "..") return true;
      toast("Enter a name without “/”.", "error");
      return false;
    },
  });
  // Select the name but not its extension.
  const dot = initial.lastIndexOf(".");
  input.setSelectionRange(0, dot > 0 ? dot : initial.length);
  return (await done) ? input.value : null;
}

export function closeMenu() {
  $("#menu").hidden = true;
}

// items: {label, icon, run, danger} or null for a separator.
export function showMenu(x, y, items) {
  const menu = $("#menu");
  menu.replaceChildren(
    ...items.map((item) =>
      item
        ? h(
            "button",
            {
              class: item.danger ? "danger" : "",
              role: "menuitem",
              type: "button",
              onclick: () => {
                closeMenu();
                item.run();
              },
            },
            icon(item.icon),
            item.label
          )
        : h("hr")
    )
  );
  menu.hidden = false;
  const { width, height } = menu.getBoundingClientRect();
  menu.style.left = Math.max(6, Math.min(x, innerWidth - width - 6)) + "px";
  menu.style.top = Math.max(6, Math.min(y, innerHeight - height - 6)) + "px";
  menu.querySelector("button")?.focus();
}
