import assert from "node:assert/strict";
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
    socket.send(JSON.stringify({ type: "auth", token: "test-token" }));
    const sync = await syncPromise;
    assert.equal(sync.type, "sync");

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
    restored.destroy();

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
    assert.deepEqual(await rejected, { type: "error", message: "Collaboration access was revoked" });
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
