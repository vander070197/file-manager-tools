// Loaded before the stylesheet so the page never flashes the wrong theme.
(function () {
  var media = window.matchMedia("(prefers-color-scheme: dark)");
  var ORDER = ["system", "light", "dark"];

  function stored() {
    try {
      var v = localStorage.getItem("webfm-theme");
      return ORDER.indexOf(v) === -1 ? "system" : v;
    } catch (e) {
      return "system";
    }
  }
  var choice = stored();

  function apply() {
    var dark = choice === "dark" || (choice === "system" && media.matches);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    document.documentElement.dataset.themeChoice = choice;
  }
  apply();
  media.addEventListener("change", apply);

  window.cycleTheme = function () {
    choice = ORDER[(ORDER.indexOf(choice) + 1) % ORDER.length];
    try {
      localStorage.setItem("webfm-theme", choice);
    } catch (e) {
      /* private mode */
    }
    apply();
    return choice;
  };
})();
