// WebSocket el sıkışması, kalıcı veri ve kapanma denemesi için küçük sunucu.
const http = require("node:http");
const { createHash } = require("node:crypto");
if (process.env.COK) throw new Error("bilerek çöktü");
const server = http.createServer((request, response) => response.end(`docker-${process.env.SURUM ?? "yok"}`));
server.on("upgrade", (request, socket) => {
  const accept = createHash("sha1").update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
  socket.end(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
});
server.listen(process.env.PORT, "0.0.0.0");
