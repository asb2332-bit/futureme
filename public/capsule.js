const params = new URLSearchParams(window.location.search);
const capsuleId = params.get("id");
const view = document.querySelector("#capsule-view");
const toast = document.querySelector("#sealed-toast");
const { esc, plural, time } = Postal;
let countdownTimer;
let justSealed = params.get("sealed") === "1";

function backLink() {
  return '<a class="back" href="/">← All capsules</a>';
}

function sealedAt(capsule) {
  return capsule.seal_at || capsule.created_at;
}

function showSealedToast(capsule) {
  if (!justSealed) return;
  justSealed = false;
  toast.className = "toast";
  toast.setAttribute("role", "status");
  toast.textContent = `Sealed. Opens ${Postal.formatDate(capsule.unlock_at)}.`;
  history.replaceState(null, "", `/capsule.html?id=${encodeURIComponent(capsule.id)}`);
}

function bigEnvelopeHTML(capsule) {
  const p = Postal.postmarkParts(capsule.unlock_at);
  return `<div class="big-env" id="capsule-poster">
      <div class="top">${Postal.postmarkHTML(capsule.created_at, "SEALED", false)}${Postal.stampHTML(capsule)}</div>
      <div class="to">
        <span class="eyebrow">${esc(Postal.capsuleNumber(capsule))}</span>
        <h1>${esc(capsule.title)}</h1>
        <span class="dno">Do not open before ${p.day} ${p.month} ${p.year}</span>
      </div>
      <div class="wax">FM</div>
    </div>`;
}

function lockedActionsHTML(capsule, csrfToken) {
  const deleteAction = `/capsules/${encodeURIComponent(capsule.id)}/delete`;
  return `<div class="owner-actions">
    <p class="eyebrow">${capsule.owner ? "Owned by your account" : "Shared with you"}</p>
    <div class="row">
      ${capsule.owner ? `<form class="delete-capsule-form" action="${deleteAction}" method="post">
        <input type="hidden" name="authenticity_token" value="${esc(csrfToken)}">
        <button class="btn sm danger" type="submit">Delete capsule</button>
      </form>` : ""}
    </div>
  </div>`;
}

function bindLockedActions() {
  const form = document.querySelector(".delete-capsule-form");
  if (!form) return;
  form.addEventListener("submit", (event) => { event.preventDefault(); document.querySelector("#delete-capsule-confirm").showModal(); });
  document.querySelector("#confirm-delete-capsule").onclick = () => form.submit();
}

function showLocked(capsule, csrfToken) {
  view.innerHTML = `${backLink()}
    <section class="cap-page">
      ${bigEnvelopeHTML(capsule)}
      <div class="info">
        <span class="chip sealed">${Postal.lockSvg}This capsule is locked</span>
        <h2>Opens in</h2>
        <div class="flap" id="capsule-unlock-time" role="timer" aria-live="off">
          <div><b data-unit="d">0</b><span>days</span></div>
          <div><b data-unit="h">00</b><span>hours</span></div>
          <div><b data-unit="m">00</b><span>minutes</span></div>
          <div><b data-unit="s">00</b><span>seconds</span></div>
        </div>
        <dl class="facts">
          <dt>Unlocks</dt><dd>${esc(Postal.formatDate(capsule.unlock_at))}</dd>
          <dt>Sealed</dt><dd>${esc(Postal.formatDate(sealedAt(capsule)))}</dd>
          <dt>Inside</dt><dd>${esc(Postal.insideText(capsule.contents))}</dd>
          <dt>From</dt><dd>${esc(capsule.owner ? "You" : capsule.owner_name || "Another FutureMe user")}</dd>
        </dl>
        <div class="row">
          <button type="button" class="btn sm quiet" id="copy-link">Copy link</button>
          <span id="copied" class="eyebrow" role="status" hidden>Link copied</span>
        </div>
        ${capsule.owner ? lockedActionsHTML(capsule, csrfToken) : ""}
      </div>
    </section>`;

  startCountdown(capsule);
  document.querySelector("#copy-link").addEventListener("click", copyLink);
  bindLockedActions();
}

function startCountdown(capsule) {
  const flap = document.querySelector("#capsule-unlock-time");
  const tick = () => {
    const seconds = Math.max(0, Math.floor((time(capsule.unlock_at) - Date.now()) / 1000));
    if (seconds === 0) {
      clearInterval(countdownTimer);
      loadCapsule();
      return;
    }

    const values = {
      d: Math.floor(seconds / 86_400),
      h: Math.floor((seconds % 86_400) / 3_600),
      m: Math.floor((seconds % 3_600) / 60),
      s: seconds % 60
    };
    flap.querySelectorAll("b").forEach((digit) => {
      const value = values[digit.dataset.unit];
      digit.textContent = digit.dataset.unit === "d" ? value : String(value).padStart(2, "0");
    });
  };

  countdownTimer = setInterval(tick, 1_000);
  tick();
}

async function copyLink() {
  const copied = document.querySelector("#copied");
  try {
    await navigator.clipboard.writeText(window.location.href);
    copied.textContent = "Link copied";
  } catch (error) {
    copied.textContent = "Copy this page's address to share it";
  }
  copied.hidden = false;
}

function showReady(capsule) {
  view.innerHTML = `${backLink()}
    <section class="cap-page">
      ${bigEnvelopeHTML(capsule)}
      <div class="info">
        <span class="chip ready">${Postal.openSvg}Ready to open</span>
        <h2>The wait is over.</h2>
        <p class="lead">“${esc(capsule.title)}” has been sealed since ${esc(Postal.formatDate(sealedAt(capsule)))}. Break the seal when you're ready to read it.</p>
        <dl class="facts">
          <dt>Unlocked</dt><dd>${esc(Postal.formatDate(capsule.unlock_at))}</dd>
          <dt>Sealed</dt><dd>${esc(Postal.formatDate(sealedAt(capsule)))}</dd>
          <dt>Inside</dt><dd>${esc(Postal.insideText(capsule.contents))}</dd>
          <dt>From</dt><dd>You</dd>
        </dl>
        <div class="row">
          <button type="button" class="btn primary" id="break-seal">Break the seal</button>
          <button type="button" class="btn sm quiet" id="copy-link">Copy link</button>
          <span id="copied" class="eyebrow" role="status" hidden>Link copied</span>
        </div>
        <p class="errors" id="open-error" role="alert"></p>
      </div>
    </section>`;

  document.querySelector("#copy-link").addEventListener("click", copyLink);
  document.querySelector("#break-seal").addEventListener("click", () => breakSeal(capsule));
}

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function breakSeal(capsule) {
  const button = document.querySelector("#break-seal");
  const error = document.querySelector("#open-error");
  button.disabled = true;
  error.textContent = "";
  document.querySelector(".big-env").classList.add("breaking");

  try {
    const session = await window.futuremeSession;
    const [response] = await Promise.all([
      fetch(`/api/capsules/${encodeURIComponent(capsule.id)}/open`, {
        method: "POST",
        headers: { Accept: "application/json", "X-CSRF-Token": session.csrf_token }
      }),
      pause(reducedMotion() ? 0 : 650)
    ]);
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
    showOpened(body);
  } catch (failure) {
    document.querySelector(".big-env").classList.remove("breaking");
    button.disabled = false;
    error.textContent = failure instanceof TypeError ? "Couldn't reach FutureMe. Check your connection and try again." : failure.message;
  }
}

function writtenAgo(capsule) {
  const days = Math.max(0, Math.floor((Date.now() - time(capsule.created_at)) / Postal.DAY));
  return days === 0 ? "Written today." : `Written ${plural(days, "day")} ago.`;
}

function isHidden(design, name) {
  return (design.hidden_blocks || []).includes(name);
}

function mediaType(block) {
  if (block.type === "image" || block.type === "audio" || block.type === "video") return block.type;
  if (block.media_type) return block.media_type;
  if (block.image_url || Number.isInteger(block.image_index)) return "image";
  return "text";
}

function mediaManifest(capsule) {
  const attachments = capsule.media_attachments;
  if (Array.isArray(attachments)) return attachments;
  return Object.values(attachments || {}).flat().filter((item) => item && Number.isInteger(item.id));
}

function mediaUrl(capsule, block, type) {
  if (block.url) return block.url;
  if (Number.isInteger(block.attachment_id)) return mediaManifest(capsule).find((item) => item.id === block.attachment_id)?.url;
  if (type === "image") return block.image_url || capsule.image_urls?.[block.image_index];
  const urls = type === "audio" ? capsule.audio_url : capsule.video_url;
  return urls?.[block.media_index];
}

function collaborativeBlocks(design) {
  if (design?.schema !== 2 || !design.blocks || typeof design.blocks !== "object") return null;
  return Object.entries(design.blocks)
    .filter(([id, block]) => block && block.visible !== false && design.deleted?.[id] !== true)
    .sort(([, left], [, right]) => (left.z || 0) - (right.z || 0));
}

function mediaBlockHTML(capsule, block, number) {
  const type = mediaType(block);
  const src = mediaUrl(capsule, block, type);
  const style = Postal.blockStyle(block);
  if (type === "image" && src) {
    return `<div class="pb photo" style="${style}"><img src="${esc(src)}" alt="Capsule photo ${number}" loading="lazy"></div>`;
  }
  if (type === "audio" && src) {
    return `<div class="pb audio" style="${style}" data-src="${esc(src)}" role="group" aria-label="Voice note ${number}">${Postal.audioPillHTML()}</div>`;
  }
  if (type === "video" && src) {
    return `<div class="pb video" style="${style}"><video src="${esc(src)}" controls playsinline preload="metadata"></video></div>`;
  }
  if (type === "text") return `<div class="pb note" style="${style}">${esc(block.text)}</div>`;
  return "";
}

function openedPosterHTML(capsule) {
  const design = capsule.design || {};
  const theme = Postal.themeOf(design);
  let html = `<div class="poster" data-font="${esc(theme.font)}" style="${Postal.posterStyle(theme)}">`;
  const sharedBlocks = collaborativeBlocks(design);
  if (sharedBlocks) {
    const counts = { image: 0, audio: 0, video: 0 };
    if (!design.blocks.icon) html += `<div class="pb icon" style="${Postal.blockStyle(Postal.blockOf(design, "icon_block"))}">${esc(theme.icon)}</div>`;
    sharedBlocks.forEach(([id, block]) => {
      const kind = block.kind;
      if (kind === "title") html += `<div class="pb title" style="${Postal.blockStyle(block)}">${esc(design.title ?? capsule.title)}</div>`;
      else if (kind === "icon") html += `<div class="pb icon" style="${Postal.blockStyle(block)}">${esc(theme.icon)}</div>`;
      else if (kind === "message") html += `<div class="pb message" style="${Postal.blockStyle(block)}">${esc(capsule.message)}</div>`;
      else {
        const type = mediaType({ ...block, type: kind });
        if (counts[type] !== undefined) counts[type] += 1;
        html += mediaBlockHTML(capsule, { ...block, type: kind }, counts[type] || 0);
      }
    });
    return `${html}</div>`;
  }
  html += `<div class="pb icon" style="${Postal.blockStyle(Postal.blockOf(design, "icon_block"))}">${esc(theme.icon)}</div>`;
  if (!isHidden(design, "title")) html += `<div class="pb title" style="${Postal.blockStyle(Postal.blockOf(design, "title_block"))}">${esc(capsule.title)}</div>`;
  if (!isHidden(design, "message")) html += `<div class="pb message" style="${Postal.blockStyle(Postal.blockOf(design, "message_block"))}">${esc(capsule.message)}</div>`;
  const blocks = [...(design.sealed_blocks || [])];
  if (design.audio_block && capsule.audio_url?.[0] && !blocks.some((block) => mediaType(block) === "audio" && block.media_index === 0)) blocks.push({ ...design.audio_block, type: "audio", media_index: 0 });
  if (design.video_block && capsule.video_url?.[0] && !blocks.some((block) => mediaType(block) === "video" && block.media_index === 0)) blocks.push({ ...design.video_block, type: "video", media_index: 0 });
  const counts = { image: 0, audio: 0, video: 0 };
  blocks.forEach((block) => { const type = mediaType(block); if (counts[type] !== undefined) counts[type] += 1; html += mediaBlockHTML(capsule, block, counts[type] || 0); });
  return `${html}</div>`;
}

function unplacedMediaHTML(capsule) {
  const design = capsule.design || {};
  const sharedBlocks = collaborativeBlocks(design);
  const placed = { image: new Set(), audio: new Set(), video: new Set() };
  if (sharedBlocks) {
    sharedBlocks.forEach(([, block]) => { if (Number.isInteger(block.attachment_id)) placed[block.kind]?.add(block.attachment_id); });
    const remaining = mediaManifest(capsule).filter((item) => !placed[item.kind]?.has(item.id));
    if (!remaining.length) return "";
    let html = '<section class="media-archive" aria-label="Capsule attachments"><h3>Also inside</h3>';
    const images = remaining.filter((item) => item.kind === "image");
    const audio = remaining.filter((item) => item.kind === "audio");
    const video = remaining.filter((item) => item.kind === "video");
    if (images.length) html += `<div class="capsule-images">${images.map((item, index) => `<img src="${esc(item.url)}" alt="Capsule photo ${index + 1}" loading="lazy">`).join("")}</div>`;
    if (audio.length) html += `<div class="capsule-media">${audio.map((item) => `<audio src="${esc(item.url)}" controls preload="metadata"></audio>`).join("")}</div>`;
    if (video.length) html += `<div class="capsule-media">${video.map((item) => `<video src="${esc(item.url)}" controls playsinline preload="metadata"></video>`).join("")}</div>`;
    return `${html}</section>`;
  }
  (design.sealed_blocks || []).forEach((block) => { const type = mediaType(block); const src = mediaUrl(capsule, block, type); if (placed[type] && src) placed[type].add(src); });
  if (design.audio_block && capsule.audio_url?.[0]) placed.audio.add(capsule.audio_url[0]);
  if (design.video_block && capsule.video_url?.[0]) placed.video.add(capsule.video_url[0]);
  const images = (capsule.image_urls || []).filter((url) => !placed.image.has(url));
  const audio = (capsule.audio_url || []).filter((url) => !placed.audio.has(url));
  const video = (capsule.video_url || []).filter((url) => !placed.video.has(url));
  if (!images.length && !audio.length && !video.length) return "";
  let html = '<section class="media-archive" aria-label="Capsule attachments"><h3>Also inside</h3>';
  if (images.length) html += `<div class="capsule-images">${images.map((url, index) => `<img src="${esc(url)}" alt="Capsule photo ${index + 1}" loading="lazy">`).join("")}</div>`;
  if (audio.length) html += `<div class="capsule-media">${audio.map((url) => `<audio src="${esc(url)}" controls preload="metadata"></audio>`).join("")}</div>`;
  if (video.length) html += `<div class="capsule-media">${video.map((url) => `<video src="${esc(url)}" controls playsinline preload="metadata"></video>`).join("")}</div>`;
  return `${html}</section>`;
}

function showOpened(capsule) {
  const sections = capsule.message_sections || [];
  view.innerHTML = `${backLink()}
    <section class="cap-page opened-capsule">
      <div class="opening" id="capsule-poster">
        ${openedPosterHTML(capsule)}
        <div class="pocket" aria-hidden="true"><div class="wax">FM</div></div>
      </div>
      <div class="info">
        <span class="chip open">${Postal.openSvg}Unlocked</span>
        <h2>${writtenAgo(capsule)}</h2>
        <p class="lead">${esc(capsule.owner ? "You" : capsule.owner_name || "Someone")} shared “${esc(capsule.title)}” on ${esc(Postal.formatDate(sealedAt(capsule)))} and waited until ${esc(Postal.formatDate(capsule.unlock_at))}.</p>
        <dl class="facts">
          <dt>Sealed</dt><dd>${esc(Postal.formatDate(sealedAt(capsule)))}</dd>
          <dt>Unlocked</dt><dd>${esc(Postal.formatDate(capsule.unlock_at))}</dd>
          <dt>Inside</dt><dd>${esc(Postal.insideText(capsule.contents))}</dd>
        </dl>
        ${sections.length ? `<section class="message-sections" aria-labelledby="opened-messages-heading">
          <h3 id="opened-messages-heading">Messages</h3>
          <div class="message-section-list">${sections.map(section => `<article class="message-section-card">
            <h4>${esc(section.author)}</h4><p>${esc(section.body)}</p>
          </article>`).join("")}</div>
        </section>` : ""}
        ${unplacedMediaHTML(capsule)}
        ${(capsule.documents || []).map(doc => `<p><a href="${esc(doc.url)}">${esc(doc.name)}</a></p>`).join("")}
        <div class="row">
          <a class="btn primary" href="/create.html">Seal another</a>
        </div>
      </div>
    </section>`;
  Postal.wireAudio(view);
}

function showNotFound() {
  view.innerHTML = `<section class="rts">
    <span class="rubber">Return to sender</span>
    <h1>Capsule not found</h1>
    <p>This capsule doesn't exist or it doesn't belong to your account.</p>
    <a class="btn primary" href="/">Back to all capsules</a>
  </section>`;
}

function showUnreachable() {
  view.innerHTML = `<section class="rts" id="unreachable">
    <h1>No connection</h1>
    <p>Couldn't reach FutureMe. Check your connection and reload.</p>
    <button type="button" class="btn primary" id="reload">Reload</button>
  </section>`;
  document.querySelector("#reload").addEventListener("click", () => window.location.reload());
}

async function deleteSession(capsule) {
  const action = `/capsules/${encodeURIComponent(capsule.id)}/delete`;
  try {
    const response = await fetch(`/api/session?form_action=${encodeURIComponent(action)}`, { cache: "no-store" });
    if (response.ok) return response.json();
  } catch (error) {
    // The generic token from the already-loaded session is a safe fallback.
  }
  return window.futuremeSession;
}

async function loadCapsule() {
  clearInterval(countdownTimer);
  view.innerHTML = '<p class="loading">Opening the mailbox…</p>';

  try {
    const session = await window.futuremeSession;
    if (!session.user) return;

    const response = await fetch(`/api/capsules/${encodeURIComponent(capsuleId)}`);
    if (response.status === 404) return showNotFound();
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const capsule = await response.json();

    if (capsule.draft) { location.replace(`/create.html?id=${encodeURIComponent(capsule.id)}`); return; }
    document.title = `${capsule.title} · FutureMe`;
    showSealedToast(capsule);
    if (capsule.locked) {
      const scopedSession = await deleteSession(capsule);
      showLocked(capsule, scopedSession.csrf_token);
    } else if (capsule.owner && !capsule.opened) {
      showReady(capsule);
    } else {
      showOpened(capsule);
    }
  } catch (error) {
    showUnreachable();
  }
}

if (capsuleId) {
  loadCapsule();
} else {
  showNotFound();
}
