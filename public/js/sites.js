// Site Manager dialog.
import { h, api, toast, modal, confirmDialog } from "./ui.js";

const BLANK = { id: "", name: "", host: "", port: "", protocol: "FTP", username: "", defaultRemoteDir: "/" };

export function openSiteManager({ sites, reload, connect }) {
  let list = sites;
  let current = list[0] || BLANK;
  let fields = {};

  const side = h("div", { class: "saved-list" });
  const form = h("div", { class: "sm-form" });

  const field = (key, label, props = {}, className = "grow") => {
    fields[key] = h("input", { value: current[key] || "", autocomplete: "off", spellcheck: false, ...props });
    return h("label", { class: "field " + className }, h("span", {}, label), fields[key]);
  };
  const check = (key, label) => {
    fields[key] = h("input", { type: "checkbox", checked: !!current[key] });
    return h("label", { class: "check" }, fields[key], label);
  };

  function draw() {
    side.replaceChildren(
      ...list.map((site) =>
        h(
          "button",
          {
            class: "site-btn" + (site.id === current.id ? " active" : ""),
            type: "button",
            onclick: () => {
              current = site;
              draw();
            },
          },
          h("b", {}, site.name),
          h("small", {}, site.host)
        )
      )
    );
    fields = {};
    fields.protocol = h(
      "select",
      {},
      h("option", { value: "FTP" }, "FTP"),
      h("option", { value: "SFTP" }, "SFTP")
    );
    fields.protocol.value = current.protocol || "FTP";
    const tls = h("div", {}, check("secure", "Use FTPS (explicit TLS)"), check("allowSelfSigned", "Allow untrusted certificate"));
    tls.hidden = current.protocol === "SFTP";
    fields.protocol.addEventListener("change", () => (tls.hidden = fields.protocol.value === "SFTP"));

    form.replaceChildren(
      field("name", "Site name", { placeholder: "My server" }, ""),
      h(
        "div",
        { class: "row" },
        h("label", { class: "field narrow" }, h("span", {}, "Protocol"), fields.protocol),
        field("host", "Host", { placeholder: "ftp.example.com" }),
        field("port", "Port", { placeholder: "default", inputMode: "numeric" }, "tiny")
      ),
      h(
        "div",
        { class: "row" },
        field("username", "Username"),
        field("password", "Password", {
          type: "password",
          value: "",
          autocomplete: "new-password",
          placeholder: current.hasPassword ? "Saved — leave blank to keep" : "",
        })
      ),
      field("defaultRemoteDir", "Start folder", {}, ""),
      tls,
      h("p", { class: "hint" }, "Passwords are encrypted on the server and never sent back to the browser."),
      current.id &&
        h("button", { class: "btn small danger", type: "button", onclick: removeSite }, "Delete this site")
    );
  }

  async function removeSite() {
    if (!(await confirmDialog("Delete site?", `Remove “${current.name}” from the saved sites?`, "Delete", true))) return;
    try {
      await api("DELETE", "/api/sites/" + encodeURIComponent(current.id));
      list = await reload();
      current = list[0] || BLANK;
      draw();
    } catch (e) {
      toast(e.message, "error");
    }
  }

  async function save() {
    const body = { id: current.id };
    for (const [key, el] of Object.entries(fields)) body[key] = el.type === "checkbox" ? el.checked : el.value;
    const saved = await api("POST", "/api/sites", body);
    list = await reload();
    current = list.find((s) => s.id === saved.id) || saved;
    draw();
    return current;
  }

  draw();
  const newButton = h(
    "button",
    {
      class: "btn",
      type: "button",
      onclick: () => {
        current = BLANK;
        draw();
        fields.name.focus();
      },
    },
    "+ New site"
  );

  modal({
    title: "Site Manager",
    wide: true,
    body: h("div", { class: "sm" }, h("div", { class: "sm-side" }, newButton, side), form),
    buttons: [
      { label: "Close", value: null },
      { label: "Save", value: "save" },
      { label: "Connect", value: "connect", class: "primary" },
    ],
    // Saving keeps the dialog open; connecting closes it once the site is saved.
    validate: async (action) => {
      try {
        const site = await save();
        if (action === "save") {
          toast("Site saved.", "ok");
          return false;
        }
        connect({ siteId: site.id });
        return true;
      } catch (e) {
        toast(e.message, "error");
        return false;
      }
    },
  });
}
