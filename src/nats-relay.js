const http = require("http");
const net = require("net");
const crypto = require("crypto");
const url = require("url");

function encodeFrame(opcode, payload = Buffer.alloc(0)) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x80 | (opcode & 0x0f), len]);
  } else if (len <= 65535) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

class FrameParser {
  constructor(onFrame) {
    this.onFrame = onFrame;
    this.buffer = Buffer.alloc(0);
  }

  push(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buffer.length < offset + 2) return;
        payloadLen = this.buffer.readUInt16BE(offset);
        offset += 2;
      } else if (payloadLen === 127) {
        if (this.buffer.length < offset + 8) return;
        payloadLen = Number(this.buffer.readBigUInt64BE(offset));
        offset += 8;
      }

      let maskKey = null;
      if (masked) {
        if (this.buffer.length < offset + 4) return;
        maskKey = this.buffer.subarray(offset, offset + 4);
        offset += 4;
      }

      if (this.buffer.length < offset + payloadLen) return;

      const payload = Buffer.from(this.buffer.subarray(offset, offset + payloadLen));
      if (masked && maskKey) {
        for (let i = 0; i < payload.length; i++) {
          payload[i] ^= maskKey[i % 4];
        }
      }

      this.buffer = this.buffer.subarray(offset + payloadLen);
      this.onFrame(opcode, payload);
    }
  }
}

class NatsRelay {
  constructor(defaultTarget = "127.0.0.1:4222") {
    this.defaultTarget = defaultTarget;
    this.server = null;
    this.port = 0;
    this.activeSockets = new Set();
    this.startPromise = null;
  }

  get baseUrl() {
    return this.port ? `ws://127.0.0.1:${this.port}/nats-proxy` : "";
  }

  async ensureStarted() {
    if (this.server && this.port) return this.baseUrl;
    if (this.startPromise) return this.startPromise;

    this.startPromise = new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => { // nosemgrep: problem-based-packs.insecure-transport.js-node.using-http-server.using-http-server - loopback-only development bridge
        if (req.url === "/healthz") {
          res.writeHead(200, { "Content-Type": "text/plain" });
          res.end("ok\n");
          return;
        }
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end("NATS WebSocket-to-TCP Relay. Connect via WebSocket.\n");
      });

      server.on("upgrade", (req, wsSocket, head) => {
        const parsed = url.parse(req.url, true);
        let target = parsed.query.target || this.defaultTarget;
        if (!target.includes(":")) target += ":4222";
        const lastColon = target.lastIndexOf(":");
        const host = target.slice(0, lastColon).replace(/^\[|\]$/g, "");
        const port = parseInt(target.slice(lastColon + 1), 10);

        const key = req.headers["sec-websocket-key"];
        if (!key || !host || !Number.isFinite(port)) {
          wsSocket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
          wsSocket.destroy();
          return;
        }

        this.activeSockets.add(wsSocket);

        const tcpSocket = net.connect(port, host, () => {
          this.activeSockets.add(tcpSocket);
          const accept = crypto
            .createHash("sha1")
            .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
            .digest("base64");

          const response = [
            "HTTP/1.1 101 Switching Protocols",
            "Upgrade: websocket",
            "Connection: Upgrade",
            `Sec-WebSocket-Accept: ${accept}`,
            "\r\n",
          ].join("\r\n");

          wsSocket.write(response);

          const parser = new FrameParser((opcode, payload) => {
            if (opcode === 0x1 || opcode === 0x2 || opcode === 0x0) {
              if (!tcpSocket.destroyed) tcpSocket.write(payload);
            } else if (opcode === 0x8) {
              if (!wsSocket.destroyed) wsSocket.end(encodeFrame(0x8));
              if (!tcpSocket.destroyed) tcpSocket.end();
            } else if (opcode === 0x9) {
              if (!wsSocket.destroyed) wsSocket.write(encodeFrame(0xA, payload));
            }
          });

          if (head && head.length) parser.push(head);

          wsSocket.on("data", chunk => parser.push(chunk));
          tcpSocket.on("data", chunk => {
            if (!wsSocket.destroyed) wsSocket.write(encodeFrame(0x2, chunk));
          });
        });

        const cleanup = () => {
          this.activeSockets.delete(wsSocket);
          this.activeSockets.delete(tcpSocket);
          if (!wsSocket.destroyed) wsSocket.destroy();
          if (!tcpSocket.destroyed) tcpSocket.destroy();
        };

        tcpSocket.on("error", () => cleanup());
        tcpSocket.on("close", () => cleanup());
        wsSocket.on("error", () => cleanup());
        wsSocket.on("close", () => cleanup());
      });

      server.on("error", err => {
        this.startPromise = null;
        reject(err);
      });

      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        this.server = server;
        this.port = typeof addr === "object" && addr ? addr.port : 0;
        resolve(this.baseUrl);
      });
    });

    return this.startPromise;
  }

  stop() {
    for (const sock of this.activeSockets) {
      try {
        sock.destroy();
      } catch (_) {}
    }
    this.activeSockets.clear();
    if (this.server) {
      try {
        this.server.close();
      } catch (_) {}
      this.server = null;
    }
    this.port = 0;
    this.startPromise = null;
  }
}

module.exports = {
  NatsRelay,
};
