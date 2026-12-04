import * as Y from "yjs";

const REMOTE = Symbol("remote collaboration update");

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

export class MessageCollaboration {
  constructor({ capsuleId, csrfToken, onMessage, onSelection, onStatus, fetchImpl = globalThis.fetch, WebSocketImpl = globalThis.WebSocket, location = globalThis.location, retryDelay = 1000 }) {
    this.capsuleId = capsuleId;
    this.csrfToken = csrfToken;
    this.onMessage = onMessage;
    this.onSelection = onSelection;
    this.onStatus = onStatus;
    this.fetch = fetchImpl.bind(globalThis);
    this.WebSocket = WebSocketImpl;
    this.url = collaborationUrl(location);
    this.retryDelay = retryDelay;
    this.document = new Y.Doc();
    this.message = this.document.getText("message");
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

  setMessage(value) {
    const next = String(value);
    const current = this.message.toString();
    if (!this.synced || current === next) return;
    let start = 0;
    while (start < current.length && start < next.length && current[start] === next[start]) start += 1;
    let currentEnd = current.length;
    let nextEnd = next.length;
    while (currentEnd > start && nextEnd > start && current[currentEnd - 1] === next[nextEnd - 1]) {
      currentEnd -= 1;
      nextEnd -= 1;
    }
    this.document.transact(() => {
      if (currentEnd > start) this.message.delete(start, currentEnd - start);
      if (nextEnd > start) this.message.insert(start, next.slice(start, nextEnd));
    });
  }

  connect() {
    if (this.stopped || this.socket) return;
    const connection = ++this.connection;
    this.status(this.synced ? "reconnecting" : "connecting");
    this.fetch(`/api/capsules/${encodeURIComponent(this.capsuleId)}/collaboration_session`, {
      method: "POST",
      headers: { "X-CSRF-Token": this.csrfToken }
    }).then(async (response) => {
      if (!response.ok) throw new Error("Unable to start collaboration.");
      const { token } = await response.json();
      if (typeof token !== "string" || !token) throw new Error("Missing collaboration token.");
      if (this.stopped || connection !== this.connection) return;
      const socket = new this.WebSocket(this.url);
      this.socket = socket;
      socket.onopen = () => {
        if (socket !== this.socket) return;
        socket.send(JSON.stringify({ type: "auth", token }));
      };
      socket.onmessage = (event) => this.receive(socket, event.data);
      socket.onerror = () => socket.close();
      socket.onclose = () => this.disconnected(socket);
    }).catch(() => {
      if (connection === this.connection) this.disconnected();
    });
  }

  disconnected(socket) {
    if (socket && socket !== this.socket) return;
    this.socket = null;
    if (this.stopped) return;
    this.status(this.synced ? (this.pending.size ? "offline-pending" : "disconnected") : "unavailable");
    if (!this.retryTimer) this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, this.retryDelay);
  }

  receive(socket, data) {
    if (socket !== this.socket || typeof data !== "string") return socket.close();
    let message;
    try { message = JSON.parse(data); } catch { socket.close(); return; }
    if (message.type === "error") return this.fail(typeof message.message === "string" ? message.message : "The collaboration server rejected the update.");
    if (message.type === "ack" && typeof message.id === "string") {
      if (this.pending.delete(message.id)) this.acknowledged = true;
      this.sent.delete(message.id);
      this.updateStatus();
      return;
    }
    if ((message.type === "sync" || message.type === "update") && typeof message.update !== "string" && typeof message.state !== "string") return socket.close();

    if (message.type === "sync") {
      if (!this.applyRemote(message.state, true)) return;
      this.synced = true;
      this.flush();
      this.updateStatus();
    } else if (message.type === "update") {
      this.applyRemote(message.update);
    }
  }

  fail(message) {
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
    const selection = this.onSelection?.();
    const relative = selection && {
      ...selection,
      start: Y.createRelativePositionFromTypeIndex(this.message, selection.start),
      end: Y.createRelativePositionFromTypeIndex(this.message, selection.end)
    };
    const previous = this.message.toString();
    try {
      Y.applyUpdate(this.document, fromBase64(encodedUpdate), REMOTE);
    } catch {
      this.socket?.close();
      return false;
    }
    if (!force && previous === this.message.toString()) return true;
    const position = relative && {
      ...relative,
      start: Y.createAbsolutePositionFromRelativePosition(relative.start, this.document)?.index,
      end: Y.createAbsolutePositionFromRelativePosition(relative.end, this.document)?.index
    };
    this.onMessage?.(this.message.toString(), position);
    return true;
  }

  flush() {
    if (!this.synced || !this.socket || this.socket.readyState !== this.WebSocket.OPEN) return;
    this.pending.forEach((update, id) => {
      if (this.sent.get(id) === this.connection) return;
      try {
        this.socket.send(JSON.stringify({ type: "update", id, update }));
        this.sent.set(id, this.connection);
      } catch {
        this.socket.close();
      }
    });
  }

  updateStatus() {
    if (!this.synced) return;
    if (this.failed) return this.status("error", this.failureMessage);
    const connected = this.socket && this.socket.readyState === this.WebSocket.OPEN;
    this.status(this.pending.size ? (connected ? "pending" : "offline-pending") : connected ? (this.acknowledged ? "saved" : "connected") : "disconnected");
  }

  status(value, message) {
    this.onStatus?.(value, message);
  }
}
