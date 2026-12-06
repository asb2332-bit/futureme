(() => {
  const form = document.getElementById("capsule-design");
  const title = form.elements.namedItem("capsule_design[title]");
  const preview = document.querySelector(".design-preview");
  const lettering = document.getElementById("envelope-title");
  const stamp = document.getElementById("design-stamp");
  const letter = document.getElementById("design-letter");
  const count = document.getElementById("title-count");
  const caption = document.getElementById("design-caption");

  function renderPreview() {
    const paper = form.querySelector('input[name="capsule_design[theme]"]:checked');
    const face = form.querySelector('input[name="capsule_design[font]"]:checked');
    const theme = { background_color: paper.dataset.background, accent_color: paper.dataset.accent, font: face.value };
    const capsule = { title: title.value.trim() || "Untitled capsule", design: { theme } };
    lettering.textContent = capsule.title;
    lettering.dataset.font = face.value;
    lettering.classList.toggle("long-title", capsule.title.length > 42);
    preview.style.setProperty("--stock", theme.background_color);
    preview.style.setProperty("--ink-color", theme.accent_color);
    count.textContent = `${title.value.length} / ${title.maxLength}`;
    caption.textContent = `${paper.labels[0].lastElementChild.textContent} · ${face.labels[0].lastElementChild.textContent}`;
    stamp.innerHTML = Postal.stampHTML(capsule);
    letter.innerHTML = Postal.posterHTML(capsule);
  }

  form.addEventListener("input", renderPreview);
  window.addEventListener("pageshow", renderPreview);
  renderPreview();
})();
