import { readFileSync } from "node:fs";
import z from "@deepseek-ai/schemastery";
import { AGGREGATE_CACHE_MS, ERROR_CODES, MAX_UPLOAD_MEDIA_TYPE_LENGTH, MAX_UPLOAD_NAME_LENGTH, MUTATING_ENDPOINTS, isAllowedRpcEndpoint, isAllowedStreamEndpoint, normalizeUploadParam } from "./protocol/contracts.js";
import { TRANSPORT_RPC_PATH, TRANSPORT_SESSIONS_PATH, TRANSPORT_STREAM_END_PATH, TRANSPORT_STREAM_ITEM_PATH, TRANSPORT_STREAM_PATH, TRANSPORT_UPLOAD_PATH } from "./protocol/routes.js";
import { HostError, HubError, sessionFailureStatus, toHostError } from "./protocol/errors.js";
import { errorResponse, isRecord, jsonResponse, normalizeConnectionId, normalizeHostId, normalizeSessionId } from "./protocol/http.js";

// src/transport/host.ts
const MAX_TRANSPORT_RPC_BYTES = 1048576;
const MAX_TRANSPORT_STREAM_BYTES = 262144;
const MAX_TRANSPORT_STREAM_ITEM_BYTES = 262144;
const MAX_TRANSPORT_PENDING_FRAMES = 1e3;
const DEFAULT_TRANSPORT_SESSIONS_TIMEOUT_MS = 2500;
const DEFAULT_TRANSPORT_SESSIONS_MAX_PER_HOST = 1e4;
/** Stable plugin name. */
const name = "multi-host-hub-transport";
/** Host services required by the transport row. */
const inject = ["connection", "multiHostHub"];
/** Runtime schema for the transport row settings. */
const Config = z.object({
	transportSessionsMaxPerHost: z.natural().min(1).default(DEFAULT_TRANSPORT_SESSIONS_MAX_PER_HOST),
	transportSessionsTimeoutMs: z.natural().min(1).default(DEFAULT_TRANSPORT_SESSIONS_TIMEOUT_MS)
});
function resolveConfig(config) {
	const timeoutRaw = config?.transportSessionsTimeoutMs;
	const maxRaw = config?.transportSessionsMaxPerHost;
	return {
		sessionsTimeoutMs: typeof timeoutRaw === "number" && Number.isFinite(timeoutRaw) ? Math.max(1, timeoutRaw) : DEFAULT_TRANSPORT_SESSIONS_TIMEOUT_MS,
		sessionsMaxPerHost: typeof maxRaw === "number" && Number.isFinite(maxRaw) ? Math.max(1, Math.floor(maxRaw)) : DEFAULT_TRANSPORT_SESSIONS_MAX_PER_HOST
	};
}
function apply(ctx, config = {}) {
	const { sessionsTimeoutMs, sessionsMaxPerHost } = resolveConfig(config);
	const hub = ctx.multiHostHub;
	let sessionsCache = null;
	let sessionsInFlight = null;
	let sessionsGeneration = 0;
	let disposed = false;
	const streamConnections = /* @__PURE__ */ new Map();
	const openStreams = /* @__PURE__ */ new Set();
	function clearSessionsCache() {
		sessionsCache = null;
		sessionsGeneration += 1;
	}
	const unsubscribe = hub.onInvalidate(clearSessionsCache);
	async function remoteFor(hostId) {
		const direct = hub.remote(hostId);
		if (direct !== null) return direct;
		await hub.refreshHosts();
		return hub.remote(hostId);
	}
	async function computeSessions() {
		const currentHosts = [...hub.hosts()];
		return { hosts: await Promise.all(currentHosts.map(async (host) => {
			const remote = hub.remote(host.id);
			if (remote === null) return {
				id: host.id,
				name: host.name,
				items: [],
				error: {
					code: "unreachable",
					detail: "monitor unavailable"
				}
			};
			const signal = AbortSignal.timeout(sessionsTimeoutMs);
			try {
				const rows = await remote.listSessions(signal);
				return {
					id: host.id,
					name: host.name,
					items: rows.slice(0, sessionsMaxPerHost),
					error: null
				};
			} catch (error) {
				const failure = toHostError(error);
				return {
					id: host.id,
					name: host.name,
					items: [],
					error: {
						code: failure.code,
						detail: failure.detail
					}
				};
			}
		})) };
	}
	async function sessions() {
		const cached = sessionsCache;
		if (cached !== null && Date.now() - cached.at < 1500) return cached.body;
		if (sessionsInFlight !== null) return sessionsInFlight;
		const generation = sessionsGeneration;
		let pending;
		pending = computeSessions().then((body) => {
			if (!disposed && sessionsGeneration === generation) sessionsCache = {
				at: Date.now(),
				body
			};
			return body;
		}).finally(() => {
			if (sessionsInFlight === pending) sessionsInFlight = null;
		});
		sessionsInFlight = pending;
		return pending;
	}
	async function handleTransportSessions(request) {
		if (request !== void 0 && request.method !== "GET") return errorResponse("bad-request", 405);
		try {
			await hub.refreshHosts();
			return jsonResponse(await sessions());
		} catch (error) {
			return errorResponse("storage", 500, error instanceof Error ? error.message : String(error));
		}
	}
	function eventsUnavailable() {
		return jsonResponse({
			ok: false,
			error: {
				code: ERROR_CODES.eventsUnavailable,
				message: "events connection is not open",
				details: {}
			}
		});
	}
	async function handleTransportRpc(request) {
		if (request.method !== "POST") return errorResponse("bad-request", 405);
		let text;
		try {
			text = await request.text();
		} catch {
			return errorResponse("bad-request", 400);
		}
		if (text.length > MAX_TRANSPORT_RPC_BYTES) return errorResponse("too-large", 413);
		let input;
		try {
			input = JSON.parse(text);
		} catch {
			return errorResponse("bad-request", 400);
		}
		if (!isRecord(input)) return errorResponse("bad-request", 400);
		const hostId = normalizeHostId(input.hostId);
		if (hostId === null) return errorResponse("bad-request", 400);
		if (!isAllowedRpcEndpoint(input.endpoint)) return errorResponse("bad-request", 400);
		if (!isRecord(input.args)) return errorResponse("bad-request", 400);
		let connectionId = null;
		if (input.connectionId !== void 0) {
			connectionId = normalizeConnectionId(input.connectionId);
			if (connectionId === null) return errorResponse("bad-request", 400);
		}
		const endpoint = input.endpoint;
		if (endpoint === "$events/result" && connectionId === null) return errorResponse("bad-request", 400);
		const signal = AbortSignal.any([request.signal, AbortSignal.timeout(3e4)]);
		try {
			const remote = await remoteFor(hostId);
			if (remote === null) {
				if (endpoint === "$events/result") {
					if (hub.hasEventConnection(hostId, connectionId)) return errorResponse(ERROR_CODES.notFound, 404);
					return eventsUnavailable();
				}
				return errorResponse(ERROR_CODES.notFound, 404);
			}
			if (endpoint === "$events/result") {
				const value = await remote.eventsResult(connectionId, input.args, signal);
				return jsonResponse({
					ok: true,
					value
				});
			}
			const result = await remote.call(endpoint, input.args, signal);
			if (result.ok) {
				if (MUTATING_ENDPOINTS.has(endpoint)) clearSessionsCache();
				return jsonResponse({
					ok: true,
					value: result.value
				});
			}
			return jsonResponse({
				ok: false,
				error: {
					code: result.error.code === "" ? "remote-error" : result.error.code,
					message: result.error.message,
					details: isRecord(result.error.details) ? result.error.details : {}
				}
			});
		} catch (error) {
			if (endpoint === "$events/result") {
				if (error instanceof HubError && error.code === "events-unavailable") return eventsUnavailable();
				if (error instanceof HostError && error.remote !== void 0) {
					const remoteError = error.remote;
					return jsonResponse({
						ok: false,
						error: {
							code: remoteError.code === "" ? "remote-error" : remoteError.code,
							message: remoteError.message,
							details: isRecord(remoteError.details) ? remoteError.details : {}
						}
					});
				}
			}
			const failure = error instanceof HubError ? error : toHostError(error);
			return errorResponse(failure.code, sessionFailureStatus(failure), failure.detail);
		}
	}
	async function handleTransportStream(request) {
		if (request.method !== "POST") return errorResponse("bad-request", 405);
		let text;
		try {
			text = await request.text();
		} catch {
			return errorResponse("bad-request", 400);
		}
		if (text.length > MAX_TRANSPORT_STREAM_BYTES) return errorResponse("too-large", 413);
		let input;
		try {
			input = JSON.parse(text);
		} catch {
			return errorResponse("bad-request", 400);
		}
		if (!isRecord(input)) return errorResponse("bad-request", 400);
		const hostId = normalizeHostId(input.hostId);
		if (hostId === null) return errorResponse("bad-request", 400);
		if (!isAllowedStreamEndpoint(input.endpoint)) return errorResponse("bad-request", 400);
		if (!isRecord(input.args)) return errorResponse("bad-request", 400);
		let connectionId = null;
		if (input.connectionId !== void 0) {
			connectionId = normalizeConnectionId(input.connectionId);
			if (connectionId === null) return errorResponse("bad-request", 400);
		}
		if (input.endpoint === "$events" && connectionId === null) return errorResponse("bad-request", 400);
		let stream;
		try {
			const remote = await remoteFor(hostId);
			if (remote === null) return errorResponse("not-found", 404);
			stream = input.endpoint === "$events" ? await remote.openEvents(connectionId, request.signal) : await remote.openStream(input.endpoint, input.args, request.signal);
		} catch (error) {
			const failure = error instanceof HubError ? error : toHostError(error);
			return errorResponse(failure.code, sessionFailureStatus(failure), failure.detail);
		}
		if (disposed) {
			try {
				stream.cancel();
			} catch {}
			return errorResponse(ERROR_CODES.notFound, 404);
		}
		const encoder = new TextEncoder();
		const encode = (value) => encoder.encode(`${JSON.stringify(value)}\n`);
		let controllerRef = null;
		let pending = [];
		let finished = false;
		let terminal = false;
		let streamHandle = null;
		let streamConnection = null;
		if (connectionId !== null) {
			const key = `${hostId}:${connectionId}`;
			const existing = streamConnections.get(key);
			if (existing !== void 0) {
				streamConnections.delete(key);
				try {
					existing.stream.cancel();
				} catch {}
			}
			streamConnection = {
				hostId,
				connectionId,
				stream
			};
			streamConnections.set(key, streamConnection);
		}
		const flush = () => {
			const controller = controllerRef;
			if (controller === null) return;
			while (pending.length > 0) {
				const desired = controller.desiredSize;
				if (desired === null || desired <= 0) return;
				const chunk = pending.shift();
				if (chunk === void 0) return;
				try {
					controller.enqueue(chunk);
				} catch {
					finish(true);
					return;
				}
			}
		};
		function onAbort() {
			finish(true);
		}
		function finish(close) {
			if (finished) return;
			finished = true;
			request.signal.removeEventListener("abort", onAbort);
			if (streamHandle !== null) openStreams.delete(streamHandle);
			if (streamConnection !== null) {
				const key = `${streamConnection.hostId}:${streamConnection.connectionId}`;
				if (streamConnections.get(key) === streamConnection) streamConnections.delete(key);
			}
			try {
				stream.cancel();
			} catch {}
			if (close) {
				const controller = controllerRef;
				if (controller !== null) try {
					while (pending.length > 0) {
						const chunk = pending.shift();
						if (chunk !== void 0) controller.enqueue(chunk);
					}
					controller.close();
				} catch {}
			}
			pending = [];
		}
		const queue = (value) => {
			if (finished) return;
			pending.push(encode(value));
			if (pending.length > MAX_TRANSPORT_PENDING_FRAMES) {
				pending = [encode({
					type: "error",
					error: {
						code: "too-large",
						message: "stream backlog",
						details: {}
					}
				})];
				terminal = true;
				finish(true);
				return;
			}
			flush();
		};
		streamHandle = { stop: () => finish(true) };
		openStreams.add(streamHandle);
		if (request.signal.aborted) finish(true);
		else request.signal.addEventListener("abort", onAbort, { once: true });
		const body = new ReadableStream({
			start(controller) {
				controllerRef = controller;
				if (finished) {
					try {
						controller.close();
					} catch {}
					return;
				}
				stream.on("item", (value) => {
					if (value === void 0) return;
					queue({
						type: "item",
						value
					});
				});
				stream.on("error", (error) => {
					const failure = toHostError(error);
					const remote = failure.remote;
					const errorFrame = remote !== void 0 ? {
						code: remote.code,
						message: remote.message,
						details: isRecord(remote.details) ? remote.details : {}
					} : {
						code: failure.code,
						message: failure.detail,
						details: {}
					};
					terminal = true;
					queue({
						type: "error",
						error: errorFrame
					});
					finish(true);
				});
				stream.on("end", () => {
					if (!terminal) {
						terminal = true;
						queue({ type: "end" });
					}
					finish(true);
				});
				stream.on("close", () => {
					if (!terminal) {
						terminal = true;
						queue({ type: "end" });
					}
					finish(true);
				});
			},
			pull() {
				flush();
			},
			cancel() {
				finish(false);
			}
		});
		return new Response(body, {
			status: 200,
			headers: {
				"content-type": "application/x-ndjson; charset=utf-8",
				"cache-control": "no-store",
				"x-content-type-options": "nosniff"
			}
		});
	}
	async function handleTransportStreamItem(request) {
		if (request.method !== "POST") return errorResponse("bad-request", 405);
		let text;
		try {
			text = await request.text();
		} catch {
			return errorResponse("bad-request", 400);
		}
		if (Buffer.byteLength(text, "utf8") > MAX_TRANSPORT_STREAM_ITEM_BYTES) return errorResponse("too-large", 413);
		let input;
		try {
			input = JSON.parse(text);
		} catch {
			return errorResponse("bad-request", 400);
		}
		if (!isRecord(input)) return errorResponse("bad-request", 400);
		const hostId = normalizeHostId(input.hostId);
		if (hostId === null) return errorResponse("bad-request", 400);
		const connectionId = normalizeConnectionId(input.connectionId);
		if (connectionId === null) return errorResponse("bad-request", 400);
		if (!Object.prototype.hasOwnProperty.call(input, "value")) return errorResponse("bad-request", 400);
		const key = `${hostId}:${connectionId}`;
		const connection = streamConnections.get(key);
		if (connection === void 0) return errorResponse("not-found", 404);
		if (connection.stream.sendItem === void 0) return errorResponse("not-connected", 409);
		try {
			connection.stream.sendItem(input.value);
		} catch (error) {
			const failure = toHostError(error);
			if (streamConnections.get(key) === connection) streamConnections.delete(key);
			return errorResponse(failure.code, 409, failure.detail);
		}
		return jsonResponse({ ok: true });
	}
	async function handleTransportStreamEnd(request) {
		if (request.method !== "POST") return errorResponse("bad-request", 405);
		let text;
		try {
			text = await request.text();
		} catch {
			return errorResponse("bad-request", 400);
		}
		if (text.length > MAX_TRANSPORT_STREAM_BYTES) return errorResponse("too-large", 413);
		let input;
		try {
			input = JSON.parse(text);
		} catch {
			return errorResponse("bad-request", 400);
		}
		if (!isRecord(input)) return errorResponse("bad-request", 400);
		const hostId = normalizeHostId(input.hostId);
		if (hostId === null) return errorResponse("bad-request", 400);
		const connectionId = normalizeConnectionId(input.connectionId);
		if (connectionId === null) return errorResponse("bad-request", 400);
		const key = `${hostId}:${connectionId}`;
		const connection = streamConnections.get(key);
		if (connection === void 0) return errorResponse("not-found", 404);
		if (connection.stream.sendEnd === void 0) return errorResponse("not-connected", 409);
		try {
			connection.stream.sendEnd();
		} catch (error) {
			const failure = toHostError(error);
			if (streamConnections.get(key) === connection) streamConnections.delete(key);
			return errorResponse(failure.code, 409, failure.detail);
		}
		return jsonResponse({ ok: true });
	}
	async function handleTransportUpload(request) {
		if (request.method !== "POST") return errorResponse("bad-request", 405);
		let url;
		try {
			url = new URL(request.url);
		} catch {
			return errorResponse("bad-request", 400);
		}
		const hostId = normalizeHostId(url.searchParams.get("hostId"));
		if (hostId === null) return errorResponse("bad-request", 400);
		const sessionId = normalizeSessionId(url.searchParams.get("sessionId"));
		if (sessionId === null) return errorResponse("bad-request", 400);
		const nameParam = url.searchParams.get("name");
		const name = nameParam === null ? null : normalizeUploadParam(nameParam, 512);
		if (nameParam !== null && name === null) return errorResponse("bad-request", 400);
		const mediaTypeParam = url.searchParams.get("mediaType");
		const mediaType = mediaTypeParam === null ? null : normalizeUploadParam(mediaTypeParam, 128);
		if (mediaTypeParam !== null && mediaType === null) return errorResponse("bad-request", 400);
		try {
			const remote = await remoteFor(hostId);
			if (remote === null) return errorResponse("not-found", 404);
			return await remote.upload(sessionId, {
				name,
				mediaType
			}, request);
		} catch (error) {
			const failure = error instanceof HubError ? error : toHostError(error);
			return errorResponse(failure.code, sessionFailureStatus(failure), failure.detail);
		}
	}
	let transportScript = null;
	try {
		const script = readFileSync(new URL("./transport.js", import.meta.url), "utf8");
		if (/<\/script/i.test(script)) ctx.logger?.warn("multi-host-hub-transport: transport script contains <\/script; skipping injection");
		else transportScript = script;
	} catch (error) {
		ctx.logger?.warn(`multi-host-hub-transport: could not read transport script: ${error instanceof Error ? error.message : String(error)}`);
	}
	if (transportScript !== null) {
		const script = transportScript;
		ctx.on("webserver/index-inject", (table, peer) => {
			if (peer?.principal?.kind !== "owner") return;
			if (!Array.isArray(table)) return;
			table.push({
				kind: "script",
				placement: "head",
				text: script
			});
		}, { prepend: true });
	}
	function dispose() {
		disposed = true;
		unsubscribe();
		for (const handle of [...openStreams]) handle.stop();
		openStreams.clear();
		for (const connection of [...streamConnections.values()]) try {
			connection.stream.cancel();
		} catch {}
		streamConnections.clear();
		sessionsCache = null;
		sessionsInFlight = null;
	}
	ctx.effect(() => unsubscribe, "multi-host-hub-transport: sessions cache");
	ctx.effect(() => ctx.connection.fetch.register({
		path: TRANSPORT_SESSIONS_PATH,
		methods: ["GET"],
		requestBody: "buffered",
		fetch: (request) => handleTransportSessions(request)
	}), "multi-host-hub-transport: sessions route");
	ctx.effect(() => ctx.connection.fetch.register({
		path: TRANSPORT_RPC_PATH,
		methods: ["POST"],
		requestBody: "buffered",
		fetch: (request) => handleTransportRpc(request)
	}), "multi-host-hub-transport: rpc route");
	ctx.effect(() => ctx.connection.fetch.register({
		path: TRANSPORT_STREAM_PATH,
		methods: ["POST"],
		requestBody: "buffered",
		fetch: (request) => handleTransportStream(request)
	}), "multi-host-hub-transport: stream route");
	ctx.effect(() => ctx.connection.fetch.register({
		path: TRANSPORT_STREAM_ITEM_PATH,
		methods: ["POST"],
		requestBody: "buffered",
		fetch: (request) => handleTransportStreamItem(request)
	}), "multi-host-hub-transport: stream item route");
	ctx.effect(() => ctx.connection.fetch.register({
		path: TRANSPORT_STREAM_END_PATH,
		methods: ["POST"],
		requestBody: "buffered",
		fetch: (request) => handleTransportStreamEnd(request)
	}), "multi-host-hub-transport: stream end route");
	ctx.effect(() => ctx.connection.fetch.register({
		path: TRANSPORT_UPLOAD_PATH,
		methods: ["POST"],
		requestBody: "streaming",
		fetch: (request) => handleTransportUpload(request)
	}), "multi-host-hub-transport: upload route");
	ctx.effect(() => () => {
		dispose();
	}, "multi-host-hub-transport: streams");
}

export { Config, apply, inject, name };