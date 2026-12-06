(() => {
  const input = document.querySelector("#personal-message");
  const toggle = document.querySelector("#share-personal-message");
  const visibility = document.querySelector("#personal-message-visibility");
  const error = document.querySelector("#personal-message-error");
  const sharedSection = document.querySelector("#shared-message-sections");
  const sharedList = document.querySelector("#shared-message-list");
  const preview = document.querySelector("#personal-preview-copy");
  const loginGate = document.querySelector("#personal-message-login-gate");
  window.futuremeSession.then(({ user }) => { loginGate.dataset.loginRequired = String(!user); });

  let endpoint;
  let mine;
  let load;
  let timer;
  let poll;
  let pending = 0;
  let generation = 0;
  let saves = Promise.resolve();

  function showError(message = "") {
    error.textContent = message;
    error.hidden = !message;
  }

  function renderPreview() {
    preview.textContent = input.value.trim() ? input.value : "Your private message will appear here.";
  }

  function renderControls() {
    toggle.disabled = input.disabled || !mine || pending > 0;
    toggle.textContent = mine?.shared ? "Hide from collaborators" : "Show to collaborators";
    const state = mine?.shared ? "Visible to collaborators" : "Private while you edit";
    visibility.textContent = pending ? `${state} · Saving…` : state;
  }

  function renderShared(sections) {
    sharedList.replaceChildren(...sections.map(section => {
      const article = document.createElement("article");
      article.className = "message-section-card";
      const author = document.createElement("h4");
      author.textContent = section.author;
      const body = document.createElement("p");
      body.textContent = section.body;
      article.append(author, body);
      return article;
    }));
    sharedSection.hidden = !sections.length;
  }

  async function request(options) {
    const response = await fetch(endpoint, { cache: "no-store", ...options });
    const data = await response.json().catch(() => ({}));
    if (response.ok) return data;
    if (response.status === 404) {
      renderShared([]);
      clearInterval(poll);
      input.disabled = true;
      toggle.disabled = true;
      throw new Error("This draft is no longer editable.");
    }
    throw new Error(data.error || "Couldn’t sync your message. Please try again.");
  }

  function refresh() {
    if (load || pending || !endpoint) return load;
    const startedAt = generation;
    const opening = !mine;
    load = request().then(data => {
      if (startedAt !== generation) return;
      const hasLocalEdits = input.value !== (mine?.body || "");
      if (!hasLocalEdits && input.value !== data.mine.body) input.value = data.mine.body;
      renderPreview();
      if (!hasLocalEdits || opening) mine = data.mine;
      renderShared(data.shared);
      renderControls();
      if (opening && hasLocalEdits) scheduleSave();
    }).catch(failure => showError(failure.message)).finally(() => { load = null; });
    return load;
  }

  async function save(shared) {
    if (!endpoint || input.disabled) return;
    clearTimeout(timer);
    if (!mine) {
      await refresh();
      if (!mine) throw new Error("Couldn’t load your message. Please try again.");
    }

    generation += 1;
    pending += 1;
    renderControls();
    const job = saves.then(async () => {
      if (input.disabled) return;
      const body = input.value;
      const show = shared ?? mine.shared;
      if (body === mine.body && show === mine.shared) return;

      const session = await window.futuremeSession;
      const data = await request({
        method: "PATCH",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": session.csrf_token },
        body: JSON.stringify({ message_section: { body, shared: show, lock_version: mine.lock_version } })
      });
      mine = data.mine;
      renderShared(data.shared);
      showError();
    }).finally(() => {
      pending -= 1;
      renderControls();
    });
    saves = job.catch(() => {});
    return job;
  }

  function scheduleSave() {
    if (!endpoint) return;
    clearTimeout(timer);
    timer = setTimeout(() => save().catch(failure => showError(failure.message)), 400);
  }

  input.addEventListener("input", () => { renderPreview(); scheduleSave(); });
  toggle.addEventListener("click", () => save(!mine.shared).catch(failure => showError(failure.message)));
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });

  window.capsuleMessages = {
    start(capsuleId) {
      if (endpoint) return;
      endpoint = `/api/capsules/${encodeURIComponent(capsuleId)}/message_sections`;
      refresh();
      poll = setInterval(() => { if (!document.hidden) refresh(); }, 1200);
    },
    flush: () => save()
  };
})();
