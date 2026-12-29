import http from "node:http";
import https from "node:https";
import { createHash, randomBytes } from "node:crypto";

// src/ws.ts
/**
* Minimal RFC 6455 WebSocket client for authenticated Host-to-Host requests.
* Only text messages, ping, pong, and close frames are needed by the multi-host
* hub; permessage-deflate is never offered, so the peer keeps frames uncompressed.
*/
const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const OPCODE = {
	continuation: 0,
	text: 1,
	binary: 2,
	close: 8,
	ping: 9,
	pong: 10
};
function openWebSocket(target, options = {}) {
	const url = target instanceof URL ? target : new URL(target);
	const secure = url.protocol === "https:" || url.protocol === "wss:";
	const transport = secure ? https : http;
	const key = randomBytes(16).toString("base64");
	const timeoutMs = options.timeoutMs ?? 1e4;
	const signal = options.signal;
	return new Promise((resolve, reject) => {
		let settled = false;
		let timer;
		let request;
		const onAbort = () => {
			const error = /* @__PURE__ */ new Error("WebSocket handshake aborted");
			error.name = "AbortError";
			fail(error);
			request?.destroy();
		};
		const fail = (error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			reject(error);
		};
		if (signal?.aborted) {
			fail(Object.assign(/* @__PURE__ */ new Error("WebSocket handshake aborted"), { name: "AbortError" }));
			return;
		}
		signal?.addEventListener("abort", onAbort, { once: true });
		timer = setTimeout(() => {
			fail(/* @__PURE__ */ new Error("WebSocket handshake timed out"));
			request?.destroy();
		}, timeoutMs);
		request = transport.request({
			protocol: secure ? "https:" : "http:",
			hostname: url.hostname,
			port: url.port || (secure ? 443 : 80),
			path: `${url.pathname}${url.search}`,
			method: "GET",
			agent: false,
			headers: {
				...options.headers ?? {},
				Connection: "Upgrade",
				Upgrade: "websocket",
				"Sec-WebSocket-Key": key,
				"Sec-WebSocket-Version": "13"
			}
		});
		request.on("upgrade", (response, socket, head) => {
			if (settled) {
				socket.destroy();
				return;
			}
			const accept = response.headers["sec-websocket-accept"];
			const expected = createHash("sha1").update(`${key}${GUID}`).digest("base64");
			if (response.statusCode !== 101 || accept !== expected) {
				socket.destroy();
				const error = Object.assign(/* @__PURE__ */ new Error(`WebSocket upgrade refused: HTTP ${response.statusCode}`), {
					statusCode: response.statusCode,
					responseHeaders: response.headers
				});
				fail(error);
				return;
			}
			settled = true;
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			resolve(new ClientWebSocket(socket, head));
		});
		request.on("response", (response) => {
			response.resume();
			const error = Object.assign(/* @__PURE__ */ new Error(`WebSocket upgrade refused: HTTP ${response.statusCode}`), {
				statusCode: response.statusCode,
				responseHeaders: response.headers
			});
			fail(error);
		});
		request.on("error", (error) => fail(error));
		request.end();
	});
}
/** One connected client socket that emits text messages and close events. */
var ClientWebSocket = class {
	socket;
	buffer;
	fragments;
	fragmentOpcode;
	closed;
	listeners;
	constructor(socket, head) {
		this.socket = socket;
		this.buffer = Buffer.isBuffer(head) && head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
		this.fragments = [];
		this.fragmentOpcode = 0;
		this.closed = false;
		this.listeners = /* @__PURE__ */ new Map();
		socket.on("data", (chunk) => {
			this.buffer = this.buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.buffer, chunk]);
			this.drain();
		});
		socket.on("close", () => this.finish());
		socket.on("end", () => this.finish());
		socket.on("error", (error) => {
			this.emit("error", error);
			this.finish();
		});
		queueMicrotask(() => this.drain());
	}
	on(event, handler) {
		let set = this.listeners.get(event);
		if (set === void 0) {
			set = /* @__PURE__ */ new Set();
			this.listeners.set(event, set);
		}
		set.add(handler);
		return () => {
			set.delete(handler);
		};
	}
	sendText(text) {
		if (this.closed) throw new Error("WebSocket is closed");
		this.writeFrame(OPCODE.text, Buffer.from(text, "utf8"));
	}
	close() {
		if (this.closed) return;
		try {
			this.writeFrame(OPCODE.close, Buffer.alloc(0));
		} catch {}
		try {
			this.socket.end();
		} catch {}
		this.finish();
	}
	finish() {
		if (this.closed) return;
		this.closed = true;
		this.buffer = Buffer.alloc(0);
		this.fragments = [];
		this.emit("close");
	}
	emit(event, ...args) {
		const set = this.listeners.get(event);
		if (set === void 0) return;
		for (const handler of [...set]) try {
			handler(...args);
		} catch {}
	}
	writeFrame(opcode, payload) {
		if (this.socket.destroyed) throw new Error("WebSocket is closed");
		const length = payload.length;
		let header;
		if (length < 126) header = Buffer.from([128 | opcode, 128 | length]);
		else if (length < 65536) {
			header = Buffer.alloc(4);
			header[0] = 128 | opcode;
			header[1] = 254;
			header.writeUInt16BE(length, 2);
		} else {
			header = Buffer.alloc(10);
			header[0] = 128 | opcode;
			header[1] = 255;
			header.writeBigUInt64BE(BigInt(length), 2);
		}
		const mask = randomBytes(4);
		const masked = Buffer.allocUnsafe(length);
		for (let index = 0; index < length; index += 1) masked[index] = (payload[index] ?? 0) ^ (mask[index & 3] ?? 0);
		this.socket.write(Buffer.concat([
			header,
			mask,
			masked
		]));
	}
	drain() {
		if (this.closed) return;
		for (;;) {
			const buffer = this.buffer;
			if (buffer.length < 2) return;
			const first = buffer[0] ?? 0;
			const second = buffer[1] ?? 0;
			const fin = (first & 128) !== 0;
			const opcode = first & 15;
			const masked = (second & 128) !== 0;
			let length = second & 127;
			let offset = 2;
			if (length === 126) {
				if (buffer.length < 4) return;
				length = buffer.readUInt16BE(2);
				offset = 4;
			} else if (length === 127) {
				if (buffer.length < 10) return;
				const wide = buffer.readBigUInt64BE(2);
				if (wide > BigInt(Number.MAX_SAFE_INTEGER)) {
					this.close();
					return;
				}
				length = Number(wide);
				offset = 10;
			}
			let maskKey;
			if (masked) {
				if (buffer.length < offset + 4) return;
				maskKey = buffer.subarray(offset, offset + 4);
				offset += 4;
			}
			if (buffer.length < offset + length) return;
			const payload = Buffer.from(buffer.subarray(offset, offset + length));
			if (maskKey !== void 0) for (let index = 0; index < payload.length; index += 1) payload[index] = (payload[index] ?? 0) ^ (maskKey[index & 3] ?? 0);
			this.buffer = buffer.subarray(offset + length);
			this.handleFrame(fin, opcode, payload);
			if (this.closed) return;
		}
	}
	handleFrame(fin, opcode, payload) {
		if (opcode === OPCODE.ping) {
			try {
				this.writeFrame(OPCODE.pong, payload);
			} catch {}
			return;
		}
		if (opcode === OPCODE.pong) return;
		if (opcode === OPCODE.close) {
			try {
				this.writeFrame(OPCODE.close, Buffer.alloc(0));
			} catch {}
			try {
				this.socket.end();
			} catch {}
			this.finish();
			return;
		}
		if (opcode === OPCODE.text || opcode === OPCODE.binary) {
			if (fin) {
				this.fragments = [];
				this.fragmentOpcode = 0;
				if (opcode === OPCODE.text) this.emit("message", payload.toString("utf8"));
				return;
			}
			this.fragmentOpcode = opcode;
			this.fragments = [payload];
			return;
		}
		if (opcode === OPCODE.continuation && this.fragmentOpcode !== 0) {
			this.fragments.push(payload);
			if (!fin) return;
			const combined = Buffer.concat(this.fragments);
			const kind = this.fragmentOpcode;
			this.fragments = [];
			this.fragmentOpcode = 0;
			if (kind === OPCODE.text) this.emit("message", combined.toString("utf8"));
		}
	}
};

export { ClientWebSocket, openWebSocket };