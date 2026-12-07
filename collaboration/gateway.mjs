import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { WebSocketServer, WebSocket } from "ws";
import * as Y from "yjs";
import { randomUUID } from "node:crypto";
import { createPosterState, validatePoster, projectPoster } from "./poster.mjs";

const { Pool } = pg;
const ADVISORY_LOCK = "futureme:collaboration-gateway:v1";
const MAX_HARD_PAYLOAD = 1024 * 1024;
const MAX_HARD_STATE = 4 * 1024 * 1024;
const HEARTBEAT_INTERVAL_MS = 30_000;
const HEARTBEAT_TIMEOUT_MS = 10_000;

export class UnauthorizedError extends Error {}
export class DeletedCapsuleError extends Error {}
export class SealedCapsuleError extends Error {}
export class ClientError extends Error {}

function envInteger(environment, name, fallback, maximum) {
  const value = environment[name];
  if (value === undefined || value === "") return fallback;
  if (!/^\d+$/.test(value)) throw new Error(`${name} must be a positive integer`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maximum) throw new Error(`${name} is out of range`);
  return parsed;
}

function normalizedOrigin(value) {
  try {
    const origin = new URL(value).origin;
    return origin === "null" ? null : origin;
  } catch {
    return null;
  }
}

function trustedVerifyUrl(value, production, trustedOrigin) {
  let url;
  try { url = new URL(value); } catch { throw new Error("COLLABORATION_VERIFY_URL must be an absolute URL"); }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== "/api/collaboration/verify") {
    throw new Error("COLLABORATION_VERIFY_URL must be the Rails verification endpoint without credentials or query data");
  }
  if (production) {
    const configuredOrigin = trustedOrigin && normalizedOrigin(trustedOrigin);
    if (trustedOrigin && !configuredOrigin) throw new Error("COLLABORATION_VERIFY_ORIGIN must be an absolute origin");
    const loopback = ["127.0.0.1", "::1", "localhost"].includes(url.hostname);
    if ((!configuredOrigin || configuredOrigin !== url.origin) && !loopback) {
      throw new Error("production verification URL must be loopback or match COLLABORATION_VERIFY_ORIGIN");
    }
  }
  return url.toString();
}

export function configFromEnvironment(environment = process.env) {
  const production = environment.NODE_ENV === "production" || environment.RAILS_ENV === "production";
  const origin = environment.COLLABORATION_ORIGIN && normalizedOrigin(environment.COLLABORATION_ORIGIN);
  if (environment.COLLABORATION_ORIGIN && !origin) throw new Error("COLLABORATION_ORIGIN must be an absolute origin");
  if (production && (!origin || new URL(environment.COLLABORATION_ORIGIN).protocol !== "https:")) {
    throw new Error("COLLABORATION_ORIGIN must be an HTTPS origin in production");
  }

  const host = environment.COLLABORATION_BIND_HOST || "127.0.0.1";
  if (production && !["127.0.0.1", "::1", "localhost"].includes(host)) {
    throw new Error("production gateway must bind to loopback; terminate TLS at a reverse proxy");
  }

  const test = environment.NODE_ENV === "test" || environment.RAILS_ENV === "test";
  const database = environment.POSTGRES_DB || (test ? "futureme_test" : production ? "futureme_production" : "futureme_development");
  const databaseConfig = environment.DATABASE_URL
    ? { connectionString: environment.DATABASE_URL, ...(production ? { ssl: { rejectUnauthorized: false } } : {}) }
    : {
        host: environment.POSTGRES_HOST || "127.0.0.1",
        port: Number(environment.POSTGRES_PORT || 5433),
        user: environment.POSTGRES_USER || "futureme",
        password: environment.POSTGRES_PASSWORD || "futureme",
        database
      };
  if (!Number.isInteger(databaseConfig.port ?? 5433) || (databaseConfig.port !== undefined && (databaseConfig.port < 1 || databaseConfig.port > 65535))) {
    throw new Error("POSTGRES_PORT must be a valid port");
  }

  return {
    production,
    origin,
    host,
    port: envInteger(environment, "COLLABORATION_PORT", 3001, 65535),
    verifyUrl: trustedVerifyUrl(
      environment.COLLABORATION_VERIFY_URL || "http://127.0.0.1:3000/api/collaboration/verify",
      production,
      environment.COLLABORATION_VERIFY_ORIGIN
    ),
    verifyTimeoutMs: envInteger(environment, "COLLABORATION_VERIFY_TIMEOUT_MS", 5000, 30_000),
    authTimeoutMs: envInteger(environment, "COLLABORATION_AUTH_TIMEOUT_MS", 5000, 30_000),
    maxUpdateBytes: envInteger(environment, "COLLABORATION_MAX_UPDATE_BYTES", 256 * 1024, MAX_HARD_PAYLOAD),
    maxStateBytes: envInteger(environment, "COLLABORATION_MAX_STATE_BYTES", 1024 * 1024, MAX_HARD_STATE),
    maxMessageBytes: envInteger(environment, "COLLABORATION_MAX_MESSAGE_BYTES", 1024 * 1024, MAX_HARD_STATE),
    maxUpdatesPerWindow: envInteger(environment, "COLLABORATION_MAX_UPDATES_PER_WINDOW", 300, 300),
    rateWindowMs: envInteger(environment, "COLLABORATION_RATE_WINDOW_MS", 10_000, 60_000),
    databaseConfig
  };
}

function safeJsonSend(socket, payload) {
  if (socket.readyState !== WebSocket.OPEN) return false;
  try {
    socket.send(JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

function closeWithError(socket, message, code = 1008) {
  safeJsonSend(socket, { type: "error", message });
  socket.close(code, message);
}

export function heartbeat(socket, { intervalMs = HEARTBEAT_INTERVAL_MS, timeoutMs = HEARTBEAT_TIMEOUT_MS } = {}, expired = () => {}) {
  let awaitingPong = false;
  let timeout;
  const stop = () => {
    clearInterval(interval);
    clearTimeout(timeout);
    socket.removeListener("pong", pong);
    socket.removeListener("close", stop);
    socket.removeListener("error", stop);
  };
  const expire = () => {
    if (!awaitingPong) return;
    stop();
    expired();
    try { socket.terminate(); } catch {}
  };
  const pong = () => {
    awaitingPong = false;
    clearTimeout(timeout);
  };
  const ping = () => {
    if (socket.readyState !== WebSocket.OPEN) return stop();
    if (awaitingPong) return expire();
    awaitingPong = true;
    timeout = setTimeout(expire, timeoutMs);
    try {
      socket.ping(undefined, false, (error) => { if (error) expire(); });
    } catch {
      expire();
    }
  };
  const interval = setInterval(ping, intervalMs);
  socket.on("pong", pong);
  socket.once("close", stop);
  socket.once("error", stop);
  ping();
  return stop;
}

function validId(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 128;
}

export function decodeBase64(value, maximum) {
  if (typeof value !== "string" || value.length === 0 || value.length > Math.ceil(maximum / 3) * 4 + 4 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new ClientError("Invalid update");
  }
  const bytes = Buffer.from(value, "base64");
  if (bytes.length === 0 || bytes.length > maximum) throw new ClientError("Update is too large");
  return new Uint8Array(bytes);
}

function validateDocument(document, maxMessageBytes, maxStateBytes) {
  // Yjs materializes a root as AbstractType on apply until this accessor resolves it.
  const message = document.getText("message");
  if (document.share.size !== 1 || !(message instanceof Y.Text)) {
    throw new ClientError("Update may only modify the message");
  }
  if (Buffer.byteLength(message.toString(), "utf8") > maxMessageBytes) {
    throw new ClientError("Message is too large");
  }
  const state = Y.encodeStateAsUpdate(document);
  if (state.byteLength > maxStateBytes) throw new ClientError("Document is too large");
  return state;
}

function stateChanged(before, after) {
  return before.byteLength !== after.byteLength || !Buffer.from(before).equals(Buffer.from(after));
}

export function applyMessageUpdate(state, update, options) {
  const document = new Y.Doc();
  try {
    Y.applyUpdate(document, state);
    // State vectors advance only for inserts; delete sets must also persist.
    const before = Y.encodeStateAsUpdate(document);
    Y.applyUpdate(document, update);
    const nextState = validateDocument(document, options.maxMessageBytes, options.maxStateBytes);
    const changed = stateChanged(before, nextState);
    return { changed, state: nextState, message: document.getText("message").toString() };
  } catch (error) {
    if (error instanceof ClientError) throw error;
    throw new ClientError("Invalid update");
  } finally {
    document.destroy();
  }
}

function initialState(message, options) {
  const document = new Y.Doc();
  try {
    document.getText("message").insert(0, message || "");
    return validateDocument(document, options.maxMessageBytes, options.maxStateBytes);
  } finally {
    document.destroy();
  }
}

function validatePersistedState(state, options) {
  const document = new Y.Doc();
  try {
    Y.applyUpdate(document, state);
    validateDocument(document, options.maxMessageBytes, options.maxStateBytes);
  } catch {
    throw new ClientError("Stored document is invalid");
  } finally {
    document.destroy();
  }
}

export class CollaborationStore {
  constructor(pool, options) {
    this.pool = pool;
    this.options = options;
  }

  async transaction(capsuleId, userId, callback) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      // This lock must remain first: Rails sealing and collaborator removal use it too.
      const capsuleResult = await client.query(
        "SELECT id, user_id, draft, title, message, design, seal_at FROM capsules WHERE id = $1 FOR UPDATE",
        [capsuleId]
      );
      const capsule = capsuleResult.rows[0];
      if (!capsule) throw new DeletedCapsuleError();
      if (!capsule.draft) throw new SealedCapsuleError();
      if (String(capsule.user_id) !== String(userId)) {
        const editor = await client.query(
          "SELECT 1 FROM capsule_editors WHERE capsule_id = $1 AND user_id = $2",
          [capsuleId, userId]
        );
        if (editor.rowCount === 0) throw new UnauthorizedError();
      }
      const result = await callback(client, capsule);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async loadDocument(client, capsule) {
    const existing = await client.query(
      "SELECT state, revision FROM capsule_collaboration_documents WHERE capsule_id = $1",
      [capsule.id]
    );
    if (existing.rowCount > 0) {
      const row = existing.rows[0];
      const state = new Uint8Array(row.state);
      if (state.byteLength === 0 || state.byteLength > this.options.maxStateBytes) throw new ClientError("Stored document is invalid");
      // Validate persisted data before returning it to any client.
      const document = new Y.Doc();
      try { Y.applyUpdate(document, state); validatePoster(document, this.options); }
      catch { throw new ClientError("Stored poster is invalid or requires a fresh draft"); }
      finally { document.destroy(); }
      return { state, revision: Number(row.revision) };
    }

    let state;
    const document = createPosterState(capsule);
    try { state = validatePoster(document, this.options).state; }
    catch { throw new ClientError("Cannot initialize poster"); }
    finally { document.destroy(); }
    await client.query(
      "INSERT INTO capsule_collaboration_documents (capsule_id, state, revision, created_at, updated_at) VALUES ($1, $2, 0, NOW(), NOW())",
      [capsule.id, Buffer.from(state)]
    );
    return { state, revision: 0 };
  }

  async sync(capsuleId, userId, callback = (sync) => sync) {
    return this.transaction(capsuleId, userId, async (client, capsule) => callback(await this.loadDocument(client, capsule), capsule, client));
  }

  async connectedEditors(client, capsuleId, userIds) {
    if (userIds.length === 0) return new Set();
    const editors = await client.query(
      "SELECT user_id FROM capsule_editors WHERE capsule_id = $1 AND user_id = ANY($2::bigint[])",
      [capsuleId, userIds]
    );
    return new Set(editors.rows.map((editor) => String(editor.user_id)));
  }

  async update(capsuleId, userId, update, leaseId) {
    return this.transaction(capsuleId, userId, async (client, capsule) => {
      const lease = await client.query("SELECT 1 FROM capsule_editor_leases WHERE capsule_id = $1 AND user_id = $2 AND connection_id = $3 AND expires_at > NOW()", [capsuleId, userId, leaseId]);
      if (!lease.rowCount) throw new UnauthorizedError();
      const current = await this.loadDocument(client, capsule);
      const document = new Y.Doc();
      let next;
      try {
        Y.applyUpdate(document, current.state);
        const before = validatePoster(document, this.options);
        const poster = document.getMap("poster");
        const types = [poster.get("title"), poster.get("theme"), poster.get("blocks"), poster.get("deleted")];
        const priorBlocks = new Map(types[2]);
        Y.applyUpdate(document, update);
        if (types.some((type, index) => type !== poster.get(["title", "theme", "blocks", "deleted"][index]))) throw new Error("Shared type replaced");
        for (const [id, type] of priorBlocks) if (types[2].get(id) !== type) throw new Error("Block replaced");
        next = validatePoster(document, this.options);
        if (next.title !== before.title || !next.blocks.find((block) => block.id === "title")?.visible) throw new Error("Title changed");
        if (capsule.seal_at && (!next.title.trim() || (!next.message.trim() && !next.blocks.some((block) => block.kind === "text" && !next.deleted.has(block.id) && block.visible && block.text.trim())))) {
          throw new Error("Scheduled capsules need a title and message");
        }
        for (const id of before.deleted) if (!next.deleted.has(id)) throw new Error("Deletion reversed");
        const referenced = [...new Set(next.blocks.map((block) => block.attachment_id).filter(Boolean))];
        if (referenced.length) {
          const allowed = await client.query("SELECT id, name FROM active_storage_attachments WHERE record_type = 'Capsule' AND record_id = $1 AND name = ANY($2::text[]) AND id = ANY($3::bigint[])", [capsule.id, ["images", "audio", "video"], referenced]);
          const names = new Map(allowed.rows.map((row) => [Number(row.id), row.name]));
          for (const block of next.blocks.filter((item) => item.attachment_id)) {
            const name = names.get(block.attachment_id);
            if (name && name !== ({ image: "images", audio: "audio", video: "video" })[block.kind]) throw new Error("Invalid attachment");
            if (!name && !before.blocks.some((old) => old.id === block.id && old.kind === block.kind && old.attachment_id === block.attachment_id)) throw new Error("Invalid attachment");
          }
        }
        next.changed = stateChanged(current.state, next.state);
      } catch { throw new ClientError("Invalid poster update"); }
      finally { document.destroy(); }
      if (!next.changed) return { ...current, changed: false };
      const persisted = await client.query(
        "UPDATE capsule_collaboration_documents SET state = $1, revision = revision + 1, updated_at = NOW() WHERE capsule_id = $2 RETURNING revision",
        [Buffer.from(next.state), capsule.id]
      );
      // Do not touch lock_version: Yjs changes are serialized by this capsule lock.
      await client.query("UPDATE capsules SET title = $1, message = $2, design = $3, updated_at = NOW() WHERE id = $4", [next.title, next.message, JSON.stringify(projectPoster(next)), capsule.id]);
      return { state: next.state, revision: Number(persisted.rows[0].revision), changed: true };
    });
  }

  async authorizeAndSend(capsuleId, userId, send) {
    return this.transaction(capsuleId, userId, async () => send());
  }
}

export class ConnectionRegistry {
  constructor() {
    this.byCapsule = new Map();
  }

  add(connection) {
    const clients = this.byCapsule.get(connection.capsuleId) || new Set();
    clients.add(connection);
    this.byCapsule.set(connection.capsuleId, clients);
  }

  userIds(capsuleId) {
    return [...new Set([...(this.byCapsule.get(capsuleId) || [])].map((connection) => connection.userId))];
  }

  removeRevoked(capsuleId, ownerId, editorIds) {
    for (const connection of [...(this.byCapsule.get(capsuleId) || [])]) {
      if (String(connection.userId) === String(ownerId) || editorIds.has(String(connection.userId))) continue;
      this.remove(connection);
      closeWithError(connection.socket, "Collaboration access was revoked");
    }
  }

  admit(connection, ownerId) {
    const collaborators = new Map(
      [...(this.byCapsule.get(connection.capsuleId) || [])]
        .filter((client) => client.colorIndex > 0)
        .map((client) => [String(client.userId), client.colorIndex])
    );
    const usedColors = new Set(collaborators.values());
    const colorIndex = String(connection.userId) === String(ownerId) ? 0 :
      collaborators.get(String(connection.userId)) ?? [1, 2, 3].find((index) => !usedColors.has(index));
    if (colorIndex === undefined) {
      throw new ClientError("This capsule already has three collaborators");
    }
    connection.colorIndex = colorIndex;
    this.add(connection);
  }

  remove(connection) {
    const clients = this.byCapsule.get(connection.capsuleId);
    if (!clients) return;
    clients.delete(connection);
    if (clients.size === 0) this.byCapsule.delete(connection.capsuleId);
  }

  async broadcast(capsuleId, sender, payload, authorizeAndSend) {
    const clients = [...(this.byCapsule.get(capsuleId) || [])];
    for (const connection of clients) {
      if (connection === sender) continue;
      try {
        // Authorization and queueing the frame happen while the capsule lock is held.
        const sent = await authorizeAndSend(capsuleId, connection.userId, () => safeJsonSend(connection.socket, payload));
        if (!sent) {
          this.remove(connection);
          try { connection.socket.close(1011, "Collaboration delivery failed"); } catch {}
        }
      } catch (error) {
        if (error instanceof SealedCapsuleError) closeWithError(connection.socket, "This capsule was sealed");
        else if (error instanceof UnauthorizedError) closeWithError(connection.socket, "Collaboration access was revoked");
        else closeWithError(connection.socket, "Collaboration service unavailable", 1011);
        this.remove(connection);
      }
    }
  }
}

class KeyedQueue {
  constructor() { this.pending = new Map(); }

  run(key, task) {
    const previous = this.pending.get(key) || Promise.resolve();
    const current = previous.catch(() => {}).then(task);
    this.pending.set(key, current);
    return current.finally(() => {
      if (this.pending.get(key) === current) this.pending.delete(key);
    });
  }
}

async function verifyToken(token, config) {
  let response;
  try {
    response = await fetch(config.verifyUrl, {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/json", accept: "application/json", "x-forwarded-proto": "https" },
      body: JSON.stringify({ token }),
      signal: AbortSignal.timeout(config.verifyTimeoutMs)
    });
  } catch {
    throw new UnauthorizedError();
  }
  if (!response.ok) throw new UnauthorizedError();
  let body;
  try { body = await response.json(); } catch { throw new UnauthorizedError(); }
  if (!body || !Number.isSafeInteger(Number(body.user_id)) || Number(body.user_id) < 1 ||
      !Number.isSafeInteger(Number(body.capsule_id)) || Number(body.capsule_id) < 1) throw new UnauthorizedError();
  return {
    userId: Number(body.user_id), capsuleId: Number(body.capsule_id),
    email: typeof body.email_address === "string" ? body.email_address.slice(0, 254) : null
  };
}

function upgradeAllowed(request, config) {
  const requestUrl = new URL(request.url || "/", "http://gateway.invalid");
  if (requestUrl.pathname !== "/collaboration" || requestUrl.search) return false;
  if (!config.origin) return !config.production;
  return request.headers.origin === config.origin;
}

export async function startGateway(config = configFromEnvironment()) {
  const pool = new Pool({ ...config.databaseConfig, max: 10, idleTimeoutMillis: 30_000 });
  const singletonClient = await pool.connect();
  try {
    const lock = await singletonClient.query("SELECT pg_try_advisory_lock(hashtext($1)) AS locked", [ADVISORY_LOCK]);
    if (!lock.rows[0].locked) throw new Error("another collaboration gateway already holds the database lock");
  } catch (error) {
    singletonClient.release();
    await pool.end();
    throw error;
  }

  await singletonClient.query("DELETE FROM capsule_editor_leases");
  const store = new CollaborationStore(pool, config);
  const registry = new ConnectionRegistry();
  const queue = new KeyedQueue();
  const server = createServer((_, response) => { response.writeHead(404).end(); });
  // Frames carry base64, whose worst-case size is 4/3 of the bounded binary update.
  const maxFrameBytes = Math.max(16 * 1024, Math.ceil(config.maxUpdateBytes / 3) * 4 + 1024);
  const websocket = new WebSocketServer({ noServer: true, maxPayload: maxFrameBytes });

  server.on("upgrade", (request, socket, head) => {
    if (!upgradeAllowed(request, config)) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    websocket.handleUpgrade(request, socket, head, (ws) => websocket.emit("connection", ws));
  });

  websocket.on("connection", (socket) => {
    let connection;
    let authenticated = false;
    let authenticating = false;
    let socketFailed = false;
    const maxFrameBytes = Math.max(16 * 1024, Math.ceil(config.maxUpdateBytes / 3) * 4 + 1024);
    let windowStarted = Date.now();
    let updateCount = 0;
    let lastActivityAt = 0;
    const authTimer = setTimeout(() => closeConnection("Authentication timed out"), config.authTimeoutMs);
    let stopHeartbeat = () => {};
    let leaseTimer;

    function removeConnection() {
      clearInterval(leaseTimer);
      if (connection) {
        registry.remove(connection);
        pool.query("DELETE FROM capsule_editor_leases WHERE connection_id = $1", [connection.leaseId]).catch(() => {});
      }
      connection = undefined;
      authenticated = false;
    }

    function closeConnection(message, code = 1008) {
      socketFailed = true;
      stopHeartbeat();
      removeConnection();
      closeWithError(socket, message, code);
    }

    socket.on("message", async (raw, isBinary) => {
      if (socketFailed) return;
      if (isBinary || raw.length > maxFrameBytes) return closeConnection("Invalid message");
      let message;
      try { message = JSON.parse(raw.toString("utf8")); } catch { return closeConnection("Invalid message"); }

      if (!authenticated) {
        if (authenticating || !message || message.type !== "auth" || typeof message.token !== "string" || message.token.length === 0 || message.token.length > 8192) {
          return closeConnection("Authentication required");
        }
        if (message.protocol !== 2) return closeConnection("Reload required for poster collaboration");
        authenticating = true;
        try {
          const identity = await verifyToken(message.token, config);
          await queue.run(identity.capsuleId, async () => {
            const sync = await store.sync(identity.capsuleId, identity.userId, async (sync, capsule, client) => {
              const editors = await store.connectedEditors(client, capsule.id, registry.userIds(identity.capsuleId));
              registry.removeRevoked(identity.capsuleId, capsule.user_id, editors);
              await client.query("DELETE FROM capsule_editor_leases l WHERE l.capsule_id = $1 AND (l.expires_at <= NOW() OR (l.user_id <> $2 AND NOT EXISTS (SELECT 1 FROM capsule_editors e WHERE e.capsule_id = l.capsule_id AND e.user_id = l.user_id)))", [capsule.id, capsule.user_id]);
              const active = await client.query("SELECT DISTINCT user_id FROM capsule_editor_leases WHERE capsule_id = $1 AND user_id <> $2 AND expires_at > NOW()", [capsule.id, capsule.user_id]);
              if (String(identity.userId) !== String(capsule.user_id) && !active.rows.some((row) => String(row.user_id) === String(identity.userId)) && active.rowCount >= 3) throw new ClientError("This capsule already has three collaborators");
              if (socketFailed || socket.readyState !== WebSocket.OPEN) throw new ClientError("Connection closed");
              connection = { socket, ...identity, leaseId: randomUUID() };
              registry.admit(connection, capsule.user_id);
              await client.query("INSERT INTO capsule_editor_leases (capsule_id, user_id, connection_id, expires_at, created_at, updated_at) VALUES ($1, $2, $3, NOW() + INTERVAL '75 seconds', NOW(), NOW())", [capsule.id, identity.userId, connection.leaseId]);
              if (socketFailed || !connection || socket.readyState !== WebSocket.OPEN) throw new ClientError("Connection closed");
              return sync;
            });
            authenticated = true;
            if (!safeJsonSend(socket, { type: "sync", protocol: 2, activity: true, colorIndex: connection.colorIndex, state: Buffer.from(sync.state).toString("base64"), revision: sync.revision })) throw new ClientError("Connection closed");
            leaseTimer = setInterval(() => {
              const current = connection;
              if (!current) return;
              store.transaction(current.capsuleId, current.userId, async (client) => {
                const renewed = await client.query("UPDATE capsule_editor_leases SET expires_at = NOW() + INTERVAL '75 seconds', updated_at = NOW() WHERE connection_id = $1 AND expires_at > NOW()", [current.leaseId]);
                if (!renewed.rowCount) throw new UnauthorizedError();
              }).catch((error) => closeConnection(error instanceof DeletedCapsuleError ? "This capsule was deleted by its owner" : error instanceof SealedCapsuleError ? "This capsule was sealed" : "Collaboration access was revoked"));
            }, 20_000);
          });
          clearTimeout(authTimer);
          stopHeartbeat = heartbeat(socket, undefined, () => {
            socketFailed = true;
            removeConnection();
          });
        } catch (error) {
          closeConnection(error instanceof DeletedCapsuleError ? "This capsule was deleted by its owner" : error instanceof SealedCapsuleError ? "This capsule was sealed" : error instanceof UnauthorizedError ? "Collaboration access was revoked" : error instanceof ClientError ? error.message : "Collaboration access denied");
        } finally {
          authenticating = false;
        }
        return;
      }

      if (message?.type === "activity") {
        const now = Date.now();
        const sender = connection;
        if (now - lastActivityAt < 200 || !sender.email || !validId(message.block) ||
            !["typing", "dragging", "resizing", "rotating"].includes(message.action)) return;
        lastActivityAt = now;
        try {
          await queue.run(sender.capsuleId, async () => {
            if (sender !== connection) return;
            await store.authorizeAndSend(sender.capsuleId, sender.userId, () => true);
            await registry.broadcast(sender.capsuleId, sender,
              { type: "activity", userId: sender.userId, email: sender.email, action: message.action, block: message.block, colorIndex: sender.colorIndex },
              (capsuleId, userId, send) => store.authorizeAndSend(capsuleId, userId, send));
          });
        } catch (error) {
          if (error instanceof SealedCapsuleError) closeConnection("This capsule was sealed");
          else if (error instanceof UnauthorizedError) closeConnection("Collaboration access was revoked");
          else if (error instanceof DeletedCapsuleError) closeConnection("This capsule was deleted by its owner");
        }
        return;
      }

      if (!message || message.type !== "update" || !validId(message.id)) return closeConnection("Invalid message");
      const now = Date.now();
      if (now - windowStarted >= config.rateWindowMs) { windowStarted = now; updateCount = 0; }
      if (++updateCount > config.maxUpdatesPerWindow) return closeConnection("Update rate exceeded", 1008);

      let update;
      try { update = decodeBase64(message.update, config.maxUpdateBytes); } catch (error) {
        safeJsonSend(socket, { type: "error", message: error.message });
        return;
      }
      try {
        await queue.run(connection.capsuleId, async () => {
          const result = await store.update(connection.capsuleId, connection.userId, update, connection.leaseId);
          // Both recipients and sender are checked again after the write commits.
          await registry.broadcast(connection.capsuleId, connection,
            { type: "update", update: Buffer.from(update).toString("base64"), revision: result.revision },
            (capsuleId, userId, send) => store.authorizeAndSend(capsuleId, userId, send));
          await store.authorizeAndSend(connection.capsuleId, connection.userId,
            () => safeJsonSend(socket, { type: "ack", id: message.id, revision: result.revision }));
        });
      } catch (error) {
        if (error instanceof DeletedCapsuleError) {
          closeConnection("This capsule was deleted by its owner");
        } else if (error instanceof SealedCapsuleError) {
          closeConnection("This capsule was sealed");
        } else if (error instanceof UnauthorizedError) {
          closeConnection("Collaboration access was revoked");
        } else {
          safeJsonSend(socket, { type: "error", message: error instanceof ClientError ? error.message : "Unable to save update" });
        }
      }
    });

    socket.on("close", () => {
      socketFailed = true;
      clearTimeout(authTimer);
      stopHeartbeat();
      removeConnection();
    });
    socket.on("error", () => {
      socketFailed = true;
      stopHeartbeat();
      removeConnection();
    });
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, resolve);
  });

  async function close() {
    await new Promise((resolve) => websocket.close(() => server.close(resolve)));
    await singletonClient.query("SELECT pg_advisory_unlock(hashtext($1))", [ADVISORY_LOCK]).catch(() => {});
    singletonClient.release();
    await pool.end();
  }
  return { server, close, config };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startGateway().then(({ config }) => {
    process.stdout.write(`collaboration gateway listening on ${config.host}:${config.port}\n`);
  }).catch((error) => {
    process.stderr.write(`collaboration gateway failed to start: ${error.message}\n`);
    process.exitCode = 1;
  });
}
