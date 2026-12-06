(() => {
  const form = document.getElementById("capsule-design");
  const title = form.elements.namedItem("capsule_design[title]");
  const font = form.elements.namedItem("capsule_design[font]");
  const envelope = document.getElementById("design-envelope");
  const lettering = document.getElementById("envelope-title");
  const caption = document.getElementById("design-caption");

  function renderPreview() {
    const theme = form.querySelector('input[name="capsule_design[theme]"]:checked');
    const text = title.value.trim() || "Untitled capsule";
    lettering.textContent = text;
    envelope.classList.toggle("long-title", text.length > 45);
    envelope.dataset.font = font.value;
    envelope.style.setProperty("--stock", theme.dataset.background);
    envelope.style.setProperty("--ink-color", theme.dataset.accent);
    caption.textContent = `${theme.labels[0].textContent.trim()} · ${font.selectedOptions[0].textContent}`;
  }

  form.addEventListener("input", renderPreview);
  window.addEventListener("pageshow", renderPreview);
  renderPreview();
})();
