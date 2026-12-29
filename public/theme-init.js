try {
  const s = localStorage.getItem("gnt-theme");
  const t =
    s === "light" || s === "dark"
      ? s
      : matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light";
  document.documentElement.dataset.theme = t;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", t === "dark" ? "#18202c" : "#ffffff");
} catch {
  // Storage or matchMedia may be unavailable in restricted contexts.
}
