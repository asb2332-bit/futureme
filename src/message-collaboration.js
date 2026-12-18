import * as Y from "yjs";

const REMOTE = Symbol("remote collaboration update");
const LOCAL = Symbol("local collaboration update");
const NO_UNDO = Symbol("local collaboration update without undo");

function base64(bytes) {
  let value = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) value += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return btoa(value);
}

function fromBase64(value) {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

export function collaborationUrl(location = globalThis.location) {
  if (["localhost", "127.0.0.1"].includes(location.hostname)) return "ws://127.0.0.1:3001/collaboration";
  return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/collaboration`;
}

function replaceText(text, value) {
  const next = String(value);
  const current = text.toString();
  if (current === next) return;
  let start = 0;
  while (start < current.length && start < next.length && current[start] === next[start]) start += 1;
  let currentEnd = current.length;
  let nextEnd = next.length;
  while (currentEnd > start && nextEnd > start && current[currentEnd - 1] === next[nextEnd - 1]) {
    currentEnd -= 1;
    nextEnd -= 1;
  }
  if (currentEnd > start) text.delete(start, currentEnd - start);
  if (nextEnd > start) text.insert(start, next.slice(start, nextEnd));
}

export { Y };

export class MessageCollaboration {
  constructor({ capsuleId, csrfToken, onMessage, onChange, onSelection, onStatus, onAccessLost, onActivity, onColor, fetchImpl = globalThis.fetch, WebSocketImpl = globalThis.WebSocket, location = globalThis.location, retryDelay = 1000 }) {
    this.capsuleId = capsuleId;
    this.csrfToken = csrfToken;
    this.onMessage = onMessage;
    this.onChange = onChange;
    this.onSelection = onSelection;
    this.onStatus = onStatus;
    this.onAccessLost = onAccessLost;
    this.onActivity = onActivity;
    this.onColor = onColor;
    this.activitySupported = false;
    this.lastActivityAt = 0;
    this.fetch = fetchImpl.bind(globalThis);
    this.WebSocket = WebSocketImpl;
    this.url = collaborationUrl(location);
    this.retryDelay = retryDelay;
    this.document = new Y.Doc();
    this.message = this.document.getText("message");
    this.poster = this.document.getMap("poster");
    this.undoManager = new Y.UndoManager([this.message, this.poster], { trackedOrigins: new Set([LOCAL]) });
    this.pending = new Map();
    this.sent = new Map();
    this.synced = false;
    this.acknowledged = false;
    this.stopped = false;
    this.failed = false;
    this.failureMessage = "";
    this.socket = null;
    this.retryTimer = null;
    this.connection = 0;
    this.nextUpdateId = 0;

    this.document.on("update", (update, origin) => {
      if (origin === REMOTE) return;
      const id = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${++this.nextUpdateId}`;
      this.pending.set(id, base64(update));
      this.sent.delete(id);
      this.updateStatus();
      this.flush();
    });
  }

  start() {
    if (this.failed) return;
    this.stopped = false;
    this.connect();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.socket?.close();
    this.socket = null;
  }

  transact(change, trackUndo = true) {
    if (!this.synced) return false;
    this.document.transact(change, trackUndo ? LOCAL : NO_UNDO);
    return true;
  }

  reportActivity(action, block) {
    const now = Date.now();
    if (!this.activitySupported || this.socket?.readyState !== this.WebSocket.OPEN || now - this.lastActivityAt < 240) return;
    this.lastActivityAt = now;
    try { this.socket.send(JSON.stringify({ type: "activity", action, block })); } catch { /* Activity expires without affecting edits. */ }
  }

  stopCapturing() { this.undoManager.stopCapturing(); }
  undo() { this.undoManager.undo(); }
  redo() { this.undoManager.redo(); }

  textFor(id) {
    if (id === "message") return this.message;
    if (id === "title") return this.poster.get("title");
    return this.poster.get("blocks")?.get(id)?.get("text");
  }

  setText(id, value) {
    const text = this.textFor(id);
    if (!text || !this.synced) return;
    this.transact(() => replaceText(text, value));
  }

  setMessage(value) { this.setText("message", value); }

  beginTextComposition(id, start, end) {
    const text = this.textFor(id);
    if (!text || !Number.isInteger(start) || !Number.isInteger(end)) return null;
    const value = text.toString();
    const from = Math.max(0, Math.min(start, value.length));
    const to = Math.max(from, Math.min(end, value.length));
    return {
      id, value, from, to,
      start: Y.createRelativePositionFromTypeIndex(text, from),
      end: Y.createRelativePositionFromTypeIndex(text, to)
    };
  }

  finishTextComposition(composition, value) {
    const text = composition && this.textFor(composition.id);
    const next = String(value);
    if (!text || !this.synced) return false;
    const before = composition.value.slice(0, composition.from);
    const after = composition.value.slice(composition.to);
    if (!next.startsWith(before) || !next.endsWith(after)) return this.setText(composition.id, next);
    const inserted = next.slice(before.length, next.length - after.length);
    const start = Y.createAbsolutePositionFromRelativePosition(composition.start, this.document)?.index;
    const end = Y.createAbsolutePositionFromRelativePosition(composition.end, this.document)?.index;
    if (!Number.isInteger(start) || !Number.isInteger(end)) return this.setText(composition.id, next);
    this.transact(() => {
      if (end > start) text.delete(start, end - start);
      if (inserted) text.insert(start, inserted);
    });
    return true;
  }

  connect() {
    if (this.stopped || this.socket) return;
    const connection = ++this.connection;
    if (this.synced) this.status("reconnecting");
    else if (connection === 1) this.status("connecting");
    this.fetch(`/api/capsules/${encodeURIComponent(this.capsuleId)}/collaboration_session`, {
      method: "POST", headers: { "X-CSRF-Token": this.csrfToken }
    }).then(async (response) => {
      if (!response.ok) throw new Error("Unable to start collaboration.");
      const { token } = await response.json();
      if (typeof token !== "string" || !token) throw new Error("Missing collaboration token.");
      if (this.stopped || connection !== this.connection) return;
      const socket = new this.WebSocket(this.url);
      this.socket = socket;
      socket.onopen = () => {
        if (socket === this.socket) socket.send(JSON.stringify({ type: "auth", token, protocol: 2 }));
      };
      socket.onmessage = (event) => this.receive(socket, event.data);
      socket.onerror = () => socket.close();
      socket.onclose = () => this.disconnected(socket);
    }).catch(() => { if (connection === this.connection) this.disconnected(); });
  }

  disconnected(socket) {
    if (socket && socket !== this.socket) return;
    this.socket = null;
    if (this.stopped) return;
    this.status(this.synced ? (this.pending.size ? "offline-pending" : "disconnected") : "unavailable");
    if (!this.retryTimer) this.retryTimer = setTimeout(() => { this.retryTimer = null; this.connect(); }, this.retryDelay);
  }

  receive(socket, data) {
    if (socket !== this.socket || typeof data !== "string") return socket.close();
    let message;
    try { message = JSON.parse(data); } catch { socket.close(); return; }
    if (message.type === "error") return this.fail(typeof message.message === "string" ? message.message : "The collaboration server rejected the update.");
    if (message.type === "activity") {
      if (this.synced && Number.isSafeInteger(message.userId) && typeof message.email === "string" && typeof message.block === "string" &&
          ["typing", "dragging", "resizing", "rotating"].includes(message.action)) this.onActivity?.(message);
      return;
    }
    if (message.type === "ack" && typeof message.id === "string") {
      if (this.pending.delete(message.id)) this.acknowledged = true;
      this.sent.delete(message.id);
      this.updateStatus();
      return;
    }
    if ((message.type === "sync" || message.type === "update") && typeof message.update !== "string" && typeof message.state !== "string") return socket.close();
    if (message.type === "sync") {
      if (!this.applyRemote(message.state, true)) return;
      this.activitySupported = message.activity === true;
      this.synced = true;
      this.colorIndex = message.colorIndex;
      this.onColor?.();
      this.flush();
      this.updateStatus();
    } else if (message.type === "update") this.applyRemote(message.update);
  }

  fail(message) {
    const reason = message === "This capsule was deleted by its owner" ? "deleted" : message === "This capsule was sealed" ? "sealed" : message === "Collaboration access was revoked" ? "revoked" : null;
    if (reason) this.onAccessLost?.(reason);
    this.failed = true;
    this.failureMessage = message;
    this.stopped = true;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const socket = this.socket;
    this.socket = null;
    this.status("error", message);
    socket?.close();
  }

  applyRemote(encodedUpdate, force = false) {
    const selected = this.onSelection?.();
    const type = selected && this.textFor(selected.id || "message");
    const relative = type && {
      ...selected,
      type: selected.id || "message",
      start: Y.createRelativePositionFromTypeIndex(type, selected.start),
      end: Y.createRelativePositionFromTypeIndex(type, selected.end)
    };
    const previous = this.message.toString();
    try { Y.applyUpdate(this.document, fromBase64(encodedUpdate), REMOTE); } catch { this.socket?.close(); return false; }
    const position = relative && {
      id: relative.id,
      start: Y.createAbsolutePositionFromRelativePosition(relative.start, this.document)?.index,
      end: Y.createAbsolutePositionFromRelativePosition(relative.end, this.document)?.index
    };
    if (force || previous !== this.message.toString()) this.onMessage?.(this.message.toString(), position);
    this.onChange?.(position);
    return true;
  }

  flush() {
    if (!this.synced || !this.socket || this.socket.readyState !== this.WebSocket.OPEN) return;
    this.pending.forEach((update, id) => {
      if (this.sent.get(id) === this.connection) return;
      try { this.socket.send(JSON.stringify({ type: "update", id, update })); this.sent.set(id, this.connection); } catch { this.socket.close(); }
    });
  }

  updateStatus() {
    if (!this.synced) return;
    if (this.failed) return this.status("error", this.failureMessage);
    const connected = this.socket && this.socket.readyState === this.WebSocket.OPEN;
    this.status(this.pending.size ? (connected ? "pending" : "offline-pending") : connected ? (this.acknowledged ? "saved" : "connected") : "disconnected");
  }

  status(value, message) { this.onStatus?.(value, message); }
}
