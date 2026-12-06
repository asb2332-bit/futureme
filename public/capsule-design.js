(() => {
  const form = document.getElementById("capsule-design");
  const title = form.elements.namedItem("capsule_design[title]");
  const theme = form.elements.namedItem("capsule_design[theme]");
  const font = form.elements.namedItem("capsule_design[font]");
  const preview = document.getElementById("design-preview");

  function renderPreview() {
    const colors = theme.selectedOptions[0].dataset;
    const capsule = {
      title: title.value.trim() || "Untitled capsule",
      design: { theme: { background_color: colors.background, accent_color: colors.accent, font: font.value } }
    };
    preview.innerHTML = Postal.posterHTML(capsule, { titleOnly: true });
  }

  form.addEventListener("input", renderPreview);
  window.addEventListener("pageshow", renderPreview);
  renderPreview();
})();
