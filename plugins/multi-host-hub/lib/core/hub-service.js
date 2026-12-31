import { createHash } from "node:crypto";
import { CACHE_INVALIDATING_ENDPOINTS, MAX_UPLOAD_MEDIA_TYPE_LENGTH, MAX_UPLOAD_NAME_LENGTH, isAllowedRpcEndpoint, isAllowedStreamEndpoint, normalizeUploadParam } from "../protocol/contracts.js";
import { HostError, HubError } from "../protocol/errors.js";
import { isRecord, normalizeConnectionId, normalizeSessionId } from "../protocol/http.js";

// src/core/hub-service.ts
function createMultiHostHubService(deps) {
	function createRemote(hostId) {
		async function call(endpoint, args, signal) {
			if (!isAllowedRpcEndpoint(endpoint)) throw new HubError("bad-request", "endpoint is not allowed");
			if (endpoint === "$events/result") throw new HubError("bad-request", "use eventsResult for $events/result");
			if (!isRecord(args)) throw new HubError("bad-request", "args must be an object");
			const result = await deps.callRemoteRaw(hostId, endpoint, args, signal);
			if (result.ok && CACHE_INVALIDATING_ENDPOINTS.has(endpoint)) deps.invalidateAggregate();
			return result;
		}
		async function openStream(endpoint, args, signal) {
			if (!isAllowedStreamEndpoint(endpoint)) throw new HubError("bad-request", "endpoint is not allowed");
			if (endpoint === "$events") throw new HubError("bad-request", "use openEvents for $events");
			if (!isRecord(args)) throw new HubError("bad-request", "args must be an object");
			return deps.openRemoteStreamRaw(hostId, endpoint, args, signal);
		}
		async function openEvents(connectionId, signal) {
			const normalized = normalizeConnectionId(connectionId);
			if (normalized === null) throw new HubError("bad-request", "invalid connectionId");
			return deps.openRemoteEvents(hostId, normalized, signal);
		}
		async function eventsResult(connectionId, args, signal) {
			const normalized = normalizeConnectionId(connectionId);
			if (normalized === null) throw new HubError("bad-request", "invalid connectionId");
			if (!isRecord(args)) throw new HubError("bad-request", "args must be an object");
			const result = await deps.callRemoteEventsResult(hostId, normalized, args, signal);
			if (!result.ok) {
				const error = result.error;
				const detail = [error.code, error.message].filter((value) => value !== "").join(": ") || "remote call failed";
				throw new HostError("remote-error", detail, { remote: error });
			}
			return result.value;
		}
		async function upload(sessionId, query, body) {
			const normalizedSession = normalizeSessionId(sessionId);
			if (normalizedSession === null) throw new HubError("bad-request", "invalid sessionId");
			if (!isRecord(query)) throw new HubError("bad-request", "invalid upload query");
			const rawName = query.name;
			let name = null;
			if (rawName !== null && rawName !== void 0) {
				if (typeof rawName !== "string") throw new HubError("bad-request", "invalid upload name");
				name = normalizeUploadParam(rawName, 512);
				if (name === null) throw new HubError("bad-request", "invalid upload name");
			}
			const rawMediaType = query.mediaType;
			let mediaType = null;
			if (rawMediaType !== null && rawMediaType !== void 0) {
				if (typeof rawMediaType !== "string") throw new HubError("bad-request", "invalid upload mediaType");
				mediaType = normalizeUploadParam(rawMediaType, 128);
				if (mediaType === null) throw new HubError("bad-request", "invalid upload mediaType");
			}
			if (!(body instanceof Request)) throw new HubError("bad-request", "invalid upload body");
			return deps.upload(hostId, normalizedSession, {
				name,
				mediaType
			}, body);
		}
		return {
			listSessions: (signal) => deps.listSessions(hostId, signal),
			call,
			openStream,
			openEvents,
			eventsResult,
			upload
		};
	}
	return {
		hosts: () => deps.hostViews(),
		refreshHosts: () => deps.refreshHosts(),
		invalidateAggregate: () => deps.invalidateAggregate(),
		onInvalidate: (listener) => deps.onInvalidate(listener),
		onSessionCompleted: (listener) => deps.onSessionCompleted(listener),
		remote: (hostId) => deps.findHost(hostId) === void 0 ? null : createRemote(hostId),
		hasEventConnection: (hostId, connectionId) => deps.hasEventConnection(hostId, connectionId),
		hostFingerprint: (hostId) => {
			const host = deps.findHost(hostId);
			if (host === void 0) return null;
			return createHash("sha256").update(`${host.url}\u0000${host.dshToken}`).digest("hex");
		}
	};
}

export { createMultiHostHubService };