import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import * as Y from "yjs";
import { WebSocket } from "ws";
import { applyMessageUpdate, configFromEnvironment, ConnectionRegistry, heartbeat, UnauthorizedError } from "./gateway.mjs";

const limits = { maxMessageBytes: 1024, maxStateBytes: 4096 };

function baseState(text) {
  const document = new Y.Doc();
  document.getText("message").insert(0, text);
  const state = Y.encodeStateAsUpdate(document);
  document.destroy();
  return state;
}

function editFrom(state, text) {
  const document = new Y.Doc();
  Y.applyUpdate(document, state);
  document.getText("message").insert(document.getText("message").length, text);
  const update = Y.encodeStateAsUpdate(document, Y.encodeStateVectorFromUpdate(state));
  document.destroy();
  return update;
}

test("typing rate default permits normal editor update frequency", () => {
  assert.equal(configFromEnvironment({}).maxUpdatesPerWindow, 300);
});

test("empty and nonempty persisted states round-trip through a fresh Y.Doc", () => {
  for (const text of ["", "persisted message"]) {
    const state = baseState(text);
    const document = new Y.Doc();
    Y.applyUpdate(document, state);
    const repeat = Y.encodeStateAsUpdate(document);
    document.destroy();

    const result = applyMessageUpdate(state, repeat, limits);
    assert.equal(result.message, text);
    assert.equal(result.changed, false);
  }
});

test("concurrent Yjs updates merge in either order and duplicates do not revise", () => {
  const state = baseState("Hello");
  const first = editFrom(state, " first");
  const second = editFrom(state, " second");

  const firstThenSecond = applyMessageUpdate(applyMessageUpdate(state, first, limits).state, second, limits);
  const secondThenFirst = applyMessageUpdate(applyMessageUpdate(state, second, limits).state, first, limits);
  const duplicate = applyMessageUpdate(firstThenSecond.state, first, limits);

  assert.equal(firstThenSecond.message, secondThenFirst.message);
  assert.match(firstThenSecond.message, /^Hello/);
  assert.match(firstThenSecond.message, / first/);
  assert.match(firstThenSecond.message, / second/);
  assert.equal(duplicate.changed, false);
});

test("delete-only updates are persisted", () => {
  const state = baseState("Hello");
  const document = new Y.Doc();
  Y.applyUpdate(document, state);
  document.getText("message").delete(4, 1);
  const deletion = Y.encodeStateAsUpdate(document, Y.encodeStateVectorFromUpdate(state));
  document.destroy();

  const result = applyMessageUpdate(state, deletion, limits);
  assert.equal(result.changed, true);
  assert.equal(result.message, "Hell");
});

test("validation errors identify the rejected Yjs change", () => {
  const state = baseState("");
  const malicious = new Y.Doc();
  Y.applyUpdate(malicious, state);
  const vector = Y.encodeStateVector(malicious);
  malicious.getMap("other").set("value", "nope");
  const otherRoot = Y.encodeStateAsUpdate(malicious, vector);
  malicious.destroy();
  assert.throws(() => applyMessageUpdate(state, otherRoot, limits), /Update may only modify the message/);

  assert.throws(() => applyMessageUpdate(state, editFrom(state, "12345"), { maxMessageBytes: 4, maxStateBytes: 4096 }), /Message is too large/);
});

test("heartbeat terminates a connection that misses pong and stops on close", async () => {
  const dead = new EventEmitter();
  dead.readyState = WebSocket.OPEN;
  dead.ping = () => {};
  let expired = 0;
  const terminated = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("heartbeat did not expire")), 200);
    dead.terminate = () => { clearTimeout(timer); resolve(); };
  });
  heartbeat(dead, { intervalMs: 10, timeoutMs: 10 }, () => { expired += 1; });
  await terminated;
  assert.equal(expired, 1);

  const healthy = new EventEmitter();
  healthy.readyState = WebSocket.OPEN;
  let healthyTerminated = false;
  healthy.ping = () => queueMicrotask(() => healthy.emit("pong"));
  healthy.terminate = () => { healthyTerminated = true; };
  heartbeat(healthy, { intervalMs: 10, timeoutMs: 10 });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(healthyTerminated, false);
  healthy.emit("close");

  const closed = new EventEmitter();
  closed.readyState = WebSocket.OPEN;
  let pings = 0;
  let closedTerminated = false;
  closed.ping = () => { pings += 1; };
  closed.terminate = () => { closedTerminated = true; };
  heartbeat(closed, { intervalMs: 10, timeoutMs: 10 });
  closed.emit("close");
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(pings, 1);
  assert.equal(closedTerminated, false);
});

test("registry reserves the owner slot and frees collaborator slots by account", () => {
  const registry = new ConnectionRegistry();
  const connections = new Map();
  const connection = (userId) => {
    const socket = {
      readyState: WebSocket.OPEN,
      sent: [],
      send(message) { this.sent.push(JSON.parse(message)); },
      close() { this.readyState = WebSocket.CLOSED; }
    };
    const client = { capsuleId: 7, userId, socket };
    connections.set(userId, client);
    return client;
  };

  const owner = connection(1);
  const first = connection(2);
  const second = connection(3);
  const third = connection(4);
  const fourth = connection(5);
  registry.admit(owner, 1);
  registry.admit(first, 1);
  registry.admit(second, 1);
  registry.admit(third, 1);
  assert.deepEqual([owner, first, second, third].map((client) => client.colorIndex), [0, 1, 2, 3]);
  assert.throws(() => registry.admit(fourth, 1), /three collaborators/);

  // A second tab for an admitted account does not consume another slot.
  const firstTab = connection(2);
  registry.admit(firstTab, 1);
  assert.equal(firstTab.colorIndex, first.colorIndex);
  registry.remove(third);
  assert.doesNotThrow(() => registry.admit(fourth, 1));
  assert.equal(fourth.colorIndex, third.colorIndex);

  // A removed editor is evicted before capacity is calculated for the next join.
  registry.removeRevoked(7, 1, new Set(["2", "5"]));
  assert.equal(second.socket.readyState, WebSocket.CLOSED);
  assert.deepEqual(second.socket.sent, [{ type: "error", message: "Collaboration access was revoked" }]);
  assert.doesNotThrow(() => registry.admit(third, 1));
});

test("revoked recipients are closed instead of receiving a broadcast", async () => {
  const registry = new ConnectionRegistry();
  const sent = [];
  const socket = {
    readyState: WebSocket.OPEN,
    send: (message) => sent.push(JSON.parse(message)),
    close: () => { socket.readyState = WebSocket.CLOSED; }
  };
  const recipient = { capsuleId: 7, userId: 22, socket };
  registry.add(recipient);

  await registry.broadcast(7, null, { type: "update", update: "AA==", revision: 1 }, async (_capsuleId, _userId, send) => {
    throw new UnauthorizedError();
  });

  assert.deepEqual(sent, [{ type: "error", message: "Collaboration access was revoked" }]);
  assert.equal(socket.readyState, WebSocket.CLOSED);
});

test("failed broadcasts close the recipient so it reconnects and resyncs", async () => {
  const registry = new ConnectionRegistry();
  const closed = [];
  const socket = {
    readyState: WebSocket.OPEN,
    send: () => { throw new Error("broken socket"); },
    close: (...args) => closed.push(args)
  };
  registry.add({ capsuleId: 7, userId: 22, socket });

  await registry.broadcast(7, null, { type: "update", update: "AA==", revision: 1 }, async (_capsuleId, _userId, send) => send());

  assert.deepEqual(closed, [[1011, "Collaboration delivery failed"]]);
});
