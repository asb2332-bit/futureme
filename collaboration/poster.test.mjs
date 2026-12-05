import test from "node:test";
import assert from "node:assert/strict";
import * as Y from "yjs";
import { createPosterState, validatePoster, projectPoster } from "./poster.mjs";

const options = { maxMessageBytes: 1024 * 1024, maxStateBytes: 1024 * 1024 };

test("poster state survives serialization and concurrent title and theme edits", () => {
  const original = createPosterState({ title: "Hello", message: "Message", design: {} });
  const state = validatePoster(original, options).state;
  const a = new Y.Doc(), b = new Y.Doc();
  Y.applyUpdate(a, state); Y.applyUpdate(b, state);
  a.getMap("poster").get("title").insert(5, " A");
  b.getMap("poster").get("title").insert(5, " B");
  b.getMap("poster").get("theme").set("font", "serif");
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b)); Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  const pa = validatePoster(a, options), pb = validatePoster(b, options);
  assert.equal(pa.title, pb.title);
  assert.match(pa.title, /A/); assert.match(pa.title, /B/);
  assert.equal(projectPoster(pa).theme.font, "serif");
  original.destroy(); a.destroy(); b.destroy();
});

test("rejects unknown poster keys and non-HTTPS media", () => {
  const doc = createPosterState({ title: "Hello", message: "", design: {} });
  doc.getMap("poster").set("unknown", 1);
  assert.throws(() => validatePoster(doc, options));
  doc.getMap("poster").delete("unknown");
  const block = new Y.Map();
  for (const [key, value] of Object.entries({ kind: "image", x: 1, y: 1, width: 20, height: 20, rotation: 0, z: 2, visible: true, image_url: "http://example.com/a" })) block.set(key, value);
  doc.getMap("poster").get("blocks").set("photo-1", block);
  assert.throws(() => validatePoster(doc, options));
  doc.destroy();
});

test("preserves older shared drafts and projects custom icons onto envelopes", () => {
  const doc = createPosterState({ title: "Letter", design: { theme: { icon: "★" }, icon_block: { x: 25 } } });
  const design = projectPoster(validatePoster(doc, options));
  assert.equal(design.theme.icon, "★");
  assert.equal(design.icon_block.x, 25);
  assert.deepEqual(design.sealed_blocks, []);
  const poster = doc.getMap("poster");
  poster.get("theme").delete("icon");
  poster.get("blocks").delete("icon");
  assert.doesNotThrow(() => validatePoster(doc, options));
  doc.destroy();
});
