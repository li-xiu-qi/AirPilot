// 零依赖 RFC 6455 WebSocket 客户端（基于 Node 原生 http/https 与 OpenSSL）。
// 供实时语音前台在纯 Node 子进程中使用：可完整读取握手非 101 响应的状态码（如 429）与 retry-after 头。
const http = require("node:http");
const https = require("node:https");
const crypto = require("node:crypto");
const { EventEmitter } = require("node:events");

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function encodeFrame(opcode, payload, mask = true) {
  const len = payload.length;
  let headerLen = 2;
  if (len >= 126 && len <= 65535) headerLen += 2;
  else if (len > 65535) headerLen += 8;
  if (mask) headerLen += 4;
  const buf = Buffer.alloc(headerLen + len);
  buf[0] = 0x80 | (opcode & 0x0f);
  let off = 2;
  if (len < 126) buf[1] = len;
  else if (len <= 65535) {
    buf[1] = 126;
    buf.writeUInt16BE(len, 2);
    off = 4;
  } else {
    buf[1] = 127;
    buf.writeBigUInt64BE(BigInt(len), 2);
    off = 10;
  }
  if (mask) {
    buf[1] |= 0x80;
    const key = crypto.randomBytes(4);
    key.copy(buf, off);
    off += 4;
    for (let i = 0; i < len; i++) buf[off + i] = payload[i] ^ key[i & 3];
  } else {
    payload.copy(buf, off);
  }
  return buf;
}

class RtWebSocket extends EventEmitter {
  constructor(url, protocols = [], options = {}) {
    super();
    this.url = url;
    this.protocols = Array.isArray(protocols) ? protocols : [protocols];
    this.options = options;
    this.maxPayload = Number(options.maxPayload) || 32 * 1024 * 1024;
    this.handshakeTimeout = Number(options.handshakeTimeout) || 20000;
    this.readyState = 0; // 0 CONNECTING, 1 OPEN, 2 CLOSING, 3 CLOSED
    this._buf = Buffer.alloc(0);
    this._fragOpcode = 0;
    this._frags = [];
    this._fragBytes = 0;
    this._closeSent = false;
    this._closeEmitted = false;
    this._errorEmitted = false;
    this._sock = null;
    this._connect();
  }

  _connect() {
    const u = new URL(this.url);
    const isTls = u.protocol === "wss:";
    const key = crypto.randomBytes(16).toString("base64");
    const expectedAccept = crypto
      .createHash("sha1")
      .update(key + GUID)
      .digest("base64");
    const headers = {
      Connection: "Upgrade",
      Upgrade: "websocket",
      "Sec-WebSocket-Key": key,
      "Sec-WebSocket-Version": "13",
      ...(this.protocols.length ? { "Sec-WebSocket-Protocol": this.protocols.join(", ") } : {}),
      ...(this.options.headers || {}),
    };
    const transport = isTls ? https : http;
    const req = transport.request({
      protocol: isTls ? "https:" : "http:",
      hostname: u.hostname,
      port: u.port || (isTls ? 443 : 80),
      path: u.pathname + u.search,
      headers,
      rejectUnauthorized: this.options.rejectUnauthorized !== false,
    });
    this._req = req;

    this._timer = setTimeout(() => {
      if (this.readyState !== 0) return;
      this._fail(new Error("WebSocket 握手超时"));
      req.destroy();
      this._sock?.destroy();
    }, this.handshakeTimeout);

    req.on("response", (res) => {
      // 非 101 的 HTTP 响应（如 429 并发上限、401 鉴权失败）：收集少量正文后抛给上层读状态码与头
      const chunks = [];
      let total = 0;
      res.on("data", (c) => {
        if (total < 65536) {
          chunks.push(c);
          total += c.length;
        }
      });
      const done = () => {
        clearTimeout(this._timer);
        this.readyState = 3;
        if (!this._closeEmitted) {
          this._closeEmitted = true;
          this.emit("unexpected-response", res.statusCode || 0, res.headers || {}, Buffer.concat(chunks).toString("utf8"));
        }
        res.resume();
        req.destroy();
      };
      res.on("end", done);
      res.on("error", done);
    });

    req.on("upgrade", (res, socket, head) => {
      clearTimeout(this._timer);
      const accept = String(res.headers["sec-websocket-accept"] || "").trim();
      if (res.statusCode !== 101 || accept !== expectedAccept) {
        this._fail(new Error("WebSocket 握手校验失败 HTTP " + res.statusCode));
        socket.destroy();
        return;
      }
      this._sock = socket;
      socket.setNoDelay(true);
      socket.on("data", (chunk) => this._onData(chunk));
      socket.on("error", (err) => this._fail(err));
      socket.on("close", () => this._onSocketClose());
      socket.on("end", () => {
        try {
          socket.end();
        } catch {}
      });
      this.readyState = 1;
      this.emit("open");
      if (head && head.length) this._onData(head);
    });

    req.on("error", (err) => {
      clearTimeout(this._timer);
      this._fail(err);
      this._onSocketClose();
    });
    req.end();
  }

  _fail(err) {
    if (!this._errorEmitted) {
      this._errorEmitted = true;
      this.emit("error", err);
    }
  }

  _onSocketClose() {
    clearTimeout(this._timer);
    clearTimeout(this._closeTimer);
    const wasOpen = this.readyState === 1 || this.readyState === 2;
    this.readyState = 3;
    if (!this._closeEmitted) {
      this._closeEmitted = true;
      this.emit("close", this._closeCode || (wasOpen ? 1006 : 1006), this._closeReason || "");
    }
  }

  _onData(chunk) {
    this._buf = this._buf.length ? Buffer.concat([this._buf, chunk]) : chunk;
    while (true) {
      const b = this._buf;
      if (b.length < 2) return;
      const fin = !!(b[0] & 0x80);
      const opcode = b[0] & 0x0f;
      const masked = !!(b[1] & 0x80);
      let len = b[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (b.length < off + 2) return;
        len = b.readUInt16BE(off);
        off += 2;
      } else if (len === 127) {
        if (b.length < off + 8) return;
        const big = b.readBigUInt64BE(off);
        if (big > BigInt(this.maxPayload)) {
          this.terminate();
          return;
        }
        len = Number(big);
        off += 8;
      }
      const total = off + (masked ? 4 : 0) + len;
      if (len > this.maxPayload) {
        this.terminate();
        return;
      }
      if (b.length < total) return;
      let payload;
      if (masked) {
        const mask = b.subarray(off, off + 4);
        off += 4;
        payload = Buffer.from(b.subarray(off, off + len));
        for (let i = 0; i < len; i++) payload[i] ^= mask[i & 3];
      } else {
        payload = Buffer.from(b.subarray(off, off + len));
      }
      this._buf = b.subarray(total);
      this._handleFrame(fin, opcode, payload);
    }
  }

  _handleFrame(fin, opcode, payload) {
    if (opcode === 8) {
      if (payload.length >= 2) {
        this._closeCode = payload.readUInt16BE(0);
        this._closeReason = payload.subarray(2).toString("utf8");
      }
      if (!this._closeSent) {
        try {
          this._sock?.write(encodeFrame(8, payload.subarray(0, 125), true));
        } catch {}
      }
      this._closeSent = true;
      try {
        this._sock?.end();
      } catch {}
      // 若对端不及时关闭 TCP，兜底销毁
      this._closeTimer = setTimeout(() => this.terminate(), 800);
      this._closeTimer.unref?.();
      return;
    }
    if (opcode === 9) {
      if (this.readyState === 1) {
        try {
          this._sock?.write(encodeFrame(10, payload, true));
        } catch {}
      }
      return;
    }
    if (opcode === 10) {
      this.emit("pong", payload);
      return;
    }
    if (opcode === 1 || opcode === 2) {
      if (!fin) {
        this._fragOpcode = opcode;
        this._frags = [payload];
        this._fragBytes = payload.length;
        return;
      }
      this.emit("message", opcode === 1 ? payload.toString("utf8") : payload, opcode === 2);
      return;
    }
    if (opcode === 0 && this._fragOpcode) {
      this._frags.push(payload);
      this._fragBytes += payload.length;
      if (this._fragBytes > this.maxPayload) {
        this.terminate();
        return;
      }
      if (fin) {
        const full = Buffer.concat(this._frags, this._fragBytes);
        const op = this._fragOpcode;
        this._fragOpcode = 0;
        this._frags = [];
        this._fragBytes = 0;
        this.emit("message", op === 1 ? full.toString("utf8") : full, op === 2);
      }
    }
  }

  send(data) {
    if (this.readyState !== 1 || !this._sock) return false;
    const payload = Buffer.isBuffer(data) ? data : Buffer.from(String(data), "utf8");
    try {
      this._sock.write(encodeFrame(1, payload, true));
      return true;
    } catch {
      return false;
    }
  }

  ping(payload = Buffer.alloc(0)) {
    if (this.readyState !== 1 || !this._sock) return;
    this._sock.write(encodeFrame(9, Buffer.from(payload), true));
  }

  close(code = 1000, reason = "") {
    if (this.readyState === 3) return;
    if (this.readyState === 0) {
      this.terminate();
      return;
    }
    this.readyState = 2;
    if (!this._closeSent) {
      this._closeSent = true;
      const r = Buffer.from(String(reason || ""), "utf8").subarray(0, 123);
      const p = Buffer.alloc(2 + r.length);
      p.writeUInt16BE(code, 0);
      r.copy(p, 2);
      try {
        this._sock?.write(encodeFrame(8, p, true));
      } catch {}
    }
    this._closeTimer = setTimeout(() => this.terminate(), 1000);
    this._closeTimer.unref?.();
  }

  terminate() {
    clearTimeout(this._timer);
    clearTimeout(this._closeTimer);
    this.readyState = 3;
    try {
      this._sock?.destroy();
    } catch {}
    try {
      this._req?.destroy();
    } catch {}
    this._onSocketClose();
  }
}

module.exports = { RtWebSocket, encodeFrame };
