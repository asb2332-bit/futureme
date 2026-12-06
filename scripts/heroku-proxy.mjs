import http from "node:http";
import net from "node:net";

const port = Number(process.env.PORT);
if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("PORT must be a valid port");

const railsPort = Number(process.env.RAILS_PORT || 3000);
const collaborationPort = Number(process.env.COLLABORATION_PORT || 3001);

const server = http.createServer((request, response) => {
  const upstream = http.request({ host: "127.0.0.1", port: railsPort, path: request.url, method: request.method, headers: request.headers }, (upstreamResponse) => {
    response.writeHead(upstreamResponse.statusCode || 502, upstreamResponse.headers);
    upstreamResponse.pipe(response);
  });
  upstream.on("error", () => { if (!response.headersSent) response.writeHead(502); response.end("Application is starting."); });
  request.pipe(upstream);
});

server.on("upgrade", (request, socket, head) => {
  if (new URL(request.url, "http://localhost").pathname !== "/collaboration") return socket.destroy();
  const upstream = net.connect(collaborationPort, "127.0.0.1", () => {
    upstream.write(`${request.method} ${request.url} HTTP/${request.httpVersion}\r\n`);
    for (const [name, value] of Object.entries(request.headers)) upstream.write(`${name}: ${value}\r\n`);
    upstream.write("\r\n");
    if (head.length) upstream.write(head);
    socket.pipe(upstream).pipe(socket);
  });
  upstream.on("error", () => socket.destroy());
  socket.on("error", () => upstream.destroy());
});

server.listen(port, "0.0.0.0");
