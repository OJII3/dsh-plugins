import { randomUUID } from "node:crypto";
import { openWebSocket } from "./websocket.js";
import { REMOTE_STREAM_MUX_PATH } from "../protocol/wire.js";
import { HostError, toHostError } from "../protocol/errors.js";

// src/remote-host/api.ts
function normalizeBaseUrl(raw) {
	if (typeof raw !== "string") return { error: "url" };
	const text = raw.trim();
	if (text === "" || text.length > 2048) return { error: "url" };
	let url;
	try {
		url = new URL(text);
	} catch {
		return { error: "url" };
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") return { error: "url" };
	if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") return { error: "url" };
	const path = url.pathname.replace(/\/+$/, "");
	return { value: `${url.origin}${path}` };
}
function normalizeDshToken(raw) {
	if (typeof raw !== "string") return { error: "token" };
	const text = raw.trim();
	if (text === "" || text.length > 4096) return { error: "token" };
	if (/[\s\u0000-\u001f\u007f]/.test(text)) return { error: "token" };
	return { value: text };
}
/**
* Accepts either a bare DSH token or a DSH sign-in URL carrying a single
* `token` query parameter. A sign-in URL also yields its base URL.
*/
function parseDshAuthInput(raw) {
	if (typeof raw !== "string") return { error: "token" };
	const text = raw.trim();
	if (text === "" || text.length > 4096) return { error: "token" };
	if (/[\s\u0000-\u001f\u007f]/.test(text)) return { error: "token" };
	if (/^https?:\/\//i.test(text)) {
		let url;
		try {
			url = new URL(text);
		} catch {
			return { error: "url" };
		}
		if (url.protocol !== "http:" && url.protocol !== "https:") return { error: "url" };
		if (url.username !== "" || url.password !== "" || url.hash !== "") return { error: "url" };
		const tokens = url.searchParams.getAll("token");
		if (tokens.length !== 1) return { error: "url" };
		const normalized = normalizeDshToken(tokens[0]);
		if ("error" in normalized) return { error: "url" };
		let path = url.pathname.replace(/\/+$/, "");
		if (path === "/connect") path = "";
		else if (path.endsWith("/connect")) path = path.slice(0, -8);
		const base = normalizeBaseUrl(`${url.origin}${path}`);
		if ("error" in base) return { error: "url" };
		return {
			dshToken: normalized.value,
			url: base.value
		};
	}
	if (/^[a-z][a-z0-9+.-]*:/i.test(text)) return { error: "url" };
	const normalized = normalizeDshToken(text);
	if ("error" in normalized) return { error: "token" };
	return { dshToken: normalized.value };
}
function parseAuthToken(raw) {
	if (typeof raw !== "string") return { error: "token" };
	const text = raw.trim();
	if (text === "" || text.length > 4096) return { error: "token" };
	if (/[\u0000-\u001f\u007f]/.test(text)) return { error: "token" };
	let dshToken = "";
	let accessId = "";
	let accessSecret = "";
	for (const part of text.split(/\s+/)) if (part.includes(":")) {
		const index = part.indexOf(":");
		const id = part.slice(0, index);
		const secret = part.slice(index + 1);
		if (id === "" || secret === "" || accessId !== "") return { error: "token" };
		accessId = id;
		accessSecret = secret;
	} else if (dshToken === "") dshToken = part;
	else return { error: "token" };
	if (dshToken === "") return { error: "token" };
	return {
		dshToken,
		accessId,
		accessSecret
	};
}
function authorizationHeaders(auth) {
	if (typeof auth.accessToken !== "string" || auth.accessToken === "") return {};
	return { authorization: `Bearer ${auth.accessToken}` };
}
function joinUrl(base, path) {
	return `${base}/${path}`;
}
function muxUrl(base) {
	const url = new URL(joinUrl(base, REMOTE_STREAM_MUX_PATH.replace(/^\/+/, "")));
	url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
	return url.toString();
}
function sessionDeepLink(base, sessionId) {
	return `${base}/#session=${encodeURIComponent(sessionId)}`;
}
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function deadline(parent, ms) {
	const timeout = AbortSignal.timeout(ms);
	return parent === void 0 ? timeout : AbortSignal.any([parent, timeout]);
}
function isAccessChallengeParts(status, header) {
	if (status === 403 && header("cf-mitigated") === "challenge") return true;
	if (status >= 300 && status < 400) {
		const location = header("location") ?? "";
		if (/cloudflareaccess\.com/i.test(location)) return true;
	}
	if (status === 401) {
		const challenge = header("www-authenticate") ?? "";
		if (/cloudflare-access|resource_metadata|Bearer\s+realm="OAuth"/i.test(challenge)) return true;
	}
	return false;
}
function isAccessChallenge(response) {
	return isAccessChallengeParts(response.status, (name) => response.headers.get(name) ?? void 0);
}
function sentAccessToken(auth) {
	return typeof auth.accessToken === "string" && auth.accessToken !== "";
}
function readCookies(headers) {
	const entries = typeof headers.getSetCookie === "function" ? headers.getSetCookie() : [];
	const pairs = [];
	let expiresAt = 0;
	for (const entry of entries) {
		const [pair, ...attributes] = entry.split(";");
		if (pair === void 0 || !pair.includes("=")) continue;
		pairs.push(pair.trim());
		for (const attribute of attributes) {
			const index = attribute.indexOf("=");
			if (index === -1) continue;
			const name = attribute.slice(0, index).trim().toLowerCase();
			const value = attribute.slice(index + 1).trim();
			if (name === "max-age") {
				const seconds = Number(value);
				if (Number.isFinite(seconds)) expiresAt = Math.max(expiresAt, Date.now() + seconds * 1e3);
			} else if (name === "expires") {
				const time = Date.parse(value);
				if (Number.isFinite(time)) expiresAt = Math.max(expiresAt, time);
			}
		}
	}
	if (expiresAt === 0) expiresAt = Date.now() + 36e5;
	return {
		cookie: pairs.join("; "),
		expiresAt
	};
}
async function connectApi(base, auth, signal, fetchImpl = fetch, interactions = "none") {
	const url = new URL(joinUrl(base, "connect"));
	url.searchParams.set("token", auth.dshToken);
	url.searchParams.set("interactions", interactions);
	let response;
	try {
		response = await fetchImpl(url, {
			method: "GET",
			redirect: "manual",
			headers: {
				accept: "text/plain, */*",
				...authorizationHeaders(auth)
			},
			signal: deadline(signal, 1e4)
		});
	} catch (error) {
		throw toHostError(error);
	}
	if (isAccessChallenge(response)) {
		try {
			await response.body?.cancel();
		} catch {}
		throw new HostError("access-required", `HTTP ${response.status}`, { accessRefresh: sentAccessToken(auth) });
	}
	const cookies = readCookies(response.headers);
	if ((response.status === 200 || response.status === 302 || response.status === 303) && cookies.cookie !== "") {
		try {
			await response.body?.cancel();
		} catch {}
		return cookies;
	}
	let body = "";
	try {
		body = await response.text();
	} catch {}
	if (response.status === 400 || response.status === 401) throw new HostError("auth-failed", `HTTP ${response.status}`);
	if (response.status >= 300 && response.status < 400) {
		const location = response.headers.get("location") ?? "";
		throw new HostError("auth-failed", `redirect to ${location || "another page"}`);
	}
	throw new HostError(response.status === 403 ? "forbidden" : "http", `HTTP ${response.status}${body === "" ? "" : `: ${body.slice(0, 160).trim()}`}`);
}
async function exchangeDshSession(base, auth, signal, fetchImpl = fetch, interactions = "none") {
	const url = new URL(joinUrl(base, ""));
	url.searchParams.set("token", auth.dshToken);
	let response;
	try {
		response = await fetchImpl(url, {
			method: "GET",
			redirect: "manual",
			headers: {
				accept: "text/html, */*",
				...authorizationHeaders(auth)
			},
			signal: deadline(signal, 1e4)
		});
	} catch (error) {
		throw toHostError(error);
	}
	if (isAccessChallenge(response)) {
		try {
			await response.body?.cancel();
		} catch {}
		throw new HostError("access-required", `HTTP ${response.status}`, { accessRefresh: sentAccessToken(auth) });
	}
	const cookies = readCookies(response.headers);
	if ((response.status === 200 || response.status === 302 || response.status === 303) && cookies.cookie !== "") {
		try {
			await response.body?.cancel();
		} catch {}
		return cookies;
	}
	try {
		await response.body?.cancel();
	} catch {}
	return connectApi(base, auth, signal, fetchImpl, interactions);
}
async function rpcCall(base, auth, cookie, endpoint, args, signal, fetchImpl = fetch) {
	const rpcId = randomUUID();
	const body = JSON.stringify({
		type: "client-request",
		rpcId,
		method: endpoint,
		payload: { args }
	});
	let response;
	try {
		response = await fetchImpl(joinUrl(base, `api/${endpoint}`), {
			method: "POST",
			redirect: "manual",
			headers: {
				accept: "application/json",
				"content-type": "application/json",
				cookie,
				...authorizationHeaders(auth)
			},
			body,
			signal: deadline(signal, 15e3)
		});
	} catch (error) {
		throw toHostError(error);
	}
	if (isAccessChallenge(response)) {
		try {
			await response.body?.cancel();
		} catch {}
		throw new HostError("access-required", `HTTP ${response.status}`, { accessRefresh: sentAccessToken(auth) });
	}
	if (response.status === 401) {
		try {
			await response.body?.cancel();
		} catch {}
		throw new HostError("auth-failed", "HTTP 401", { refresh: true });
	}
	if (!response.ok) {
		let text = "";
		try {
			text = await response.text();
		} catch {}
		throw new HostError(response.status === 403 ? "forbidden" : "http", `HTTP ${response.status}${text === "" ? "" : `: ${text.slice(0, 160).trim()}`}`);
	}
	let envelope;
	try {
		envelope = await response.json();
	} catch (error) {
		throw new HostError("protocol", `response was not JSON: ${error instanceof Error ? error.message : String(error)}`);
	}
	if (envelope === null || typeof envelope !== "object" || !("type" in envelope) || envelope.type !== "server-response" || !("rpcId" in envelope) || envelope.rpcId !== rpcId) throw new HostError("protocol", "unexpected response envelope");
	const result = envelope.result;
	if (result === null || typeof result !== "object" || !("ok" in result) || typeof result.ok !== "boolean") throw new HostError("protocol", "missing result");
	if (!result.ok) {
		const error = "error" in result && isRecord(result.error) ? result.error : {};
		return {
			ok: false,
			error: {
				code: typeof error.code === "string" ? error.code : "",
				message: typeof error.message === "string" ? error.message : "",
				details: "details" in error ? error.details : {}
			}
		};
	}
	return {
		ok: true,
		value: "value" in result ? result.value : void 0
	};
}
async function apiCall(base, auth, cookie, endpoint, args, signal, fetchImpl = fetch) {
	const result = await rpcCall(base, auth, cookie, endpoint, args, signal, fetchImpl);
	if (!result.ok) throw new HostError("remote-error", [result.error.code, result.error.message].filter((value) => value !== "").join(": ") || "remote call failed");
	return result.value;
}
async function listSessions(base, auth, cookie, signal, fetchImpl = fetch) {
	const value = await apiCall(base, auth, cookie, "session/list", { _request: {} }, signal, fetchImpl);
	if (value === null || typeof value !== "object" || !("items" in value) || !Array.isArray(value.items)) throw new HostError("protocol", "session/list returned no items");
	return value.items;
}
async function followStream(base, auth, cookie, endpoint, args, signal) {
	let socket;
	try {
		socket = await openWebSocket(muxUrl(base), {
			headers: {
				...authorizationHeaders(auth),
				cookie
			},
			timeoutMs: 1e4,
			signal
		});
	} catch (error) {
		const record = error !== null && typeof error === "object" ? error : null;
		const rawStatus = record !== null && typeof record.statusCode === "number" ? record.statusCode : void 0;
		const message = error instanceof Error ? error.message : String(error);
		const messageStatus = /HTTP\s+(\d{3})/i.exec(message);
		const statusCode = rawStatus ?? (messageStatus !== null ? Number(messageStatus[1]) : void 0);
		if (statusCode !== void 0) {
			const rawHeaders = record !== null && record.responseHeaders !== null && typeof record.responseHeaders === "object" ? record.responseHeaders : null;
			const readHeader = (name) => {
				if (rawHeaders === null) return void 0;
				const value = rawHeaders[name.toLowerCase()] ?? rawHeaders[name];
				if (Array.isArray(value)) return value.join(", ");
				return typeof value === "string" ? value : void 0;
			};
			if (rawHeaders !== null && isAccessChallengeParts(statusCode, readHeader)) throw new HostError("access-required", `HTTP ${statusCode}`, { accessRefresh: sentAccessToken(auth) });
			if (statusCode === 401) throw new HostError("auth-failed", `HTTP ${statusCode}`, { refresh: true });
			if (statusCode === 403) throw new HostError("forbidden", `HTTP ${statusCode}`);
			if (statusCode === 404) throw new HostError("not-found", `HTTP ${statusCode}`);
			throw new HostError("http", `HTTP ${statusCode}`);
		}
		if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError" || /timed out/i.test(message))) throw new HostError("timeout", "");
		throw toHostError(error);
	}
	const streamId = randomUUID();
	const listeners = /* @__PURE__ */ new Map();
	const emit = (event, value) => {
		const set = listeners.get(event);
		if (set === void 0) return;
		for (const handler of [...set]) try {
			handler(value);
		} catch {}
	};
	const onAbort = () => {
		try {
			socket.close();
		} catch {}
	};
	const removeAbort = () => {
		if (signal !== void 0) signal.removeEventListener("abort", onAbort);
	};
	const notifyLateClose = (handler) => {
		if (!socket.closed) return;
		queueMicrotask(() => handler());
	};
	socket.on("close", () => {
		removeAbort();
		emit("close");
	});
	socket.on("message", (text) => {
		if (typeof text !== "string") return;
		let parsed;
		try {
			parsed = JSON.parse(text);
		} catch {
			return;
		}
		if (!isRecord(parsed) || parsed.streamId !== streamId) return;
		const frame = parsed;
		if (frame.type === "item") emit("item", frame.value);
		else if (frame.type === "error") {
			const error = isRecord(frame.error) ? frame.error : {};
			const code = typeof error.code === "string" ? error.code : "remote-error";
			const message = typeof error.message === "string" ? error.message : "";
			const details = "details" in error ? error.details : {};
			emit("error", new HostError("remote-error", message === "" ? code : `${code}: ${message}`, { remote: {
				code,
				message,
				details
			} }));
		} else if (frame.type === "end") emit("end");
	});
	if (signal !== void 0) {
		if (signal.aborted) onAbort();
		else signal.addEventListener("abort", onAbort, { once: true });
	}
	try {
		const openMessage = {
			type: "open",
			streamId,
			endpoint,
			payload: { args }
		};
		socket.sendText(JSON.stringify(openMessage));
	} catch (error) {
		socket.close();
		throw toHostError(error);
	}
	return {
		on(event, handler) {
			let set = listeners.get(event);
			if (set === void 0) {
				set = /* @__PURE__ */ new Set();
				listeners.set(event, set);
			}
			set.add(handler);
			if (event === "close") notifyLateClose(handler);
		},
		cancel() {
			removeAbort();
			const cancelMessage = {
				type: "cancel",
				streamId
			};
			try {
				socket.sendText(JSON.stringify(cancelMessage));
			} catch {}
			socket.close();
		},
		sendItem(value) {
			if (socket.closed) throw new HostError("not-connected", "stream socket is closed");
			try {
				const itemMessage = {
					type: "item",
					streamId,
					value
				};
				socket.sendText(JSON.stringify(itemMessage));
			} catch (error) {
				throw toHostError(error);
			}
		},
		sendEnd() {
			if (socket.closed) throw new HostError("not-connected", "stream socket is closed");
			try {
				const endMessage = {
					type: "end",
					streamId
				};
				socket.sendText(JSON.stringify(endMessage));
			} catch (error) {
				throw toHostError(error);
			}
		}
	};
}
async function followSessionStatus(base, auth, cookie, signal) {
	return followStream(base, auth, cookie, "sessionStatus/follow", {}, signal);
}
async function followSession(base, auth, cookie, sessionId, signal) {
	return followStream(base, auth, cookie, "session/follow", { request: {
		address: {
			kind: "session",
			sessionId
		},
		activate: true,
		assistantStream: true
	} }, signal);
}

export { HostError, apiCall, authorizationHeaders, connectApi, exchangeDshSession, followSession, followSessionStatus, followStream, isAccessChallengeParts, joinUrl, listSessions, muxUrl, normalizeBaseUrl, normalizeDshToken, parseAuthToken, parseDshAuthInput, rpcCall, sessionDeepLink, toHostError };