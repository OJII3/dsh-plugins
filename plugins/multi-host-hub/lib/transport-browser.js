var multiHostHubTransport = (function(exports) {

Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });
// src/protocol/ids.ts
	const VIRTUAL_SESSION_PREFIX = "mhh:";
	const INVALID_PART = /[\s\u0000-\u001f\u007f:]/;
	function validPart(value, maxLength) {
		return typeof value === "string" && value !== "" && value.length <= maxLength && !INVALID_PART.test(value);
	}
	function validHostPart(value) {
		return validPart(value, 200);
	}
	function validSessionPart(value) {
		return validPart(value, 256);
	}
	/** Build the virtual Session id for a remote host and Session, or `''` for unusable parts. */
	function virtualSessionId(hostId, sessionId) {
		if (!validHostPart(hostId) || !validSessionPart(sessionId)) return "";
		return `${VIRTUAL_SESSION_PREFIX}${hostId}:${sessionId}`;
	}
	/** Parse a virtual Session id; `null` for local or malformed ids. */
	function parseVirtualSessionId(id) {
		if (typeof id !== "string" || !id.startsWith("mhh:")) return null;
		const rest = id.slice(4);
		const separator = rest.indexOf(":");
		if (separator <= 0) return null;
		const hostId = rest.slice(0, separator);
		const sessionId = rest.slice(separator + 1);
		if (!validHostPart(hostId) || !validSessionPart(sessionId)) return null;
		return {
			hostId,
			sessionId
		};
	}
	function syntheticEventId(hostId, remoteEventId) {
		return `${VIRTUAL_SESSION_PREFIX}${hostId}:${remoteEventId}`;
	}

// src/protocol/routes.ts
	const API_ROOT = "/api/multi-host-hub";
	const ROUTE_PATHS = {
		hosts: "/hosts",
		aggregate: "/aggregate",
		oauthCallback: "/oauth/callback",
		session: "/session",
		sessionFollow: "/session/follow",
		workspace: "/workspace",
		transportSessions: "/transport/sessions",
		transportRpc: "/transport/rpc",
		transportStream: "/transport/stream",
		transportStreamItem: "/transport/stream/item",
		transportStreamEnd: "/transport/stream/end",
		transportUpload: "/transport/upload"
	};
	const HOSTS_PATH = `${API_ROOT}${ROUTE_PATHS.hosts}`;
	const AGGREGATE_PATH = `${API_ROOT}${ROUTE_PATHS.aggregate}`;
	const OAUTH_CALLBACK_PATH = `${API_ROOT}${ROUTE_PATHS.oauthCallback}`;
	const SESSION_PATH = `${API_ROOT}${ROUTE_PATHS.session}`;
	const SESSION_FOLLOW_PATH = `${API_ROOT}${ROUTE_PATHS.sessionFollow}`;
	const WORKSPACE_PATH = `${API_ROOT}${ROUTE_PATHS.workspace}`;
	const TRANSPORT_SESSIONS_PATH = `${API_ROOT}${ROUTE_PATHS.transportSessions}`;
	const TRANSPORT_RPC_PATH = `${API_ROOT}${ROUTE_PATHS.transportRpc}`;
	const TRANSPORT_STREAM_PATH = `${API_ROOT}${ROUTE_PATHS.transportStream}`;
	const TRANSPORT_STREAM_ITEM_PATH = `${API_ROOT}${ROUTE_PATHS.transportStreamItem}`;
	const TRANSPORT_STREAM_END_PATH = `${API_ROOT}${ROUTE_PATHS.transportStreamEnd}`;
	const TRANSPORT_UPLOAD_PATH = `${API_ROOT}${ROUTE_PATHS.transportUpload}`;
	const TRANSPORT_MARKER = "__DSH_MULTI_HOST_TRANSPORT__";
	const PROJECT_MERGE_MARKER = "__DSH_MULTI_HOST_PROJECT_MERGE__";

// src/transport/browser/virtual-ids.ts
	const ID_KEYS = [
		"sessionId",
		"agentId",
		"parentSessionId",
		"childSessionId",
		"parentSession",
		"workspaceFileScopeId",
		"workspaceId",
		"environmentId",
		"defaultEnvironmentId",
		"sessionIds",
		"archivedSessionIds",
		"pinnedSessionIds",
		"newlyArchivedSessionIds",
		"workspaceIds",
		"beforeWorkspaceId",
		"beforeSessionId",
		"childId",
		"documentId",
		"jobId",
		"runId"
	];
	const ID_KEY_SET = new Set(ID_KEYS);
	function isRecord(value) {
		return typeof value === "object" && value !== null && !Array.isArray(value);
	}
	const CONTENT_KEYS = /* @__PURE__ */ new Set([
		"content",
		"text",
		"arguments",
		"data",
		"meta",
		"payload",
		"records",
		"chunks",
		"output",
		"excerpt",
		"message",
		"reason",
		"title",
		"name",
		"label",
		"path",
		"description",
		"toolResults",
		"value",
		"snippet",
		"highlights",
		"query",
		"prompt",
		"input",
		"body",
		"cwd",
		"assistantStream",
		"rpcId"
	]);
	function isIdKey(key) {
		return ID_KEY_SET.has(key) || /(?:Id|Ids)$/.test(key) || key === "parentSession" || key === "childId";
	}
	function isContentKey(key) {
		return CONTENT_KEYS.has(key);
	}
	function collectVirtualRefsFromIdValue(value, out) {
		if (typeof value === "string") {
			const parsed = parseVirtualSessionId(value);
			if (parsed !== null) out.push(parsed);
			return;
		}
		if (Array.isArray(value)) {
			for (const item of value) collectVirtualRefsFromIdValue(item, out);
			return;
		}
		if (!isRecord(value)) return;
		for (const raw of Object.values(value)) collectVirtualRefsFromIdValue(raw, out);
	}
	function collectVirtualRefs(value, out) {
		if (Array.isArray(value)) {
			for (const item of value) collectVirtualRefs(item, out);
			return;
		}
		if (!isRecord(value)) return;
		for (const [key, raw] of Object.entries(value)) if (isIdKey(key)) collectVirtualRefsFromIdValue(raw, out);
		else if (isContentKey(key)) continue;
		else collectVirtualRefs(raw, out);
	}
	function rewriteVirtualToRawIdValue(value, hostId) {
		if (typeof value === "string") {
			const parsed = parseVirtualSessionId(value);
			return parsed !== null && parsed.hostId === hostId ? parsed.sessionId : value;
		}
		if (Array.isArray(value)) return value.map((item) => rewriteVirtualToRawIdValue(item, hostId));
		if (!isRecord(value)) return value;
		const out = {};
		for (const [key, raw] of Object.entries(value)) out[key] = rewriteVirtualToRawIdValue(raw, hostId);
		return out;
	}
	function rewriteVirtualToRaw(value, hostId) {
		if (Array.isArray(value)) return value.map((item) => rewriteVirtualToRaw(item, hostId));
		if (!isRecord(value)) return value;
		const out = {};
		for (const [key, raw] of Object.entries(value)) if (isIdKey(key)) out[key] = rewriteVirtualToRawIdValue(raw, hostId);
		else if (isContentKey(key)) out[key] = raw;
		else out[key] = rewriteVirtualToRaw(raw, hostId);
		return out;
	}
	function toVirtualId(hostId, raw) {
		if (raw === "" || raw.startsWith("mhh:")) return raw;
		const virtual = virtualSessionId(hostId, raw);
		return virtual === "" ? raw : virtual;
	}
	function virtualizeStructured(value, hostId) {
		if (Array.isArray(value)) return value.map((item) => virtualizeStructured(item, hostId));
		if (!isRecord(value)) return value;
		const out = {};
		for (const [key, raw] of Object.entries(value)) {
			if (isContentKey(key)) {
				out[key] = raw;
				continue;
			}
			if (key === "subagentCatalog") {
				if (Array.isArray(raw)) out[key] = raw.map((entry) => isRecord(entry) && typeof entry.id === "string" ? {
					...entry,
					id: toVirtualId(hostId, entry.id)
				} : virtualizeStructured(entry, hostId));
				else out[key] = virtualizeStructured(raw, hostId);
				continue;
			}
			if (isIdKey(key)) {
				if (typeof raw === "string") out[key] = toVirtualId(hostId, raw);
				else if (Array.isArray(raw)) out[key] = raw.map((item) => typeof item === "string" ? toVirtualId(hostId, item) : virtualizeStructured(item, hostId));
				else out[key] = virtualizeStructured(raw, hostId);
				continue;
			}
			out[key] = virtualizeStructured(raw, hostId);
		}
		return out;
	}
	function virtualizeSessionWireHeader(value, hostId) {
		if (!isRecord(value)) return value;
		const out = { ...value };
		for (const key of [
			"id",
			"sessionId",
			"parentSession",
			"parentSessionId",
			"childSessionId",
			"childId"
		]) if (typeof out[key] === "string") out[key] = toVirtualId(hostId, out[key]);
		return out;
	}
	function virtualizeSessionEventEntry(value, hostId) {
		if (!isRecord(value) || value.type !== "event" || !isRecord(value.event)) return value;
		const event = value.event;
		if (event.type !== "subagent/catalog" || !isRecord(event.data) || typeof event.data.childId !== "string") return value;
		return {
			...value,
			event: {
				...event,
				data: {
					...event.data,
					childId: toVirtualId(hostId, event.data.childId)
				}
			}
		};
	}
	function virtualizeProjectionBaseline(value, hostId) {
		if (!isRecord(value)) return value;
		const out = { ...value };
		if (isRecord(out.values)) out.values = virtualizeStructured(out.values, hostId);
		return out;
	}
	function virtualizeSessionFollowSnapshot(value, hostId) {
		if (!isRecord(value)) return value;
		const snapshot = value;
		const out = { ...snapshot };
		if (isRecord(snapshot.header)) out.header = virtualizeSessionWireHeader(snapshot.header, hostId);
		if (Array.isArray(snapshot.records)) out.records = snapshot.records.map((record) => virtualizeSessionEventEntry(record, hostId));
		if (isRecord(snapshot.projections)) out.projections = virtualizeProjectionBaseline(snapshot.projections, hostId);
		return out;
	}
	function virtualizeSessionEventsPage(value, hostId) {
		if (!isRecord(value)) return value;
		const out = { ...value };
		if (Array.isArray(out.records)) out.records = out.records.map((record) => virtualizeSessionEventEntry(record, hostId));
		return out;
	}
	function virtualizeJobView(value, hostId) {
		if (!isRecord(value)) return value;
		const job = value;
		const out = { ...job };
		if (typeof job.id === "string") out.id = toVirtualId(hostId, job.id);
		if (typeof job.owner === "string") out.owner = toVirtualId(hostId, job.owner);
		return out;
	}
	function virtualizeJobStreamValue(value, hostId) {
		if (!isRecord(value)) return value;
		const frame = value;
		const out = { ...frame };
		if ("jobs" in frame && Array.isArray(frame.jobs)) out.jobs = frame.jobs.map((job) => virtualizeJobView(job, hostId));
		if ("job" in frame && isRecord(frame.job)) out.job = virtualizeJobView(frame.job, hostId);
		return out;
	}
	function virtualizeStreamValue(value, hostId, endpoint = "") {
		if (endpoint.startsWith("job/")) return virtualizeJobStreamValue(value, hostId);
		if (endpoint.startsWith("officePreview/")) return virtualizeStructured(value, hostId);
		if (endpoint.startsWith("toolResults/")) return virtualizeStructured(value, hostId);
		if (endpoint === "sessionAutoResume/watch") return virtualizeStructured(value, hostId);
		if (!isRecord(value) || typeof value.type !== "string") return value;
		if (value.type === "snapshot") return virtualizeSessionFollowSnapshot(value, hostId);
		if (value.type === "event") return virtualizeSessionEventEntry(value, hostId);
		return value;
	}
	function virtualizeRpcValue(endpoint, value, hostId) {
		if (endpoint === "session/events") return virtualizeSessionEventsPage(value, hostId);
		if (endpoint.startsWith("job/")) return virtualizeJobStreamValue(value, hostId);
		return virtualizeStructured(value, hostId);
	}
	function normalizeRpcError(raw, fallbackCode, fallbackMessage) {
		const record = isRecord(raw) ? raw : {};
		return {
			code: typeof record.code === "string" && record.code !== "" ? record.code : fallbackCode,
			message: typeof record.message === "string" && record.message !== "" ? record.message : typeof record.detail === "string" && record.detail !== "" ? record.detail : fallbackMessage,
			details: isRecord(record.details) ? record.details : {}
		};
	}
	function failureResult(code, message, details = {}) {
		return {
			ok: false,
			error: {
				code,
				message,
				details
			}
		};
	}
	function virtualizeRpcError(error, hostId) {
		return {
			...error,
			details: virtualizeStructured(error.details, hostId)
		};
	}
	function collectRemoteSessionItems(hosts) {
		const items = [];
		for (const host of hosts) {
			if (!isRecord(host) || typeof host.id !== "string" || host.id === "" || !Array.isArray(host.items)) continue;
			const hostItems = [];
			for (const raw of host.items) {
				if (!isRecord(raw) || typeof raw.sessionId !== "string" || raw.sessionId === "") continue;
				const summary = raw;
				hostItems.push(virtualizeStructured(summary, host.id));
			}
			hostItems.sort((left, right) => {
				const l = typeof left.updatedAt === "number" && Number.isFinite(left.updatedAt) ? left.updatedAt : 0;
				return (typeof right.updatedAt === "number" && Number.isFinite(right.updatedAt) ? right.updatedAt : 0) - l;
			});
			items.push(...hostItems);
		}
		items.sort((left, right) => {
			const l = isRecord(left) && typeof left.updatedAt === "number" && Number.isFinite(left.updatedAt) ? left.updatedAt : 0;
			return (isRecord(right) && typeof right.updatedAt === "number" && Number.isFinite(right.updatedAt) ? right.updatedAt : 0) - l;
		});
		return items;
	}

// src/transport/browser/context.ts
	const API_MARKER = "/api/";
	function combineSignalWithTimeout(signal, timeoutMs) {
		const signals = [];
		if (signal !== void 0 && signal !== null) signals.push(signal);
		if (Number.isFinite(timeoutMs) && timeoutMs > 0 && typeof AbortSignal.timeout === "function") signals.push(AbortSignal.timeout(timeoutMs));
		if (signals.length === 0) return void 0;
		if (signals.length === 1) return signals[0];
		if (typeof AbortSignal.any === "function") return AbortSignal.any(signals);
		return signals[0];
	}
	function retryableStreamStatus(status) {
		return status >= 500 || status === 408 || status === 429;
	}
	function resolveUrl(input, baseURI) {
		if (input instanceof URL) return input;
		if (typeof input === "string") return new URL(input, baseURI);
		if (isRecord(input) && typeof input.url === "string") return new URL(input.url, baseURI);
		throw new TypeError("unsupported fetch input");
	}
	function endpointFromPathname(pathname) {
		const index = pathname.indexOf(API_MARKER);
		if (index === -1) return null;
		const endpoint = pathname.slice(index + 5);
		if (endpoint === "") return null;
		try {
			return decodeURIComponent(endpoint);
		} catch {
			return endpoint;
		}
	}
	function parseClientRequest(init) {
		const body = init?.body;
		if (typeof body !== "string") return null;
		let message;
		try {
			message = JSON.parse(body);
		} catch {
			return null;
		}
		if (!isRecord(message) || message.type !== "client-request") return null;
		if (typeof message.rpcId !== "string" || message.rpcId === "") return null;
		if (typeof message.method !== "string" || message.method === "") return null;
		return {
			type: "client-request",
			rpcId: message.rpcId,
			method: message.method,
			payload: message.payload
		};
	}
	function responseHeaders(source) {
		const headers = new Headers(source);
		headers.delete("content-length");
		headers.delete("content-encoding");
		headers.delete("transfer-encoding");
		return headers;
	}
	function rebuiltResponse(source, text) {
		if (source.status === 204 || source.status === 304) return new Response(null, {
			status: source.status,
			statusText: source.statusText,
			headers: responseHeaders(source.headers)
		});
		return new Response(text, {
			status: source.status,
			statusText: source.statusText,
			headers: responseHeaders(source.headers)
		});
	}
	function jsonServerResponse(rpcId, result) {
		return new Response(JSON.stringify({
			type: "server-response",
			rpcId,
			result
		}), {
			status: 200,
			headers: {
				"content-type": "application/json; charset=utf-8",
				"cache-control": "no-store"
			}
		});
	}
	function createTransportContext(options = {}) {
		const originalFetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
		const configuredBaseURI = typeof options.baseURI === "string" && options.baseURI !== "" ? options.baseURI : null;
		const currentBaseURI = () => {
			if (configuredBaseURI !== null) return configuredBaseURI;
			if (typeof document !== "undefined" && typeof document.baseURI === "string" && document.baseURI !== "") return document.baseURI;
			return "http://localhost/";
		};
		const apiRoot = (options.apiRoot ?? "/api/multi-host-hub").replace(/\/+$/, "");
		const hubUrl = (path) => new URL(`${apiRoot}${path}`, currentBaseURI()).href;
		const eventsRefreshMs = typeof options.eventsRefreshMs === "number" && Number.isFinite(options.eventsRefreshMs) ? Math.max(0, options.eventsRefreshMs) : 15e3;
		const eventsRetryMs = typeof options.eventsRetryMs === "number" && Number.isFinite(options.eventsRetryMs) ? Math.max(1, options.eventsRetryMs) : 2e3;
		const eventsRetryMaxMs = typeof options.eventsRetryMaxMs === "number" && Number.isFinite(options.eventsRetryMaxMs) ? Math.max(eventsRetryMs, options.eventsRetryMaxMs) : Math.max(eventsRetryMs, 3e4);
		const sessionsTimeoutMs = typeof options.sessionsTimeoutMs === "number" && Number.isFinite(options.sessionsTimeoutMs) ? Math.max(1, options.sessionsTimeoutMs) : 8e3;
		const eventsHostsTimeoutMs = typeof options.eventsHostsTimeoutMs === "number" && Number.isFinite(options.eventsHostsTimeoutMs) ? Math.max(1, options.eventsHostsTimeoutMs) : 5e3;
		const baselineTimeoutOption = options.baselineTimeoutMs ?? options.streamBaselineTimeoutMs;
		const baselineTimeoutMs = typeof baselineTimeoutOption === "number" && Number.isFinite(baselineTimeoutOption) ? Math.max(1, baselineTimeoutOption) : 2e3;
		const eventMap = /* @__PURE__ */ new Map();
		let remoteSessionEmitter = null;
		let remoteSessionStatusEmitter = null;
		const remoteSessionEmitterWaiters = /* @__PURE__ */ new Set();
		const workspacePathOwners = /* @__PURE__ */ new Map();
		const localWorkspacePathOwners = /* @__PURE__ */ new Map();
		const ownerHostEntries = (owner, hostId) => {
			let hosts = workspacePathOwners.get(owner);
			if (hosts === void 0) {
				hosts = /* @__PURE__ */ new Map();
				workspacePathOwners.set(owner, hosts);
			}
			let entries = hosts.get(hostId);
			if (entries === void 0) {
				entries = /* @__PURE__ */ new Map();
				hosts.set(hostId, entries);
			}
			return entries;
		};
		const setOwnerHostWorkspacePath = (owner, hostId, key, paths) => {
			const entries = ownerHostEntries(owner, hostId);
			const set = /* @__PURE__ */ new Set();
			for (const path of paths) if (path !== "") set.add(path);
			if (set.size === 0) entries.delete(key);
			else entries.set(key, set);
		};
		const removeOwnerHostWorkspacePath = (owner, hostId, key) => {
			const hosts = workspacePathOwners.get(owner);
			const entries = hosts?.get(hostId);
			if (hosts === void 0 || entries === void 0) return;
			entries.delete(key);
			if (entries.size === 0) {
				hosts.delete(hostId);
				if (hosts.size === 0) workspacePathOwners.delete(owner);
			}
		};
		const clearOwnerHostWorkspacePaths = (owner, hostId) => {
			const hosts = workspacePathOwners.get(owner);
			if (hosts === void 0) return;
			hosts.delete(hostId);
			if (hosts.size === 0) workspacePathOwners.delete(owner);
		};
		const releaseOwnerWorkspacePaths = (owner) => {
			workspacePathOwners.delete(owner);
			localWorkspacePathOwners.delete(owner);
		};
		const hostForResourcePath = (path) => {
			for (const hosts of workspacePathOwners.values()) for (const [hostId, entries] of hosts) for (const paths of entries.values()) if (paths.has(path)) return hostId;
			return null;
		};
		const isLocalWorkspaceResourcePath = (path) => {
			for (const paths of localWorkspacePathOwners.values()) if (paths.has(path)) return true;
			return false;
		};
		const workspacePathKey = (workspaceId) => `w:${typeof workspaceId === "string" ? workspaceId : ""}`;
		const environmentPathKey = (environmentId) => `e:${typeof environmentId === "string" ? environmentId : ""}`;
		const workspaceResourcePaths = (workspace) => {
			if (!isRecord(workspace) || typeof workspace.path !== "string" || workspace.path === "") return [];
			return [workspace.path];
		};
		const environmentResourcePaths = (environment) => {
			if (!isRecord(environment) || !Array.isArray(environment.resources)) return [];
			const paths = [];
			for (const resource of environment.resources) if (isRecord(resource) && typeof resource.path === "string" && resource.path !== "") paths.push(resource.path);
			return paths;
		};
		const replaceOwnerHostWorkspacePaths = (owner, hostId, workspaces, environments) => {
			clearOwnerHostWorkspacePaths(owner, hostId);
			for (const workspace of workspaces) {
				if (!isRecord(workspace)) continue;
				setOwnerHostWorkspacePath(owner, hostId, workspacePathKey(workspace.workspaceId), workspaceResourcePaths(workspace));
			}
			for (const environment of environments) {
				if (!isRecord(environment)) continue;
				setOwnerHostWorkspacePath(owner, hostId, environmentPathKey(environment.environmentId), environmentResourcePaths(environment));
			}
		};
		const upsertOwnerHostWorkspacePath = (owner, hostId, workspace) => {
			if (!isRecord(workspace)) return;
			setOwnerHostWorkspacePath(owner, hostId, workspacePathKey(workspace.workspaceId), workspaceResourcePaths(workspace));
		};
		const removeOwnerHostWorkspacePathById = (owner, hostId, workspaceId) => {
			removeOwnerHostWorkspacePath(owner, hostId, workspacePathKey(workspaceId));
		};
		const upsertOwnerHostEnvironmentPath = (owner, hostId, environment) => {
			if (!isRecord(environment)) return;
			setOwnerHostWorkspacePath(owner, hostId, environmentPathKey(environment.environmentId), environmentResourcePaths(environment));
		};
		const removeOwnerHostEnvironmentPath = (owner, hostId, environmentId) => {
			removeOwnerHostWorkspacePath(owner, hostId, environmentPathKey(environmentId));
		};
		const setLocalWorkspacePaths = (owner, workspaces, environments) => {
			const paths = /* @__PURE__ */ new Set();
			for (const workspace of workspaces) for (const path of workspaceResourcePaths(workspace)) paths.add(path);
			for (const environment of environments) for (const path of environmentResourcePaths(environment)) paths.add(path);
			if (paths.size === 0) localWorkspacePathOwners.delete(owner);
			else localWorkspacePathOwners.set(owner, paths);
		};
		const setLocalWorkspacePathsFromSource = (owner, source) => {
			setLocalWorkspacePaths(owner, [...source.items.values()], [...source.environments.values()]);
		};
		return {
			originalFetch,
			currentBaseURI,
			hubUrl,
			eventsRefreshMs,
			eventsRetryMs,
			eventsRetryMaxMs,
			eventsHostsTimeoutMs,
			sessionsTimeoutMs,
			baselineTimeoutMs,
			eventMap,
			hostForResourcePath,
			isLocalWorkspaceResourcePath,
			replaceOwnerHostWorkspacePaths,
			upsertOwnerHostWorkspacePath,
			removeOwnerHostWorkspacePathById,
			upsertOwnerHostEnvironmentPath,
			removeOwnerHostEnvironmentPath,
			clearOwnerHostWorkspacePaths,
			releaseOwnerWorkspacePaths,
			setLocalWorkspacePathsFromSource,
			setRemoteSessionEmitter(emitter) {
				remoteSessionEmitter = emitter;
				if (emitter !== null) for (const waiter of [...remoteSessionEmitterWaiters]) {
					remoteSessionEmitterWaiters.delete(waiter);
					try {
						waiter();
					} catch {}
				}
			},
			clearRemoteSessionEmitter(emitter) {
				if (remoteSessionEmitter === emitter) remoteSessionEmitter = null;
			},
			hasRemoteSessionEmitter() {
				return remoteSessionEmitter !== null;
			},
			emitRemoteSessionsAdded(items) {
				return remoteSessionEmitter === null ? false : remoteSessionEmitter(items);
			},
			setRemoteSessionStatusEmitter(emitter) {
				remoteSessionStatusEmitter = emitter;
			},
			clearRemoteSessionStatusEmitter(emitter) {
				if (remoteSessionStatusEmitter === emitter) remoteSessionStatusEmitter = null;
			},
			emitRemoteSessionStatus(sessionId, running) {
				return remoteSessionStatusEmitter === null ? false : remoteSessionStatusEmitter(sessionId, running);
			},
			whenRemoteSessionEmitter(listener) {
				if (remoteSessionEmitter !== null) {
					listener();
					return () => {};
				}
				remoteSessionEmitterWaiters.add(listener);
				return () => {
					remoteSessionEmitterWaiters.delete(listener);
				};
			}
		};
	}

// src/protocol/wire.ts
	const REMOTE_STREAM_MUX_PATH = "/api/remote.mux";
	const REMOTE_EVENT_STREAM_ENDPOINT = "$events";
	const REMOTE_EVENT_RESULT_ENDPOINT = "$events/result";
	const REMOTE_EVENT_STREAM_PAYLOAD = { args: {} };
	const REMOTE_EVENT_STREAM_READY = { type: "ready" };
	const FILE_UPLOAD_PATH = "/api/session/uploadFileBinary";

// src/transport/browser/fetch.ts
	const SESSION_LIST_RETRY_DELAY_MS = 250;
	const SESSION_LIST_MAX_ATTEMPTS = 2;
	const MAX_SESSION_RECOVERY_ATTEMPTS = 5;
	function createFetchRouter(context) {
		const { originalFetch, hubUrl, eventMap, sessionsTimeoutMs, eventsHostsTimeoutMs, eventsRetryMs, eventsRetryMaxMs, hostForResourcePath, isLocalWorkspaceResourcePath, currentBaseURI } = context;
		const projectMergeEnabled = globalThis[PROJECT_MERGE_MARKER] === true;
		const sleep = (ms, signal) => {
			if (ms <= 0) return Promise.resolve();
			return new Promise((resolve) => {
				let timer = null;
				const finish = () => {
					if (timer !== null) {
						clearTimeout(timer);
						timer = null;
					}
					if (signal !== void 0 && signal !== null) signal.removeEventListener("abort", finish);
					resolve();
				};
				timer = setTimeout(finish, ms);
				if (signal !== void 0 && signal !== null) {
					if (signal.aborted) finish();
					else signal.addEventListener("abort", finish, { once: true });
				}
			});
		};
		const readHubSessionsOnce = async (signal) => {
			try {
				const hubInit = {
					method: "GET",
					headers: { accept: "application/json" },
					cache: "no-store"
				};
				if (signal !== void 0) hubInit.signal = signal;
				const response = await originalFetch(hubUrl(ROUTE_PATHS.transportSessions), hubInit);
				if (!response.ok) return null;
				const data = await response.json();
				if (!isRecord(data) || !Array.isArray(data.hosts)) return null;
				let incomplete = false;
				const freshHosts = [];
				for (const host of data.hosts) {
					if (!isRecord(host) || typeof host.id !== "string" || host.id === "" || !Array.isArray(host.items)) {
						incomplete = true;
						continue;
					}
					if (host.error !== null && host.error !== void 0) incomplete = true;
					if (host.stale === true) incomplete = true;
					if ((host.error === null || host.error === void 0) && host.stale !== true) freshHosts.push(host);
				}
				const freshIds = /* @__PURE__ */ new Set();
				for (const item of collectRemoteSessionItems(freshHosts)) if (isRecord(item) && typeof item.sessionId === "string" && item.sessionId !== "") freshIds.add(item.sessionId);
				return {
					items: collectRemoteSessionItems(data.hosts),
					freshIds,
					incomplete
				};
			} catch {
				return null;
			}
		};
		const fetchHubSessions = async (signal) => {
			const deadline = Date.now() + sessionsTimeoutMs;
			let last = null;
			let delayMs = SESSION_LIST_RETRY_DELAY_MS;
			for (let attempt = 0; attempt < SESSION_LIST_MAX_ATTEMPTS; attempt += 1) {
				if (signal?.aborted === true) break;
				const remaining = deadline - Date.now();
				if (remaining <= 0) break;
				const attemptSignal = combineSignalWithTimeout(signal, remaining);
				const result = await readHubSessionsOnce(attemptSignal);
				if (result !== null) {
					last = result;
					if (!result.incomplete || result.items.length > 0) break;
				}
				if (attempt === 1) break;
				const wait = Math.min(delayMs, deadline - Date.now());
				if (wait <= 0) break;
				await sleep(wait, signal);
				delayMs *= 2;
			}
			if (last === null) return {
				items: null,
				freshIds: /* @__PURE__ */ new Set(),
				incomplete: true
			};
			return {
				items: last.items,
				freshIds: last.freshIds,
				incomplete: last.incomplete
			};
		};
		const remoteSessionId = (item) => {
			if (!isRecord(item) || typeof item.sessionId !== "string" || item.sessionId === "") return null;
			return item.sessionId;
		};
		let deliveredRemoteIds = /* @__PURE__ */ new Set();
		const deliveredRunning = /* @__PURE__ */ new Map();
		let recoveryTimer = null;
		let recoveryWaitUnsubscribe = null;
		let recoveryDelayMs = eventsRetryMs;
		let recoveryAttempts = 0;
		let recoveryToken = 0;
		const sanitizeStaleRunning = (items, freshIds) => {
			let changed = false;
			const out = items.map((item) => {
				const id = remoteSessionId(item);
				if (id === null || freshIds.has(id)) return item;
				if (!isRecord(item) || typeof item.running !== "boolean") return item;
				const known = deliveredRunning.get(id);
				if (known === void 0 || known === item.running) return item;
				changed = true;
				return {
					...item,
					running: known
				};
			});
			return changed ? out : items;
		};
		const reconcileRemoteRunning = (items, updateWithoutEmit) => {
			let pending = false;
			for (const item of items) {
				if (!isRecord(item) || typeof item.sessionId !== "string" || item.sessionId === "") continue;
				if (typeof item.running !== "boolean") continue;
				const sessionId = item.sessionId;
				const running = item.running;
				const previous = deliveredRunning.get(sessionId);
				if (previous === void 0) {
					deliveredRunning.set(sessionId, running);
					continue;
				}
				if (previous === running) continue;
				if (context.emitRemoteSessionStatus(sessionId, running) || updateWithoutEmit) deliveredRunning.set(sessionId, running);
				else pending = true;
			}
			return pending;
		};
		const setDeliveredRemoteItems = (items, pruneRunning) => {
			deliveredRemoteIds = /* @__PURE__ */ new Set();
			for (const item of items) {
				const id = remoteSessionId(item);
				if (id !== null) deliveredRemoteIds.add(id);
			}
			if (pruneRunning) {
				for (const id of deliveredRunning.keys()) if (!deliveredRemoteIds.has(id)) deliveredRunning.delete(id);
			}
			reconcileRemoteRunning(items, true);
		};
		function resetRecoveryBackoff() {
			recoveryAttempts = 0;
			recoveryDelayMs = eventsRetryMs;
		}
		function clearRecoveryWait() {
			if (recoveryWaitUnsubscribe === null) return;
			const unsubscribe = recoveryWaitUnsubscribe;
			recoveryWaitUnsubscribe = null;
			try {
				unsubscribe();
			} catch {}
		}
		function stopSessionRecovery() {
			recoveryToken += 1;
			if (recoveryTimer !== null) {
				clearTimeout(recoveryTimer);
				recoveryTimer = null;
			}
			clearRecoveryWait();
			resetRecoveryBackoff();
		}
		function waitForRecoveryEmitter(token) {
			if (token !== recoveryToken) return;
			clearRecoveryWait();
			let fired = false;
			const unsubscribe = context.whenRemoteSessionEmitter(() => {
				fired = true;
				recoveryWaitUnsubscribe = null;
				if (token !== recoveryToken) return;
				performSessionRecovery(token);
			});
			if (!fired) recoveryWaitUnsubscribe = unsubscribe;
		}
		async function performSessionRecovery(token) {
			if (token !== recoveryToken) return;
			if (!context.hasRemoteSessionEmitter()) {
				waitForRecoveryEmitter(token);
				return;
			}
			const result = await fetchHubSessions(void 0);
			if (token !== recoveryToken) return;
			let pendingRunning = false;
			if (result.items !== null) {
				const items = sanitizeStaleRunning(result.items, result.freshIds);
				const missing = items.filter((item) => {
					const id = remoteSessionId(item);
					return id !== null && !deliveredRemoteIds.has(id);
				});
				if (missing.length > 0 && context.emitRemoteSessionsAdded(missing)) for (const item of missing) {
					const id = remoteSessionId(item);
					if (id !== null) deliveredRemoteIds.add(id);
				}
				const delivered = items.filter((item) => {
					const id = remoteSessionId(item);
					return id !== null && deliveredRemoteIds.has(id);
				});
				pendingRunning = reconcileRemoteRunning(delivered, false);
			}
			if (result.items !== null && !result.incomplete && !pendingRunning && result.items !== null && result.items.every((item) => {
				const id = remoteSessionId(item);
				return id === null || deliveredRemoteIds.has(id);
			}) || recoveryAttempts >= MAX_SESSION_RECOVERY_ATTEMPTS) {
				resetRecoveryBackoff();
				return;
			}
			scheduleSessionRecovery();
		}
		function scheduleSessionRecovery() {
			if (recoveryTimer !== null || recoveryWaitUnsubscribe !== null) return;
			const token = recoveryToken;
			recoveryAttempts += 1;
			const delay = recoveryDelayMs;
			recoveryDelayMs = Math.min(eventsRetryMaxMs, Math.max(eventsRetryMs, recoveryDelayMs * 2));
			recoveryTimer = setTimeout(() => {
				recoveryTimer = null;
				if (token !== recoveryToken) return;
				if (!context.hasRemoteSessionEmitter()) {
					waitForRecoveryEmitter(token);
					return;
				}
				performSessionRecovery(token);
			}, delay);
		}
		const handleSessionList = async (input, init, request) => {
			stopSessionRecovery();
			const hubPromise = fetchHubSessions(init?.signal);
			let local;
			let text;
			try {
				local = await originalFetch(input, init);
				text = await local.text();
			} catch (error) {
				const hub = await hubPromise;
				const remoteItems = hub.items === null ? null : sanitizeStaleRunning(hub.items, hub.freshIds);
				if (remoteItems === null) {
					if (hub.incomplete) scheduleSessionRecovery();
					throw error;
				}
				setDeliveredRemoteItems(remoteItems, !hub.incomplete);
				if (hub.incomplete) scheduleSessionRecovery();
				return jsonServerResponse(request.rpcId, {
					ok: true,
					value: { items: remoteItems }
				});
			}
			const hub = await hubPromise;
			const remoteItems = hub.items === null ? null : sanitizeStaleRunning(hub.items, hub.freshIds);
			const remoteOnly = (items) => {
				setDeliveredRemoteItems(items, !hub.incomplete);
				if (hub.incomplete) scheduleSessionRecovery();
				return jsonServerResponse(request.rpcId, {
					ok: true,
					value: { items }
				});
			};
			const localOnly = () => {
				setDeliveredRemoteItems([], false);
				if (hub.incomplete) scheduleSessionRecovery();
				return rebuiltResponse(local, text);
			};
			if (!local.ok) return remoteItems === null ? localOnly() : remoteOnly(remoteItems);
			let envelope;
			try {
				envelope = JSON.parse(text);
			} catch {
				return remoteItems === null ? localOnly() : remoteOnly(remoteItems);
			}
			if (!isRecord(envelope) || envelope.type !== "server-response" || envelope.rpcId !== request.rpcId) return remoteItems === null ? localOnly() : remoteOnly(remoteItems);
			const result = envelope.result;
			if (!isRecord(result) || result.ok !== true) return remoteItems === null ? localOnly() : remoteOnly(remoteItems);
			const value = result.value;
			if (!isRecord(value) || !Array.isArray(value.items)) return remoteItems === null ? localOnly() : remoteOnly(remoteItems);
			if (remoteItems === null) return localOnly();
			setDeliveredRemoteItems(remoteItems, !hub.incomplete);
			if (hub.incomplete) scheduleSessionRecovery();
			const merged = {
				...envelope,
				rpcId: request.rpcId,
				result: {
					...result,
					value: {
						...value,
						items: [...value.items, ...remoteItems]
					}
				}
			};
			return new Response(JSON.stringify(merged), {
				status: local.status,
				statusText: local.statusText,
				headers: responseHeaders(local.headers)
			});
		};
		const callHubRpc = async (request, hostId, args, signal, connectionId) => {
			let response;
			try {
				const body = {
					hostId,
					endpoint: request.method,
					args
				};
				if (connectionId !== void 0) body.connectionId = connectionId;
				const init = {
					method: "POST",
					headers: {
						"content-type": "application/json",
						accept: "application/json"
					},
					body: JSON.stringify(body)
				};
				if (signal !== void 0 && signal !== null) init.signal = signal;
				response = await originalFetch(hubUrl(ROUTE_PATHS.transportRpc), init);
			} catch (error) {
				if (signal?.aborted === true) throw error;
				return jsonServerResponse(request.rpcId, failureResult("mhh/carrier", error instanceof Error ? error.message : String(error)));
			}
			if (!response.ok) {
				let data = null;
				try {
					data = await response.json();
				} catch {}
				const hubError = isRecord(data) && isRecord(data.error) ? data.error : null;
				const detail = hubError === null ? "" : [hubError.code, hubError.message ?? hubError.detail].filter((value) => typeof value === "string" && value !== "").join(": ");
				const code = hubError !== null && typeof hubError.code === "string" && hubError.code !== "" ? hubError.code : "mhh/carrier";
				return jsonServerResponse(request.rpcId, failureResult(code, `HTTP ${response.status}${detail === "" ? "" : `: ${detail}`}`));
			}
			let data;
			try {
				data = await response.json();
			} catch {
				return jsonServerResponse(request.rpcId, failureResult("mhh/carrier", "invalid hub response"));
			}
			if (!isRecord(data) || typeof data.ok !== "boolean") return jsonServerResponse(request.rpcId, failureResult("mhh/carrier", "invalid hub response"));
			if (data.ok === true) return jsonServerResponse(request.rpcId, {
				ok: true,
				value: virtualizeRpcValue(request.method, data.value, hostId)
			});
			return jsonServerResponse(request.rpcId, {
				ok: false,
				error: virtualizeRpcError(normalizeRpcError(data.error, "remote-error", "remote call failed"), hostId)
			});
		};
		const handleEventsResult = async (input, init, request) => {
			const args = isRecord(request.payload) && isRecord(request.payload.args) ? request.payload.args : null;
			if (args === null) return originalFetch(input, init);
			const eventId = args.eventId;
			if (typeof eventId !== "string" || eventId === "") return originalFetch(input, init);
			const entry = eventMap.get(eventId);
			if (entry === void 0) return originalFetch(input, init);
			eventMap.delete(eventId);
			if (entry.remoteClientId === null || entry.remoteClientId.length === 0) return jsonServerResponse(request.rpcId, failureResult("events/unavailable", "events connection is not ready"));
			const rewritten = {
				clientId: entry.remoteClientId,
				eventId: entry.remoteEventId,
				outcome: args.outcome
			};
			return callHubRpc(request, entry.hostId, rewritten, init?.signal, entry.connectionId);
		};
		const handleOfficePreviewAvailability = async (input, init, request) => {
			const readLocal = async () => {
				try {
					const response = await originalFetch(input, init);
					if (!response.ok) return false;
					const text = await response.text();
					let envelope;
					try {
						envelope = JSON.parse(text);
					} catch {
						return false;
					}
					if (!isRecord(envelope) || envelope.type !== "server-response" || envelope.rpcId !== request.rpcId) return false;
					const result = envelope.result;
					if (!isRecord(result) || result.ok !== true) return false;
					if (!isRecord(result.value)) return false;
					return result.value.local === true;
				} catch {
					return false;
				}
			};
			const readRemotes = async () => {
				const hostIds = [];
				try {
					const hostsSignal = combineSignalWithTimeout(init?.signal, eventsHostsTimeoutMs);
					const hostsInit = {
						method: "GET",
						headers: { accept: "application/json" },
						cache: "no-store"
					};
					if (hostsSignal !== void 0) hostsInit.signal = hostsSignal;
					const response = await originalFetch(hubUrl(ROUTE_PATHS.hosts), hostsInit);
					if (response.ok) {
						const data = await response.json();
						if (isRecord(data) && Array.isArray(data.hosts)) {
							const seen = /* @__PURE__ */ new Set();
							for (const host of data.hosts) {
								if (!isRecord(host) || typeof host.id !== "string" || host.id === "") continue;
								if (seen.has(host.id)) continue;
								seen.add(host.id);
								hostIds.push(host.id);
							}
						}
					}
				} catch {}
				return Promise.all(hostIds.map(async (hostId) => {
					try {
						const rpcSignal = combineSignalWithTimeout(init?.signal, sessionsTimeoutMs);
						const rpcInit = {
							method: "POST",
							headers: {
								"content-type": "application/json",
								accept: "application/json"
							},
							body: JSON.stringify({
								hostId,
								endpoint: "officePreview/availability",
								args: {}
							})
						};
						if (rpcSignal !== void 0) rpcInit.signal = rpcSignal;
						const response = await originalFetch(hubUrl(ROUTE_PATHS.transportRpc), rpcInit);
						if (!response.ok) return false;
						const data = await response.json();
						if (!isRecord(data) || data.ok !== true || !isRecord(data.value)) return false;
						return data.value.local === true;
					} catch {
						return false;
					}
				}));
			};
			const [local, remotes] = await Promise.all([readLocal(), readRemotes()]);
			return jsonServerResponse(request.rpcId, {
				ok: true,
				value: { local: local || remotes.some(Boolean) }
			});
		};
		const handleAutoResumeDecide = async (input, init, request, args) => {
			const wrapped = isRecord(args.decision);
			const decision = wrapped ? args.decision : args;
			const fields = [
				"resume",
				"dismiss",
				"acknowledge"
			];
			const local = {};
			const byHost = /* @__PURE__ */ new Map();
			let hasLocal = false;
			let hasRemote = false;
			for (const field of fields) {
				const raw = decision[field];
				if (!Array.isArray(raw)) continue;
				const localItems = [];
				for (const item of raw) {
					if (typeof item !== "string") continue;
					const parsed = parseVirtualSessionId(item);
					if (parsed === null) {
						localItems.push(item);
						hasLocal = true;
						continue;
					}
					hasRemote = true;
					let group = byHost.get(parsed.hostId);
					if (group === void 0) {
						group = {};
						byHost.set(parsed.hostId, group);
					}
					const list = Array.isArray(group[field]) ? group[field] : [];
					list.push(parsed.sessionId);
					group[field] = list;
				}
				if (localItems.length > 0) local[field] = localItems;
			}
			if (!hasLocal && !hasRemote) return originalFetch(input, init);
			const buildDecision = (source) => {
				const out = { ...decision };
				out.resume = Array.isArray(source.resume) ? source.resume : [];
				out.dismiss = Array.isArray(source.dismiss) ? source.dismiss : [];
				if (Array.isArray(decision.acknowledge)) out.acknowledge = Array.isArray(source.acknowledge) ? source.acknowledge : [];
				return out;
			};
			const buildArgs = (source) => {
				const built = buildDecision(source);
				return wrapped ? {
					...args,
					decision: built
				} : built;
			};
			const readResult = (data) => {
				if (!isRecord(data) || !isRecord(data.result)) return {
					ok: false,
					error: normalizeRpcError(null, "mhh/carrier", "invalid response")
				};
				const result = data.result;
				if (result.ok === true) return { ok: true };
				return {
					ok: false,
					error: normalizeRpcError(result.error, "remote-error", "remote call failed")
				};
			};
			const tasks = [];
			if (hasLocal) tasks.push((async () => {
				try {
					const payloadRecord = isRecord(request.payload) ? request.payload : {};
					const body = JSON.stringify({
						type: "client-request",
						rpcId: request.rpcId,
						method: request.method,
						payload: {
							...payloadRecord,
							args: buildArgs(local)
						}
					});
					const response = await originalFetch(input, {
						...init ?? {},
						body
					});
					if (!response.ok) return {
						ok: false,
						error: normalizeRpcError(null, "mhh/carrier", `HTTP ${response.status}`)
					};
					let data;
					try {
						data = await response.json();
					} catch {
						return {
							ok: false,
							error: normalizeRpcError(null, "mhh/carrier", "invalid local response")
						};
					}
					return readResult(data);
				} catch (error) {
					if (init?.signal?.aborted === true) throw error;
					return {
						ok: false,
						error: normalizeRpcError(null, "mhh/carrier", error instanceof Error ? error.message : String(error))
					};
				}
			})());
			for (const [hostId, group] of byHost) tasks.push((async () => {
				const response = await callHubRpc(request, hostId, buildArgs(group), init?.signal);
				let data;
				try {
					data = await response.json();
				} catch {
					return {
						ok: false,
						error: normalizeRpcError(null, "mhh/carrier", "invalid hub response")
					};
				}
				return readResult(data);
			})());
			const failure = (await Promise.all(tasks)).find((result) => !result.ok);
			if (failure !== void 0) return jsonServerResponse(request.rpcId, {
				ok: false,
				error: failure.error
			});
			return jsonServerResponse(request.rpcId, {
				ok: true,
				value: void 0
			});
		};
		const fetch = async (input, init) => {
			let endpoint;
			try {
				endpoint = endpointFromPathname(resolveUrl(input, currentBaseURI()).pathname);
			} catch {
				return originalFetch(input, init);
			}
			if (endpoint === null) return originalFetch(input, init);
			const request = parseClientRequest(init);
			if (request === null) return originalFetch(input, init);
			if (request.method === "session/list") return handleSessionList(input, init, request);
			if (endpoint === "$events/result" && request.method === "$events/result") return handleEventsResult(input, init, request);
			if (request.method === "officePreview/availability") return handleOfficePreviewAvailability(input, init, request);
			const args = isRecord(request.payload) && isRecord(request.payload.args) ? request.payload.args : null;
			if (args === null) return originalFetch(input, init);
			if (request.method === "sessionAutoResume/decide") return handleAutoResumeDecide(input, init, request, args);
			if (request.method === "workspace/checkResources") {
				const requestRecord = isRecord(args.request) ? args.request : args;
				const resources = Array.isArray(requestRecord.resources) ? requestRecord.resources : [];
				const paths = [];
				for (const resource of resources) {
					if (!isRecord(resource) || typeof resource.path !== "string" || resource.path === "") continue;
					paths.push(resource.path);
				}
				let targetHost = null;
				if (!paths.some((path) => isLocalWorkspaceResourcePath(path))) for (const path of paths) {
					targetHost = hostForResourcePath(path);
					if (targetHost !== null) break;
				}
				if (targetHost !== null) return callHubRpc(request, targetHost, rewriteVirtualToRaw(args, targetHost), init?.signal);
			}
			if (projectMergeEnabled && request.method === "session/create") {
				const requestRecord = isRecord(args.request) ? args.request : null;
				const workspaceId = requestRecord !== null && typeof requestRecord.workspaceId === "string" ? requestRecord.workspaceId : "";
				const sessionId = requestRecord !== null && typeof requestRecord.sessionId === "string" ? requestRecord.sessionId : "";
				if (requestRecord !== null && workspaceId !== "" && sessionId !== "") {
					const workspaceHost = parseVirtualSessionId(workspaceId)?.hostId ?? null;
					if (workspaceHost !== (parseVirtualSessionId(sessionId)?.hostId ?? null)) {
						const modifiedRequest = { ...requestRecord };
						delete modifiedRequest.sessionId;
						const modifiedArgs = {
							...args,
							request: modifiedRequest
						};
						if (workspaceHost !== null) return callHubRpc(request, workspaceHost, rewriteVirtualToRaw(modifiedArgs, workspaceHost), init?.signal);
						const payloadRecord = isRecord(request.payload) ? request.payload : {};
						const body = JSON.stringify({
							type: request.type,
							rpcId: request.rpcId,
							method: request.method,
							payload: {
								...payloadRecord,
								args: modifiedArgs
							}
						});
						return originalFetch(input, {
							...init ?? {},
							body
						});
					}
				}
			}
			const refs = [];
			collectVirtualRefs(args, refs);
			if (refs.length === 0) return originalFetch(input, init);
			const hostIds = new Set(refs.map((ref) => ref.hostId));
			if (hostIds.size > 1) return jsonServerResponse(request.rpcId, failureResult("mhh/mixed-hosts", "virtual session ids from multiple hosts"));
			const hostId = [...hostIds][0];
			return callHubRpc(request, hostId, rewriteVirtualToRaw(args, hostId), init?.signal);
		};
		const uploadFetch = async (input, init) => {
			let url;
			try {
				url = resolveUrl(input, currentBaseURI());
			} catch {
				return originalFetch(input, init);
			}
			if (!url.pathname.endsWith("/api/session/uploadFileBinary")) return originalFetch(input, init);
			const sessionId = url.searchParams.get("sessionId");
			if (sessionId === null || sessionId === "") return originalFetch(input, init);
			const parsed = parseVirtualSessionId(sessionId);
			if (parsed === null) return originalFetch(input, init);
			const target = new URL(hubUrl(ROUTE_PATHS.transportUpload));
			target.searchParams.set("hostId", parsed.hostId);
			target.searchParams.set("sessionId", parsed.sessionId);
			const name = url.searchParams.get("name");
			if (name !== null) target.searchParams.set("name", name);
			const mediaType = url.searchParams.get("mediaType");
			if (mediaType !== null) target.searchParams.set("mediaType", mediaType);
			const forward = { ...init ?? {} };
			forward.method = init?.method ?? "POST";
			if (forward.duplex === void 0 && typeof ReadableStream !== "undefined" && init?.body instanceof ReadableStream) forward.duplex = "half";
			return originalFetch(target.toString(), forward);
		};
		return {
			fetch,
			uploadFetch
		};
	}

// src/protocol/workspace-merge.ts
	const WORKSPACE_HOST_COUNT_FIELD = "multiHostHubHostCount";
	const WORKSPACE_MEMBER_IDS_FIELD = "multiHostHubWorkspaceIds";

// src/transport/browser/mux.ts
	const MAX_REMOTE_EVENT_PENDING = 1e3;
	const MAX_COMPOSED_PENDING = 1e3;
	function randomConnectionId() {
		const globals = globalThis;
		return `mhh-events-${typeof globals.crypto?.randomUUID === "function" ? globals.crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`}`;
	}
	function randomStreamConnectionId() {
		const globals = globalThis;
		return `mhh-stream-${typeof globals.crypto?.randomUUID === "function" ? globals.crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`}`;
	}
	function createMuxSocket(context, WebSocketImpl, url) {
		const { originalFetch, hubUrl, eventMap, eventsRefreshMs, eventsRetryMs, eventsRetryMaxMs, eventsHostsTimeoutMs, baselineTimeoutMs, releaseOwnerWorkspacePaths, replaceOwnerHostWorkspacePaths, upsertOwnerHostWorkspacePath, removeOwnerHostWorkspacePathById, upsertOwnerHostEnvironmentPath, removeOwnerHostEnvironmentPath, clearOwnerHostWorkspacePaths, setLocalWorkspacePathsFromSource } = context;
		if (typeof WebSocketImpl !== "function") throw new TypeError("WebSocket is not available");
		const projectMergeEnabled = globalThis[PROJECT_MERGE_MARKER] === true;
		const real = new WebSocketImpl(url);
		const listeners = {
			open: [],
			error: [],
			close: [],
			message: []
		};
		const remoteStreams = /* @__PURE__ */ new Map();
		const remoteStreamIds = /* @__PURE__ */ new Set();
		const uplinkChains = /* @__PURE__ */ new Map();
		let socketClosed = false;
		const removeListener = (type, handler) => {
			const list = listeners[type];
			const index = list.findIndex((entry) => entry.handler === handler);
			if (index !== -1) list.splice(index, 1);
		};
		const addListener = (type, handler, options) => {
			if (typeof handler !== "function") return;
			const list = listeners[type];
			if (list.some((entry) => entry.handler === handler)) return;
			list.push({
				handler,
				once: options?.once === true
			});
		};
		const dispatch = (type, event) => {
			for (const entry of [...listeners[type]]) {
				if (!listeners[type].includes(entry)) continue;
				if (entry.once) removeListener(type, entry.handler);
				try {
					entry.handler(event);
				} catch {}
			}
		};
		const emitMessage = (frame) => {
			if (socketClosed) return;
			dispatch("message", { data: JSON.stringify(frame) });
		};
		const abortRemoteStreams = () => {
			for (const [streamId, entry] of remoteStreams) {
				entry.closed = true;
				remoteStreamIds.delete(streamId);
				try {
					entry.controller.abort();
				} catch {}
			}
			remoteStreams.clear();
			uplinkChains.clear();
		};
		const remoteEvents = /* @__PURE__ */ new Map();
		const remoteEventHosts = /* @__PURE__ */ new Map();
		let eventsStreamId = null;
		let localEventsReady = false;
		let pendingEventFrames = [];
		let eventsRefreshTimer = null;
		let eventsRefreshPending = null;
		let eventsGeneration = 0;
		let eventsHostsController = null;
		const abortEventsHostsRefresh = () => {
			const controller = eventsHostsController;
			eventsHostsController = null;
			if (controller === null) return;
			try {
				controller.abort();
			} catch {}
		};
		const clearEventState = () => {
			if (eventsRefreshTimer !== null) {
				clearInterval(eventsRefreshTimer);
				eventsRefreshTimer = null;
			}
			abortEventsHostsRefresh();
			eventsRefreshPending = null;
			eventsGeneration += 1;
			if (eventsStreamId !== null) remoteStreamIds.delete(eventsStreamId);
			eventsStreamId = null;
			localEventsReady = false;
			pendingEventFrames = [];
		};
		const abortRemoteEvents = () => {
			for (const host of [...remoteEventHosts.values()]) stopRemoteEventHost(host, false);
			remoteEventHosts.clear();
			const owned = /* @__PURE__ */ new Set();
			for (const entry of [...remoteEvents.values()]) {
				owned.add(entry.connectionId);
				entry.closed = true;
				try {
					entry.controller.abort();
				} catch {}
			}
			remoteEvents.clear();
			for (const [eventId, mapped] of [...eventMap]) if (owned.has(mapped.connectionId)) eventMap.delete(eventId);
		};
		const warnRemoteEvents = (message) => {
			try {
				if (typeof console !== "undefined" && typeof console.warn === "function") console.warn(`multi-host-hub: ${message}`);
			} catch {}
		};
		const emitEventValue = (value) => {
			const streamId = eventsStreamId;
			if (streamId === null || socketClosed) return;
			const frame = {
				type: "item",
				streamId,
				value
			};
			if (localEventsReady) emitMessage(frame);
			else if (pendingEventFrames.length < MAX_REMOTE_EVENT_PENDING) pendingEventFrames.push(frame);
		};
		const flushEventFrames = () => {
			if (!localEventsReady || socketClosed) return;
			const frames = pendingEventFrames;
			pendingEventFrames = [];
			for (const frame of frames) emitMessage(frame);
		};
		const emitSyntheticSessionAdded = (items) => {
			if (socketClosed || eventsStreamId === null) return false;
			let emitted = false;
			for (const item of items) {
				if (!isRecord(item) || typeof item.sessionId !== "string" || item.sessionId === "") continue;
				emitEventValue({
					type: "emit",
					event: "api-session/added",
					args: [item]
				});
				emitted = true;
			}
			return emitted;
		};
		const emitSyntheticSessionStatus = (sessionId, running) => {
			if (socketClosed || eventsStreamId === null || !localEventsReady || sessionId === "") return false;
			emitEventValue({
				type: "emit",
				event: "api-session/status",
				args: [sessionId, running]
			});
			return true;
		};
		context.setRemoteSessionEmitter(emitSyntheticSessionAdded);
		context.setRemoteSessionStatusEmitter(emitSyntheticSessionStatus);
		const clearRemoteSessionEmitter = () => {
			context.clearRemoteSessionEmitter(emitSyntheticSessionAdded);
			context.clearRemoteSessionStatusEmitter(emitSyntheticSessionStatus);
		};
		const clearRemoteEventRetry = (host) => {
			if (host.retryTimer === null) return;
			clearTimeout(host.retryTimer);
			host.retryTimer = null;
		};
		const finishRemoteEventConnection = (entry, reason, options = {}) => {
			if (entry.closed) return;
			entry.closed = true;
			entry.pending = [];
			if (remoteEvents.get(entry.connectionId) === entry) remoteEvents.delete(entry.connectionId);
			const cancelled = [];
			for (const [eventId, mapped] of [...eventMap]) {
				if (mapped.connectionId !== entry.connectionId) continue;
				eventMap.delete(eventId);
				cancelled.push(eventId);
			}
			if (options.notify !== false) for (const eventId of cancelled) emitEventValue({
				type: "cancel",
				eventId
			});
			if (reason !== "") warnRemoteEvents(reason);
			const host = remoteEventHosts.get(entry.hostId);
			if (host !== void 0 && host.entry === entry) host.entry = null;
			if (options.reconnect !== false && host !== void 0 && !host.stopped && !socketClosed && eventsStreamId === host.streamId) scheduleRemoteEventReconnect(host);
		};
		const stopRemoteEventHost = (host, notify) => {
			if (host.stopped) return;
			host.stopped = true;
			clearRemoteEventRetry(host);
			const entry = host.entry;
			host.entry = null;
			if (entry !== null) {
				finishRemoteEventConnection(entry, "", {
					reconnect: false,
					notify
				});
				try {
					entry.controller.abort();
				} catch {}
			}
			remoteEventHosts.delete(host.hostId);
		};
		const scheduleRemoteEventReconnect = (host) => {
			if (host.stopped || host.retryTimer !== null) return;
			const delay = host.retryDelayMs;
			host.retryDelayMs = Math.min(eventsRetryMaxMs, host.retryDelayMs * 2);
			host.retryTimer = setTimeout(() => {
				host.retryTimer = null;
				if (host.stopped || socketClosed || eventsStreamId !== host.streamId) return;
				connectRemoteEventHost(host);
			}, delay);
		};
		const emitRemoteSessionEvent = (entry, event, args) => {
			if (!event.startsWith("api-session/")) return;
			let nextArgs;
			if (event === "api-session/added") {
				const summary = args[0];
				if (!isRecord(summary) || typeof summary.sessionId !== "string" || summary.sessionId === "") return;
				nextArgs = [virtualizeStructured(summary, entry.hostId), ...args.slice(1)];
			} else {
				const first = args[0];
				nextArgs = typeof first === "string" ? [toVirtualId(entry.hostId, first), ...args.slice(1)] : args;
			}
			emitEventValue({
				type: "emit",
				event,
				args: nextArgs
			});
		};
		const processRemoteEventValue = (entry, value) => {
			if (entry.closed || socketClosed) return;
			if (!isRecord(value) || typeof value.type !== "string") return;
			const frame = value;
			if (frame.type === "ready") {
				if (entry.remoteClientId !== null) return;
				if (typeof frame.clientId !== "string" || frame.clientId === "") return;
				entry.remoteClientId = frame.clientId;
				const host = remoteEventHosts.get(entry.hostId);
				if (host !== void 0 && host.entry === entry) host.retryDelayMs = eventsRetryMs;
				const queued = entry.pending;
				entry.pending = [];
				for (const queuedValue of queued) processRemoteEventValue(entry, queuedValue);
				return;
			}
			if (entry.remoteClientId === null) {
				if (entry.pending.length < MAX_REMOTE_EVENT_PENDING) entry.pending.push(frame);
				return;
			}
			if (frame.type === "emit") {
				if (typeof frame.event !== "string" || !Array.isArray(frame.args)) return;
				emitRemoteSessionEvent(entry, frame.event, frame.args);
				return;
			}
			if (frame.type === "waterfall") {
				if (frame.event !== "approval/request" && frame.event !== "user-questions/request") return;
				if (typeof frame.eventId !== "string" || frame.eventId === "") return;
				if (typeof frame.agentId !== "string" || frame.agentId === "") return;
				const eventId = syntheticEventId(entry.hostId, frame.eventId);
				const agentId = toVirtualId(entry.hostId, frame.agentId);
				if (agentId === "") return;
				eventMap.set(eventId, {
					hostId: entry.hostId,
					connectionId: entry.connectionId,
					remoteClientId: entry.remoteClientId,
					remoteEventId: frame.eventId
				});
				emitEventValue({
					type: "waterfall",
					event: frame.event,
					eventId,
					agentId,
					request: virtualizeStructured(frame.request, entry.hostId)
				});
				return;
			}
			if (frame.type === "cancel") {
				if (typeof frame.eventId !== "string" || frame.eventId === "") return;
				const eventId = syntheticEventId(entry.hostId, frame.eventId);
				const mapped = eventMap.get(eventId);
				if (mapped === void 0 || mapped.connectionId !== entry.connectionId) return;
				eventMap.delete(eventId);
				emitEventValue({
					type: "cancel",
					eventId
				});
			}
		};
		const connectRemoteEventHost = (host) => {
			if (host.stopped || host.entry !== null || socketClosed || eventsStreamId !== host.streamId) return;
			const streamId = host.streamId;
			const hostId = host.hostId;
			const connectionId = randomConnectionId();
			const controller = new AbortController();
			const entry = {
				hostId,
				connectionId,
				controller,
				remoteClientId: null,
				pending: [],
				closed: false
			};
			host.entry = entry;
			remoteEvents.set(connectionId, entry);
			const inactive = () => entry.closed || socketClosed || eventsStreamId !== streamId;
			(async () => {
				let response;
				try {
					response = await originalFetch(hubUrl(ROUTE_PATHS.transportStream), {
						method: "POST",
						headers: {
							"content-type": "application/json",
							accept: "application/x-ndjson"
						},
						body: JSON.stringify({
							hostId,
							endpoint: REMOTE_EVENT_STREAM_ENDPOINT,
							...REMOTE_EVENT_STREAM_PAYLOAD,
							connectionId
						}),
						signal: controller.signal
					});
				} catch (error) {
					if (!inactive()) finishRemoteEventConnection(entry, `events stream for ${hostId} failed: ${error instanceof Error ? error.message : String(error)}`);
					return;
				}
				if (inactive()) {
					try {
						await response.body?.cancel();
					} catch {}
					return;
				}
				if (!response.ok) {
					let detail = `HTTP ${response.status}`;
					try {
						const data = await response.json();
						if (isRecord(data) && isRecord(data.error)) {
							const combined = [typeof data.error.code === "string" ? data.error.code : "", typeof data.error.message === "string" ? data.error.message : typeof data.error.detail === "string" ? data.error.detail : ""].filter((part) => part !== "").join(": ");
							if (combined !== "") detail = `${detail}: ${combined}`;
						}
					} catch {}
					if (!inactive()) finishRemoteEventConnection(entry, `events stream for ${hostId} failed: ${detail}`);
					return;
				}
				if (response.body === null) {
					if (!inactive()) finishRemoteEventConnection(entry, `events stream for ${hostId} ended`);
					return;
				}
				const reader = response.body.getReader();
				const decoder = new TextDecoder();
				let buffer = "";
				let stop = false;
				const processLine = (line) => {
					const trimmed = line.trim();
					if (trimmed === "") return;
					let frame;
					try {
						frame = JSON.parse(trimmed);
					} catch {
						return;
					}
					if (!isRecord(frame) || typeof frame.type !== "string") return;
					if (frame.type === "item") {
						if (!("value" in frame)) return;
						processRemoteEventValue(entry, frame.value);
					} else if (frame.type === "error") {
						stop = true;
						const detail = [isRecord(frame.error) && typeof frame.error.code === "string" ? frame.error.code : "", isRecord(frame.error) && typeof frame.error.message === "string" ? frame.error.message : ""].filter((part) => part !== "").join(": ");
						finishRemoteEventConnection(entry, `events stream for ${hostId} failed${detail === "" ? "" : `: ${detail}`}`);
					} else if (frame.type === "end") {
						stop = true;
						finishRemoteEventConnection(entry, `events stream for ${hostId} ended`);
					}
				};
				try {
					while (!stop) {
						const chunk = await reader.read();
						if (chunk.done) break;
						if (chunk.value !== void 0) buffer += decoder.decode(chunk.value, { stream: true });
						let newline = buffer.indexOf("\n");
						while (newline !== -1) {
							const line = buffer.slice(0, newline);
							buffer = buffer.slice(newline + 1);
							processLine(line);
							if (stop) break;
							newline = buffer.indexOf("\n");
						}
						if (inactive()) break;
					}
					if (!stop && !inactive()) {
						buffer += decoder.decode();
						if (buffer.trim() !== "") processLine(buffer);
					}
				} catch (error) {
					if (!inactive() && !stop) finishRemoteEventConnection(entry, `events stream for ${hostId} failed: ${error instanceof Error ? error.message : String(error)}`);
				} finally {
					try {
						await reader.cancel();
					} catch {}
				}
				if (!inactive() && !stop) finishRemoteEventConnection(entry, `events stream for ${hostId} ended`);
			})();
		};
		const reconcileRemoteEventHosts = (streamId, hostIds) => {
			if (socketClosed || eventsStreamId !== streamId) return;
			const desired = new Set(hostIds);
			for (const [hostId, host] of [...remoteEventHosts]) {
				if (host.streamId === streamId && desired.has(hostId)) continue;
				stopRemoteEventHost(host, true);
			}
			for (const hostId of hostIds) {
				if (remoteEventHosts.has(hostId)) continue;
				const host = {
					hostId,
					streamId,
					entry: null,
					retryTimer: null,
					retryDelayMs: eventsRetryMs,
					stopped: false
				};
				remoteEventHosts.set(hostId, host);
				connectRemoteEventHost(host);
			}
		};
		const startRemoteEvents = (streamId) => {
			const generation = ++eventsGeneration;
			const refresh = () => {
				if (socketClosed || eventsStreamId !== streamId || eventsGeneration !== generation) return;
				if (eventsRefreshPending === generation) return;
				eventsRefreshPending = generation;
				const controller = new AbortController();
				eventsHostsController = controller;
				const signal = combineSignalWithTimeout(controller.signal, eventsHostsTimeoutMs);
				(async () => {
					try {
						let hostIds = null;
						try {
							const init = {
								method: "GET",
								headers: { accept: "application/json" },
								cache: "no-store"
							};
							if (signal !== void 0) init.signal = signal;
							const response = await originalFetch(hubUrl(ROUTE_PATHS.hosts), init);
							if (!response.ok) warnRemoteEvents(`could not list hosts for events stream: HTTP ${response.status}`);
							else {
								const data = await response.json();
								if (isRecord(data) && Array.isArray(data.hosts)) {
									const seen = /* @__PURE__ */ new Set();
									hostIds = [];
									for (const host of data.hosts) {
										if (!isRecord(host) || typeof host.id !== "string" || host.id === "") continue;
										if (seen.has(host.id)) continue;
										seen.add(host.id);
										hostIds.push(host.id);
									}
								}
							}
						} catch (error) {
							if (!socketClosed && eventsStreamId === streamId && eventsGeneration === generation) warnRemoteEvents(`could not list hosts for events stream: ${error instanceof Error ? error.message : String(error)}`);
						}
						if (socketClosed || eventsStreamId !== streamId || eventsGeneration !== generation) return;
						if (hostIds !== null) reconcileRemoteEventHosts(streamId, hostIds);
					} finally {
						if (eventsHostsController === controller) eventsHostsController = null;
						if (eventsRefreshPending === generation) eventsRefreshPending = null;
					}
				})();
			};
			refresh();
			if (eventsRefreshMs > 0) eventsRefreshTimer = setInterval(refresh, eventsRefreshMs);
		};
		const startRemoteStream = (streamId, hostId, endpoint, args) => {
			const controller = new AbortController();
			const connectionId = randomStreamConnectionId();
			const entry = {
				controller,
				cancelled: false,
				closed: false,
				hostId,
				connectionId,
				endpoint
			};
			remoteStreams.set(streamId, entry);
			remoteStreamIds.add(streamId);
			const finish = () => {
				if (remoteStreams.get(streamId) === entry) {
					remoteStreams.delete(streamId);
					remoteStreamIds.delete(streamId);
				}
			};
			const inactive = () => entry.cancelled || entry.closed || socketClosed;
			const sendFrame = (frame) => {
				if (inactive()) return;
				emitMessage(frame);
			};
			(async () => {
				let response;
				try {
					response = await originalFetch(hubUrl(ROUTE_PATHS.transportStream), {
						method: "POST",
						headers: {
							"content-type": "application/json",
							accept: "application/x-ndjson"
						},
						body: JSON.stringify({
							hostId,
							endpoint,
							args,
							connectionId
						}),
						signal: controller.signal
					});
				} catch (error) {
					if (inactive()) {
						finish();
						return;
					}
					sendFrame({
						type: "end",
						streamId
					});
					finish();
					return;
				}
				if (inactive()) {
					try {
						await response.body?.cancel();
					} catch {}
					finish();
					return;
				}
				if (!response.ok) {
					if (retryableStreamStatus(response.status)) {
						try {
							await response.body?.cancel();
						} catch {}
						if (!inactive()) sendFrame({
							type: "end",
							streamId
						});
						finish();
						return;
					}
					let data = null;
					try {
						data = await response.json();
					} catch {}
					if (inactive()) {
						finish();
						return;
					}
					const hubError = isRecord(data) && isRecord(data.error) ? data.error : null;
					sendFrame({
						type: "error",
						streamId,
						error: virtualizeRpcError(normalizeRpcError(hubError, "mhh/carrier", `HTTP ${response.status}`), hostId)
					});
					finish();
					return;
				}
				if (response.body === null) {
					sendFrame({
						type: "end",
						streamId
					});
					finish();
					return;
				}
				const reader = response.body.getReader();
				const decoder = new TextDecoder();
				let buffer = "";
				let terminal = false;
				let stop = false;
				const processLine = (line) => {
					const trimmed = line.trim();
					if (trimmed === "") return;
					let frame;
					try {
						frame = JSON.parse(trimmed);
					} catch {
						return;
					}
					if (!isRecord(frame) || typeof frame.type !== "string") return;
					if (frame.type === "item") {
						if (!("value" in frame)) return;
						const value = virtualizeStreamValue(frame.value, hostId, endpoint);
						if (value === void 0) return;
						sendFrame({
							type: "item",
							streamId,
							value
						});
					} else if (frame.type === "error") {
						terminal = true;
						stop = true;
						sendFrame({
							type: "error",
							streamId,
							error: virtualizeRpcError(normalizeRpcError(frame.error, "mhh/carrier", "remote stream failed"), hostId)
						});
					} else if (frame.type === "end") {
						terminal = true;
						stop = true;
						sendFrame({
							type: "end",
							streamId
						});
					}
				};
				try {
					while (!stop) {
						const chunk = await reader.read();
						if (chunk.done) break;
						if (chunk.value !== void 0) buffer += decoder.decode(chunk.value, { stream: true });
						let newline = buffer.indexOf("\n");
						while (newline !== -1) {
							const line = buffer.slice(0, newline);
							buffer = buffer.slice(newline + 1);
							processLine(line);
							if (stop) break;
							newline = buffer.indexOf("\n");
						}
						if (inactive()) break;
					}
					if (!stop && !inactive()) {
						buffer += decoder.decode();
						if (buffer.trim() !== "") processLine(buffer);
					}
				} catch (error) {
					if (!inactive() && !terminal) {
						terminal = true;
						sendFrame({
							type: "end",
							streamId
						});
					}
				} finally {
					try {
						await reader.cancel();
					} catch {}
				}
				if (terminal || stop) try {
					controller.abort();
				} catch {}
				else if (!inactive()) sendFrame({
					type: "end",
					streamId
				});
				finish();
			})();
		};
		const composedStreams = /* @__PURE__ */ new Map();
		const isComposedEndpoint = (endpoint) => endpoint === "session/control" || endpoint === "sessionStatus/follow" || endpoint === "workspace/follow" || endpoint === "session/searchStream" || endpoint === "officePreview/events" || endpoint === "sessionAutoResume/watch" || endpoint === "forgePanel/changeRequestStates";
		const emptyWorkspaceSource = () => ({
			items: /* @__PURE__ */ new Map(),
			itemOrder: [],
			environments: /* @__PURE__ */ new Map(),
			archived: [],
			pinned: []
		});
		const workspaceSourceFromBaseline = (value) => {
			const source = emptyWorkspaceSource();
			if (!isRecord(value)) return source;
			const baseline = value;
			if (Array.isArray(baseline.items)) for (const item of baseline.items) {
				if (!isRecord(item)) continue;
				const workspace = item;
				if (typeof workspace.workspaceId !== "string") continue;
				source.items.set(workspace.workspaceId, workspace);
				if (!source.itemOrder.includes(workspace.workspaceId)) source.itemOrder.push(workspace.workspaceId);
			}
			if (Array.isArray(baseline.environments)) for (const environment of baseline.environments) {
				if (!isRecord(environment)) continue;
				const view = environment;
				if (typeof view.environmentId !== "string") continue;
				source.environments.set(view.environmentId, view);
			}
			if (Array.isArray(baseline.archivedSessionIds)) source.archived = baseline.archivedSessionIds.filter((id) => typeof id === "string");
			if (Array.isArray(baseline.pinnedSessionIds)) source.pinned = baseline.pinnedSessionIds.filter((id) => typeof id === "string");
			return source;
		};
		const copyWorkspaceSource = (target, source) => {
			target.items = source.items;
			target.itemOrder = source.itemOrder;
			target.environments = source.environments;
			target.archived = source.archived;
			target.pinned = source.pinned;
		};
		const workspaceSourceFor = (stream, key) => {
			if (key === "local") return stream.localWorkspace;
			return stream.hostWorkspace.get(key) ?? null;
		};
		const ensureHostWorkspaceSource = (stream, hostId) => {
			let source = stream.hostWorkspace.get(hostId);
			if (source === void 0) {
				source = emptyWorkspaceSource();
				stream.hostWorkspace.set(hostId, source);
			}
			if (!stream.workspaceSourceOrder.includes(hostId)) stream.workspaceSourceOrder.push(hostId);
			return source;
		};
		const isoTime = (value) => {
			if (typeof value !== "string") return null;
			const parsed = Date.parse(value);
			return Number.isFinite(parsed) ? parsed : null;
		};
		const earlierIso = (left, right) => {
			const l = isoTime(left);
			const r = isoTime(right);
			if (l === null) return typeof right === "string" ? right : void 0;
			if (r === null) return typeof left === "string" ? left : void 0;
			return r < l ? right : left;
		};
		const laterIso = (left, right) => {
			const l = isoTime(left);
			const r = isoTime(right);
			if (l === null) return typeof right === "string" ? right : void 0;
			if (r === null) return typeof left === "string" ? left : void 0;
			return r > l ? right : left;
		};
		const mergedWorkspaceGroups = (stream) => {
			const entries = [];
			const pathSourceCounts = /* @__PURE__ */ new Map();
			for (const key of stream.workspaceSourceOrder) {
				const source = workspaceSourceFor(stream, key);
				if (source === null) continue;
				for (const id of source.itemOrder) {
					const item = source.items.get(id);
					if (item === void 0) continue;
					entries.push({
						sourceKey: key,
						item
					});
					if (typeof item.path === "string" && item.path !== "") {
						let counts = pathSourceCounts.get(item.path);
						if (counts === void 0) {
							counts = /* @__PURE__ */ new Map();
							pathSourceCounts.set(item.path, counts);
						}
						counts.set(key, (counts.get(key) ?? 0) + 1);
					}
				}
			}
			const mergeablePaths = /* @__PURE__ */ new Set();
			for (const [path, counts] of pathSourceCounts) {
				let mergeable = true;
				for (const count of counts.values()) if (count > 1) {
					mergeable = false;
					break;
				}
				if (mergeable) mergeablePaths.add(path);
			}
			const groups = /* @__PURE__ */ new Map();
			const order = [];
			for (const { sourceKey, item } of entries) {
				const path = typeof item.path === "string" && item.path !== "" ? item.path : null;
				const groupKey = path !== null && mergeablePaths.has(path) ? `path:${path}` : `item:${sourceKey}:${item.workspaceId}`;
				const existing = groups.get(groupKey);
				if (existing === void 0) {
					groups.set(groupKey, {
						representative: item,
						members: [item],
						sourceKeys: /* @__PURE__ */ new Set([sourceKey])
					});
					order.push(groupKey);
				} else {
					existing.sourceKeys.add(sourceKey);
					if (!existing.members.some((member) => member.workspaceId === item.workspaceId)) existing.members.push(item);
				}
			}
			return order.map((key) => groups.get(key));
		};
		const mergeWorkspaceMembers = (representative, members, hostCount) => {
			if (members.length <= 1) return representative;
			const sessionIds = [];
			for (const member of members) {
				if (!Array.isArray(member.sessionIds)) continue;
				for (const id of member.sessionIds) if (typeof id === "string" && !sessionIds.includes(id)) sessionIds.push(id);
			}
			let createdAt = representative.createdAt;
			let updatedAt = representative.updatedAt;
			for (const member of members) {
				if (member === representative) continue;
				createdAt = earlierIso(createdAt, member.createdAt);
				updatedAt = laterIso(updatedAt, member.updatedAt);
			}
			const memberIds = [];
			for (const member of members) {
				if (typeof member.workspaceId !== "string" || member.workspaceId === "") continue;
				if (!memberIds.includes(member.workspaceId)) memberIds.push(member.workspaceId);
			}
			const merged = {
				...representative,
				sessionIds
			};
			if (hostCount > 1) merged[WORKSPACE_HOST_COUNT_FIELD] = hostCount;
			if (memberIds.length > 1) merged[WORKSPACE_MEMBER_IDS_FIELD] = memberIds;
			if (createdAt !== void 0) merged.createdAt = createdAt;
			if (updatedAt !== void 0) merged.updatedAt = updatedAt;
			return merged;
		};
		const mergedWorkspaceBaselineValue = (stream) => {
			const items = [];
			const environments = [];
			const archived = [];
			const pinned = [];
			const seenEnvironments = /* @__PURE__ */ new Set();
			if (projectMergeEnabled) for (const group of mergedWorkspaceGroups(stream)) items.push(mergeWorkspaceMembers(group.representative, group.members, group.sourceKeys.size));
			else {
				const seenItems = /* @__PURE__ */ new Set();
				for (const key of stream.workspaceSourceOrder) {
					const source = workspaceSourceFor(stream, key);
					if (source === null) continue;
					for (const id of source.itemOrder) {
						const item = source.items.get(id);
						if (item === void 0 || seenItems.has(id)) continue;
						seenItems.add(id);
						items.push(item);
					}
				}
			}
			for (const key of stream.workspaceSourceOrder) {
				const source = workspaceSourceFor(stream, key);
				if (source === null) continue;
				for (const [id, environment] of source.environments) {
					if (seenEnvironments.has(id)) continue;
					seenEnvironments.add(id);
					environments.push(environment);
				}
				for (const id of source.archived) if (!archived.includes(id)) archived.push(id);
				for (const id of source.pinned) if (!pinned.includes(id)) pinned.push(id);
			}
			return {
				items,
				environments,
				archivedSessionIds: archived,
				pinnedSessionIds: pinned
			};
		};
		const mergedWorkspaceOrder = (stream) => {
			const order = [];
			if (projectMergeEnabled) {
				const representativeByMember = /* @__PURE__ */ new Map();
				for (const group of mergedWorkspaceGroups(stream)) for (const member of group.members) representativeByMember.set(member.workspaceId, group.representative.workspaceId);
				for (const key of stream.workspaceSourceOrder) {
					const source = workspaceSourceFor(stream, key);
					if (source === null) continue;
					for (const id of source.itemOrder) {
						const representative = representativeByMember.get(id) ?? id;
						if (!order.includes(representative)) order.push(representative);
					}
				}
				return order;
			}
			for (const key of stream.workspaceSourceOrder) {
				const source = workspaceSourceFor(stream, key);
				if (source === null) continue;
				for (const id of source.itemOrder) if (!order.includes(id)) order.push(id);
			}
			return order;
		};
		const mergedArchived = (stream) => {
			const archived = [];
			for (const key of stream.workspaceSourceOrder) {
				const source = workspaceSourceFor(stream, key);
				if (source === null) continue;
				for (const id of source.archived) if (!archived.includes(id)) archived.push(id);
			}
			return archived;
		};
		const mergedPinned = (stream) => {
			const pinned = [];
			for (const key of stream.workspaceSourceOrder) {
				const source = workspaceSourceFor(stream, key);
				if (source === null) continue;
				for (const id of source.pinned) if (!pinned.includes(id)) pinned.push(id);
			}
			return pinned;
		};
		const composedAutoResumeView = (stream) => {
			const local = stream.localAutoResume;
			const remote = [...stream.hostAutoResume.values()];
			const items = [];
			const earlierRuns = [];
			if (local !== null) {
				if (Array.isArray(local.items)) items.push(...local.items);
				if (Array.isArray(local.earlierRuns)) earlierRuns.push(...local.earlierRuns);
			}
			for (const view of remote) {
				if (Array.isArray(view.items)) items.push(...view.items);
				if (Array.isArray(view.earlierRuns)) earlierRuns.push(...view.earlierRuns);
			}
			const meta = local ?? remote[0] ?? null;
			earlierRuns.sort((left, right) => {
				return (isRecord(left) && typeof left.startedAt === "number" && Number.isFinite(left.startedAt) ? left.startedAt : Number.POSITIVE_INFINITY) - (isRecord(right) && typeof right.startedAt === "number" && Number.isFinite(right.startedAt) ? right.startedAt : Number.POSITIVE_INFINITY);
			});
			return {
				...meta ?? {},
				items,
				earlierRuns
			};
		};
		const applyWorkspaceIncrement = (source, frame) => {
			if (frame.type === "replace") {
				copyWorkspaceSource(source, workspaceSourceFromBaseline(frame.value));
				return;
			}
			if (frame.type === "upsert" && isRecord(frame.workspace) && typeof frame.workspace.workspaceId === "string") {
				const workspace = frame.workspace;
				const id = workspace.workspaceId;
				if (!source.items.has(id)) source.itemOrder.unshift(id);
				source.items.set(id, workspace);
				return;
			}
			if (frame.type === "remove" && typeof frame.workspaceId === "string") {
				source.items.delete(frame.workspaceId);
				source.itemOrder = source.itemOrder.filter((id) => id !== frame.workspaceId);
				return;
			}
			if (frame.type === "order" && Array.isArray(frame.workspaceIds)) {
				const order = [...frame.workspaceIds.filter((id) => typeof id === "string")];
				for (const id of source.items.keys()) if (!order.includes(id)) order.push(id);
				source.itemOrder = order;
				return;
			}
			if (frame.type === "archived" && Array.isArray(frame.archivedSessionIds)) {
				source.archived = frame.archivedSessionIds.filter((id) => typeof id === "string");
				return;
			}
			if (frame.type === "pinned" && Array.isArray(frame.pinnedSessionIds)) {
				source.pinned = frame.pinnedSessionIds.filter((id) => typeof id === "string");
				return;
			}
			if (frame.type === "environment" && isRecord(frame.environment) && typeof frame.environment.environmentId === "string") {
				source.environments.set(frame.environment.environmentId, frame.environment);
				return;
			}
			if (frame.type === "environmentRemoved" && typeof frame.environmentId === "string") source.environments.delete(frame.environmentId);
		};
		const clearComposedBaselineTimer = (stream) => {
			if (stream.baselineTimer === null) return;
			clearTimeout(stream.baselineTimer);
			stream.baselineTimer = null;
		};
		const emitComposedItem = (stream, value) => {
			if (stream.stopped || socketClosed) return;
			emitMessage({
				type: "item",
				streamId: stream.streamId,
				value
			});
		};
		const emitComposedEnd = (stream) => {
			if (stream.stopped || socketClosed) return;
			emitMessage({
				type: "end",
				streamId: stream.streamId
			});
		};
		const MERGED_WORKSPACE_REPLACE = Symbol("merged-workspace-replace");
		const resolveComposedValue = (stream, value) => {
			if (value === MERGED_WORKSPACE_REPLACE) return {
				type: "replace",
				value: mergedWorkspaceBaselineValue(stream)
			};
			return value;
		};
		const queueComposedValue = (stream, value) => {
			if (stream.stopped) return;
			if (stream.baselineFlushed) emitComposedItem(stream, resolveComposedValue(stream, value));
			else if (stream.pending.length < MAX_COMPOSED_PENDING) stream.pending.push(value);
		};
		const emitWorkspaceReplace = (stream) => {
			emitComposedItem(stream, {
				type: "replace",
				value: mergedWorkspaceBaselineValue(stream)
			});
		};
		const emitControlBaselineProjections = (stream, projections) => {
			for (const [sessionId, rawBaseline] of Object.entries(projections)) {
				if (!isRecord(rawBaseline)) continue;
				const values = isRecord(rawBaseline.values) ? rawBaseline.values : {};
				const changes = Object.entries(values).map(([key, val]) => ({
					key,
					val
				}));
				emitComposedItem(stream, {
					type: "projection",
					sessionId,
					seq: typeof rawBaseline.asOfSeq === "number" ? rawBaseline.asOfSeq : 0,
					changes
				});
			}
		};
		const foldChangeStates = (target, states) => {
			for (const state of states) if (isRecord(state) && typeof state.url === "string") target.set(state.url, state);
		};
		const composedChangeStatesFrame = (stream) => {
			if (stream.localChangeStates === null && stream.hostChangeStates.size === 0) return null;
			const states = [];
			if (stream.localChangeStates !== null) states.push(...stream.localChangeStates.values());
			for (const hostStates of stream.hostChangeStates.values()) states.push(...hostStates.values());
			return {
				type: "baseline",
				states
			};
		};
		const composedBaselineFrame = (stream) => {
			if (stream.endpoint === "session/control") {
				if (stream.localControlBaseline === null && stream.hostControlBaselines.size === 0) return null;
				const projections = {};
				if (stream.localControlBaseline !== null && isRecord(stream.localControlBaseline.projections)) Object.assign(projections, stream.localControlBaseline.projections);
				for (const baseline of stream.hostControlBaselines.values()) if (isRecord(baseline.projections)) Object.assign(projections, baseline.projections);
				return {
					type: "baseline",
					value: {
						...stream.localControlExtra,
						projections
					}
				};
			}
			if (stream.endpoint === "sessionStatus/follow") {
				if (stream.localStatusItems === null && stream.hostStatusItems.size === 0) return null;
				const items = [];
				if (stream.localStatusItems !== null) items.push(...stream.localStatusItems);
				for (const hostItems of stream.hostStatusItems.values()) items.push(...hostItems);
				return {
					type: "baseline",
					items
				};
			}
			if (stream.endpoint === "officePreview/events" || stream.endpoint === "session/searchStream" || stream.endpoint === "sessionAutoResume/watch") return null;
			if (stream.endpoint === "forgePanel/changeRequestStates") return composedChangeStatesFrame(stream);
			if (stream.localWorkspace === null && stream.hostWorkspace.size === 0) return null;
			return {
				type: "baseline",
				value: mergedWorkspaceBaselineValue(stream)
			};
		};
		const flushComposedBaseline = (stream) => {
			if (stream.stopped || stream.baselineFlushed) return;
			const frame = composedBaselineFrame(stream);
			if (frame === null) return;
			stream.baselineFlushed = true;
			clearComposedBaselineTimer(stream);
			emitComposedItem(stream, frame);
			const pending = stream.pending;
			stream.pending = [];
			for (const value of pending) emitComposedItem(stream, resolveComposedValue(stream, value));
		};
		const maybeFlushComposedBaseline = (stream) => {
			if (stream.stopped || stream.baselineFlushed) return;
			if (!stream.baselineFlushRequested) {
				if (!stream.hostsKnown || !stream.localBaselineSettled) return;
				for (const host of stream.hosts.values()) if (!host.baselineSettled) return;
			}
			flushComposedBaseline(stream);
		};
		const stopComposedHostConnection = (host) => {
			host.token += 1;
			if (host.retryTimer !== null) {
				clearTimeout(host.retryTimer);
				host.retryTimer = null;
			}
			const controller = host.controller;
			host.controller = null;
			host.connectionId = null;
			if (controller === null) return;
			try {
				controller.abort();
			} catch {}
		};
		const removeComposedHost = (stream, hostId) => {
			const host = stream.hosts.get(hostId);
			if (host !== void 0) {
				host.stopped = true;
				stopComposedHostConnection(host);
				stream.hosts.delete(hostId);
			}
			if (stream.endpoint === "session/control") {
				stream.hostControlBaselines.delete(hostId);
				return;
			}
			if (stream.endpoint === "sessionStatus/follow") {
				stream.hostStatusItems.delete(hostId);
				return;
			}
			if (stream.endpoint === "session/searchStream") {
				stream.remoteSearchDone.delete(hostId);
				return;
			}
			if (stream.endpoint === "sessionAutoResume/watch") {
				stream.hostAutoResume.delete(hostId);
				if (stream.baselineFlushed) emitComposedItem(stream, composedAutoResumeView(stream));
				return;
			}
			if (stream.endpoint === "officePreview/events") return;
			if (stream.endpoint === "forgePanel/changeRequestStates") {
				stream.hostChangeStates.delete(hostId);
				if (stream.baselineFlushed) {
					const frame = composedChangeStatesFrame(stream);
					if (frame !== null) emitComposedItem(stream, frame);
				}
				return;
			}
			const source = stream.hostWorkspace.get(hostId);
			stream.hostWorkspace.delete(hostId);
			stream.workspaceSourceOrder = stream.workspaceSourceOrder.filter((key) => key !== hostId);
			clearOwnerHostWorkspacePaths(stream, hostId);
			if (source === void 0 || !stream.baselineFlushed) return;
			emitWorkspaceReplace(stream);
		};
		const convertControlBaseline = (value, hostId) => {
			if (!isRecord(value) || value.type !== "baseline" || !isRecord(value.value)) return null;
			const rawProjections = isRecord(value.value.projections) ? value.value.projections : {};
			const projections = {};
			for (const [sessionId, baseline] of Object.entries(rawProjections)) projections[toVirtualId(hostId, sessionId)] = virtualizeProjectionBaseline(baseline, hostId);
			return {
				...value.value,
				projections
			};
		};
		const convertControlProjection = (value, hostId) => {
			if (!isRecord(value) || value.type !== "projection") return null;
			const sessionId = typeof value.sessionId === "string" ? toVirtualId(hostId, value.sessionId) : value.sessionId;
			const changes = Array.isArray(value.changes) ? value.changes.map((change) => {
				if (!isRecord(change)) return change;
				if (change.key === "subagentCatalog" && Array.isArray(change.val)) return {
					...change,
					val: change.val.map((entry) => {
						if (!isRecord(entry) || typeof entry.id !== "string") return entry;
						return {
							...entry,
							id: toVirtualId(hostId, entry.id)
						};
					})
				};
				return change;
			}) : value.changes;
			return {
				...value,
				sessionId,
				changes
			};
		};
		const convertStatusBaseline = (value, hostId) => {
			if (!isRecord(value) || value.type !== "baseline" || !Array.isArray(value.items)) return null;
			return value.items.map((item) => virtualizeStructured(item, hostId));
		};
		const convertStatusChanged = (value, hostId) => {
			if (!isRecord(value) || value.type !== "changed") return null;
			return {
				...value,
				state: virtualizeStructured(value.state, hostId)
			};
		};
		const convertWorkspaceBaseline = (value, hostId) => {
			if (!isRecord(value) || value.type !== "baseline" || !isRecord(value.value)) return null;
			return virtualizeStructured(value.value, hostId);
		};
		const localWorkspaceIncrementFrame = (stream, frame) => {
			if (frame.type === "replace") return projectMergeEnabled ? MERGED_WORKSPACE_REPLACE : {
				type: "replace",
				value: mergedWorkspaceBaselineValue(stream)
			};
			if (projectMergeEnabled && (frame.type === "upsert" || frame.type === "remove")) return MERGED_WORKSPACE_REPLACE;
			if (frame.type === "order") return {
				type: "order",
				workspaceIds: mergedWorkspaceOrder(stream)
			};
			if (frame.type === "archived") return {
				type: "archived",
				archivedSessionIds: mergedArchived(stream)
			};
			if (frame.type === "pinned") return {
				type: "pinned",
				pinnedSessionIds: mergedPinned(stream)
			};
			return frame;
		};
		const remoteWorkspaceIncrementFrame = (stream, hostId, converted) => {
			const source = ensureHostWorkspaceSource(stream, hostId);
			applyWorkspaceIncrement(source, converted);
			if (converted.type === "replace") {
				const value = isRecord(converted.value) ? converted.value : {};
				replaceOwnerHostWorkspacePaths(stream, hostId, Array.isArray(value.items) ? value.items : [], Array.isArray(value.environments) ? value.environments : []);
				return projectMergeEnabled ? MERGED_WORKSPACE_REPLACE : {
					type: "replace",
					value: mergedWorkspaceBaselineValue(stream)
				};
			}
			if (converted.type === "upsert") {
				upsertOwnerHostWorkspacePath(stream, hostId, converted.workspace);
				if (projectMergeEnabled) return MERGED_WORKSPACE_REPLACE;
				return {
					type: "upsert",
					workspace: converted.workspace
				};
			}
			if (converted.type === "remove") {
				removeOwnerHostWorkspacePathById(stream, hostId, converted.workspaceId);
				if (projectMergeEnabled) return MERGED_WORKSPACE_REPLACE;
				return {
					type: "remove",
					workspaceId: converted.workspaceId
				};
			}
			if (converted.type === "order") return {
				type: "order",
				workspaceIds: mergedWorkspaceOrder(stream)
			};
			if (converted.type === "archived") return {
				type: "archived",
				archivedSessionIds: mergedArchived(stream)
			};
			if (converted.type === "pinned") return {
				type: "pinned",
				pinnedSessionIds: mergedPinned(stream)
			};
			if (converted.type === "environment") {
				upsertOwnerHostEnvironmentPath(stream, hostId, converted.environment);
				return {
					type: "environment",
					environment: converted.environment
				};
			}
			if (converted.type === "environmentRemoved") {
				removeOwnerHostEnvironmentPath(stream, hostId, converted.environmentId);
				return {
					type: "environmentRemoved",
					environmentId: converted.environmentId
				};
			}
			return converted;
		};
		const buildSearchArgs = (args, hostId) => {
			const request = isRecord(args.request) ? args.request : null;
			if (request === null || !Array.isArray(request.seen)) return args;
			const seen = [];
			for (const id of request.seen) {
				if (typeof id !== "string") continue;
				const parsed = parseVirtualSessionId(id);
				if (parsed === null || parsed.hostId !== hostId) continue;
				seen.push(parsed.sessionId);
			}
			return {
				...args,
				request: {
					...request,
					seen
				}
			};
		};
		const searchDoneInfo = (value) => {
			if (!isRecord(value)) return {
				hasMore: false,
				available: false,
				complete: false
			};
			return {
				hasMore: value.hasMore === true,
				available: value.available === true,
				complete: value.complete !== false,
				...value.progress !== void 0 ? { progress: value.progress } : {}
			};
		};
		const maybeFinishSearch = (stream) => {
			if (stream.stopped || stream.searchDoneEmitted || !stream.hostsKnown) return;
			if (stream.localSearchDone === null && !stream.localSearchEnded) return;
			for (const hostId of stream.hosts.keys()) if (!stream.remoteSearchDone.has(hostId)) return;
			const sources = [];
			if (stream.localSearchDone !== null) sources.push({
				info: stream.localSearchDone,
				local: true
			});
			else if (stream.localSearchEnded) sources.push({
				info: {
					hasMore: false,
					available: true,
					complete: true
				},
				local: true
			});
			for (const done of stream.remoteSearchDone.values()) sources.push({
				info: done,
				local: false
			});
			const hasMore = sources.some((source) => source.info.hasMore);
			const available = sources.some((source) => source.info.available);
			const complete = sources.every((source) => !source.info.available || source.info.complete);
			const localProgress = sources.find((source) => source.local && source.info.available && source.info.progress !== void 0);
			const anyProgress = sources.find((source) => source.info.available && source.info.progress !== void 0);
			const progress = localProgress?.info.progress ?? anyProgress?.info.progress;
			stream.searchDoneEmitted = true;
			const done = {
				type: "done",
				hasMore,
				available,
				complete
			};
			if (progress !== void 0) done.progress = progress;
			emitComposedItem(stream, done);
			emitComposedEnd(stream);
			for (const host of stream.hosts.values()) stopComposedHostConnection(host);
			if (stream.localSearchEnded) composedStreams.delete(stream.streamId);
		};
		const processRemoteComposedValue = (stream, host, value) => {
			if (stream.stopped || socketClosed || host.stopped) return;
			if (stream.endpoint === "session/searchStream" && stream.searchDoneEmitted) return;
			const hostId = host.hostId;
			if (stream.endpoint === "session/control") {
				if (!isRecord(value)) return;
				const frame = value;
				if (frame.type === "baseline") {
					const converted = convertControlBaseline(frame, hostId);
					if (converted === null) return;
					stream.hostControlBaselines.set(hostId, converted);
					host.baselineSettled = true;
					host.retryDelayMs = eventsRetryMs;
					if (!stream.baselineFlushed) maybeFlushComposedBaseline(stream);
					else if (isRecord(converted.projections)) emitControlBaselineProjections(stream, converted.projections);
					return;
				}
				if (frame.type === "projection") {
					const converted = convertControlProjection(frame, hostId);
					if (converted !== null) queueComposedValue(stream, converted);
				}
				return;
			}
			if (stream.endpoint === "sessionStatus/follow") {
				if (!isRecord(value)) return;
				const frame = value;
				if (frame.type === "baseline") {
					const items = convertStatusBaseline(frame, hostId);
					if (items === null) return;
					stream.hostStatusItems.set(hostId, items);
					host.baselineSettled = true;
					host.retryDelayMs = eventsRetryMs;
					if (!stream.baselineFlushed) maybeFlushComposedBaseline(stream);
					else for (const item of items) emitComposedItem(stream, {
						type: "changed",
						state: item
					});
					return;
				}
				if (frame.type === "changed") {
					const converted = convertStatusChanged(frame, hostId);
					if (converted !== null) queueComposedValue(stream, converted);
				}
				return;
			}
			if (stream.endpoint === "workspace/follow") {
				if (!isRecord(value)) return;
				const frame = value;
				if (frame.type === "baseline") {
					const converted = convertWorkspaceBaseline(frame, hostId);
					if (converted === null) return;
					const source = workspaceSourceFromBaseline(converted);
					stream.hostWorkspace.set(hostId, source);
					if (!stream.workspaceSourceOrder.includes(hostId)) stream.workspaceSourceOrder.push(hostId);
					replaceOwnerHostWorkspacePaths(stream, hostId, Array.isArray(converted.items) ? converted.items : [], Array.isArray(converted.environments) ? converted.environments : []);
					host.baselineSettled = true;
					host.retryDelayMs = eventsRetryMs;
					if (!stream.baselineFlushed) maybeFlushComposedBaseline(stream);
					else emitWorkspaceReplace(stream);
					return;
				}
				const converted = virtualizeStructured(frame, hostId);
				if (!isRecord(converted)) return;
				const increment = remoteWorkspaceIncrementFrame(stream, hostId, converted);
				queueComposedValue(stream, increment);
				return;
			}
			if (stream.endpoint === "officePreview/events") {
				if (!isRecord(value)) return;
				emitComposedItem(stream, virtualizeStructured(value, hostId));
				return;
			}
			if (stream.endpoint === "sessionAutoResume/watch") {
				if (!isRecord(value)) return;
				const view = value;
				stream.hostAutoResume.set(hostId, virtualizeStructured(view, hostId));
				host.baselineSettled = true;
				host.retryDelayMs = eventsRetryMs;
				if (!stream.baselineFlushed) maybeFlushComposedBaseline(stream);
				else emitComposedItem(stream, composedAutoResumeView(stream));
				return;
			}
			if (stream.endpoint === "forgePanel/changeRequestStates") {
				if (!isRecord(value)) return;
				if (value.type !== "baseline" && value.type !== "changed" || !Array.isArray(value.states)) return;
				const states = value.states;
				if (value.type === "baseline") {
					const map = /* @__PURE__ */ new Map();
					foldChangeStates(map, states);
					stream.hostChangeStates.set(hostId, map);
					host.baselineSettled = true;
					host.retryDelayMs = eventsRetryMs;
					if (!stream.baselineFlushed) maybeFlushComposedBaseline(stream);
					else {
						const frame = composedChangeStatesFrame(stream);
						if (frame !== null) emitComposedItem(stream, frame);
					}
					return;
				}
				let map = stream.hostChangeStates.get(hostId);
				if (map === void 0) {
					map = /* @__PURE__ */ new Map();
					stream.hostChangeStates.set(hostId, map);
				}
				foldChangeStates(map, states);
				queueComposedValue(stream, {
					type: "changed",
					states
				});
				return;
			}
			if (!isRecord(value)) return;
			const frame = value;
			if (stream.remoteSearchDone.has(hostId)) return;
			if (frame.type === "matches") {
				const items = Array.isArray(frame.items) ? frame.items.map((item) => virtualizeStructured(item, hostId)) : [];
				emitComposedItem(stream, {
					type: "matches",
					items
				});
				return;
			}
			if (frame.type === "done") {
				stream.remoteSearchDone.set(hostId, searchDoneInfo(frame));
				maybeFinishSearch(stream);
			}
		};
		const processLocalComposedValue = (stream, value) => {
			if (stream.stopped || socketClosed) return;
			if (stream.endpoint === "session/searchStream" && (stream.searchDoneEmitted || stream.localSearchDone !== null)) return;
			if (stream.endpoint === "session/control") {
				if (!isRecord(value)) return;
				const frame = value;
				if (frame.type === "baseline") {
					const controlValue = isRecord(frame.value) ? frame.value : {};
					if (stream.baselineFlushed) {
						const projections = isRecord(controlValue.projections) ? controlValue.projections : {};
						emitControlBaselineProjections(stream, projections);
						return;
					}
					const baselineValue = controlValue;
					const projections = isRecord(baselineValue.projections) ? baselineValue.projections : {};
					const extra = {};
					for (const [key, entry] of Object.entries(baselineValue)) if (key !== "projections") extra[key] = entry;
					stream.localControlExtra = extra;
					stream.localControlBaseline = { projections };
					stream.localBaselineSettled = true;
					maybeFlushComposedBaseline(stream);
					return;
				}
				queueComposedValue(stream, frame);
				return;
			}
			if (stream.endpoint === "sessionStatus/follow") {
				if (!isRecord(value)) return;
				const frame = value;
				if (frame.type === "baseline") {
					const items = Array.isArray(frame.items) ? frame.items : [];
					if (stream.baselineFlushed) {
						for (const item of items) emitComposedItem(stream, {
							type: "changed",
							state: item
						});
						return;
					}
					stream.localStatusItems = items;
					stream.localBaselineSettled = true;
					maybeFlushComposedBaseline(stream);
					return;
				}
				queueComposedValue(stream, frame);
				return;
			}
			if (stream.endpoint === "workspace/follow") {
				if (!isRecord(value)) return;
				const frame = value;
				if (frame.type === "baseline") {
					const source = workspaceSourceFromBaseline(frame.value);
					stream.localWorkspace = source;
					setLocalWorkspacePathsFromSource(stream, source);
					if (!stream.workspaceSourceOrder.includes("local")) stream.workspaceSourceOrder.unshift("local");
					if (stream.baselineFlushed) {
						emitWorkspaceReplace(stream);
						return;
					}
					stream.localBaselineSettled = true;
					maybeFlushComposedBaseline(stream);
					return;
				}
				if (stream.localWorkspace !== null) {
					applyWorkspaceIncrement(stream.localWorkspace, frame);
					setLocalWorkspacePathsFromSource(stream, stream.localWorkspace);
					queueComposedValue(stream, localWorkspaceIncrementFrame(stream, frame));
					return;
				}
				queueComposedValue(stream, frame);
				return;
			}
			if (stream.endpoint === "officePreview/events") {
				emitComposedItem(stream, value);
				return;
			}
			if (stream.endpoint === "sessionAutoResume/watch") {
				if (!isRecord(value)) return;
				stream.localAutoResume = value;
				if (!stream.baselineFlushed) {
					stream.localBaselineSettled = true;
					maybeFlushComposedBaseline(stream);
				} else emitComposedItem(stream, composedAutoResumeView(stream));
				return;
			}
			if (stream.endpoint === "forgePanel/changeRequestStates") {
				if (!isRecord(value)) return;
				if (value.type !== "baseline" && value.type !== "changed" || !Array.isArray(value.states)) return;
				const states = value.states;
				if (value.type === "baseline") {
					const map = /* @__PURE__ */ new Map();
					foldChangeStates(map, states);
					stream.localChangeStates = map;
					if (stream.baselineFlushed) {
						const frame = composedChangeStatesFrame(stream);
						if (frame !== null) emitComposedItem(stream, frame);
						return;
					}
					stream.localBaselineSettled = true;
					maybeFlushComposedBaseline(stream);
					return;
				}
				let map = stream.localChangeStates;
				if (map === null) {
					map = /* @__PURE__ */ new Map();
					stream.localChangeStates = map;
				}
				foldChangeStates(map, states);
				queueComposedValue(stream, {
					type: "changed",
					states
				});
				return;
			}
			if (!isRecord(value)) return;
			const frame = value;
			if (frame.type === "matches") {
				emitComposedItem(stream, frame);
				return;
			}
			if (frame.type === "done") {
				stream.localSearchDone = searchDoneInfo(frame);
				maybeFinishSearch(stream);
			}
		};
		const stopComposedStream = (stream) => {
			if (stream.stopped) return;
			stream.stopped = true;
			clearComposedBaselineTimer(stream);
			if (stream.refreshTimer !== null) {
				clearInterval(stream.refreshTimer);
				stream.refreshTimer = null;
			}
			stream.refreshGeneration += 1;
			const refreshController = stream.refreshController;
			stream.refreshController = null;
			if (refreshController !== null) try {
				refreshController.abort();
			} catch {}
			for (const host of stream.hosts.values()) {
				host.stopped = true;
				stopComposedHostConnection(host);
			}
			stream.hosts.clear();
			stream.pending = [];
			releaseOwnerWorkspacePaths(stream);
			composedStreams.delete(stream.streamId);
			uplinkChains.delete(stream.streamId);
		};
		const scheduleComposedHostReconnect = (stream, host) => {
			if (host.stopped || stream.stopped || socketClosed) return;
			if (stream.endpoint === "session/searchStream") return;
			if (host.retryTimer !== null) return;
			const delay = host.retryDelayMs;
			host.retryDelayMs = Math.min(eventsRetryMaxMs, host.retryDelayMs * 2);
			host.retryTimer = setTimeout(() => {
				host.retryTimer = null;
				if (host.stopped || stream.stopped || socketClosed) return;
				if (stream.hosts.get(host.hostId) !== host) return;
				connectComposedHost(stream, host);
			}, delay);
		};
		const finishComposedHostConnection = (stream, host, reconnect) => {
			if (host.stopped || stream.stopped || socketClosed) return;
			host.baselineSettled = true;
			if (stream.endpoint === "session/searchStream") {
				if (!stream.remoteSearchDone.has(host.hostId)) stream.remoteSearchDone.set(host.hostId, {
					hasMore: false,
					available: false,
					complete: true
				});
				maybeFinishSearch(stream);
				return;
			}
			maybeFlushComposedBaseline(stream);
			if (reconnect) scheduleComposedHostReconnect(stream, host);
		};
		const connectComposedHost = (stream, host) => {
			if (host.stopped || stream.stopped || socketClosed) return;
			const previous = host.controller;
			if (previous !== null) try {
				previous.abort();
			} catch {}
			const token = ++host.token;
			const controller = new AbortController();
			const connectionId = randomStreamConnectionId();
			host.controller = controller;
			host.connectionId = connectionId;
			const hostId = host.hostId;
			const args = stream.endpoint === "session/searchStream" ? buildSearchArgs(stream.args, hostId) : stream.args;
			const inactive = () => host.stopped || stream.stopped || socketClosed || host.token !== token || host.controller !== controller;
			(async () => {
				let response;
				try {
					response = await originalFetch(hubUrl(ROUTE_PATHS.transportStream), {
						method: "POST",
						headers: {
							"content-type": "application/json",
							accept: "application/x-ndjson"
						},
						body: JSON.stringify({
							hostId,
							endpoint: stream.endpoint,
							args,
							connectionId
						}),
						signal: controller.signal
					});
				} catch {
					if (!inactive()) {
						if (host.controller === controller) {
							host.controller = null;
							if (host.connectionId === connectionId) host.connectionId = null;
						}
						finishComposedHostConnection(stream, host, true);
					}
					return;
				}
				if (inactive()) {
					try {
						await response.body?.cancel();
					} catch {}
					return;
				}
				if (!response.ok || response.body === null) {
					try {
						await response.body?.cancel();
					} catch {}
					const stillActive = !(host.stopped || stream.stopped || socketClosed || host.token !== token);
					if (host.controller === controller) {
						host.controller = null;
						if (host.connectionId === connectionId) host.connectionId = null;
					}
					if (stillActive) finishComposedHostConnection(stream, host, true);
					return;
				}
				host.retryDelayMs = eventsRetryMs;
				const reader = response.body.getReader();
				const decoder = new TextDecoder();
				let buffer = "";
				let stop = false;
				let settled = false;
				const settle = (reconnect) => {
					if (settled) return;
					settled = true;
					const stillActive = !(host.stopped || stream.stopped || socketClosed || host.token !== token);
					if (host.controller === controller) {
						host.controller = null;
						if (host.connectionId === connectionId) host.connectionId = null;
					}
					if (stillActive) finishComposedHostConnection(stream, host, reconnect);
				};
				const processLine = (line) => {
					const trimmed = line.trim();
					if (trimmed === "") return;
					let frame;
					try {
						frame = JSON.parse(trimmed);
					} catch {
						return;
					}
					if (!isRecord(frame) || typeof frame.type !== "string") return;
					if (frame.type === "item") {
						if (!("value" in frame)) return;
						processRemoteComposedValue(stream, host, frame.value);
					} else if (frame.type === "error") {
						stop = true;
						settle(true);
					} else if (frame.type === "end") {
						stop = true;
						settle(true);
					}
				};
				try {
					while (!stop) {
						const chunk = await reader.read();
						if (chunk.done) break;
						if (chunk.value !== void 0) buffer += decoder.decode(chunk.value, { stream: true });
						let newline = buffer.indexOf("\n");
						while (newline !== -1) {
							const line = buffer.slice(0, newline);
							buffer = buffer.slice(newline + 1);
							processLine(line);
							if (stop) break;
							newline = buffer.indexOf("\n");
						}
						if (inactive()) break;
					}
					if (!stop && !inactive()) {
						buffer += decoder.decode();
						if (buffer.trim() !== "") processLine(buffer);
					}
				} catch {} finally {
					try {
						await reader.cancel();
					} catch {}
				}
				if (!settled && !inactive()) settle(true);
			})();
		};
		const reconcileComposedHosts = (stream, hostIds) => {
			if (stream.stopped || socketClosed) return;
			const desired = new Set(hostIds);
			for (const hostId of [...stream.hosts.keys()]) {
				if (desired.has(hostId)) continue;
				removeComposedHost(stream, hostId);
			}
			for (const hostId of hostIds) {
				if (stream.hosts.has(hostId)) continue;
				const host = {
					hostId,
					controller: null,
					connectionId: null,
					retryTimer: null,
					retryDelayMs: eventsRetryMs,
					stopped: false,
					baselineSettled: false,
					token: 0
				};
				stream.hosts.set(hostId, host);
				if (stream.endpoint === "workspace/follow" && !stream.workspaceSourceOrder.includes(hostId)) stream.workspaceSourceOrder.push(hostId);
				connectComposedHost(stream, host);
			}
			stream.hostsKnown = true;
			maybeFlushComposedBaseline(stream);
			maybeFinishSearch(stream);
		};
		const parseComposedHostIds = (data) => {
			if (!isRecord(data) || !Array.isArray(data.hosts)) return null;
			const ids = [];
			const seen = /* @__PURE__ */ new Set();
			for (const host of data.hosts) {
				if (!isRecord(host) || typeof host.id !== "string" || host.id === "") continue;
				if (seen.has(host.id)) continue;
				seen.add(host.id);
				ids.push(host.id);
			}
			return ids;
		};
		const fetchComposedHostIdsOrNull = async (signal) => {
			try {
				const init = {
					method: "GET",
					headers: { accept: "application/json" },
					cache: "no-store"
				};
				if (signal !== void 0) init.signal = signal;
				const response = await originalFetch(hubUrl(ROUTE_PATHS.hosts), init);
				if (!response.ok) return null;
				const data = await response.json();
				return parseComposedHostIds(data);
			} catch {
				return null;
			}
		};
		const refreshComposedHosts = (stream) => {
			if (stream.stopped || socketClosed || stream.refreshPending) return;
			stream.refreshPending = true;
			const generation = stream.refreshGeneration;
			const controller = new AbortController();
			stream.refreshController = controller;
			const signal = combineSignalWithTimeout(controller.signal, eventsHostsTimeoutMs);
			(async () => {
				let hostIds = null;
				try {
					hostIds = await fetchComposedHostIdsOrNull(signal);
				} finally {
					if (stream.refreshController === controller) stream.refreshController = null;
					if (generation === stream.refreshGeneration) stream.refreshPending = false;
				}
				if (stream.stopped || socketClosed || generation !== stream.refreshGeneration) return;
				if (hostIds !== null) reconcileComposedHosts(stream, hostIds);
				else if (stream.endpoint === "session/searchStream") {
					stream.hostsKnown = true;
					maybeFinishSearch(stream);
				} else maybeFlushComposedBaseline(stream);
			})();
		};
		const openComposedStream = (streamId, endpoint, args) => {
			const existing = composedStreams.get(streamId);
			if (existing !== void 0) stopComposedStream(existing);
			const stream = {
				streamId,
				endpoint,
				args,
				stopped: false,
				hostsKnown: false,
				hosts: /* @__PURE__ */ new Map(),
				refreshTimer: null,
				refreshController: null,
				refreshPending: false,
				refreshGeneration: 0,
				baselineTimer: null,
				baselineFlushed: endpoint === "session/searchStream" || endpoint === "officePreview/events" || endpoint === "sessionAutoResume/watch",
				baselineFlushRequested: false,
				localBaselineSettled: false,
				pending: [],
				localControlBaseline: null,
				localControlExtra: {},
				hostControlBaselines: /* @__PURE__ */ new Map(),
				localStatusItems: null,
				hostStatusItems: /* @__PURE__ */ new Map(),
				localWorkspace: null,
				hostWorkspace: /* @__PURE__ */ new Map(),
				workspaceSourceOrder: [],
				localSearchDone: null,
				localSearchEnded: false,
				remoteSearchDone: /* @__PURE__ */ new Map(),
				searchDoneEmitted: false,
				localAutoResume: null,
				hostAutoResume: /* @__PURE__ */ new Map(),
				localChangeStates: null,
				hostChangeStates: /* @__PURE__ */ new Map()
			};
			composedStreams.set(streamId, stream);
			if (endpoint === "session/searchStream") {
				refreshComposedHosts(stream);
				return;
			}
			if (endpoint !== "officePreview/events" && endpoint !== "sessionAutoResume/watch") stream.baselineTimer = setTimeout(() => {
				stream.baselineTimer = null;
				if (stream.stopped || stream.baselineFlushed) return;
				stream.baselineFlushRequested = true;
				maybeFlushComposedBaseline(stream);
				if (!stream.baselineFlushed) stream.pending = [];
			}, baselineTimeoutMs);
			refreshComposedHosts(stream);
			if (eventsRefreshMs > 0) stream.refreshTimer = setInterval(() => refreshComposedHosts(stream), eventsRefreshMs);
		};
		const handleComposedLocalFrame = (stream, frame, rawData) => {
			if (stream.stopped) return;
			if (frame.type === "item") {
				processLocalComposedValue(stream, frame.value);
				return;
			}
			if (frame.type === "error") {
				if (stream.endpoint === "session/searchStream") {
					emitMessage(frame);
					stopComposedStream(stream);
					return;
				}
				stopComposedStream(stream);
				emitMessage(frame);
				return;
			}
			if (frame.type === "end") {
				if (stream.endpoint === "session/searchStream") {
					stream.localSearchEnded = true;
					if (stream.localSearchDone === null) stream.localSearchDone = {
						hasMore: false,
						available: true,
						complete: true
					};
					maybeFinishSearch(stream);
					if (stream.searchDoneEmitted && stream.localSearchEnded) composedStreams.delete(stream.streamId);
					return;
				}
				stopComposedStream(stream);
				emitMessage(frame);
				return;
			}
			if (typeof rawData === "string") dispatch("message", { data: rawData });
		};
		const abortComposedStreams = () => {
			for (const stream of [...composedStreams.values()]) stopComposedStream(stream);
		};
		const sendUplinkBestEffort = async (path, body) => {
			try {
				const response = await originalFetch(hubUrl(path), {
					method: "POST",
					headers: {
						"content-type": "application/json",
						accept: "application/json"
					},
					body: JSON.stringify(body)
				});
				try {
					await response.body?.cancel();
				} catch {}
			} catch {}
		};
		const queueRemoteUplink = (streamId, target, message) => {
			const path = message.type === "end" ? ROUTE_PATHS.transportStreamEnd : ROUTE_PATHS.transportStreamItem;
			const body = message.type === "end" ? {
				hostId: target.hostId,
				connectionId: target.connectionId
			} : {
				hostId: target.hostId,
				connectionId: target.connectionId,
				value: message.value
			};
			const next = (uplinkChains.get(streamId) ?? Promise.resolve()).catch(() => {}).then(async () => {
				if (socketClosed || !target.active()) return;
				await sendUplinkBestEffort(path, body);
			});
			uplinkChains.set(streamId, next);
			next.finally(() => {
				if (uplinkChains.get(streamId) === next) uplinkChains.delete(streamId);
			});
		};
		const send = (data) => {
			if (typeof data !== "string") {
				real.send(data);
				return;
			}
			let message;
			try {
				message = JSON.parse(data);
			} catch {
				real.send(data);
				return;
			}
			if (!isRecord(message) || typeof message.type !== "string") {
				real.send(data);
				return;
			}
			if (message.type === "cancel") {
				if (typeof message.streamId === "string" && message.streamId === eventsStreamId) {
					abortRemoteEvents();
					clearEventState();
					real.send(data);
					return;
				}
				if (typeof message.streamId === "string") {
					const composed = composedStreams.get(message.streamId);
					if (composed !== void 0) {
						stopComposedStream(composed);
						real.send(data);
						return;
					}
				}
				if (typeof message.streamId === "string") {
					const entry = remoteStreams.get(message.streamId);
					if (entry !== void 0) {
						entry.cancelled = true;
						uplinkChains.delete(message.streamId);
						remoteStreams.delete(message.streamId);
						remoteStreamIds.delete(message.streamId);
						try {
							entry.controller.abort();
						} catch {}
						return;
					}
					if (remoteStreamIds.has(message.streamId)) return;
				}
				real.send(data);
				return;
			}
			if (message.type === "open" && message.endpoint === "$events") {
				const streamId = message.streamId;
				const payload = message.payload;
				if (typeof streamId !== "string" || streamId === "" || !isRecord(payload) || !isRecord(payload.args)) {
					real.send(data);
					return;
				}
				if (eventsStreamId !== null && eventsStreamId !== streamId) try {
					real.send(JSON.stringify({
						type: "cancel",
						streamId: eventsStreamId
					}));
				} catch {}
				abortRemoteEvents();
				clearEventState();
				eventsStreamId = streamId;
				localEventsReady = false;
				pendingEventFrames = [];
				remoteStreamIds.add(streamId);
				real.send(data);
				startRemoteEvents(streamId);
				return;
			}
			if (message.type === "open" && isComposedEndpoint(message.endpoint)) {
				const streamId = message.streamId;
				const payload = message.payload;
				const args = isRecord(payload) && isRecord(payload.args) ? payload.args : {};
				if (typeof streamId !== "string" || streamId === "") {
					real.send(data);
					return;
				}
				openComposedStream(streamId, message.endpoint, args);
				real.send(data);
				return;
			}
			if (message.type === "open") {
				const streamId = message.streamId;
				const endpoint = message.endpoint;
				const payload = message.payload;
				const args = isRecord(payload) && isRecord(payload.args) ? payload.args : null;
				if (typeof streamId !== "string" || streamId === "" || typeof endpoint !== "string" || args === null) {
					real.send(data);
					return;
				}
				const refs = [];
				collectVirtualRefs(args, refs);
				if (refs.length === 0) {
					real.send(data);
					return;
				}
				const hostIds = new Set(refs.map((ref) => ref.hostId));
				if (hostIds.size > 1) {
					emitMessage({
						type: "error",
						streamId,
						error: {
							code: "mhh/mixed-hosts",
							message: "virtual session ids from multiple hosts",
							details: {}
						}
					});
					return;
				}
				remoteStreamIds.add(streamId);
				const hostId = [...hostIds][0];
				const existing = remoteStreams.get(streamId);
				if (existing !== void 0) {
					existing.cancelled = true;
					try {
						existing.controller.abort();
					} catch {}
					remoteStreams.delete(streamId);
				}
				startRemoteStream(streamId, hostId, endpoint, rewriteVirtualToRaw(args, hostId));
				return;
			}
			if ((message.type === "item" || message.type === "end") && typeof message.streamId === "string") {
				if (eventsStreamId !== null && message.streamId === eventsStreamId) {
					real.send(data);
					return;
				}
				if (message.type === "item" && !("value" in message)) return;
				const entry = remoteStreams.get(message.streamId);
				if (entry !== void 0) {
					queueRemoteUplink(message.streamId, {
						hostId: entry.hostId,
						connectionId: entry.connectionId,
						active: () => {
							return remoteStreams.get(message.streamId) === entry && !entry.cancelled && !entry.closed && !socketClosed;
						}
					}, message);
					return;
				}
				const composed = composedStreams.get(message.streamId);
				if (composed !== void 0) {
					if (composed.stopped) return;
					for (const host of composed.hosts.values()) {
						const connectionId = host.connectionId;
						if (host.stopped || host.controller === null || connectionId === null) continue;
						queueRemoteUplink(message.streamId, {
							hostId: host.hostId,
							connectionId,
							active: () => {
								const current = composedStreams.get(message.streamId);
								if (current !== composed || current.stopped || socketClosed) return false;
								return current.hosts.get(host.hostId) === host && !host.stopped && host.controller !== null && host.connectionId === connectionId;
							}
						}, message);
					}
					return;
				}
				if (remoteStreamIds.has(message.streamId)) return;
			}
			real.send(data);
		};
		const handleRealMessage = (event) => {
			const data = event?.data;
			let handled = false;
			if (typeof data === "string" && composedStreams.size > 0) try {
				const parsed = JSON.parse(data);
				if (isRecord(parsed) && typeof parsed.streamId === "string") {
					const frame = parsed;
					const stream = composedStreams.get(frame.streamId);
					if (stream !== void 0) {
						handleComposedLocalFrame(stream, parsed, data);
						handled = true;
					}
				}
			} catch {}
			let localReady = false;
			if (typeof data === "string" && eventsStreamId !== null) try {
				const parsed = JSON.parse(data);
				const frame = parsed;
				if (isRecord(parsed) && frame.type === "item" && frame.streamId === eventsStreamId && isRecord(frame.value) && frame.value.type === REMOTE_EVENT_STREAM_READY.type) localReady = true;
			} catch {}
			if (!handled) dispatch("message", { data });
			if (localReady && !localEventsReady && eventsStreamId !== null) {
				localEventsReady = true;
				flushEventFrames();
			}
		};
		if (typeof real.addEventListener === "function") {
			real.addEventListener("open", (event) => dispatch("open", event ?? {}));
			real.addEventListener("message", handleRealMessage);
			real.addEventListener("error", (event) => dispatch("error", event ?? {}));
			real.addEventListener("close", (event) => {
				socketClosed = true;
				clearRemoteSessionEmitter();
				abortRemoteStreams();
				abortComposedStreams();
				abortRemoteEvents();
				clearEventState();
				dispatch("close", event ?? {});
			});
		} else {
			real.onopen = (event) => dispatch("open", event ?? {});
			real.onmessage = handleRealMessage;
			real.onerror = (event) => dispatch("error", event ?? {});
			real.onclose = (event) => {
				socketClosed = true;
				clearRemoteSessionEmitter();
				abortRemoteStreams();
				abortComposedStreams();
				abortRemoteEvents();
				clearEventState();
				dispatch("close", event ?? {});
			};
		}
		return {
			get readyState() {
				return real.readyState;
			},
			send,
			close(code, reason) {
				socketClosed = true;
				clearRemoteSessionEmitter();
				abortRemoteStreams();
				abortComposedStreams();
				abortRemoteEvents();
				clearEventState();
				try {
					if (code === void 0) real.close();
					else real.close(code, reason);
				} catch {}
			},
			addEventListener(type, handler, options) {
				if (type in listeners) addListener(type, handler, options);
			},
			removeEventListener(type, handler) {
				if (type in listeners) removeListener(type, handler);
			}
		};
	}
	function createMuxWebSocket(context, WebSocketImpl, url) {
		const { currentBaseURI } = context;
		let parsed = null;
		try {
			parsed = new URL(url, currentBaseURI());
		} catch {
			parsed = null;
		}
		if (!(parsed !== null && (parsed.pathname === "/api/remote.mux" || parsed.pathname.endsWith("/api/remote.mux"))) || typeof WebSocketImpl !== "function") return new WebSocketImpl(url);
		return createMuxSocket(context, WebSocketImpl, url);
	}

// src/transport/browser/install.ts
	function installTransport(options = {}) {
		const globals = globalThis;
		if (globals.__DSH_TRANSPORT__ !== void 0) return null;
		const router = createTransportRouter(options);
		globals.__DSH_TRANSPORT__ = {
			fetch: router.fetch,
			createWebSocket: router.createWebSocket
		};
		if (globals.__DSH_FILE_UPLOAD__ === void 0) globals.__DSH_FILE_UPLOAD__ = { fetch: router.uploadFetch };
		globals[TRANSPORT_MARKER] = true;
		return router;
	}
	if (typeof window !== "undefined" && typeof document !== "undefined") installTransport();

// src/transport/browser/index.ts
	function parseApiEndpoint(input) {
		try {
			const url = input instanceof URL ? input : new URL(input, "http://localhost/");
			return endpointFromPathname(url.pathname);
		} catch {
			return null;
		}
	}
	function createTransportRouter(options = {}) {
		const context = createTransportContext(options);
		const WebSocketImpl = options.WebSocket ?? globalThis.WebSocket;
		const { fetch, uploadFetch } = createFetchRouter(context);
		const createWebSocket = (url) => createMuxWebSocket(context, WebSocketImpl, url);
		return {
			fetch,
			createWebSocket,
			uploadFetch
		};
	}

exports.ID_KEYS = ID_KEYS;
exports.VIRTUAL_SESSION_PREFIX = VIRTUAL_SESSION_PREFIX;
exports.createTransportRouter = createTransportRouter;
exports.installTransport = installTransport;
exports.parseApiEndpoint = parseApiEndpoint;
exports.parseVirtualSessionId = parseVirtualSessionId;
exports.virtualSessionId = virtualSessionId;
return exports;
})({});