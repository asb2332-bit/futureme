import * as Y from "yjs";

const DEFAULT_THEME = { background_color: "#E3E7DF", accent_color: "#202923", font: "sans", icon: "⏳" };
const DEFAULT_BLOCKS = {
  icon: { x: 82, y: 8, width: 10, height: 12, rotation: 0 },
  title: { x: 8, y: 10, width: 72, height: 16, rotation: 0 },
  message: { x: 8, y: 36, width: 84, height: 38, rotation: 0 }
};
const BLOCK_KEYS = new Set(["kind", "x", "y", "width", "height", "rotation", "aspect_ratio", "visible", "z", "text", "attachment_id", "image_url"]);
const KINDS = new Set(["title", "message", "icon", "text", "image", "audio", "video"]);
const FONTS = new Set(["sans", "serif", "mono", "display"]);
const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$/;
const bytes = (value) => Buffer.byteLength(value, "utf8");
const invalid = () => { throw new Error("Invalid poster document"); };
const plainText = (value) => value instanceof Y.Text && value.toDelta().every((entry) => typeof entry.insert === "string" && !entry.attributes);

function text(value) {
  const result = new Y.Text();
  if (value) result.insert(0, value);
  return result;
}

export function createPosterState(capsule) {
  const design = capsule.design || {};
  // Do not silently migrate unknown old designs or legacy attachment indexes.
  const allowed = new Set(["theme", "icon_block", "title_block", "message_block", "audio_block", "video_block", "hidden_blocks", "sealed_blocks"]);
  if (Object.keys(design).some((key) => !allowed.has(key)) || design.audio_block || design.video_block || (design.sealed_blocks || []).some((block) => block.image_index !== undefined || block.media_index !== undefined)) invalid();
  const doc = new Y.Doc();
  doc.getText("message").insert(0, capsule.message || "");
  const poster = doc.getMap("poster");
  poster.set("schema", 2);
  poster.set("title", text(capsule.title || ""));
  const theme = new Y.Map();
  for (const [key, value] of Object.entries({ ...DEFAULT_THEME, ...(design.theme || {}) })) theme.set(key, value);
  poster.set("theme", theme);
  const blocks = new Y.Map();
  poster.set("blocks", blocks);
  const add = (id, attrs) => {
    if (!idPattern.test(id) || blocks.has(id)) invalid();
    const block = new Y.Map();
    for (const [key, value] of Object.entries(attrs)) block.set(key, key === "text" ? text(value) : value);
    blocks.set(id, block);
  };
  for (const [index, id] of ["title", "message", "icon"].entries()) {
    add(id, { ...DEFAULT_BLOCKS[id], ...(design[`${id}_block`] || {}), kind: id, visible: !(design.hidden_blocks || []).includes(id), z: index });
  }
  for (const [index, legacy] of (design.sealed_blocks || []).entries()) {
    const { id, text: content, kind, image_url, attachment_id, media_type, ...geometry } = legacy;
    const type = media_type || (image_url ? "image" : kind === "message" ? "text" : kind || "text");
    add(id, { ...geometry, kind: type, visible: true, z: index + 2, ...(type === "text" ? { text: content || "" } : {}), ...(image_url ? { image_url } : {}), ...(attachment_id ? { attachment_id } : {}) });
  }
  poster.set("deleted", new Y.Map());
  return doc;
}

export function validatePoster(doc, options) {
  const message = doc.getText("message");
  const poster = doc.getMap("poster");
  if (doc.share.size !== 2 || !doc.share.has("message") || !doc.share.has("poster")) invalid();
  if (poster.size !== 5 || [...poster.keys()].some((key) => !["schema", "title", "theme", "blocks", "deleted"].includes(key)) || poster.get("schema") !== 2) invalid();
  const title = poster.get("title"), theme = poster.get("theme"), blocks = poster.get("blocks"), deleted = poster.get("deleted");
  if (!plainText(message) || !plainText(title) || !(theme instanceof Y.Map) || !(blocks instanceof Y.Map) || !(deleted instanceof Y.Map)) invalid();
  if (bytes(message.toString()) > options.maxMessageBytes || bytes(title.toString()) > options.maxMessageBytes) invalid();
  if ([...theme.keys()].some((key) => !Object.hasOwn(DEFAULT_THEME, key))) invalid();
  for (const name of ["background_color", "accent_color"]) if (typeof theme.get(name) !== "string" || !/^#[0-9a-f]{6}$/i.test(theme.get(name))) invalid();
  if (theme.has("icon") && (typeof theme.get("icon") !== "string" || bytes(theme.get("icon")) > 64)) invalid();
  if (!FONTS.has(theme.get("font"))) invalid();
  if (blocks.size > 500 || deleted.size > 500) invalid();
  for (const [id, value] of deleted) if (!idPattern.test(id) || value !== true || id === "title" || id === "message" || !blocks.has(id)) invalid();
  const projected = [];
  for (const [id, block] of blocks) {
    if (!idPattern.test(id) || !(block instanceof Y.Map) || [...block.keys()].some((key) => !BLOCK_KEYS.has(key))) invalid();
    const kind = block.get("kind");
    if (!KINDS.has(kind) || (id === "icon") !== (kind === "icon") || (id === "title") !== (kind === "title") || (id === "message") !== (kind === "message")) invalid();
    for (const key of ["x", "y", "width", "height", "rotation", "z"]) {
      const value = block.get(key);
      if (typeof value !== "number" || !Number.isFinite(value)) invalid();
      if (["x", "y", "width", "height"].includes(key) && (value < 0 || value > 100)) invalid();
      if (key === "rotation" && Math.abs(value) > 3600) invalid();
      if (key === "z" && Math.abs(value) > 100000) invalid();
    }
    if (typeof block.get("visible") !== "boolean") invalid();
    const ratio = block.get("aspect_ratio");
    if (ratio !== undefined && (typeof ratio !== "number" || !Number.isFinite(ratio) || ratio <= 0)) invalid();
    const content = block.get("text");
    if (kind === "text" ? !plainText(content) || bytes(content.toString()) > options.maxMessageBytes : content !== undefined) invalid();
    const attachment = block.get("attachment_id"), url = block.get("image_url");
    if (attachment !== undefined && (!Number.isSafeInteger(attachment) || attachment <= 0 || !["image", "audio", "video"].includes(kind))) invalid();
    if (url !== undefined) {
      if (kind !== "image" || typeof url !== "string" || bytes(url) > 4096 || attachment !== undefined) invalid();
      try { const parsed = new URL(url); if (parsed.protocol !== "https:" || !parsed.hostname) invalid(); } catch { invalid(); }
    }
    if (["image", "audio", "video"].includes(kind) && attachment === undefined && url === undefined) invalid();
    const entry = Object.fromEntries([...block].map(([key, value]) => [key, value instanceof Y.Text ? value.toString() : value]));
    projected.push({ id, ...entry });
  }
  if (!blocks.has("title") || !blocks.has("message")) invalid();
  const state = Y.encodeStateAsUpdate(doc);
  if (state.byteLength > options.maxStateBytes) invalid();
  projected.sort((a, b) => a.z - b.z || a.id.localeCompare(b.id));
  return { state, title: title.toString(), message: message.toString(), theme: theme.toJSON(), blocks: projected, deleted: new Set(deleted.keys()) };
}

export function projectPoster(poster) {
  const visible = poster.blocks.filter((block) => !poster.deleted.has(block.id) && block.visible);
  const fixed = (id) => { const { id: ignored, kind, visible, z, ...geometry } = poster.blocks.find((block) => block.id === id); return geometry; };
  const extra = visible.filter((block) => !["title", "message", "icon"].includes(block.id)).map(({ kind, visible, z, ...block }) => ({ ...block, ...(kind === "text" ? { kind: "message" } : { media_type: kind }), z }));
  const blocks = Object.fromEntries(poster.blocks.map(({ id, ...block }) => [id, block]));
  return { schema: 2, blocks, deleted: Object.fromEntries([...poster.deleted].map((id) => [id, true])), theme: poster.theme, ...(poster.blocks.some(block => block.id === "icon") ? { icon_block: fixed("icon") } : {}), title_block: fixed("title"), message_block: fixed("message"), audio_block: null, video_block: null, hidden_blocks: poster.blocks.filter((block) => ["title", "message"].includes(block.id) && !block.visible).map((block) => block.id), sealed_blocks: extra };
}
