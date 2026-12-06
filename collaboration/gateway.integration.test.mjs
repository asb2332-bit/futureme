import assert from "node:assert/strict";
import { on } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import pg from "pg";
import { WebSocket } from "ws";
import * as Y from "yjs";
import { startGateway } from "./gateway.mjs";

const databaseUrl = process.env.COLLABORATION_INTEGRATION_DATABASE_URL;
const { Pool } = pg;

function nextMessage(socket) {
  return new Promise((resolve, reject) => {
    socket.once("message", (raw) => resolve(JSON.parse(raw.toString())));
    socket.once("error", reject);
  });
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

test("Postgres-backed WebSocket sync persists a Yjs update", { skip: !databaseUrl }, async () => {
  const pool = new Pool({ connectionString: databaseUrl });
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let userId;
  let capsuleId;
  let gateway;
  let socket;
  let verifyServer;

  try {
    const user = await pool.query(
      "INSERT INTO users (email_address, created_at, updated_at) VALUES ($1, NOW(), NOW()) RETURNING id",
      [`gateway-${suffix}@example.test`]
    );
    userId = user.rows[0].id;
    const capsule = await pool.query(
      "INSERT INTO capsules (title, message, draft, user_id, lock_version, created_at, updated_at) VALUES ($1, $2, TRUE, $3, 0, NOW(), NOW()) RETURNING id",
      ["Gateway test", "Hello", userId]
    );
    capsuleId = capsule.rows[0].id;

    verifyServer = createServer((request, response) => {
      if (request.method !== "POST" || request.url !== "/api/collaboration/verify") return response.writeHead(404).end();
      let body = "";
      request.on("data", (chunk) => { body += chunk; });
      request.on("end", () => {
        if (JSON.parse(body).token !== "test-token") return response.writeHead(404).end();
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ user_id: userId, capsule_id: capsuleId }));
      });
    });
    const verifyPort = await listen(verifyServer);
    gateway = await startGateway({
      production: false,
      origin: undefined,
      host: "127.0.0.1",
      port: 0,
      verifyUrl: `http://127.0.0.1:${verifyPort}/api/collaboration/verify`,
      verifyTimeoutMs: 5000,
      authTimeoutMs: 5000,
      maxUpdateBytes: 256 * 1024,
      maxStateBytes: 1024 * 1024,
      maxMessageBytes: 1024 * 1024,
      maxUpdatesPerWindow: 30,
      rateWindowMs: 10_000,
      databaseConfig: { connectionString: databaseUrl }
    });

    const port = gateway.server.address().port;
    socket = new WebSocket(`ws://127.0.0.1:${port}/collaboration`);
    await new Promise((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
    const syncPromise = nextMessage(socket);
    socket.send(JSON.stringify({ type: "auth", token: "test-token", protocol: 2 }));
    const sync = await syncPromise;
    assert.equal(sync.type, "sync");
    assert.equal(sync.protocol, 2);

    const document = new Y.Doc();
    Y.applyUpdate(document, Buffer.from(sync.state, "base64"));
    const vector = Y.encodeStateVector(document);
    document.getText("message").insert(5, "!");
    const update = Y.encodeStateAsUpdate(document, vector);
    document.destroy();

    const ackPromise = nextMessage(socket);
    socket.send(JSON.stringify({ type: "update", id: "test-update", update: Buffer.from(update).toString("base64") }));
    const ack = await ackPromise;
    assert.deepEqual(ack, { type: "ack", id: "test-update", revision: 1 });

    const persisted = await pool.query(
      "SELECT c.message, d.state, d.revision FROM capsules c JOIN capsule_collaboration_documents d ON d.capsule_id = c.id WHERE c.id = $1",
      [capsuleId]
    );
    assert.equal(persisted.rows[0].message, "Hello!");
    assert.equal(Number(persisted.rows[0].revision), 1);
    const restored = new Y.Doc();
    Y.applyUpdate(restored, persisted.rows[0].state);
    assert.equal(restored.getText("message").toString(), "Hello!");
    assert.equal(restored.getMap("poster").get("schema"), 2);
    assert.equal(restored.getMap("poster").get("title").toString(), "Gateway test");
    restored.destroy();

    // A saved poster snapshot is sent to a freshly reconnected client.
    const closed = new Promise((resolve) => socket.once("close", resolve));
    socket.terminate();
    await closed;
    socket = new WebSocket(`ws://127.0.0.1:${port}/collaboration`);
    await new Promise((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
    const reconnectSyncPromise = nextMessage(socket);
    socket.send(JSON.stringify({ type: "auth", token: "test-token", protocol: 2 }));
    const reconnectSync = await reconnectSyncPromise;
    assert.equal(reconnectSync.type, "sync");
    assert.equal(reconnectSync.protocol, 2);
    const reconnected = new Y.Doc();
    Y.applyUpdate(reconnected, Buffer.from(reconnectSync.state, "base64"));
    assert.equal(reconnected.getText("message").toString(), "Hello!");
    assert.equal(reconnected.getMap("poster").get("title").toString(), "Gateway test");
    reconnected.destroy();

    // A sealed capsule cannot write again even though this socket already received sync.
    const revoked = new Y.Doc();
    Y.applyUpdate(revoked, persisted.rows[0].state);
    const revokedVector = Y.encodeStateVector(revoked);
    revoked.getText("message").insert(6, "?");
    const revokedUpdate = Y.encodeStateAsUpdate(revoked, revokedVector);
    revoked.destroy();
    await pool.query("UPDATE capsules SET draft = FALSE WHERE id = $1", [capsuleId]);
    const rejected = nextMessage(socket);
    socket.send(JSON.stringify({ type: "update", id: "revoked-update", update: Buffer.from(revokedUpdate).toString("base64") }));
    assert.deepEqual(await rejected, { type: "error", message: "This capsule was sealed" });
    const afterRevocation = await pool.query("SELECT message FROM capsules WHERE id = $1", [capsuleId]);
    assert.equal(afterRevocation.rows[0].message, "Hello!");
  } finally {
    socket?.terminate();
    await gateway?.close();
    await new Promise((resolve) => verifyServer?.close(resolve) ?? resolve());
    if (capsuleId) await pool.query("DELETE FROM capsules WHERE id = $1", [capsuleId]);
    if (userId) await pool.query("DELETE FROM users WHERE id = $1", [userId]);
    await pool.end();
  }
});

test("Postgres-backed gateway merges edits and identifies the active editors in a four-user draft", { skip: !databaseUrl }, async () => {
  const pool = new Pool({ connectionString: databaseUrl });
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const sockets = [];
  const userIds = [];
  let capsuleId;
  let gateway;
  let verifyServer;

  async function connect(port, token) {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/collaboration`);
    sockets.push(socket);
    await new Promise((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
    const response = nextMessage(socket);
    socket.send(JSON.stringify({ type: "auth", token, protocol: 2 }));
    return { socket, sync: await response };
  }

  try {
    const names = ["owner", "editor", "second-editor", "third-editor"];
    const emails = names.map(name => `gateway-concurrent-${name}-${suffix}@example.test`);
    for (const email of emails) {
      const user = await pool.query(
        "INSERT INTO users (email_address, created_at, updated_at) VALUES ($1, NOW(), NOW()) RETURNING id",
        [email]
      );
      userIds.push(user.rows[0].id);
    }
    const capsule = await pool.query(
      "INSERT INTO capsules (title, message, draft, user_id, lock_version, created_at, updated_at) VALUES ($1, $2, TRUE, $3, 0, NOW(), NOW()) RETURNING id",
      ["Shared title", "Hello", userIds[0]]
    );
    capsuleId = capsule.rows[0].id;
    for (const userId of userIds.slice(1)) {
      await pool.query("INSERT INTO capsule_editors (capsule_id, user_id) VALUES ($1, $2)", [capsuleId, userId]);
    }
    const tokenUsers = new Map(names.map((name, index) => [`title-${name}`, { user_id: userIds[index], email_address: emails[index] }]));
    verifyServer = createServer((request, response) => {
      if (request.method !== "POST" || request.url !== "/api/collaboration/verify") return response.writeHead(404).end();
      let body = "";
      request.on("data", (chunk) => { body += chunk; });
      request.on("end", () => {
        const user = tokenUsers.get(JSON.parse(body).token);
        if (!user) return response.writeHead(404).end();
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ ...user, capsule_id: capsuleId }));
      });
    });
    const verifyPort = await listen(verifyServer);
    gateway = await startGateway({
      production: false, origin: undefined, host: "127.0.0.1", port: 0,
      verifyUrl: `http://127.0.0.1:${verifyPort}/api/collaboration/verify`, verifyTimeoutMs: 5000, authTimeoutMs: 5000,
      maxUpdateBytes: 256 * 1024, maxStateBytes: 1024 * 1024, maxMessageBytes: 1024 * 1024,
      maxUpdatesPerWindow: 30, rateWindowMs: 10_000, databaseConfig: { connectionString: databaseUrl }
    });

    const port = gateway.server.address().port;
    const owner = await connect(port, "title-owner");
    const collaborator = await connect(port, "title-editor");
    assert.equal(owner.sync.protocol, 2);
    assert.equal(collaborator.sync.protocol, 2);
    const ownerDocument = new Y.Doc(), collaboratorDocument = new Y.Doc();
    Y.applyUpdate(ownerDocument, Buffer.from(owner.sync.state, "base64"));
    Y.applyUpdate(collaboratorDocument, Buffer.from(collaborator.sync.state, "base64"));
    const ownerVector = Y.encodeStateVector(ownerDocument);
    const collaboratorVector = Y.encodeStateVector(collaboratorDocument);
    ownerDocument.getMap("poster").get("title").insert("Shared title".length, " owner");
    collaboratorDocument.getMap("poster").get("title").insert("Shared title".length, " collaborator");
    const ownerUpdate = Y.encodeStateAsUpdate(ownerDocument, ownerVector);
    const collaboratorUpdate = Y.encodeStateAsUpdate(collaboratorDocument, collaboratorVector);
    ownerDocument.destroy();
    collaboratorDocument.destroy();

    const ownerAck = nextMessage(owner.socket);
    owner.socket.send(JSON.stringify({ type: "update", id: "owner-title", update: Buffer.from(ownerUpdate).toString("base64") }));
    assert.deepEqual(await ownerAck, { type: "ack", id: "owner-title", revision: 1 });
    const collaboratorAck = nextMessage(collaborator.socket);
    collaborator.socket.send(JSON.stringify({ type: "update", id: "collaborator-title", update: Buffer.from(collaboratorUpdate).toString("base64") }));
    assert.deepEqual(await collaboratorAck, { type: "ack", id: "collaborator-title", revision: 2 });

    const persisted = await pool.query("SELECT title, message, design FROM capsules WHERE id = $1", [capsuleId]);
    assert.match(persisted.rows[0].title, /owner/);
    assert.match(persisted.rows[0].title, /collaborator/);
    assert.equal(persisted.rows[0].message, "Hello");
    assert.equal(persisted.rows[0].design.theme.font, "sans");

    const second = await connect(port, "title-second-editor");
    const third = await connect(port, "title-third-editor");
    assert.equal(owner.sync.activity, true);
    assert.equal(second.sync.activity, true);
    assert.deepEqual([owner, collaborator, second, third].map((client) => client.sync.colorIndex), [0, 1, 2, 3]);
    const activities = on(owner.socket, "message", { signal: AbortSignal.timeout(5000) });
    collaborator.socket.send(JSON.stringify({ type: "activity", action: "dragging", block: "title", userId: userIds[0], email: emails[0] }));
    second.socket.send(JSON.stringify({ type: "activity", action: "typing", block: "title" }));
    third.socket.send(JSON.stringify({ type: "activity", action: "dragging", block: "message" }));
    const received = [];
    for await (const [frame] of activities) {
      received.push(JSON.parse(frame.toString()));
      if (received.length === 3) break;
    }
    assert.deepEqual(received.sort((a, b) => a.userId - b.userId), [
      { type: "activity", userId: Number(userIds[1]), email: emails[1], action: "dragging", block: "title", colorIndex: collaborator.sync.colorIndex },
      { type: "activity", userId: Number(userIds[2]), email: emails[2], action: "typing", block: "title", colorIndex: second.sync.colorIndex },
      { type: "activity", userId: Number(userIds[3]), email: emails[3], action: "dragging", block: "message", colorIndex: third.sync.colorIndex }
    ]);
    const revision = await pool.query("SELECT revision FROM capsule_collaboration_documents WHERE capsule_id = $1", [capsuleId]);
    assert.equal(Number(revision.rows[0].revision), 2);
  } finally {
    for (const socket of sockets) socket.terminate();
    await gateway?.close();
    await new Promise((resolve) => verifyServer?.close(resolve) ?? resolve());
    if (capsuleId) await pool.query("DELETE FROM capsules WHERE id = $1", [capsuleId]);
    for (const userId of userIds) await pool.query("DELETE FROM users WHERE id = $1", [userId]);
    await pool.end();
  }
});

test("Postgres-backed gateway rejects media attached to another capsule", { skip: !databaseUrl }, async () => {
  const pool = new Pool({ connectionString: databaseUrl });
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let userId;
  let capsuleId;
  let sourceCapsuleId;
  let attachmentId;
  let blobId;
  let gateway;
  let socket;
  let verifyServer;

  try {
    const user = await pool.query(
      "INSERT INTO users (email_address, created_at, updated_at) VALUES ($1, NOW(), NOW()) RETURNING id",
      [`gateway-media-${suffix}@example.test`]
    );
    userId = user.rows[0].id;
    const capsules = await pool.query(
      "INSERT INTO capsules (title, message, draft, user_id, lock_version, created_at, updated_at) VALUES ($1, $2, TRUE, $3, 0, NOW(), NOW()), ($4, $2, TRUE, $3, 0, NOW(), NOW()) RETURNING id",
      ["Gateway media target", "Hello", userId, "Gateway media source"]
    );
    [capsuleId, sourceCapsuleId] = capsules.rows.map((row) => row.id);
    const blob = await pool.query(
      "INSERT INTO active_storage_blobs (key, filename, content_type, metadata, service_name, byte_size, checksum, created_at) VALUES ($1, 'image.png', 'image/png', '{}', 'test', 1, 'checksum', NOW()) RETURNING id",
      [`gateway-media-${suffix}`]
    );
    blobId = blob.rows[0].id;
    const attachment = await pool.query(
      "INSERT INTO active_storage_attachments (name, record_type, record_id, blob_id, created_at) VALUES ('images', 'Capsule', $1, $2, NOW()) RETURNING id",
      [sourceCapsuleId, blobId]
    );
    attachmentId = attachment.rows[0].id;
    verifyServer = createServer((request, response) => {
      if (request.method !== "POST" || request.url !== "/api/collaboration/verify") return response.writeHead(404).end();
      let body = "";
      request.on("data", (chunk) => { body += chunk; });
      request.on("end", () => {
        if (JSON.parse(body).token !== "media-token") return response.writeHead(404).end();
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ user_id: userId, capsule_id: capsuleId }));
      });
    });
    const verifyPort = await listen(verifyServer);
    gateway = await startGateway({
      production: false, origin: undefined, host: "127.0.0.1", port: 0,
      verifyUrl: `http://127.0.0.1:${verifyPort}/api/collaboration/verify`, verifyTimeoutMs: 5000, authTimeoutMs: 5000,
      maxUpdateBytes: 256 * 1024, maxStateBytes: 1024 * 1024, maxMessageBytes: 1024 * 1024,
      maxUpdatesPerWindow: 30, rateWindowMs: 10_000, databaseConfig: { connectionString: databaseUrl }
    });
    const port = gateway.server.address().port;
    socket = new WebSocket(`ws://127.0.0.1:${port}/collaboration`);
    await new Promise((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
    const syncPromise = nextMessage(socket);
    socket.send(JSON.stringify({ type: "auth", token: "media-token", protocol: 2 }));
    const sync = await syncPromise;
    const document = new Y.Doc();
    Y.applyUpdate(document, Buffer.from(sync.state, "base64"));
    const vector = Y.encodeStateVector(document);
    const block = new Y.Map();
    for (const [key, value] of Object.entries({ kind: "image", x: 1, y: 1, width: 20, height: 20, rotation: 0, z: 2, visible: true, attachment_id: Number(attachmentId) })) block.set(key, value);
    document.getMap("poster").get("blocks").set("foreign-image", block);
    const update = Y.encodeStateAsUpdate(document, vector);
    document.destroy();
    const rejected = nextMessage(socket);
    socket.send(JSON.stringify({ type: "update", id: "foreign-media", update: Buffer.from(update).toString("base64") }));
    assert.deepEqual(await rejected, { type: "error", message: "Invalid poster update" });
    const persisted = await pool.query("SELECT revision FROM capsule_collaboration_documents WHERE capsule_id = $1", [capsuleId]);
    assert.equal(Number(persisted.rows[0].revision), 0);
  } finally {
    socket?.terminate();
    await gateway?.close();
    await new Promise((resolve) => verifyServer?.close(resolve) ?? resolve());
    if (attachmentId) await pool.query("DELETE FROM active_storage_attachments WHERE id = $1", [attachmentId]);
    if (blobId) await pool.query("DELETE FROM active_storage_blobs WHERE id = $1", [blobId]);
    if (sourceCapsuleId) await pool.query("DELETE FROM capsules WHERE id = $1", [sourceCapsuleId]);
    if (capsuleId) await pool.query("DELETE FROM capsules WHERE id = $1", [capsuleId]);
    if (userId) await pool.query("DELETE FROM users WHERE id = $1", [userId]);
    await pool.end();
  }
});

test("Postgres-backed gateway allows duplicate tabs but releases collaborator leases", { skip: !databaseUrl }, async () => {
  const pool = new Pool({ connectionString: databaseUrl });
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const userIds = [];
  const sockets = [];
  let capsuleId;
  let gateway;
  let verifyServer;

  async function connect(port, token) {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/collaboration`);
    sockets.push(socket);
    await new Promise((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
    const response = nextMessage(socket);
    socket.send(JSON.stringify({ type: "auth", token, protocol: 2 }));
    return { socket, response: await response };
  }

  try {
    for (const name of ["owner", "one", "two", "three", "four"]) {
      const user = await pool.query(
        "INSERT INTO users (email_address, created_at, updated_at) VALUES ($1, NOW(), NOW()) RETURNING id",
        [`gateway-capacity-${name}-${suffix}@example.test`]
      );
      userIds.push(user.rows[0].id);
    }
    const [ownerId, ...editorIds] = userIds;
    const capsule = await pool.query(
      "INSERT INTO capsules (title, message, draft, user_id, lock_version, created_at, updated_at) VALUES ($1, $2, TRUE, $3, 0, NOW(), NOW()) RETURNING id",
      ["Gateway capacity test", "Hello", ownerId]
    );
    capsuleId = capsule.rows[0].id;
    for (const userId of editorIds) {
      await pool.query("INSERT INTO capsule_editors (capsule_id, user_id) VALUES ($1, $2)", [capsuleId, userId]);
    }

    const tokenUsers = new Map(userIds.map((userId, index) => [`capacity-${index}`, userId]));
    verifyServer = createServer((request, response) => {
      if (request.method !== "POST" || request.url !== "/api/collaboration/verify") return response.writeHead(404).end();
      let body = "";
      request.on("data", (chunk) => { body += chunk; });
      request.on("end", () => {
        const userId = tokenUsers.get(JSON.parse(body).token);
        if (!userId) return response.writeHead(404).end();
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ user_id: userId, capsule_id: capsuleId }));
      });
    });
    const verifyPort = await listen(verifyServer);
    gateway = await startGateway({
      production: false,
      origin: undefined,
      host: "127.0.0.1",
      port: 0,
      verifyUrl: `http://127.0.0.1:${verifyPort}/api/collaboration/verify`,
      verifyTimeoutMs: 5000,
      authTimeoutMs: 5000,
      maxUpdateBytes: 256 * 1024,
      maxStateBytes: 1024 * 1024,
      maxMessageBytes: 1024 * 1024,
      maxUpdatesPerWindow: 30,
      rateWindowMs: 10_000,
      databaseConfig: { connectionString: databaseUrl }
    });

    const port = gateway.server.address().port;
    const owner = await connect(port, "capacity-0");
    const first = await connect(port, "capacity-1");
    const second = await connect(port, "capacity-2");
    const third = await connect(port, "capacity-3");
    for (const client of [owner, first, second, third]) {
      assert.equal(client.response.type, "sync");
      assert.equal(client.response.protocol, 2);
    }

    const rejected = await connect(port, "capacity-4");
    assert.deepEqual(rejected.response, { type: "error", message: "This capsule already has three collaborators" });

    // Another tab for the same account fits even while all three collaborator slots are used.
    const firstTab = await connect(port, "capacity-1");
    assert.equal(firstTab.response.type, "sync");

    // Closing every tab for one account frees its database-backed lease slot.
    const firstClosed = Promise.all([first.socket, firstTab.socket].map((socket) => new Promise((resolve) => socket.once("close", resolve))));
    first.socket.terminate();
    firstTab.socket.terminate();
    await firstClosed;
    await new Promise((resolve, reject) => {
      const deadline = Date.now() + 2_000;
      const poll = async () => {
        const leases = await pool.query("SELECT 1 FROM capsule_editor_leases WHERE capsule_id = $1 AND user_id = $2", [capsuleId, editorIds[0]]);
        if (leases.rowCount === 0) return resolve();
        if (Date.now() >= deadline) return reject(new Error("collaborator leases were not released"));
        setTimeout(() => poll().catch(reject), 20);
      };
      poll().catch(reject);
    });
    const fourth = await connect(port, "capacity-4");
    assert.equal(fourth.response.type, "sync");
    const active = await pool.query("SELECT DISTINCT user_id FROM capsule_editor_leases WHERE capsule_id = $1 AND expires_at > NOW() AND user_id <> $2", [capsuleId, ownerId]);
    assert.deepEqual(active.rows.map((row) => String(row.user_id)).sort(), editorIds.slice(1).map(String).sort());
  } finally {
    for (const socket of sockets) socket.terminate();
    await gateway?.close();
    await new Promise((resolve) => verifyServer?.close(resolve) ?? resolve());
    if (capsuleId) await pool.query("DELETE FROM capsules WHERE id = $1", [capsuleId]);
    for (const userId of userIds) await pool.query("DELETE FROM users WHERE id = $1", [userId]);
    await pool.end();
  }
});
