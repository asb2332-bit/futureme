import assert from "node:assert/strict";
import test from "node:test";
import * as Y from "yjs";

function loadMessageDocument(state, initialText) {
  const document = new Y.Doc();
  const message = document.getText("message");

  if (state) {
    Y.applyUpdate(document, state);
    return { document, message, initialized: false };
  }

  message.insert(0, initialText);
  return { document, message, initialized: true };
}

test("Yjs replicas merge concurrent message edits and restore without reinitializing", () => {
  const initial = loadMessageDocument(null, "Hello");
  assert.equal(initial.initialized, true);

  const persistedState = Y.encodeStateAsUpdate(initial.document);
  const first = loadMessageDocument(persistedState, "must not be inserted");
  const second = loadMessageDocument(persistedState, "must not be inserted");

  assert.equal(first.initialized, false);
  assert.equal(second.initialized, false);
  assert.equal(first.message.toString(), "Hello");
  assert.equal(second.message.toString(), "Hello");

  first.message.insert(first.message.length, " from first");
  second.message.insert(second.message.length, " from second");
  const firstUpdate = Y.encodeStateAsUpdate(first.document);
  const secondUpdate = Y.encodeStateAsUpdate(second.document);

  Y.applyUpdate(first.document, secondUpdate);
  Y.applyUpdate(second.document, firstUpdate);

  const merged = first.message.toString();
  assert.equal(second.message.toString(), merged);
  assert.match(merged, /^Hello/);
  assert.equal((merged.match(/ from first/g) || []).length, 1);
  assert.equal((merged.match(/ from second/g) || []).length, 1);

  const restored = loadMessageDocument(Y.encodeStateAsUpdate(first.document), "must not be inserted");
  assert.equal(restored.initialized, false);
  assert.equal(restored.message.toString(), merged);
});
