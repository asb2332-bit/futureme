import assert from "node:assert/strict";
import test from "node:test";
import * as Y from "yjs";
import { MessageCollaboration, collaborationUrl } from "../../src/message-collaboration.js";

const encode = (document) => {
  let binary = "";
  Y.encodeStateAsUpdate(document).forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary);
};

class Socket {
  static OPEN = 1;
  static instances = [];

  constructor(url) {
    this.url = url;
    this.readyState = Socket.OPEN;
    this.sent = [];
    Socket.instances.push(this);
  }

  send(message) { this.sent.push(JSON.parse(message)); }
  close() { this.onclose?.(); }
  open() { this.onopen?.(); }
  receive(message) { this.onmessage?.({ data: JSON.stringify(message) }); }
}

test("uses the collaboration gateway URL for local and deployed editors", () => {
  assert.equal(collaborationUrl({ hostname: "localhost" }), "ws://127.0.0.1:3001/collaboration");
  assert.equal(collaborationUrl({ hostname: "127.0.0.1" }), "ws://127.0.0.1:3001/collaboration");
  assert.equal(collaborationUrl({ hostname: "futureme.test", protocol: "https:", host: "futureme.test" }), "wss://futureme.test/collaboration");
});

test("accepts an existing empty server state without resurrecting the REST message", async () => {
  Socket.instances = [];
  const statuses = [];
  let displayed = "stale REST message";
  const client = new MessageCollaboration({
    capsuleId: 12,
    csrfToken: "csrf",
    fetchImpl: async () => ({ ok: true, json: async () => ({ token: "token" }) }),
    WebSocketImpl: Socket,
    location: { hostname: "localhost" },
    onStatus: (status) => statuses.push(status),
    onMessage: (message) => { displayed = message; }
  });

  client.start();
  await new Promise((resolve) => setImmediate(resolve));
  const socket = Socket.instances[0];
  socket.open();
  assert.deepEqual(socket.sent[0], { type: "auth", token: "token" });
  socket.receive({ type: "sync", state: encode(new Y.Doc()), revision: 1 });

  assert.equal(client.message.toString(), "");
  assert.equal(displayed, "");
  assert.equal(socket.sent.filter((message) => message.type === "update").length, 0);
  assert.equal(statuses.at(-1), "connected");
});

test("merges a remote message without replacing a local document", async () => {
  Socket.instances = [];
  let displayed;
  const client = new MessageCollaboration({
    capsuleId: 12,
    csrfToken: "csrf",
    fetchImpl: async () => ({ ok: true, json: async () => ({ token: "token" }) }),
    WebSocketImpl: Socket,
    location: { hostname: "localhost" },
    onMessage: (message) => { displayed = message; }
  });
  client.start();
  await new Promise((resolve) => setImmediate(resolve));
  const socket = Socket.instances[0];
  socket.open();
  const remote = new Y.Doc();
  remote.getText("message").insert(0, "From another editor");
  socket.receive({ type: "sync", state: encode(remote), revision: 1 });

  assert.equal(client.message.toString(), "From another editor");
  assert.equal(displayed, "From another editor");
});

test("concurrent inserts and deletions change only their spans", () => {
  const seed = new Y.Doc();
  seed.getText("message").insert(0, "abcdef");
  const options = { capsuleId: 1, csrfToken: "csrf", location: { hostname: "localhost" } };
  const first = new MessageCollaboration(options);
  const second = new MessageCollaboration(options);
  Y.applyUpdate(first.document, Y.encodeStateAsUpdate(seed));
  Y.applyUpdate(second.document, Y.encodeStateAsUpdate(seed));
  first.synced = second.synced = true;

  first.setMessage("abcdef first");
  second.setMessage("abcdef second");
  const firstInsert = [...first.pending.values()].at(-1);
  const secondInsert = [...second.pending.values()].at(-1);
  Y.applyUpdate(first.document, Uint8Array.from(atob(secondInsert), (character) => character.charCodeAt(0)));
  Y.applyUpdate(second.document, Uint8Array.from(atob(firstInsert), (character) => character.charCodeAt(0)));
  assert.equal(first.message.toString(), second.message.toString());
  assert.match(first.message.toString(), /first/);
  assert.match(first.message.toString(), /second/);

  const deleteFirst = new MessageCollaboration(options);
  const deleteSecond = new MessageCollaboration(options);
  Y.applyUpdate(deleteFirst.document, Y.encodeStateAsUpdate(seed));
  Y.applyUpdate(deleteSecond.document, Y.encodeStateAsUpdate(seed));
  deleteFirst.synced = deleteSecond.synced = true;
  deleteFirst.setMessage("abef");
  deleteSecond.setMessage("abcdf");
  const firstDelete = [...deleteFirst.pending.values()].at(-1);
  const secondDelete = [...deleteSecond.pending.values()].at(-1);
  Y.applyUpdate(deleteFirst.document, Uint8Array.from(atob(secondDelete), (character) => character.charCodeAt(0)));
  Y.applyUpdate(deleteSecond.document, Uint8Array.from(atob(firstDelete), (character) => character.charCodeAt(0)));
  assert.equal(deleteFirst.message.toString(), deleteSecond.message.toString());
  assert.equal(deleteFirst.message.toString(), "abf");
});

test("a server rejection stops retries and keeps the unsaved message in memory", async () => {
  Socket.instances = [];
  const statuses = [];
  const client = new MessageCollaboration({
    capsuleId: 12,
    csrfToken: "csrf",
    fetchImpl: async () => ({ ok: true, json: async () => ({ token: "token" }) }),
    WebSocketImpl: Socket,
    location: { hostname: "localhost" },
    retryDelay: 0,
    onStatus: (status, message) => statuses.push({ status, message })
  });
  client.start();
  await new Promise((resolve) => setImmediate(resolve));
  const socket = Socket.instances[0];
  socket.open();
  socket.receive({ type: "sync", state: encode(new Y.Doc()), revision: 1 });
  client.setMessage("Keep this text");
  socket.receive({ type: "error", message: "Message is too large" });
  await new Promise((resolve) => setTimeout(resolve, 5));

  assert.equal(client.message.toString(), "Keep this text");
  assert.equal(client.stopped, true);
  assert.deepEqual(statuses.at(-1), { status: "error", message: "Message is too large" });
  assert.equal(Socket.instances.length, 1);
  assert.ok(!statuses.some(({ status }) => status === "saved"));
});

test("reconnect keeps pending updates and sends them after the new sync", async () => {
  Socket.instances = [];
  const statuses = [];
  const client = new MessageCollaboration({
    capsuleId: 12,
    csrfToken: "csrf",
    fetchImpl: async () => ({ ok: true, json: async () => ({ token: "token" }) }),
    WebSocketImpl: Socket,
    location: { hostname: "localhost" },
    retryDelay: 0,
    onStatus: (status) => statuses.push(status)
  });
  client.start();
  await new Promise((resolve) => setImmediate(resolve));
  const first = Socket.instances[0];
  first.open();
  first.receive({ type: "sync", state: encode(new Y.Doc()), revision: 1 });
  client.setMessage("Kept locally");
  assert.equal(first.sent.filter((message) => message.type === "update").length, 1);
  assert.equal(statuses.at(-1), "pending");
  first.close();
  assert.equal(statuses.at(-1), "offline-pending");
  await new Promise((resolve) => setTimeout(resolve, 5));
  const second = Socket.instances[1];
  second.open();
  second.receive({ type: "sync", state: encode(new Y.Doc()), revision: 2 });

  assert.equal(client.message.toString(), "Kept locally");
  const update = second.sent.find((message) => message.type === "update");
  assert.ok(update);
  assert.equal(statuses.at(-1), "pending");
  second.receive({ type: "ack", id: update.id, revision: 3 });
  assert.equal(statuses.at(-1), "saved");
  client.stop();
});
