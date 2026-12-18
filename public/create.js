const $ = (selector) => document.querySelector(selector);
const formErrors = $("#form-errors");
const unlockAtInput = $("#unlock-at");
const unlockDateInput = $("#unlock-date");
const unlockTimeInput = $("#unlock-time");
const sealScheduleAtInput = $("#seal-schedule-at");
const sealScheduleDateInput = $("#seal-schedule-date");
const sealScheduleTimeInput = $("#seal-schedule-time");
const presetInput = $("#theme-preset");
const backgroundInput = $("#background-color");
const accentInput = $("#accent-color");
const fontInput = $("#poster-font");
const titleInput = $("#title-input");
const messageInput = $("#message-input");
const remoteImageUrlInput = $("#remote-image-url");
const imageInput = $("#capsule-images");
const audioInput = $("#capsule-audio");
const videoInput = $("#capsule-video");
const posterPreview = $("#poster-preview");
const personalPreview = $("#personal-message-preview");
const sealButton = $("#seal-capsule");
const cancelSealButton = $("#cancel-seal-schedule");
const sealScheduleStatus = $("#seal-schedule-status");
const sealNotice = $("#seal-notice");
const sealNoticeMessage = $("#seal-notice-message");
const savingOverlay = $("#saving-overlay");
const draftErrorNotice = $("#draft-error-notice");
const draftErrorNoticeMessage = $("#draft-error-notice-message");
const draftErrorAction = $("#draft-error-action");
let editingCapsuleId = new URLSearchParams(location.search).get("id");
let capsuleVersion;
let owner = true;
let draft = true;
let saving = false;
let selectedBlockId = "message";
let titleText = "";
let messageText = "";
let collaboration;
let collaborationStatus = editingCapsuleId ? "connecting" : "starting";
let mediaManifest = [];
let legacyDesign = null;
let collaboratorList = [];
let accountEmail = "";
let ownerEmail = "";
let currentStep = editingCapsuleId ? "write" : "collaborate";
const editorColors = ["var(--blue)", "#6f56a5", "#167f78", "#b85c2b"];
const remoteActivity = new Map();
const activityTimeout = 2000;
const defaultMediaBlock = { x: 12, y: 48, width: 35, height: 25 };
let manifestRefreshTimer;
let draftCreationPromise;
let draftCreationTimer;
let deliverySaveTimer;
let deliverySaveInFlight = false;
let deliverySavePromise;
let deliveryDirty = false;
let deliveryUnsaved = false;
let noticedSealAt;
let collaboratorInvitationPromise;
let mediaUploads = 0;
let leavingForSeal = false;
let sealAt = null;
let sealScheduleTimer;
const draftIdempotencyKey = crypto.randomUUID();
const queuedText = new Map();
const posterCompositions = new Map();
const composingInputs = new Set();
const deferredInputSync = new Map();
let signedIn = false;
let guestPoster;
let guestMedia = [];
let guestDraftLoaded = false;
let guestMigrationPromise;
let guestDraftSave = Promise.resolve();

const defaults = {
  theme: { background_color: "#E3E7DF", accent_color: "#202923", font: "sans" },
  blocks: {
    icon: { kind: "icon", x: 82, y: 8, width: 10, height: 12, rotation: 0, visible: true, z: 2 },
    title: { kind: "title", x: 8, y: 10, width: 72, height: 16, rotation: 0, visible: true, z: 1 },
    message: { kind: "message", x: 8, y: 36, width: 84, height: 38, rotation: 0, visible: true, z: 2 }
  },
  deleted: {}
};
const themePresets = {
  sage: { background_color: "#E3E7DF", accent_color: "#202923" },
  sunset: { background_color: "#FFD0B5", accent_color: "#6F2540" },
  night: { background_color: "#202923", accent_color: "#F5E8C8" }
};

function uuid() { return crypto.randomUUID(); }
function normalizeGuestPoster(value = {}) {
  const blocks = { ...structuredClone(defaults.blocks), ...(value.blocks || {}) };
  const deleted = { ...(value.deleted || {}) };
  blocks.title = { ...blocks.title, visible: true };
  delete deleted.title;
  return { schema: 2, title: value.title || "", theme: { ...defaults.theme, ...(value.theme || {}) }, blocks, deleted };
}
function poster() {
  if (!collaboration?.synced) return guestPoster ? { ...normalizeGuestPoster(guestPoster), title: titleText } : legacyPoster();
  const root = collaboration.poster;
  const blocks = structuredClone(defaults.blocks);
  let hasStoredBlocks = false;
  root.get("blocks")?.forEach((block, id) => {
    hasStoredBlocks = true;
    const value = {};
    block.forEach((field, key) => { value[key] = field instanceof window.CapsuleCollaboration.Y.Text ? field.toString() : field; });
    blocks[id] = value;
  });
  const theme = { ...defaults.theme };
  root.get("theme")?.forEach((value, key) => { theme[key] = value; });
  const deleted = {};
  root.get("deleted")?.forEach((value, id) => { deleted[id] = value; });
  if (!hasStoredBlocks) Object.keys(defaults.blocks).forEach((id) => { delete deleted[id]; });
  blocks.title = { ...blocks.title, visible: true };
  delete deleted.title;
  return { schema: root.get("schema"), title: root.get("title")?.toString() || "", theme, blocks, deleted };
}
function legacyPoster() {
  if (!legacyDesign) return { ...defaults, title: titleText, blocks: structuredClone(defaults.blocks), theme: { ...defaults.theme }, deleted: {} };
  const blocks = structuredClone(defaults.blocks);
  Object.assign(blocks.icon, legacyDesign.icon_block);
  blocks.title = { ...blocks.title, ...(legacyDesign.title_block || {}), visible: true };
  blocks.message = { ...blocks.message, ...(legacyDesign.message_block || {}), visible: !(legacyDesign.hidden_blocks || []).includes("message") };
  (legacyDesign.sealed_blocks || []).forEach((block, index) => {
    const kind = block.media_type || (block.image_url || Number.isInteger(block.image_index) ? "image" : "text");
    blocks[block.id || `legacy-${index}`] = { ...block, kind, visible: true, z: index + 3, attachment_id: block.attachment_id };
  });
  return { schema: 2, title: titleText, theme: { ...defaults.theme, ...(legacyDesign.theme || {}) }, blocks, deleted: {} };
}
function saveGuestDraft() {
  if (editingCapsuleId || signedIn || !guestDraftLoaded) return guestDraftSave;
  const snapshot = structuredClone({ title: titleText, message: messageText, poster: guestPoster, sealAt: sealScheduleAtInput.value, unlockAt: unlockAtInput.value, collaborators: collaboratorList, media: guestMedia });
  guestDraftSave = guestDraftSave.catch(() => {}).then(() => window.guestDraft.save(snapshot)).catch(() => { formErrors.textContent = "Couldn’t save this draft locally. Free browser storage and try again."; });
  return guestDraftSave;
}
function restoreGuestDraft(draft) {
  const typedTitle = titleText;
  const typedMessage = messageText;
  if (!draft) {
    if (!signedIn) {
      guestPoster = normalizeGuestPoster({ title: typedTitle });
    }
    return;
  }
  titleText = typedTitle || draft.title || ""; messageText = typedMessage || draft.message || ""; guestPoster = normalizeGuestPoster(draft.poster);
  guestPoster.title = titleText;
  titleInput.value = titleText; messageInput.value = messageText;
  setSealAt(draft.sealAt); setUnlockAt(draft.unlockAt); collaboratorList = draft.collaborators || [];
  guestMedia = draft.media || [];
  mediaManifest = guestMedia.map((item) => ({ id: item.id, kind: item.kind, filename: item.file.name, size: item.file.size, url: URL.createObjectURL(item.file) }));
}
function mediaUrls() { return Object.fromEntries(mediaManifest.map((item) => [item.id, item.url])); }
function renderPoster() {
  const value = poster();
  personalPreview.style.backgroundColor = value.theme.background_color;
  personalPreview.style.color = value.theme.accent_color;
  personalPreview.dataset.font = value.theme.font;
  const presetName = Object.keys(themePresets).find(name => Object.entries(themePresets[name]).every(([key, color]) => value.theme[key]?.toLowerCase() === color.toLowerCase()));
  presetInput.value = presetName || "";
  document.querySelectorAll("[data-swatch]").forEach(button => {
    button.setAttribute("aria-pressed", String(button.dataset.swatch === presetName));
    button.disabled = presetInput.disabled;
  });
  const activeEditors = Array.from(remoteActivity.values());
  const layers = Object.entries(value.blocks).filter(([id, block]) => block.visible !== false && !value.deleted[id]);
  $("#layers").replaceChildren(...layers.map(([id, block]) => {
    const row = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = block.text || block.kind;
    button.setAttribute("aria-pressed", String(id === selectedBlockId));
    const detail = document.createElement("small");
    detail.textContent = ["title", "icon"].includes(id) ? "Envelope" : "Sealed";
    button.append(detail);
    for (const editor of activeEditors.filter(editor => editor.block === id)) {
      button.append(activityLabel(editor, "remote-layer-activity"));
    }
    button.addEventListener("click", () => { selectedBlockId = id; renderPoster(); });
    row.append(button);
    return row;
  }));
  $("#restore-title-block").hidden = value.blocks.title?.visible !== false;
  $("#remove-layer").hidden = !selectedBlockId || ["icon", "title"].includes(selectedBlockId);
  $("#remove-layer").textContent = "Remove selected layer";
  $("#remove-layer").disabled = !collaboration?.synced;
  $("#poster-icon").value = value.theme.icon ?? "⏳";
  window.PosterIsland.render(posterPreview, {
    poster: value, messageText, selectedBlockId, mediaUrls: mediaUrls(),
    activeEditors,
    onSelect: (id) => { selectedBlockId = id; renderPoster(); },
    onBlockChange: updateBlock,
    onTextChange: updateText,
    onTextCompositionStart: beginPosterTextComposition,
    onTextCompositionEnd: finishPosterTextComposition,
    onInteractionStart: () => collaboration?.stopCapturing(),
    onInteractionEnd: () => collaboration?.stopCapturing(),
    onMediaMetadata: updateMediaMetadata
  });
  $("#title-count").textContent = `${titleText.length} / 120`;
  const words = messageText.trim().split(/\s+/).filter(Boolean).length;
  $("#message-count").textContent = `${words} ${words === 1 ? "word" : "words"}`;
  updateReview();
  updateStepAvailability();
}
function inputFor(id) { return id === "title" ? titleInput : id === "message" ? messageInput : null; }
function reconcileInput(id, value, position) {
  const input = inputFor(id);
  if (!input) return;
  if (composingInputs.has(id)) { deferredInputSync.set(id, { value, position }); return; }
  const active = document.activeElement === input;
  const start = input.selectionStart;
  const end = input.selectionEnd;
  input.value = value;
  if (!active) return;
  const nextStart = Number.isInteger(position?.start) ? position.start : start;
  const nextEnd = Number.isInteger(position?.end) ? position.end : end;
  input.setSelectionRange(Math.min(nextStart, value.length), Math.min(nextEnd, value.length));
}
function syncInputs(position) {
  const value = poster();
  titleText = value.title;
  messageText = collaboration?.message.toString() ?? messageText;
  reconcileInput("title", titleText, position?.id === "title" ? position : null);
  reconcileInput("message", messageText, position?.id === "message" ? position : null);
  backgroundInput.value = value.theme.background_color;
  accentInput.value = value.theme.accent_color;
  fontInput.value = value.theme.font;
}
function reconcileAfterComposition(id) {
  const pending = deferredInputSync.get(id);
  deferredInputSync.delete(id);
  const value = id === "title" ? poster().title : messageText;
  reconcileInput(id, value, pending?.position);
}
function transact(change, trackUndo = true) {
  if (!collaboration?.synced) { formErrors.textContent = "Poster collaboration is still connecting. Please wait."; return false; }
  formErrors.textContent = "";
  return collaboration.transact(change, trackUndo);
}
function updateBlock(id, changes, mode) {
  if (!collaboration?.synced) {
    if (!guestPoster) return;
    guestPoster.blocks[id] = { ...(guestPoster.blocks[id] || {}), ...changes };
    saveGuestDraft(); renderPoster();
    return;
  }
  const blocks = collaboration.poster.get("blocks");
  transact(() => {
    let block = blocks.get(id);
    if (!block && defaults.blocks[id]) {
      block = new window.CapsuleCollaboration.Y.Map();
      for (const [key, value] of Object.entries(defaults.blocks[id])) block.set(key, value);
      blocks.set(id, block);
    }
    if (block) Object.entries(changes).forEach(([key, value]) => block.set(key, value));
  });
  if (mode) collaboration.reportActivity({ drag: "dragging", resize: "resizing", rotate: "rotating" }[mode], id);
  renderPoster();
}
function updateText(id, text) {
  const position = selection();
  collaboration?.reportActivity("typing", id);
  if (id === "title") {
    titleText = text; titleInput.value = text;
    if (guestPoster) { guestPoster.title = text; guestPoster.deleted.title = false; guestPoster.blocks.title.visible = true; saveGuestDraft(); }
    else scheduleDraftCreation();
  }
  if (id === "message") {
    messageText = text; messageInput.value = text;
    if (guestPoster) { guestPoster.deleted.message = false; guestPoster.blocks.message.visible = true; saveGuestDraft(); }
    else if (collaboration?.synced) { ensureDefaultBlocks(); transact(() => { collaboration.poster.get("blocks").get("message").set("visible", true); collaboration.poster.get("deleted").delete("message"); }); }
  }
  if (collaboration?.synced) collaboration.setText(id, text);
  else queuedText.set(id, text);
  renderPoster();
  restorePosterSelection(position);
}
function beginPosterTextComposition(id, selection) {
  const composition = collaboration?.beginTextComposition(id, selection.start, selection.end);
  if (composition) posterCompositions.set(id, composition);
}
function finishPosterTextComposition(id, value) {
  const composition = posterCompositions.get(id);
  posterCompositions.delete(id);
  if (composition) {
    collaboration.finishTextComposition(composition, value);
    collaboration.reportActivity("typing", id);
  }
  else updateText(id, value);
  renderPoster();
}
function updateTheme(key, value) {
  const theme = collaboration?.poster.get("theme");
  if (!theme) {
    if (guestPoster) { guestPoster.theme[key] = value; saveGuestDraft(); renderPoster(); }
    return;
  }
  transact(() => theme.set(key, value));
  renderPoster();
}
function updateMediaMetadata(id, { aspectRatio }) {
  const block = poster().blocks[id];
  if (!block || block.aspect_ratio || !Number.isFinite(aspectRatio) || aspectRatio <= 0) return;
  updateBlock(id, { aspect_ratio: aspectRatio });
}
function addBlock(block) {
  const id = uuid();
  if (!collaboration?.synced) {
    if (!guestPoster) return;
    guestPoster.blocks[id] = { visible: true, z: Math.max(0, ...Object.values(guestPoster.blocks).map((item) => item.z || 0)) + 1, rotation: 0, ...block };
    selectedBlockId = id; saveGuestDraft(); renderPoster();
    return;
  }
  transact(() => {
    const value = new window.CapsuleCollaboration.Y.Map();
    Object.entries({ visible: true, z: Math.max(0, ...Object.values(poster().blocks).map((item) => item.z || 0)) + 1, rotation: 0, ...block }).forEach(([key, field]) => {
      if (key === "text") {
        const text = new window.CapsuleCollaboration.Y.Text();
        text.insert(0, field);
        value.set(key, text);
      } else value.set(key, field);
    });
    collaboration.poster.get("blocks").set(id, value);
  }, false);
  selectedBlockId = id;
  renderPoster();
}
function deleteSelectedBlock() {
  const id = selectedBlockId;
  const block = poster().blocks[id];
  if (!block || id === "title") return;
  if (!collaboration?.synced && guestPoster) {
    const blockIds = block.attachment_id ? Object.entries(guestPoster.blocks).filter(([, item]) => item.attachment_id === block.attachment_id).map(([blockId]) => blockId) : [id];
    blockIds.forEach((blockId) => { guestPoster.deleted[blockId] = true; });
    if (id === "message") { messageText = ""; messageInput.value = ""; }
    if (block.attachment_id) {
      guestMedia = guestMedia.filter((item) => item.id !== block.attachment_id);
      mediaManifest = mediaManifest.filter((item) => item.id !== block.attachment_id);
    }
    saveGuestDraft(); renderPoster();
    return;
  }
  const remove = async () => {
    const referencedIds = block.attachment_id ? Object.entries(poster().blocks).filter(([, item]) => item.attachment_id === block.attachment_id).map(([blockId]) => blockId) : [id];
    if (block.attachment_id) {
      const session = await window.futuremeSession;
      const response = await fetch(`/api/capsules/${encodeURIComponent(editingCapsuleId)}/media/${encodeURIComponent(block.attachment_id)}`, { method: "DELETE", headers: { "X-CSRF-Token": session.csrf_token } });
      if (!response.ok) throw new Error("Couldn’t delete the upload.");
      mediaManifest = mediaManifest.filter((item) => item.id !== block.attachment_id);
    }
    const blocks = collaboration?.poster.get("blocks");
    const deleted = collaboration?.poster.get("deleted");
    if (id === "message") {
      messageText = ""; messageInput.value = "";
      transact(() => {
        blocks.get(id).set("visible", false);
        collaboration.message.delete(0, collaboration.message.length);
      });
    } else if (id === "title") {
      transact(() => blocks.get(id).set("visible", false));
    } else {
      transact(() => referencedIds.forEach((blockId) => { blocks.get(blockId).set("visible", false); deleted.set(blockId, true); }), false);
    }
    selectedBlockId = "message";
    renderPoster();
  };
  remove().catch((error) => { formErrors.textContent = error.message; });
}
function addTextBlock() { addBlock({ kind: "text", text: "New text", x: 12, y: 78, width: 50, height: 12 }); }
function restoreTitleBlock() { updateBlock("title", { visible: true }); selectedBlockId = "title"; }
function makeSelectedTextTitle() {
  const block = poster().blocks[selectedBlockId];
  if (!block || block.kind !== "text") { formErrors.textContent = "Select a text block to make it the title."; return; }
  if (!collaboration?.synced && guestPoster) {
    guestPoster.title = block.text; titleText = block.text; titleInput.value = block.text;
    guestPoster.blocks[selectedBlockId].visible = false; guestPoster.deleted[selectedBlockId] = true;
    guestPoster.blocks.title = { ...guestPoster.blocks.title, x: block.x, y: block.y, width: block.width, height: block.height, rotation: block.rotation, visible: true };
    selectedBlockId = "title"; saveGuestDraft(); renderPoster(); return;
  }
  collaboration.setText("title", block.text);
  updateBlock("title", { x: block.x, y: block.y, width: block.width, height: block.height, rotation: block.rotation, visible: true });
  transact(() => { collaboration.poster.get("blocks").get(selectedBlockId).set("visible", false); collaboration.poster.get("deleted").set(selectedBlockId, true); }, false);
  selectedBlockId = "title";
  renderPoster();
}
function addRemoteImage() {
  const url = remoteImageUrlInput.value.trim();
  try { if (new URL(url).protocol !== "https:") throw new Error(); } catch { formErrors.textContent = "Image URL must use HTTPS."; return; }
  remoteImageUrlInput.value = "";
  addBlock({ kind: "image", image_url: url, ...defaultMediaBlock });
}
async function uploadMedia(kind, file, replacesAttachmentId, deferBlock = false) {
  if (!signedIn) {
    const id = `guest-${uuid()}`;
    guestMedia.push({ id, kind, file });
    mediaManifest.push({ id, kind, filename: file.name, size: file.size, url: URL.createObjectURL(file) });
    addBlock({ kind, attachment_id: id, ...defaultMediaBlock });
    saveGuestDraft();
    return;
  }
  mediaUploads += 1;
  try {
    const session = await window.futuremeSession;
    let response;
    let body;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const form = new FormData();
      form.append("kind", kind);
      form.append("file", file);
      response = await fetch(`/api/capsules/${encodeURIComponent(editingCapsuleId)}/media`, { method: "POST", headers: { "X-CSRF-Token": session.csrf_token }, body: form });
      try { body = await response.json(); } catch { body = {}; }
      if (response.ok || body.error !== "An active collaboration session is required.") break;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    if (!response.ok || !Number.isInteger(body.id) || typeof body.url !== "string") throw new Error(body.error || `${kind} upload failed.`);
    const temporary = mediaManifest.find((item) => item.id === replacesAttachmentId);
    if (temporary) Object.assign(temporary, body);
    else mediaManifest.push(body);
    if (replacesAttachmentId) {
      const blocks = Object.entries(poster().blocks).filter(([, block]) => block.attachment_id === replacesAttachmentId);
      if (blocks.length) blocks.forEach(([id]) => updateBlock(id, { attachment_id: body.id }));
      else if (!deferBlock) addBlock({ kind, attachment_id: body.id, ...defaultMediaBlock });
    } else addBlock({ kind, attachment_id: body.id, ...defaultMediaBlock });
    return body;
  } finally {
    mediaUploads -= 1;
  }
}
function exceedsCapsuleLimit(extraFiles = []) {
  return mediaManifest.reduce((total, item) => total + (item.size || 0), 0) + extraFiles.reduce((total, file) => total + file.size, 0) > 2 * 1024 * 1024;
}
function setMediaManifest(manifest) {
  if (!Array.isArray(manifest)) return false;
  mediaManifest = manifest.filter((item) => Number.isInteger(item.id) && typeof item.kind === "string" && typeof item.url === "string");
  renderPoster();
  return true;
}
async function loadMediaManifest() {
  const response = await fetch(`/api/capsules/${encodeURIComponent(editingCapsuleId)}/media`, { cache: "no-store" });
  if (!response.ok) throw new Error("Couldn’t load uploaded media.");
  if (!setMediaManifest(await response.json())) throw new Error("Invalid media manifest.");
}
function scheduleManifestRefresh() {
  clearTimeout(manifestRefreshTimer);
  manifestRefreshTimer = setTimeout(() => loadMediaManifest().catch(() => {}), 150);
}
function renderDocumentList(documents = []) {
  const list = $("#document-list"); list.replaceChildren();
  documents.forEach((attachment) => {
    const row = document.createElement("li");
    const link = document.createElement("a");
    link.href = attachment.url;
    link.textContent = attachment.name;
    row.append(link);
    list.append(row);
  });
}
function localDate(value) {
  const pad = (part) => String(part).padStart(2, "0");
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}
function minimumSealTime() {
  const minimum = new Date(Date.now() + 5 * 60 * 1000);
  minimum.setSeconds(0, 0);
  minimum.setMinutes(minimum.getMinutes() + 1);
  return minimum;
}
function minimumUnlockTime() {
  const sealTime = new Date(sealScheduleAtInput.value).getTime();
  return Number.isFinite(sealTime) ? new Date(sealTime + 60 * 1000) : minimumSealTime();
}
function populateUnlockTimes(selected = "") {
  const date = unlockDateInput.value;
  const minimum = minimumUnlockTime();
  const firstMinute = date === localDate(minimum) ? minimum.getHours() * 60 + minimum.getMinutes() : 0;
  unlockTimeInput.replaceChildren();
  if (!date) {
    unlockTimeInput.append(new Option("Choose a date first", ""));
    unlockTimeInput.disabled = true;
    unlockAtInput.value = "";
    return;
  }
  unlockTimeInput.disabled = false;
  unlockTimeInput.append(new Option("Choose a time", ""));
  for (let minute = firstMinute; minute < 24 * 60; minute += 1) {
    const hours = String(Math.floor(minute / 60)).padStart(2, "0");
    const minutes = String(minute % 60).padStart(2, "0");
    const value = `${hours}:${minutes}`;
    const hour = Math.floor(minute / 60);
    const label = `${hour % 12 || 12}:${minutes} ${hour < 12 ? "AM" : "PM"}`;
    unlockTimeInput.append(new Option(label, value, false, value === selected));
  }
  syncUnlockAt();
}
function syncUnlockAt() {
  unlockAtInput.value = unlockDateInput.value && unlockTimeInput.value ? `${unlockDateInput.value}T${unlockTimeInput.value}` : "";
  saveGuestDraft();
  setSaving(saving);
}
function populateSealTimes(selected = "") {
  const date = sealScheduleDateInput.value;
  const minimum = minimumSealTime();
  sealScheduleTimeInput.replaceChildren();
  if (!date) {
    sealScheduleTimeInput.append(new Option("Choose a date first", ""));
    sealScheduleTimeInput.disabled = true;
    syncSealAt();
    return;
  }
  const firstMinute = date === localDate(minimum) ? minimum.getHours() * 60 + minimum.getMinutes() : 0;
  sealScheduleTimeInput.disabled = false;
  sealScheduleTimeInput.append(new Option("Choose a time", ""));
  const selectedMinute = /^\d{2}:\d{2}$/.test(selected) ? Number(selected.slice(0, 2)) * 60 + Number(selected.slice(3)) : -1;
  if (selectedMinute >= 0 && selectedMinute < firstMinute) {
    const hour = Math.floor(selectedMinute / 60);
    sealScheduleTimeInput.append(new Option(`${hour % 12 || 12}:${String(selectedMinute % 60).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"} — no longer available`, selected, false, true));
  }
  for (let minute = firstMinute; minute < 24 * 60; minute += 1) {
    const hours = String(Math.floor(minute / 60)).padStart(2, "0");
    const minutes = String(minute % 60).padStart(2, "0");
    const value = `${hours}:${minutes}`;
    const hour = Math.floor(minute / 60);
    sealScheduleTimeInput.append(new Option(`${hour % 12 || 12}:${minutes} ${hour < 12 ? "AM" : "PM"}`, value, false, value === selected));
  }
  syncSealAt();
}
function syncSealAt() {
  sealScheduleAtInput.value = sealScheduleDateInput.value && sealScheduleTimeInput.value ? `${sealScheduleDateInput.value}T${sealScheduleTimeInput.value}` : "";
  populateUnlockTimes(unlockTimeInput.value);
  saveGuestDraft();
}
function setSealAt(value) {
  if (!value) { sealScheduleDateInput.value = ""; populateSealTimes(); return; }
  const date = new Date(value);
  sealScheduleDateInput.value = localDate(date);
  populateSealTimes(`${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`);
}
function updateUnlockMinimum() {
  const minimum = minimumSealTime();
  sealScheduleDateInput.min = localDate(minimum);
  if (sealScheduleDateInput.value && sealScheduleDateInput.value < sealScheduleDateInput.min) sealScheduleDateInput.value = "";
  populateSealTimes(sealScheduleTimeInput.value);
  unlockDateInput.min = localDate(minimumUnlockTime());
  if (unlockDateInput.value && unlockDateInput.value < unlockDateInput.min) unlockDateInput.value = "";
  populateUnlockTimes(unlockTimeInput.value);
  setSaving(saving);
}
function setUnlockAt(value) {
  if (!value) { unlockDateInput.value = ""; populateUnlockTimes(); return; }
  const date = new Date(value);
  unlockDateInput.value = localDate(date);
  populateUnlockTimes(`${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`);
}
function setGuestCollaborationGate(required) {
  $("#collaborator-email").disabled = required;
  $("#invite-collaborator").disabled = required;
  $("#collaborator-login-gate").dataset.loginRequired = String(required);
}
function updateStepAvailability() {
  const missingTitle = !titleText.trim();
  document.querySelectorAll('[data-show-step="write"], [data-show-step="design"], [data-show-step="deliver"]').forEach((button) => { button.disabled = missingTitle; });
  const next = $(".title-gated-next");
  next.dataset.disabled = String(missingTitle); next.tabIndex = missingTitle ? 0 : -1;
}
function updateReview() {
  $("#review-title").textContent = titleText || "Untitled capsule";
  $("#review-date").textContent = unlockAtInput.value ? new Date(unlockAtInput.value).toLocaleString() : "Choose an unlock date";
  const current = poster();
  const counts = {};
  for (const [id, block] of Object.entries(current.blocks)) {
    if (current.deleted[id] || block.visible === false || ["icon", "title"].includes(block.kind)) continue;
    const kind = { text: "note", audio: "voice note", image: "photo" }[block.kind] || block.kind;
    counts[kind] = (counts[kind] || 0) + 1;
  }
  $("#review-contents").textContent = Object.entries(counts).map(([kind, n]) => `${n} ${kind}${n === 1 ? "" : "s"}`).join(", ") || "Envelope only";
  $("#review-recipients").textContent = window.capsuleRecipients?.emails().join(", ") || "No email recipients";
  $("#review-collaborators").textContent = collaboratorList.length ? String(collaboratorList.length) : "No collaborators";
}
function showStep(step, focusHeading = false) {
  if (step === "deliver" && !owner) step = "design";
  if (["design", "deliver"].includes(step) && !titleText.trim()) return;
  currentStep = step;
  $("#live-preview").hidden = step === "collaborate";
  $(".create-workspace").classList.toggle("setup-workspace", step === "collaborate");
  renderActivity();
  renderPoster();
  document.querySelectorAll("[data-step]").forEach((panel) => { panel.hidden = panel.dataset.step !== step; });
  document.querySelectorAll(".create-steps [data-show-step]").forEach((tab) => tab.dataset.showStep === step ? tab.setAttribute("aria-current", "step") : tab.removeAttribute("aria-current"));
  if (focusHeading) $(`#step-${step} h2`).focus();
}
function sealTimeIsSchedulable() {
  const sealTime = new Date(sealScheduleAtInput.value).getTime();
  return Number.isFinite(sealTime) && sealTime >= minimumSealTime().getTime() && (!unlockAtInput.value || sealTime < new Date(unlockAtInput.value).getTime());
}
function setGuestSealingGate(required) {
  $("#seal-login-gate").dataset.loginRequired = String(required);
}
function setManageCapsulesGate(required) {
  document.querySelectorAll(".manage-capsules-gate").forEach((gate) => { gate.dataset.loginRequired = String(required); });
  document.querySelectorAll("[data-manage-capsules]").forEach((button) => { button.disabled = required; });
}
function setGuestRecipientGate(required) {
  $("#recipient-login-gate").dataset.loginRequired = String(required);
  $("#recipient-email").disabled = required;
  $("#add-recipient").disabled = required;
}
function setSaving(value) {
  saving = value; savingOverlay.hidden = !value;
  sealButton.disabled = !signedIn || value || Boolean(sealAt) || !sealTimeIsSchedulable() || !["connected", "saved"].includes(collaborationStatus);
}
function showSealingOverlay() {
  $("#saving-title").textContent = "Sealing your capsule…";
  $("#saving-detail").textContent = "Taking you to the sealed capsule shortly.";
  savingOverlay.hidden = false;
}
function renderSealSchedule() {
  clearTimeout(sealScheduleTimer);
  if (!sealAt || !draft) {
    if (sealNotice.open) sealNotice.close();
    noticedSealAt = undefined;
    sealScheduleStatus.hidden = true;
    cancelSealButton.hidden = true;
    sealButton.hidden = !owner;
    sealButton.disabled = !signedIn || saving || !sealTimeIsSchedulable() || !["connected", "saved"].includes(collaborationStatus);
    [sealScheduleDateInput, sealScheduleTimeInput, unlockDateInput, unlockTimeInput, $("#recipient-email"), $("#add-recipient")].forEach((control) => { if (control) control.disabled = !owner || !signedIn; });
    return;
  }
  const remaining = Math.max(0, new Date(sealAt).getTime() - Date.now());
  const seconds = Math.ceil(remaining / 1000);
  const countdown = seconds > 0 ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}` : "now";
  sealScheduleStatus.textContent = seconds > 0 ? `This capsule will seal automatically in ${countdown}.` : "This capsule is being sealed automatically.";
  if (seconds === 0) showSealingOverlay();
  if (!owner) {
    sealNoticeMessage.textContent = seconds > 0 ? `The owner scheduled this capsule to seal in ${countdown}. You can keep editing until then.` : "The owner’s capsule is being sealed now.";
    if (noticedSealAt !== sealAt) { noticedSealAt = sealAt; sealNotice.showModal(); }
  }
  sealScheduleStatus.hidden = false;
  sealButton.hidden = true;
  cancelSealButton.hidden = !owner;
  [sealScheduleDateInput, sealScheduleTimeInput, unlockDateInput, unlockTimeInput, $("#recipient-email"), $("#add-recipient")].forEach((control) => { if (control) control.disabled = !owner || !signedIn || Boolean(sealAt); });
  sealScheduleTimer = setTimeout(renderSealSchedule, 1000);
}
async function refreshSealSchedule() {
  if (!editingCapsuleId || !draft) return;
  const response = await fetch(`/api/capsules/${encodeURIComponent(editingCapsuleId)}?editing=true`, { cache: "no-store" });
  if (!response.ok) return;
  const capsule = await response.json();
  sealAt = capsule.seal_at || null;
  if (!capsule.draft) { location.assign(`/capsule.html?id=${capsule.id}`); return; }
  renderSealSchedule();
  setTimeout(() => refreshSealSchedule().catch(() => {}), 1_000);
}
function ensureDefaultBlocks() {
  if (!collaboration?.synced) return;
  transact(() => {
    const blocks = collaboration.poster.get("blocks");
    Object.entries(defaults.blocks).forEach(([id, value]) => {
      const existing = blocks.get(id);
      if (existing) {
        if ((id === "title" || (id === "message" && collaboration.message.toString().trim())) && !existing.get("visible")) existing.set("visible", true);
        return;
      }
      const block = new window.CapsuleCollaboration.Y.Map();
      Object.entries(value).forEach(([key, field]) => block.set(key, field));
      blocks.set(id, block);
    });
  }, false);
}
function setCollaborationControls(enabled) {
  [$("#poster-icon"), presetInput, backgroundInput, accentInput, fontInput, remoteImageUrlInput, $("#add-message-block"), $("#make-title-block"), $("#restore-title-block")]
    .forEach((control) => { control.disabled = !enabled; });
}
function setCollaborationStatus(status, detail) {
  collaborationStatus = status;
  const labels = { starting: "Creating your collaborative draft…", connecting: "Poster collaboration is connecting.", unavailable: "Poster collaboration is unavailable. Your draft remains editable after it reconnects.", connected: "Poster collaboration connected.", pending: "Poster changes are waiting to sync.", "offline-pending": "Poster collaboration is offline; keep this page open.", saved: "Poster saved.", reconnecting: "Poster collaboration is reconnecting.", disconnected: "Poster collaboration is disconnected." };
  const label = status === "error" ? `Poster collaboration stopped: ${detail || "the server rejected the update"}.` : labels[status];
  const element = $("#collaboration-status"); element.textContent = label || ""; element.hidden = !label;
  const connected = ["connected", "pending", "saved"].includes(status);
  const mediaReady = draft && Boolean(editingCapsuleId) && connected;
  [imageInput, audioInput, videoInput].forEach((input) => { input.disabled = !mediaReady; });
  setCollaborationControls(connected);
  document.querySelectorAll("[data-swatch]").forEach(button => { button.disabled = !connected; });
  if (status === "connected" && collaboration?.synced) {
    ensureDefaultBlocks();
    if (guestPoster && signedIn) migrateGuestDraft().catch((error) => { formErrors.textContent = error.message || "Couldn’t restore your local draft."; });
    if (queuedText.size) {
      const queued = [...queuedText]; queuedText.clear();
      queued.forEach(([id, value]) => {
        if (id === "title") { titleText = value; titleInput.value = value; }
        if (id === "message") { messageText = value; messageInput.value = value; }
        collaboration.setText(id, value);
      });
      renderPoster();
    }
    // The initial manifest request can race WebSocket admission and its lease.
    // Retry once connected so collaborator media receives its authorized URLs.
    if (editingCapsuleId) loadMediaManifest().catch(() => {});
  }
  setSaving(saving);
}
function textOffset(element, node, offset) {
  const range = document.createRange(); range.selectNodeContents(element); range.setEnd(node, offset); return range.toString().length;
}
function selection() {
  if (document.activeElement === titleInput) return { id: "title", start: titleInput.selectionStart, end: titleInput.selectionEnd };
  if (document.activeElement === messageInput) return { id: "message", start: messageInput.selectionStart, end: messageInput.selectionEnd };
  const editor = document.activeElement?.closest?.(".poster-text-editor");
  const block = editor?.closest("[data-block-id]");
  const current = document.getSelection();
  if (!editor?.isContentEditable || !block || !current?.rangeCount || !editor.contains(current.anchorNode) || !editor.contains(current.focusNode)) return null;
  return { id: block.dataset.blockId, start: textOffset(editor, current.anchorNode, current.anchorOffset), end: textOffset(editor, current.focusNode, current.focusOffset) };
}
function restorePosterSelection(position) {
  if (!position?.id || !Number.isInteger(position.start)) return;
  const editor = posterPreview.querySelector(`[data-block-id="${CSS.escape(position.id)}"] .poster-text-editor`);
  if (!editor?.isContentEditable) return;
  const node = editor.firstChild;
  const offset = Math.min(position.start, node?.textContent.length || 0);
  const range = document.createRange(); range.setStart(node || editor, offset); range.collapse(true);
  const current = document.getSelection(); current.removeAllRanges(); current.addRange(range);
}
function showRemoteMessage(message, position) {
  messageText = message;
  reconcileInput("message", message, position?.id === "message" ? position : null);
}
function collaborationAccessLost(reason) {
  if (reason === "sealed" && owner) {
    window.location.replace(`/capsule.html?id=${encodeURIComponent(editingCapsuleId)}`);
    return;
  }
  window.location.replace(`/collaboration-ended.html?reason=${encodeURIComponent(reason)}`);
}
function startCollaboration() {
  if (!editingCapsuleId || !draft || collaboration) return;
  setCollaborationStatus("connecting");
  collaboration = new window.CapsuleCollaboration.MessageCollaboration({
    capsuleId: editingCapsuleId, csrfToken: "", onMessage: showRemoteMessage, onSelection: selection,
    onChange: (position) => {
      syncInputs(position); renderPoster();
      restorePosterSelection(position); scheduleManifestRefresh();
    }, onStatus: setCollaborationStatus, onAccessLost: collaborationAccessLost, onActivity: showRemoteActivity, onColor: renderActivity
  });
  window.futuremeSession.then((session) => { collaboration.csrfToken = session.csrf_token; collaboration.start(); }).catch(() => setCollaborationStatus("unavailable"));
}
function showDraftCreationError(message) {
  const capsuleLimit = message === "You can only create up to 5 capsules.";
  draftErrorNoticeMessage.textContent = capsuleLimit ? "You already have 5 capsules. Delete one before creating another." : message;
  draftErrorAction.textContent = capsuleLimit ? "Manage capsules" : "Got it";
  draftErrorAction.onclick = () => capsuleLimit ? location.assign("/archive.html") : draftErrorNotice.close();
  if (!draftErrorNotice.open) draftErrorNotice.showModal();
}
function scheduleDraftCreation() {
  clearTimeout(draftCreationTimer);
  if (!signedIn || editingCapsuleId || !titleText.trim()) return;
  draftCreationTimer = setTimeout(() => ensureDraft().catch((error) => { formErrors.textContent = error.message; }), 500);
}
async function migrateGuestDraft() {
  if (!guestPoster || !collaboration?.synced || guestMigrationPromise) return guestMigrationPromise;
  const snapshot = guestPoster;
  const media = [...guestMedia];
  guestMigrationPromise = (async () => {
    transact(() => {
      const root = collaboration.poster;
      root.get("title").delete(0, root.get("title").length); root.get("title").insert(0, snapshot.title || titleText);
      root.get("theme").forEach((_, key) => root.get("theme").delete(key));
      Object.entries(snapshot.theme).forEach(([key, value]) => root.get("theme").set(key, value));
      Object.entries(snapshot.blocks).forEach(([id, data]) => {
        if (String(data.attachment_id || "").startsWith("guest-")) return;
        let block = root.get("blocks").get(id);
        if (!block) { block = new window.CapsuleCollaboration.Y.Map(); root.get("blocks").set(id, block); }
        Object.entries(data).forEach(([key, value]) => {
          if (key === "text") {
            let text = block.get(key);
            if (!(text instanceof window.CapsuleCollaboration.Y.Text)) { text = new window.CapsuleCollaboration.Y.Text(); block.set(key, text); }
            text.delete(0, text.length); text.insert(0, value || "");
          } else block.set(key, value);
        });
      });
      Object.entries(snapshot.deleted || {}).forEach(([id, value]) => root.get("deleted").set(id, value));
    });
    for (const item of media) {
      const attachment = await uploadMedia(item.kind, item.file, item.id, true);
      Object.values(snapshot.blocks).filter((block) => block.attachment_id === item.id).forEach((block) => addBlock({ ...block, attachment_id: attachment.id }));
    }
    guestPoster = null; guestMedia = [];
    await window.guestDraft.clear();
  })();
  try { return await guestMigrationPromise; } finally { guestMigrationPromise = null; }
}
async function ensureDraft() {
  if (editingCapsuleId) return editingCapsuleId;
  if (!titleText.trim()) throw new Error("Enter a title before creating a draft.");
  if (draftCreationPromise) return draftCreationPromise;
  setCollaborationStatus("starting");
  draftCreationPromise = (async () => {
    const session = await window.futuremeSession;
    if (!session.user) throw new Error("Log in to save this capsule.");
    const response = await fetch("/api/capsules", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-CSRF-Token": session.csrf_token, "Idempotency-Key": draftIdempotencyKey },
      body: JSON.stringify({ capsule: { title: titleText.trim(), message: messageText, draft: true } })
    });
    if (!response.ok) {
      let body = {};
      try { body = await response.json(); } catch { /* Use the fallback message below. */ }
      const message = Object.values(body.errors || {}).flat().join(" ") || body.error || "Couldn’t create a collaborative draft. Please try again.";
      showDraftCreationError(message);
      throw new Error(message);
    }
    const capsule = await response.json();
    editingCapsuleId = String(capsule.id); capsuleVersion = capsule.lock_version;
    history.replaceState(null, "", `/create.html?id=${encodeURIComponent(editingCapsuleId)}`);
    $("#cancel-edit").href = `/capsule.html?id=${encodeURIComponent(editingCapsuleId)}`;
    enableCapsuleDeletion();
    window.capsuleMessages.start(editingCapsuleId);
    startCollaboration();
    if (collaboratorList.length) sendPendingCollaborators().catch(error => { $("#collaborator-error").textContent = error.message; });
    if (deliveryDirty) scheduleDeliverySave();
    return editingCapsuleId;
  })();
  try { return await draftCreationPromise; } finally { draftCreationPromise = null; }
}
function scheduleDeliverySave() {
  updateReview();
  deliveryDirty = true;
  clearTimeout(deliverySaveTimer);
  if (!editingCapsuleId || !owner) return;
  deliverySaveTimer = setTimeout(() => saveDeliverySettings().catch((error) => { formErrors.textContent = error.message; }), 500);
}
async function saveDeliverySettings() {
  if (!editingCapsuleId || !owner) return;
  if (deliverySaveInFlight) return deliverySavePromise;
  deliverySaveInFlight = true;
  deliveryDirty = false;
  let saved = false;
  deliverySavePromise = (async () => {
    const session = await window.futuremeSession;
    const response = await fetch(`/api/capsules/${encodeURIComponent(editingCapsuleId)}`, {
      method: "PATCH", headers: { "Content-Type": "application/json", "X-CSRF-Token": session.csrf_token },
      body: JSON.stringify({ capsule: {
        lock_version: capsuleVersion,
        unlock_at: unlockAtInput.value ? new Date(unlockAtInput.value).toISOString() : "",
        recipient_emails: window.capsuleRecipients.emails()
      } })
    });
    const body = await response.json();
    if (!response.ok) throw new Error(Object.values(body.errors || {}).flat().join(", ") || body.error || "Couldn’t save delivery settings.");
    capsuleVersion = body.lock_version;
    saved = true;
    deliveryUnsaved = false;
  })();
  try { return await deliverySavePromise; } catch (error) {
    deliveryDirty = true;
    deliveryUnsaved = true;
    throw error;
  } finally {
    deliverySaveInFlight = false;
    deliverySavePromise = null;
    if (saved && deliveryDirty) scheduleDeliverySave();
  }
}
async function flushDeliverySettings() {
  clearTimeout(deliverySaveTimer);
  if (deliverySaveInFlight) await deliverySavePromise;
  clearTimeout(deliverySaveTimer);
  if (deliveryDirty || deliveryUnsaved) await saveDeliverySettings();
  if (deliveryDirty || deliveryUnsaved) throw new Error("Delivery settings are unsaved.");
}
async function sendPendingCollaborators() {
  if (!draft) return;
  if (collaboratorInvitationPromise) return collaboratorInvitationPromise;
  collaboratorInvitationPromise = (async () => {
    const session = await window.futuremeSession;
    let collaborator;
    while ((collaborator = collaboratorList.find(item => !item.id))) {
      collaborator.sending = true;
      renderCollaborators(collaboratorList);
      let result;
      try {
        const response = await fetch(`/api/capsules/${encodeURIComponent(editingCapsuleId)}/collaborators`, {
          method: "POST", headers: { "Content-Type": "application/json", "X-CSRF-Token": session.csrf_token }, body: JSON.stringify({ email: collaborator.email })
        });
        result = await response.json();
        if (!response.ok) throw new Error(result.error || `Couldn’t invite ${collaborator.email}.`);
      } catch (error) {
        collaborator.sending = false;
        renderCollaborators(collaboratorList);
        throw error;
      }
      renderCollaborators(collaboratorList.map(item => item === collaborator ? result : item));
      $("#collaborator-error").textContent = "";
    }
  })();
  try { return await collaboratorInvitationPromise; } finally { collaboratorInvitationPromise = null; }
}
async function scheduleSeal() {
  const session = await window.futuremeSession;
  if (!session.user) {
    await saveGuestDraft();
    location.assign("/login?return_to=/create.html");
    return;
  }
  if (!owner) throw new Error("Only the owner can schedule sealing.");
  if (!titleText.trim()) throw new Error("Title can’t be blank");
  if (!editingCapsuleId) await ensureDraft();
  if (!["connected", "saved"].includes(collaborationStatus)) throw new Error("Wait for poster changes to sync before scheduling sealing.");
  if (!unlockAtInput.value) throw new Error("Unlock at can’t be blank");
  if (!sealScheduleAtInput.value) throw new Error("Choose when editing should end.");
  if (!sealTimeIsSchedulable()) throw new Error("Set the seal time at least five minutes from now and before the unlock time.");
  setSaving(true);
  await window.capsuleMessages.flush();
  await flushDeliverySettings();
  await sendPendingCollaborators();
  const response = await fetch(`/api/capsules/${encodeURIComponent(editingCapsuleId)}/seal_schedule`, { method: "POST", headers: { "Content-Type": "application/json", "X-CSRF-Token": session.csrf_token }, body: JSON.stringify({ seal_at: new Date(sealScheduleAtInput.value).toISOString() }) });
  const body = await response.json();
  if (!response.ok) {
    if (body.error === "This capsule has already been sealed.") { location.replace(`/capsule.html?id=${encodeURIComponent(editingCapsuleId)}`); return; }
    throw new Error(Object.values(body.errors || {}).flat().join(", ") || body.error || "Couldn’t schedule sealing.");
  }
  sealAt = body.seal_at;
  setSaving(false);
  renderSealSchedule();
}
async function cancelSealSchedule() {
  const session = await window.futuremeSession;
  const response = await fetch(`/api/capsules/${encodeURIComponent(editingCapsuleId)}/seal_schedule`, { method: "DELETE", headers: { "X-CSRF-Token": session.csrf_token } });
  if (!response.ok) throw new Error("Couldn’t cancel scheduled sealing.");
  sealAt = null;
  renderSealSchedule();
}

function colorFor(email) {
  if (!email || email === (owner ? accountEmail : ownerEmail)) return editorColors[0];
  if (email === accountEmail) return editorColors[collaboration?.colorIndex] || "var(--muted)";
  return Array.from(remoteActivity.values()).find(editor => editor.email === email)?.color || "var(--muted)";
}
function activityLabel(editor, className) {
  const label = document.createElement("span");
  label.className = className;
  label.style.setProperty("--remote-color", editor.color);
  label.textContent = `${editor.email} · ${editor.action}`;
  return label;
}
function initials(email) {
  const parts = email.split("@")[0].split(/[._-]+/).filter(Boolean);
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : (parts[0] || "ME").slice(0, 2)).toUpperCase();
}
function avatar(email, color) {
  const node = document.createElement("span"); node.className = "collaborator-avatar";
  node.style.setProperty("--collaborator-color", color);
  node.textContent = initials(email); node.title = email;
  return node;
}
function showRemoteActivity(activity) {
  if (activity.email === accountEmail) return;
  if (activity.colorIndex !== undefined) {
    for (const [userId, editor] of remoteActivity) {
      if (userId !== activity.userId && editor.colorIndex === activity.colorIndex) {
        clearTimeout(editor.timer);
        remoteActivity.delete(userId);
      }
    }
  }
  const previous = remoteActivity.get(activity.userId);
  clearTimeout(previous?.timer);
  const timer = setTimeout(() => {
    remoteActivity.delete(activity.userId);
    renderActivity();
    renderPoster();
  }, activityTimeout);
  const color = editorColors[activity.colorIndex] || colorFor(activity.email);
  remoteActivity.set(activity.userId, { ...activity, timer, color });
  if (previous?.action === activity.action && previous?.block === activity.block && previous?.color === color) return;
  renderActivity();
  renderPoster();
}

function renderActivity() {
  const color = colorFor(accountEmail);
  const active = Array.from(remoteActivity.values());
  $("#owner-avatar").textContent = initials(accountEmail);
  $("#owner-avatar").style.setProperty("--collaborator-color", color);
  $("#owner-email").textContent = accountEmail || "Your account";
  $("#account-role").textContent = owner ? "You · Owner" : "You · Editor";
  $("#presence-avatars").replaceChildren(avatar(accountEmail, color), ...active.map(editor => avatar(editor.email, editor.color)));
  $("#presence-avatars").setAttribute("aria-label", active.length ? `Editing with ${active.map(editor => editor.email).join(", ")}` : "Your account");
  $("#presence-count").textContent = active.length ? `${active.length} ${active.length === 1 ? "collaborator" : "collaborators"} editing` : "Your editing session";
  $("#presence-activity").textContent = active.map(editor => `${editor.email} · ${editor.action}`).join(" | ");
  for (const member of $("#collaborator-list").querySelectorAll(".collaborator-avatar")) {
    member.style.setProperty("--collaborator-color", colorFor(member.title));
  }
  for (const id of ["title", "message"]) {
    const writers = active.filter(editor => editor.action === "typing" && editor.block === id);
    const field = $(`#${id}-field`);
    const badges = $(`#${id}-activity`);
    field.classList.toggle("remote-active", writers.length > 0);
    badges.hidden = writers.length === 0;
    badges.replaceChildren(...writers.map(editor => activityLabel(editor, "field-activity")));
    if (writers.length) field.style.setProperty("--remote-color", writers[0].color);
    else field.style.removeProperty("--remote-color");
  }
}

function renderCollaborators(items) {
  collaboratorList = items;
  renderActivity();
  updateReview();
  const list = $("#collaborator-list"); list.replaceChildren();
  items.forEach((collaborator) => {
    const row = document.createElement("li"); row.className = "collaborator-member";
    const name = document.createElement("strong"); name.textContent = collaborator.email;
    const identity = document.createElement("span"); identity.className = "collaborator-identity";
    const detail = document.createElement("small"); detail.textContent = "Can edit this capsule";
    identity.append(name, detail);
    const status = document.createElement("span"); status.className = "member-status";
    status.textContent = collaborator.id ? (collaborator.accepted ? "Accepted" : "Invited") : "Queued";
    row.append(avatar(collaborator.email, colorFor(collaborator.email)), identity, status);
    if (owner) {
      const remove = document.createElement("button"); remove.type = "button"; remove.textContent = "Remove"; remove.setAttribute("aria-label", `Remove collaborator ${collaborator.email}`);
      remove.className = "collaborator-remove";
      remove.disabled = Boolean(collaborator.sending);
      remove.addEventListener("click", async () => {
        if (!collaborator.id) return renderCollaborators(collaboratorList.filter((item) => item !== collaborator));
        const session = await window.futuremeSession;
        const response = await fetch(`/api/capsules/${encodeURIComponent(editingCapsuleId)}/collaborators/${collaborator.id}`, { method: "DELETE", headers: { "X-CSRF-Token": session.csrf_token } });
        if (!response.ok) return $("#collaborator-error").textContent = "Couldn’t remove collaborator.";
        renderCollaborators(collaboratorList.filter((item) => item.id !== collaborator.id));
      });
      row.append(remove);
    }
    list.append(row);
  });
  if (!items.length) {
    const empty = document.createElement("li"); empty.className = "collaborator-empty";
    empty.innerHTML = "<strong>No one else yet.</strong><span>You can keep going and invite people later.</span>";
    list.append(empty);
  }
  $("#review-collaborator-list").replaceChildren(...items.map(item => {
    const row = document.createElement("li");
    row.textContent = item.email + " · " + (item.accepted ? "Accepted" : item.id ? "Invited" : "Queued");
    return row;
  }));
  $("#collaborator-count").textContent = `${items.length} ${items.length === 1 ? "collaborator" : "collaborators"}`;
}
async function enableCapsuleDeletion() {
  const form = $("#delete-edit-form");
  if (!owner || !editingCapsuleId) { form.hidden = true; return; }
  form.action = `/capsules/${encodeURIComponent(editingCapsuleId)}/delete`;
  try {
    const response = await fetch(`/api/session?form_action=${encodeURIComponent(form.action)}`, { cache: "no-store" });
    if (!response.ok) throw new Error();
    const session = await response.json();
    $("#delete-edit-token").value = session.csrf_token;
    form.hidden = false;
    form.onsubmit = (event) => { event.preventDefault(); $("#delete-capsule-confirm").showModal(); };
    $("#confirm-delete-edit").onclick = () => form.submit();
  } catch { formErrors.textContent = "Couldn’t enable deletion. Please refresh and try again."; }
}
async function loadCapsule() {
  if (!editingCapsuleId) return;
  const response = await fetch(`/api/capsules/${encodeURIComponent(editingCapsuleId)}?editing=true`, { cache: "no-store" });
  if (!response.ok) { location.replace(`/capsule.html?id=${encodeURIComponent(editingCapsuleId)}`); return; }
  const capsule = await response.json();
  ownerEmail = capsule.owner_email || "";
  owner = Boolean(capsule.owner); draft = Boolean(capsule.draft); capsuleVersion = capsule.lock_version; sealAt = capsule.seal_at || null;
  setSealAt(sealAt);
  titleText = capsule.title || ""; messageText = capsule.message || ""; titleInput.value = titleText; messageInput.value = messageText;
  setUnlockAt(capsule.unlock_at);
  legacyDesign = capsule.design; setMediaManifest(capsule.media_attachments); window.capsuleRecipients.setEmails(capsule.recipient_emails || []); renderDocumentList(capsule.documents || []);
  $("#delivery-recipients").hidden = !owner; $("#collaborator-management").hidden = !draft; sealButton.hidden = !owner;
  document.querySelectorAll('[data-show-step="deliver"]').forEach((button) => { button.hidden = !owner; });
  if (!owner && !$("[data-step='deliver']").hidden) showStep("design");
  renderCollaborators(capsule.collaborators || []);
  enableCapsuleDeletion();
  $("#cancel-edit").href = `/capsule.html?id=${encodeURIComponent(editingCapsuleId)}`;
  renderPoster();
  if (draft) { window.capsuleMessages.start(editingCapsuleId); startCollaboration(); loadMediaManifest().catch((error) => { formErrors.textContent = error.message; }); refreshSealSchedule().catch(() => {}); }
  else setCollaborationStatus("saved");
  renderSealSchedule();
}

document.querySelectorAll("[data-swatch]").forEach(button => button.addEventListener("click", () => {
  presetInput.value = button.dataset.swatch;
  presetInput.dispatchEvent(new Event("change"));
}));
presetInput.addEventListener("change", () => { const preset = themePresets[presetInput.value]; updateTheme("background_color", preset.background_color); updateTheme("accent_color", preset.accent_color); });
backgroundInput.addEventListener("input", () => updateTheme("background_color", backgroundInput.value));
accentInput.addEventListener("input", () => updateTheme("accent_color", accentInput.value));
fontInput.addEventListener("change", () => updateTheme("font", fontInput.value));
titleInput.addEventListener("input", () => updateText("title", titleInput.value));
messageInput.addEventListener("input", () => updateText("message", messageInput.value));
[[titleInput, "title"], [messageInput, "message"]].forEach(([input, id]) => {
  input.addEventListener("compositionstart", () => composingInputs.add(id));
  input.addEventListener("compositionend", () => {
    composingInputs.delete(id);
    setTimeout(() => reconcileAfterComposition(id));
  });
});
$("#poster-icon").addEventListener("input", event => updateTheme("icon", event.target.value));
$("#remove-layer").addEventListener("click", deleteSelectedBlock);
document.querySelectorAll("[data-plus-months]").forEach(button => button.addEventListener("click", () => {
  if (unlockDateInput.disabled) return;
  const date = new Date();
  const day = date.getDate();
  date.setDate(1);
  date.setMonth(date.getMonth() + Number(button.dataset.plusMonths));
  date.setDate(Math.min(day, new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate()));
  setUnlockAt(date);
  scheduleDeliverySave();
}));
unlockDateInput.addEventListener("change", () => { populateUnlockTimes(); scheduleDeliverySave(); });
unlockTimeInput.addEventListener("change", () => { syncUnlockAt(); scheduleDeliverySave(); });
sealScheduleDateInput.addEventListener("change", () => { populateSealTimes(); setSaving(saving); });
sealScheduleTimeInput.addEventListener("change", () => { syncSealAt(); setSaving(saving); });
$("#delivery-recipients").addEventListener("click", () => setTimeout(scheduleDeliverySave));
$("#recipient-email").addEventListener("keydown", (event) => { if (event.key === "Enter") setTimeout(scheduleDeliverySave); });
remoteImageUrlInput.addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); addRemoteImage(); } });
$("#add-message-block").addEventListener("click", addTextBlock);
$("#make-title-block").addEventListener("click", makeSelectedTextTitle);
$("#restore-title-block").addEventListener("click", restoreTitleBlock);
async function addMediaFiles(files, expectedKind) {
  if (!files.length) return;
  if (signedIn && !collaboration?.synced) throw new Error("Connect to the draft before adding media.");
  const kinds = files.map(file => file.type.split("/")[0]);
  if (kinds.some(kind => !["image", "audio", "video"].includes(kind) || (expectedKind && kind !== expectedKind))) {
    throw new Error("Choose an image, audio file, or video.");
  }
  if (exceedsCapsuleLimit(files)) throw new Error("Uploaded media must be 2 MB or smaller in total.");
  for (const [index, file] of files.entries()) await uploadMedia(kinds[index], file);
}

[[imageInput, "image"], [audioInput, "audio"], [videoInput, "video"]].forEach(([input, kind]) => input.addEventListener("change", () => {
  const files = Array.from(input.files);
  input.value = "";
  addMediaFiles(files, kind).catch(error => { formErrors.textContent = error.message; });
}));
const stage = $("#stage");
const personalStage = $("#personal-preview-stage");
const previewButtons = document.querySelectorAll("[data-preview-mode]");
previewButtons.forEach(button => button.addEventListener("click", () => {
  const personal = button.dataset.previewMode === "personal";
  stage.hidden = personal;
  personalStage.hidden = !personal;
  $("#preview-title").textContent = personal ? "Your message" : "Your poster";
  previewButtons.forEach(option => option.setAttribute("aria-pressed", String(option === button)));
}));
stage.addEventListener("dragover", event => {
  if (event.dataTransfer.types.includes("Files")) event.preventDefault();
});
stage.addEventListener("drop", event => {
  if (!event.dataTransfer.files.length) return;
  event.preventDefault();
  addMediaFiles(Array.from(event.dataTransfer.files)).catch(error => { formErrors.textContent = error.message; });
});
window.addEventListener("keydown", (event) => {
  if (event.target.closest?.("#personal-message, #personal-preview-stage")) return;
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") { event.preventDefault(); event.shiftKey ? collaboration?.redo() : collaboration?.undo(); return; }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "y") { event.preventDefault(); collaboration?.redo(); return; }
  if ((event.key === "Delete" || event.key === "Backspace") && !event.target.isContentEditable && !/^(TEXTAREA|SELECT|INPUT)$/.test(event.target.tagName)) { event.preventDefault(); deleteSelectedBlock(); }
});
sealButton.addEventListener("click", () => scheduleSeal().catch((error) => {
  setSaving(false); formErrors.textContent = error.message;
  formErrors.scrollIntoView({ behavior: "smooth", block: "center" });
}));
$("#guest-login").addEventListener("click", () => saveGuestDraft().finally(() => location.assign("/login?return_to=/create.html")));
cancelSealButton.addEventListener("click", () => cancelSealSchedule().catch((error) => { formErrors.textContent = error.message; }));
document.querySelectorAll("[data-show-step]").forEach((button) => button.addEventListener("click", () => showStep(button.dataset.showStep, true)));
document.querySelectorAll("[data-manage-capsules]").forEach((button) => button.addEventListener("click", () => { location.assign("/archive.html"); }));
$("#invite-collaborator").addEventListener("click", () => {
  const input = $("#collaborator-email"); const email = input.value.trim().toLowerCase();
  if (!email || !input.checkValidity()) return $("#collaborator-error").textContent = "Enter a valid email address.";
  if (collaboratorList.some((item) => item.email === email)) return $("#collaborator-error").textContent = "That collaborator is already on the list.";
  renderCollaborators([...collaboratorList, { email }]); input.value = ""; $("#collaborator-error").textContent = "Sending invitation…";
  if (!editingCapsuleId && !titleText.trim()) {
    $("#collaborator-error").textContent = "Invitation queued until you enter a title.";
    return;
  }
  if (!signedIn) {
    saveGuestDraft().finally(() => location.assign("/login?return_to=/create.html"));
    return;
  }
  ensureDraft().then(sendPendingCollaborators).then(() => { $("#collaborator-error").textContent = ""; }).catch((error) => { $("#collaborator-error").textContent = error.message; });
});
window.addEventListener("beforeunload", (event) => {
  if (leavingForSeal || !(collaboration?.pending.size || queuedText.size || draftCreationPromise || collaboratorInvitationPromise || collaboratorList.some(item => !item.id) || deliveryDirty || deliveryUnsaved || deliverySaveInFlight || mediaUploads)) return;
  event.preventDefault();
  event.returnValue = "";
});
setCollaborationStatus(collaborationStatus);
updateUnlockMinimum();
setInterval(updateUnlockMinimum, 30_000);
renderCollaborators([]);
showStep(currentStep);
const savedGuestDraft = editingCapsuleId ? null : window.guestDraft.load().catch(() => null);
Promise.all([window.futuremeSession, savedGuestDraft]).then(([session, savedDraft]) => {
  signedIn = Boolean(session.user);
  $("#guest-login").hidden = signedIn;
  $("#open-collaborate").hidden = !signedIn;
  setGuestSealingGate(!signedIn);
  setManageCapsulesGate(!signedIn);
  setGuestRecipientGate(!signedIn);
  accountEmail = session.user?.email_address || "";
  if (!editingCapsuleId) {
    restoreGuestDraft(savedDraft);
    guestDraftLoaded = true;
    renderPoster(); renderCollaborators(collaboratorList); updateReview();
    if (!signedIn) {
      setGuestCollaborationGate(true);
      setCollaborationStatus("saved");
      setCollaborationControls(true);
      document.querySelectorAll("[data-swatch]").forEach((button) => { button.disabled = false; });
      [imageInput, audioInput, videoInput].forEach((input) => { input.disabled = false; });
    } else if (savedDraft?.title) {
      setGuestCollaborationGate(false);
      ensureDraft().then(() => showStep("design")).catch((error) => { formErrors.textContent = error.message; });
    } else setGuestCollaborationGate(false);
  } else renderCollaborators(collaboratorList);
  setSaving(saving);
});
if (editingCapsuleId) loadCapsule().catch((error) => { formErrors.textContent = error.message || "Couldn’t load this capsule."; });
