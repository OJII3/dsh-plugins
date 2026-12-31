import { FILE_UPLOAD_PATH, REMOTE_EVENT_RESULT_ENDPOINT, REMOTE_EVENT_STREAM_ENDPOINT, REMOTE_EVENT_STREAM_PAYLOAD } from "../protocol/wire.js";
import { authorizationHeaders, connectApi, followStream, isAccessChallengeParts, joinUrl, listSessions, rpcCall } from "../remote.js";
import { HostError, HubError, toHostError } from "../protocol/errors.js";

// src/core/remote.ts
function createRemote(deps) {
	const { fetchImpl, now } = deps;
	const eventConnections = /* @__PURE__ */ new Map();
	const eventOpenGenerations = /* @__PURE__ */ new Map();
	async function resolveHost(hostId) {
		const current = deps.findHost(hostId);
		if (current !== void 0) return current;
		await deps.refreshHosts();
		const refreshed = deps.findHost(hostId);
		if (refreshed === void 0) throw new HubError("not-found");
		return refreshed;
	}
	async function cookieFor(monitor, auth, signal) {
		const current = monitor.httpCookie;
		if (current !== null && current.expiresAt - 6e4 > now()) return current.cookie;
		if (monitor.cookiePromise !== null) return monitor.cookiePromise;
		const pending = (async () => {
			const connection = await connectApi(monitor.host.url, auth, signal, fetchImpl);
			monitor.httpCookie = connection;
			return connection.cookie;
		})();
		monitor.cookiePromise = pending;
		try {
			return await pending;
		} finally {
			if (monitor.cookiePromise === pending) monitor.cookiePromise = null;
		}
	}
	async function sessionsFor(monitor, signal) {
		let forceAccess = false;
		for (let attempt = 0; attempt < 3; attempt += 1) try {
			const auth = await deps.authFor(monitor.host, signal, forceAccess);
			forceAccess = false;
			const cookie = await cookieFor(monitor, auth, signal);
			try {
				return await listSessions(monitor.host.url, auth, cookie, signal, fetchImpl);
			} catch (error) {
				const failure = toHostError(error);
				if (failure.accessRefresh && attempt < 2) {
					forceAccess = true;
					continue;
				}
				if (failure.refresh && attempt < 2) {
					monitor.httpCookie = null;
					continue;
				}
				throw failure;
			}
		} catch (error) {
			const failure = toHostError(error);
			if (failure.accessRefresh && attempt < 2) {
				forceAccess = true;
				continue;
			}
			throw failure;
		}
		throw new HostError("auth-failed", "");
	}
	async function listSessions$1(hostId, signal) {
		await resolveHost(hostId);
		const monitor = deps.getMonitor(hostId);
		if (monitor === void 0) throw new HostError("unreachable", "monitor unavailable");
		return sessionsFor(monitor, signal === void 0 ? monitor.abort : AbortSignal.any([monitor.abort, signal]));
	}
	async function callRemoteRaw(hostId, endpoint, args, signal) {
		const host = await resolveHost(hostId);
		const monitor = deps.getMonitor(hostId);
		let forceAccess = false;
		for (let attempt = 0; attempt < 3; attempt += 1) try {
			const auth = await deps.authFor(host, signal, forceAccess);
			forceAccess = false;
			const cookie = monitor !== void 0 ? await cookieFor(monitor, auth, signal) : (await connectApi(host.url, auth, signal, fetchImpl)).cookie;
			try {
				return await rpcCall(host.url, auth, cookie, endpoint, args, signal, fetchImpl);
			} catch (error) {
				const failure = toHostError(error);
				if (failure.accessRefresh && attempt < 2) {
					forceAccess = true;
					continue;
				}
				if (failure.refresh && attempt < 2) {
					if (monitor !== void 0) monitor.httpCookie = null;
					continue;
				}
				throw failure;
			}
		} catch (error) {
			const failure = toHostError(error);
			if (failure.accessRefresh && attempt < 2) {
				forceAccess = true;
				continue;
			}
			throw failure;
		}
		throw new HostError("auth-failed", "");
	}
	async function callRemote(hostId, endpoint, args, signal) {
		const result = await callRemoteRaw(hostId, endpoint, args, signal);
		if (!result.ok) {
			const detail = [result.error.code, result.error.message].filter((value) => value !== "").join(": ") || "remote call failed";
			throw new HostError("remote-error", detail);
		}
		return result.value;
	}
	async function openRemoteStreamRaw(hostId, endpoint, args, signal, interactions = "none") {
		const host = await resolveHost(hostId);
		let forceAccess = false;
		for (let attempt = 0; attempt < 3; attempt += 1) try {
			const auth = await deps.authFor(host, signal, forceAccess);
			forceAccess = false;
			const connection = await connectApi(host.url, auth, signal, fetchImpl, interactions);
			return await followStream(host.url, auth, connection.cookie, endpoint, args, signal);
		} catch (error) {
			const failure = toHostError(error);
			if ((failure.accessRefresh || failure.refresh) && attempt < 2) {
				if (failure.accessRefresh) forceAccess = true;
				continue;
			}
			throw failure;
		}
		throw new HostError("auth-failed", "");
	}
	async function openRemoteFollow(hostId, sessionId, signal) {
		return openRemoteStreamRaw(hostId, "session/follow", { request: {
			address: {
				kind: "session",
				sessionId
			},
			activate: true,
			assistantStream: true
		} }, signal);
	}
	async function openRemoteEvents(hostId, connectionId, signal) {
		const key = `${hostId}:${connectionId}`;
		const generation = (eventOpenGenerations.get(key) ?? 0) + 1;
		eventOpenGenerations.set(key, generation);
		const existing = eventConnections.get(key);
		if (existing !== void 0) {
			eventConnections.delete(key);
			try {
				existing.stream.cancel();
			} catch {}
		}
		const host = await resolveHost(hostId);
		let forceAccess = false;
		for (let attempt = 0; attempt < 3; attempt += 1) try {
			const auth = await deps.authFor(host, signal, forceAccess);
			forceAccess = false;
			const connection = await connectApi(host.url, auth, signal, fetchImpl, "answer");
			const stream = await followStream(host.url, auth, connection.cookie, REMOTE_EVENT_STREAM_ENDPOINT, REMOTE_EVENT_STREAM_PAYLOAD.args, signal);
			if (eventOpenGenerations.get(key) !== generation) {
				try {
					stream.cancel();
				} catch {}
				throw new HubError("events-unavailable", "events connection was superseded");
			}
			const previous = eventConnections.get(key);
			if (previous !== void 0) {
				eventConnections.delete(key);
				try {
					previous.stream.cancel();
				} catch {}
			}
			const entry = {
				hostId,
				connectionId,
				cookie: connection.cookie,
				stream
			};
			eventConnections.set(key, entry);
			let cleaned = false;
			const cancelAfterCurrentFrame = () => {
				queueMicrotask(() => {
					try {
						stream.cancel();
					} catch {}
				});
			};
			const cleanup = () => {
				if (cleaned) return;
				cleaned = true;
				if (eventConnections.get(key) === entry) eventConnections.delete(key);
				cancelAfterCurrentFrame();
			};
			stream.on("end", cleanup);
			stream.on("close", cleanup);
			stream.on("error", cleanup);
			return stream;
		} catch (error) {
			if (error instanceof HubError) throw error;
			const failure = toHostError(error);
			if ((failure.accessRefresh || failure.refresh) && attempt < 2) {
				if (failure.accessRefresh) forceAccess = true;
				continue;
			}
			throw failure;
		}
		throw new HostError("auth-failed", "");
	}
	async function callRemoteEventsResult(hostId, connectionId, args, signal) {
		const connection = eventConnections.get(`${hostId}:${connectionId}`);
		if (connection === void 0) throw new HubError("events-unavailable", "events connection is not open");
		const host = await resolveHost(hostId);
		let forceAccess = false;
		for (let attempt = 0; attempt < 3; attempt += 1) try {
			const auth = await deps.authFor(host, signal, forceAccess);
			forceAccess = false;
			try {
				return await rpcCall(host.url, auth, connection.cookie, REMOTE_EVENT_RESULT_ENDPOINT, args, signal, fetchImpl);
			} catch (error) {
				const failure = toHostError(error);
				if (failure.accessRefresh && attempt < 2) {
					forceAccess = true;
					continue;
				}
				throw failure;
			}
		} catch (error) {
			const failure = toHostError(error);
			if (failure.accessRefresh && attempt < 2) {
				forceAccess = true;
				continue;
			}
			throw failure;
		}
		throw new HostError("auth-failed", "");
	}
	function hasEventConnection(hostId, connectionId) {
		return eventConnections.has(`${hostId}:${connectionId}`);
	}
	async function upload(hostId, sessionId, query, request) {
		const host = await resolveHost(hostId);
		const monitor = deps.getMonitor(hostId);
		const signal = request.signal;
		const bodylessRequest = request.body === null;
		let forceAccess = false;
		for (let attempt = 0; attempt < 3; attempt += 1) {
			let auth;
			let cookie;
			try {
				auth = await deps.authFor(host, signal, forceAccess);
				forceAccess = false;
				cookie = monitor !== void 0 ? await cookieFor(monitor, auth, signal) : (await connectApi(host.url, auth, signal, fetchImpl)).cookie;
			} catch (error) {
				const failure = toHostError(error);
				if ((failure.accessRefresh || failure.refresh) && attempt < 2) {
					if (failure.accessRefresh) forceAccess = true;
					if (failure.refresh && monitor !== void 0) monitor.httpCookie = null;
					continue;
				}
				throw failure;
			}
			const target = new URL(joinUrl(host.url, FILE_UPLOAD_PATH.replace(/^\/+/, "")));
			target.searchParams.set("sessionId", sessionId);
			if (query.name !== null) target.searchParams.set("name", query.name);
			if (query.mediaType !== null) target.searchParams.set("mediaType", query.mediaType);
			const headers = {
				cookie,
				...authorizationHeaders(auth)
			};
			const contentType = request.headers.get("content-type");
			if (contentType !== null) headers["content-type"] = contentType;
			const init = {
				method: "POST",
				redirect: "manual",
				headers,
				signal
			};
			if (request.body !== null) {
				init.body = request.body;
				init.duplex = "half";
			}
			let response;
			try {
				response = await fetchImpl(target, init);
			} catch (error) {
				throw toHostError(error);
			}
			if (isAccessChallengeParts(response.status, (header) => response.headers.get(header) ?? void 0)) {
				try {
					await response.body?.cancel();
				} catch {}
				if (bodylessRequest && attempt < 2) {
					forceAccess = true;
					continue;
				}
				const suffix = bodylessRequest ? "" : " (streaming upload body cannot be replayed)";
				throw new HostError("access-required", `HTTP ${response.status}${suffix}`);
			}
			if (response.status === 401) {
				try {
					await response.body?.cancel();
				} catch {}
				if (monitor !== void 0) monitor.httpCookie = null;
				if (bodylessRequest && attempt < 2) continue;
				throw new HostError("auth-failed", `HTTP 401${bodylessRequest ? "" : " (streaming upload body cannot be replayed)"}`);
			}
			const responseHeaders = new Headers(response.headers);
			responseHeaders.delete("set-cookie");
			responseHeaders.delete("content-encoding");
			responseHeaders.delete("content-length");
			responseHeaders.delete("transfer-encoding");
			return new Response(response.body, {
				status: response.status,
				statusText: response.statusText,
				headers: responseHeaders
			});
		}
		throw new HostError("auth-failed", "");
	}
	function dispose() {
		for (const connection of [...eventConnections.values()]) try {
			connection.stream.cancel();
		} catch {}
		eventConnections.clear();
		eventOpenGenerations.clear();
	}
	return {
		sessionsFor,
		listSessions: listSessions$1,
		callRemoteRaw,
		callRemote,
		openRemoteStreamRaw,
		openRemoteFollow,
		openRemoteEvents,
		callRemoteEventsResult,
		hasEventConnection,
		upload,
		dispose
	};
}

export { createRemote };