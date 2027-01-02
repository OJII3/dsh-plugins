window.__ModuleLoader__.load({
  id: "@ojii3/dsh-plugin-multi-host-hub",
  factory(require) {
    'use strict';
    var module = { exports: {} };
    var exports = module.exports;
Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });
// \0rolldown/runtime.js
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
	if (from && typeof from === "object" || typeof from === "function") {
		for (let key of __getOwnPropNames(from)) {
			if (!__hasOwnProp.call(to, key) && key !== except) {
				desc = __getOwnPropDesc(from, key);
				__defProp(to, key, {
					get: desc && desc.get && !desc.configurable ? desc.get : () => from[key],
					enumerable: !desc || desc.enumerable
				});
			}
		}
	}
	return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(isNodeMode || !mod || !mod.__esModule || !__hasOwnProp.call(mod, "default") ? __defProp(target, "default", {
	value: mod,
	enumerable: true
}) : target, mod));

let react = require("react");
react = __toESM(react, 1);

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

// src/ui/api.ts
const HOST_PROJECT_LOOKUP_TIMEOUT_MS = 5e3;
function projectWorkspaceIdsFromBaseline(hostId, projectPath, frame) {
	if (frame === null || typeof frame !== "object" || frame.type !== "item") return null;
	const value = frame.value;
	if (value === null || typeof value !== "object" || value.type !== "baseline") return null;
	const baseline = value.value;
	if (baseline === null || typeof baseline !== "object" || !Array.isArray(baseline.items)) return null;
	const ids = [];
	for (const item of baseline.items) {
		if (item === null || typeof item !== "object") continue;
		if (typeof item.path !== "string" || item.path !== projectPath) continue;
		if (typeof item.workspaceId !== "string" || item.workspaceId === "") continue;
		const id = virtualSessionId(hostId, item.workspaceId);
		if (id === "" || ids.includes(id)) continue;
		ids.push(id);
	}
	return ids;
}
async function fetchHostProjectWorkspaceIds(hostId, projectPath, signal) {
	if (typeof hostId !== "string" || hostId === "" || typeof projectPath !== "string" || projectPath === "") return [];
	if (typeof fetch !== "function") return [];
	let controller = null;
	try {
		if (typeof AbortController === "function") controller = new AbortController();
	} catch {
		controller = null;
	}
	const combinedSignal = controller !== null ? controller.signal : signal;
	let timer = null;
	let onAbort = null;
	let reader = null;
	try {
		if (controller !== null) timer = setTimeout(() => {
			try {
				controller?.abort();
			} catch {}
		}, HOST_PROJECT_LOOKUP_TIMEOUT_MS);
		if (signal !== void 0 && signal !== null) {
			if (signal.aborted) try {
				controller?.abort();
			} catch {}
			else if (typeof signal.addEventListener === "function") {
				onAbort = () => {
					try {
						controller?.abort();
					} catch {}
				};
				signal.addEventListener("abort", onAbort, { once: true });
			}
		}
		const response = await fetch(`${API_ROOT}${ROUTE_PATHS.transportStream}`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json"
			},
			body: JSON.stringify({
				hostId,
				endpoint: "workspace/follow",
				args: {}
			}),
			cache: "no-store",
			signal: combinedSignal
		});
		if (response === null || response === void 0 || !response.ok) return [];
		const body = response.body;
		if (body === null || body === void 0 || typeof body.getReader !== "function") return [];
		reader = body.getReader();
		const decoder = typeof TextDecoder === "function" ? new TextDecoder() : null;
		let buffer = "";
		const consume = (line) => {
			const trimmed = line.trim();
			if (trimmed === "") return null;
			let frame;
			try {
				frame = JSON.parse(trimmed);
			} catch {
				return null;
			}
			return projectWorkspaceIdsFromBaseline(hostId, projectPath, frame);
		};
		while (true) {
			const chunk = await reader.read();
			if (chunk === null || chunk === void 0) break;
			if (chunk.done === true) break;
			const value = chunk.value;
			if (decoder !== null) buffer += typeof value === "string" ? value : decoder.decode(value, { stream: true });
			else if (typeof value === "string") buffer += value;
			else return [];
			let newline = buffer.indexOf("\n");
			while (newline !== -1) {
				const line = buffer.slice(0, newline);
				buffer = buffer.slice(newline + 1);
				const ids = consume(line);
				if (ids !== null) return ids;
				newline = buffer.indexOf("\n");
			}
		}
		if (buffer !== "") {
			const ids = consume(buffer);
			if (ids !== null) return ids;
		}
		return [];
	} catch {
		return [];
	} finally {
		if (timer !== null) clearTimeout(timer);
		if (onAbort !== null && signal !== void 0 && signal !== null && typeof signal.removeEventListener === "function") try {
			signal.removeEventListener("abort", onAbort);
		} catch {}
		if (controller !== null) try {
			controller.abort();
		} catch {}
		if (reader !== null) try {
			await reader.cancel();
		} catch {}
	}
}
async function requestJson(path, init) {
	const options = init === void 0 ? {} : init;
	const headers = Object.assign({ accept: "application/json" }, options.headers === void 0 ? {} : options.headers);
	const response = await fetch(`${API_ROOT}${path}`, {
		cache: "no-store",
		...options,
		headers
	});
	let data = null;
	try {
		data = await response.json();
	} catch {
		data = null;
	}
	return {
		ok: response.ok,
		status: response.status,
		data
	};
}
async function postSessionAction(hostId, sessionId, action, extra) {
	return requestJson(ROUTE_PATHS.session, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			hostId,
			sessionId,
			action,
			...extra ?? {}
		})
	});
}

// src/protocol/workspace-merge.ts
const WORKSPACE_HOST_COUNT_FIELD = "multiHostHubHostCount";
function workspaceHostCount(view) {
	if (view === null || typeof view !== "object") return 1;
	const value = view[WORKSPACE_HOST_COUNT_FIELD];
	if (typeof value !== "number" || !Number.isFinite(value) || value <= 1) return 1;
	return Math.floor(value);
}
const WORKSPACE_MEMBER_IDS_FIELD = "multiHostHubWorkspaceIds";
function workspaceMemberIds(view) {
	if (view === null || typeof view !== "object") return [];
	const value = view[WORKSPACE_MEMBER_IDS_FIELD];
	if (!Array.isArray(value)) return [];
	const ids = [];
	for (const id of value) {
		if (typeof id !== "string" || id === "") continue;
		if (ids.includes(id)) continue;
		ids.push(id);
	}
	return ids;
}

// src/ui/react.ts
const h = react.createElement;
const Fragment = react.Fragment;
const { useCallback, useEffect, useMemo, useRef, useState } = react;

// src/ui/icons.ts
function svgProps(size) {
	return {
		width: size,
		height: size,
		viewBox: "0 0 16 16",
		fill: "none",
		"aria-hidden": true,
		focusable: false
	};
}
function HubIcon(props) {
	const size = typeof props.size === "number" ? props.size : 16;
	return h("svg", {
		width: size,
		height: size,
		viewBox: "0 0 36 36",
		fill: "none",
		"aria-hidden": true,
		focusable: false
	}, h("circle", {
		cx: 18,
		cy: 18,
		r: 3.2,
		fill: "currentColor"
	}), h("circle", {
		cx: 8.5,
		cy: 10,
		r: 2.4,
		stroke: "currentColor",
		strokeWidth: 1.6
	}), h("circle", {
		cx: 27.5,
		cy: 10,
		r: 2.4,
		stroke: "currentColor",
		strokeWidth: 1.6
	}), h("circle", {
		cx: 8.5,
		cy: 26,
		r: 2.4,
		stroke: "currentColor",
		strokeWidth: 1.6
	}), h("circle", {
		cx: 27.5,
		cy: 26,
		r: 2.4,
		stroke: "currentColor",
		strokeWidth: 1.6
	}), h("path", {
		d: "M10.4 11.3 15.6 15.7M25.6 11.3 20.4 15.7M10.4 24.7 15.6 20.3M25.6 24.7 20.4 20.3",
		stroke: "currentColor",
		strokeWidth: 1.4,
		strokeLinecap: "round"
	}));
}
function PlusIcon(props) {
	const size = typeof props.size === "number" ? props.size : 16;
	return h("svg", svgProps(size), h("path", {
		d: "M8 3v10M3 8h10",
		stroke: "currentColor",
		strokeWidth: 1.5,
		strokeLinecap: "round"
	}));
}
function RefreshIcon(props) {
	const size = typeof props.size === "number" ? props.size : 16;
	return h("svg", svgProps(size), h("path", {
		d: "M12.5 8a4.5 4.5 0 1 1-1.3-3.2M12.5 3v2.5H10",
		stroke: "currentColor",
		strokeWidth: 1.4,
		strokeLinecap: "round",
		strokeLinejoin: "round"
	}));
}
function HostIcon(props) {
	const size = typeof props.size === "number" ? props.size : 14;
	return h("svg", svgProps(size), h("rect", {
		x: 2.5,
		y: 3,
		width: 11,
		height: 4,
		rx: 1,
		stroke: "currentColor",
		strokeWidth: 1.2
	}), h("rect", {
		x: 2.5,
		y: 9,
		width: 11,
		height: 4,
		rx: 1,
		stroke: "currentColor",
		strokeWidth: 1.2
	}), h("path", {
		d: "M5 5h.01M5 11h.01",
		stroke: "currentColor",
		strokeWidth: 1.4,
		strokeLinecap: "round"
	}));
}
function ChevronIcon(props) {
	const size = typeof props.size === "number" ? props.size : 12;
	return h("svg", {
		...svgProps(size),
		className: props.open === true ? "mhs-chevron mhs-chevron-open" : "mhs-chevron"
	}, h("path", {
		d: "M6 4l4 4-4 4",
		stroke: "currentColor",
		strokeWidth: 1.5,
		strokeLinecap: "round",
		strokeLinejoin: "round"
	}));
}
function FolderCloseIcon(props) {
	const size = typeof props.size === "number" ? props.size : 14;
	return h("svg", svgProps(size), h("path", {
		d: "M2 4.5A1.5 1.5 0 0 1 3.5 3h2.6l1.4 1.5h5A1.5 1.5 0 0 1 14 6v5.5A1.5 1.5 0 0 1 12.5 13h-9A1.5 1.5 0 0 1 2 11.5v-7z",
		stroke: "currentColor",
		strokeWidth: 1.2,
		strokeLinejoin: "round"
	}));
}
function FolderOpenIcon(props) {
	const size = typeof props.size === "number" ? props.size : 14;
	return h("svg", svgProps(size), h("path", {
		d: "M2 4.5A1.5 1.5 0 0 1 3.5 3h2.6l1.4 1.5h5A1.5 1.5 0 0 1 14 6v.5H4.2L2.6 12H2V4.5z",
		stroke: "currentColor",
		strokeWidth: 1.2,
		strokeLinejoin: "round"
	}), h("path", {
		d: "M4.2 6.5H14l-1.4 5.5H2.6L4.2 6.5z",
		stroke: "currentColor",
		strokeWidth: 1.2,
		strokeLinejoin: "round"
	}));
}
function NewSessionIcon(props) {
	const size = typeof props.size === "number" ? props.size : 14;
	return h("svg", svgProps(size), h("path", {
		d: "M3.5 3h9a.5.5 0 0 1 .5.5v9a.5.5 0 0 1-.5.5h-9a.5.5 0 0 1-.5-.5v-9A.5.5 0 0 1 3.5 3z",
		stroke: "currentColor",
		strokeWidth: 1.2,
		strokeLinejoin: "round"
	}), h("path", {
		d: "M8 5.5v5M5.5 8h5",
		stroke: "currentColor",
		strokeWidth: 1.2,
		strokeLinecap: "round"
	}));
}
function EditIcon(props) {
	const size = typeof props.size === "number" ? props.size : 14;
	return h("svg", svgProps(size), h("path", {
		d: "M10.5 2.5l3 3L6 13H3v-3l7.5-7.5z",
		stroke: "currentColor",
		strokeWidth: 1.2,
		strokeLinecap: "round",
		strokeLinejoin: "round"
	}));
}
function DeleteIcon(props) {
	const size = typeof props.size === "number" ? props.size : 14;
	return h("svg", svgProps(size), h("path", {
		d: "M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5M6.8 7v4M9.2 7v4",
		stroke: "currentColor",
		strokeWidth: 1.2,
		strokeLinecap: "round",
		strokeLinejoin: "round"
	}));
}

// src/ui/util.ts
function isObject(value) {
	return typeof value === "object" && value !== null;
}
function projectLabel(cwd, t) {
	if (typeof cwd !== "string" || cwd === "") return t("project.noProject");
	const parts = cwd.split(/[\\/]+/).filter(Boolean);
	const last = parts[parts.length - 1];
	return last !== void 0 ? last : cwd;
}
function pathBasename(path) {
	if (typeof path !== "string" || path === "") return "";
	const parts = path.split(/[\\/]+/).filter(Boolean);
	return parts[parts.length - 1] ?? "";
}
function displayTitle(title, t) {
	return typeof title === "string" && title.trim() !== "" ? title : t("session.untitled");
}
function errorMessage(error, t) {
	const base = t(`error.${isObject(error) && typeof error.code === "string" && [
		"access-required",
		"auth-failed",
		"timeout",
		"unreachable",
		"forbidden",
		"http",
		"protocol",
		"remote-error"
	].includes(error.code) ? error.code : "unreachable"}`);
	const detail = isObject(error) && typeof error.detail === "string" ? error.detail.trim() : "";
	return detail === "" ? base : `${base} (${detail})`;
}
function workspaceLabel(workspace, t) {
	const title = workspace && typeof workspace.title === "string" ? workspace.title.trim() : "";
	if (title === "default-workspace") return t("workspaces.defaultName");
	if (title !== "") return title;
	const base = pathBasename(workspace ? workspace.path : void 0);
	if (base === "default-workspace") return t("workspaces.defaultName");
	return base !== "" ? base : t("project.noProject");
}
function compactTime(value) {
	if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return "";
	const date = new Date(value);
	const now = /* @__PURE__ */ new Date();
	const sameDay = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
	try {
		const lang = typeof document !== "undefined" && document.documentElement && document.documentElement.lang ? document.documentElement.lang : void 0;
		if (sameDay) return new Intl.DateTimeFormat(lang, {
			hour: "2-digit",
			minute: "2-digit",
			hour12: false
		}).format(date);
		return new Intl.DateTimeFormat(lang, {
			month: "numeric",
			day: "numeric"
		}).format(date);
	} catch {
		const pad = (part) => String(part).padStart(2, "0");
		return sameDay ? `${pad(date.getHours())}:${pad(date.getMinutes())}` : `${date.getMonth() + 1}/${date.getDate()}`;
	}
}
function mapValue(map, key) {
	if (map === null || map === void 0) return void 0;
	if (typeof map.get === "function") return map.get(key);
	if (typeof map === "object") return map[key];
}
function hostDisplay(hostById, item) {
	const host = hostById.get(item.hostId);
	if (host !== void 0 && typeof host.name === "string" && typeof host.url === "string") return {
		name: host.name,
		url: host.url
	};
	return {
		name: typeof item.hostName === "string" ? item.hostName : item.hostId,
		url: typeof item.hostUrl === "string" ? item.hostUrl : ""
	};
}
function groupRemoteSessions(sessions, t) {
	const groups = /* @__PURE__ */ new Map();
	for (const session of sessions) {
		if (!isObject(session) || typeof session.sessionId !== "string" || typeof session.hostId !== "string") continue;
		const cwd = typeof session.cwd === "string" && session.cwd !== "" ? session.cwd : null;
		const label = projectLabel(cwd, t);
		const key = cwd !== null ? `cwd:${cwd}` : "no-project";
		let group = groups.get(key);
		if (group === void 0) {
			group = {
				key,
				label,
				cwd,
				sessions: [],
				latest: 0
			};
			groups.set(key, group);
		}
		group.sessions.push(session);
		const time = typeof session.updatedAt === "number" && Number.isFinite(session.updatedAt) ? session.updatedAt : 0;
		if (time > group.latest) group.latest = time;
	}
	const list = [...groups.values()];
	for (const group of list) group.sessions.sort((left, right) => (right.updatedAt || 0) - (left.updatedAt || 0));
	list.sort((left, right) => right.latest - left.latest);
	return list;
}
function readService(ctx, name) {
	try {
		if (typeof ctx.get === "function") {
			const value = ctx.get(name);
			if (value !== void 0 && value !== null) return value;
		}
	} catch {}
	return ctx[name];
}
function documentIsVisible() {
	if (typeof document === "undefined") return true;
	if (document.visibilityState !== "visible") return false;
	return typeof document.hasFocus === "function" ? document.hasFocus() : true;
}
function markReadAttemptKey(hostId, sessionId, fetchedAt) {
	return `${hostId}:${sessionId}:${fetchedAt === null ? "null" : String(fetchedAt)}`;
}

// src/ui/store.ts
const EMPTY_HUB_SNAPSHOT = {
	hosts: [],
	hostsLoaded: false,
	aggregate: null,
	loading: true,
	refreshing: false,
	loadError: null,
	remoteSession: null,
	transportStale: false
};
function normalizeHostList(data) {
	if (!isObject(data) || !Array.isArray(data.hosts)) return null;
	const hosts = [];
	for (const host of data.hosts) {
		if (!isObject(host) || typeof host.id !== "string" || typeof host.name !== "string" || typeof host.url !== "string") continue;
		const oauth = isObject(host.oauth) ? {
			connected: host.oauth.connected === true,
			expiresAt: typeof host.oauth.expiresAt === "number" && Number.isFinite(host.oauth.expiresAt) ? host.oauth.expiresAt : null
		} : {
			connected: false,
			expiresAt: null
		};
		hosts.push({
			id: host.id,
			name: host.name,
			url: host.url,
			oauth
		});
	}
	return hosts;
}
function normalizeAggregate(data) {
	if (!isObject(data) || !Array.isArray(data.hosts) || !Array.isArray(data.sessions) || !Array.isArray(data.notifications)) return null;
	return {
		fetchedAt: typeof data.fetchedAt === "number" && Number.isFinite(data.fetchedAt) ? data.fetchedAt : null,
		hosts: data.hosts.filter((host) => isObject(host) && typeof host.id === "string"),
		sessions: data.sessions.filter((session) => isObject(session) && typeof session.sessionId === "string" && typeof session.hostId === "string"),
		notifications: data.notifications.filter((item) => isObject(item) && typeof item.sessionId === "string" && typeof item.hostId === "string")
	};
}
function createHubStore() {
	let state = { ...EMPTY_HUB_SNAPSHOT };
	const listeners = /* @__PURE__ */ new Set();
	let seq = 0;
	let inFlight = null;
	const emit = () => {
		for (const listener of [...listeners]) try {
			listener();
		} catch {}
	};
	const update = (patch) => {
		state = {
			...state,
			...patch
		};
		emit();
	};
	const getSnapshot = () => state;
	const subscribe = (listener) => {
		listeners.add(listener);
		return () => {
			listeners.delete(listener);
		};
	};
	const refresh = (quiet = false) => {
		if (quiet === true && inFlight !== null) return inFlight;
		const current = ++seq;
		if (quiet !== true) update({ refreshing: true });
		let promise = null;
		const run = async () => {
			try {
				const [hostsResult, aggregateResult] = await Promise.all([requestJson(ROUTE_PATHS.hosts), requestJson(ROUTE_PATHS.aggregate)]);
				if (current !== seq) return false;
				const nextHosts = hostsResult.ok ? normalizeHostList(hostsResult.data) : null;
				const nextAggregate = aggregateResult.ok ? normalizeAggregate(aggregateResult.data) : null;
				if (nextHosts === null || nextAggregate === null) {
					const failed = !hostsResult.ok ? hostsResult : !aggregateResult.ok ? aggregateResult : null;
					throw new Error(failed !== null ? `HTTP ${failed.status}` : "unexpected hub response");
				}
				state = {
					...state,
					hosts: nextHosts,
					aggregate: nextAggregate,
					hostsLoaded: true,
					loadError: null,
					loading: false,
					refreshing: false
				};
				emit();
				return true;
			} catch (error) {
				if (current !== seq) return false;
				state = {
					...state,
					loadError: error instanceof Error ? error.message : String(error),
					loading: false,
					refreshing: false
				};
				emit();
				return false;
			} finally {
				if (inFlight === promise) inFlight = null;
			}
		};
		promise = run();
		inFlight = promise;
		return promise;
	};
	const openRemoteSession = (hostId, sessionId) => {
		if (typeof hostId !== "string" || hostId === "" || typeof sessionId !== "string" || sessionId === "") return;
		update({ remoteSession: {
			hostId,
			sessionId
		} });
	};
	const closeRemoteSession = () => {
		if (state.remoteSession === null) return;
		update({ remoteSession: null });
	};
	const markTransportStale = () => {
		if (state.transportStale) return;
		update({ transportStale: true });
	};
	return {
		getSnapshot,
		subscribe,
		refresh,
		openRemoteSession,
		closeRemoteSession,
		markTransportStale
	};
}
function useHubData(store) {
	const [snapshot, setSnapshot] = useState(() => store ? store.getSnapshot() : EMPTY_HUB_SNAPSHOT);
	useEffect(() => {
		if (!store) return void 0;
		let cancelled = false;
		const sync = () => {
			if (!cancelled) setSnapshot(store.getSnapshot());
		};
		const unsubscribe = typeof store.subscribe === "function" ? store.subscribe(sync) : () => {};
		sync();
		store.refresh(false);
		const tick = () => {
			if (!cancelled && typeof document !== "undefined" && document.visibilityState === "visible") store.refresh(true);
		};
		const timer = setInterval(tick, 15e3);
		const onVisibility = () => {
			tick();
		};
		if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
		return () => {
			cancelled = true;
			if (typeof unsubscribe === "function") unsubscribe();
			clearInterval(timer);
			if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
		};
	}, [store]);
	return snapshot;
}

// src/ui/style.ts
const CSS = String.raw`
.mhh-page {
  display: flex;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-base);
  font-size: 14px;
  line-height: 1.6;
}
.mhh-scroll {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  scrollbar-gutter: stable;
  --dsh-scrollbar-width: 9px;
  --dsh-scrollbar-thumb-border: 2px;
}
.mhh-content {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 18px;
  max-width: calc(960px + 2 * clamp(24px, 4vw, 48px));
  min-height: 100%;
  margin: 0 auto;
  padding: 0 clamp(24px, 4vw, 48px) 48px;
}
.mhh-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding-top: 28px;
}
html[data-platform='darwin'] .mhh-heading {
  padding-top: calc(28px + var(--dsh-frame-top-clearance, 0px));
}
.mhh-title {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 100%;
  margin: 0;
  font-size: 20px;
  line-height: 28px;
  font-weight: 500;
}
.mhh-heading-actions {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.mhh-btn {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 32px;
  padding: 0 12px;
  border: 0.5px solid transparent;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsh-button-outline-color, var(--dsw-alias-border-l3));
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  white-space: nowrap;
  cursor: pointer;
}
.mhh-btn:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}
.mhh-btn:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
.mhh-btn-primary {
  border-color: transparent;
  background: var(--dsw-alias-button-primary-fill);
  box-shadow: none;
  color: var(--dsw-alias-label-primary-foreground);
}
.mhh-btn-danger {
  box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsw-alias-state-error-primary);
  --dsh-button-outline-color: var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
}
.mhh-btn-small {
  height: 28px;
  padding: 0 10px;
  font-size: 12px;
  line-height: 18px;
}
@media (hover: hover) {
  .mhh-btn:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
  }
  .mhh-btn-primary:hover:not(:disabled) {
    background: var(--dsw-alias-button-primary-hover);
  }
}
.mhh-btn:active:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-active);
}
.mhh-activity {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-state-success-primary);
}
.mhh-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  border: 0.5px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, transparent);
  border-radius: var(--dsw-radius-sm);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent);
  font-size: 13px;
  line-height: 20px;
}
.mhh-banner > span:first-child {
  min-width: 0;
  overflow-wrap: anywhere;
}
.mhh-detail {
  color: var(--dsw-alias-label-secondary);
  overflow-wrap: anywhere;
}
.mhh-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.mhh-section-title {
  margin: 0;
  font-size: 13px;
  line-height: 20px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
}
.mhh-empty {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  padding: 16px;
  border: 0.5px dashed var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-md);
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 20px;
}
.mhh-empty-title {
  margin: 0;
  font-size: 14px;
  line-height: 20px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
.mhh-empty-text {
  margin: 0;
  overflow-wrap: anywhere;
}
.mhh-loading {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 20px;
}
.mhh-form {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-width: 640px;
  padding: 16px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
}
.mhh-form-title {
  margin: 0;
  font-size: 14px;
  line-height: 20px;
  font-weight: 500;
}
.mhh-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.mhh-field-label {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.mhh-input {
  box-sizing: border-box;
  width: 100%;
  height: 34px;
  padding: 0 10px;
  border: 0.5px solid var(--dsw-alias-border-l4);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 14px;
  line-height: 22px;
}
.mhh-input::placeholder {
  color: var(--dsw-alias-label-tertiary);
}
.mhh-input:focus-visible {
  outline: none;
  border-color: var(--dsw-alias-state-business-primary);
}
.mhh-help {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
.mhh-form-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.mhh-form-error {
  margin: 0;
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
.mhh-host-list {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
}
.mhh-host-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
}
.mhh-host-main {
  display: flex;
  flex: 1 1 200px;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.mhh-host-name {
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
  line-height: 20px;
  overflow-wrap: anywhere;
}
.mhh-host-url {
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
.mhh-host-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.mhh-confirm {
  display: flex;
  flex: 1 1 100%;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.mhh-host-access {
  display: flex;
  flex: 1 1 100%;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.mhh-section-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.mhh-badge {
  display: inline-flex;
  flex: none;
  align-items: center;
  height: 20px;
  padding: 0 8px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 16px;
  font-weight: 500;
  white-space: nowrap;
}
.mhh-badge-success {
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 14%, transparent);
  color: var(--dsw-alias-state-success-primary);
}
@media (max-width: 767px) {
  .mhh-content {
    padding-inline: 20px;
  }
}
@media (pointer: coarse) {
  .mhh-input {
    font-size: 16px;
    height: 38px;
  }
  .mhh-btn {
    height: 36px;
  }
  .mhh-btn-small {
    height: 32px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .mhh-btn {
    transition: none;
  }
}`;
const SIDEBAR_CSS = String.raw`
.mhs-root {
  --workspace-toolbar-height: 36px;
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  color: var(--dsw-alias-label-primary);
}
.mhs-root.mhs-wide {
  flex: none;
  max-height: 100cqh;
}
.mhs-header {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  height: var(--workspace-toolbar-height);
  padding-left: var(--dsh-sidebar-row-padding);
  margin-right: -4px;
  padding-right: 1px;
  box-sizing: border-box;
  border-radius: var(--dsw-radius-md);
  overflow: hidden;
  color: var(--dsw-alias-label-tertiary);
}
.mhs-header-label {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 45%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  line-height: 20px;
}
.mhs-header-actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: 4px;
}
.mhs-icon-button {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: none;
  border-radius: var(--dsw-radius-sm);
  padding: 0;
  background: transparent;
  cursor: pointer;
  color: var(--dsw-alias-label-secondary);
}
.mhs-icon-button:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}
.mhs-icon-button:focus-visible,
.mhs-action:focus-visible,
.mhs-row:focus-visible,
.mhs-link-button:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: -2px;
}
@media (hover: hover) {
  .mhs-icon-button:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}
.mhs-root:not(.mhs-wide) .mhs-header {
  flex-direction: column;
  align-items: flex-start;
  justify-content: flex-start;
  gap: 12px;
  height: auto;
  padding-left: 0;
  margin-right: 0;
  margin-bottom: 12px;
}
.mhs-root:not(.mhs-wide) .mhs-header-actions {
  flex-direction: column;
  align-items: flex-start;
  gap: 12px;
}
.mhs-root:not(.mhs-wide) .mhs-icon-button {
  width: 36px;
  height: 36px;
  border-radius: var(--dsw-radius-md);
  color: var(--dsw-alias-label-primary);
}
.mhs-list-area {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: visible;
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);
}
.mhs-list-area[data-sidebar-scrollbar-quiet] {
  --dsh-scrollbar-thumb: transparent;
  --dsh-scrollbar-thumb-hover: transparent;
  transition:
    --dsh-scrollbar-thumb 200ms linear 500ms,
    --dsh-scrollbar-thumb-hover 200ms linear 500ms;
}
.mhs-root.mhs-wide .mhs-list-area {
  display: block;
  margin-left: -4px;
  margin-right: calc(2px - var(--dsh-sidebar-inline-padding));
  padding-left: 4px;
  padding-right: calc(var(--dsh-sidebar-inline-padding) - var(--dsh-scrollbar-width) - 2px);
  overflow-x: hidden;
  overflow-y: auto;
  scrollbar-gutter: stable;
}
@container scroll-state(scrollable: bottom) {
  .mhs-root.mhs-wide .mhs-list-area {
    overflow-y: hidden;
  }
}
.mhs-list {
  display: flex;
  flex-direction: column;
  padding-bottom: 16px;
}
.mhs-workspace {
  display: flex;
  flex-direction: column;
}
.mhs-workspace + .mhs-workspace {
  margin-top: 4px;
}
.mhs-row {
  display: flex;
  align-items: center;
  gap: var(--dsh-sidebar-label-gap);
  height: 32px;
  box-sizing: border-box;
  border-radius: var(--dsw-radius-md);
  border-inline: var(--dsh-sidebar-paint-inset) solid transparent;
  background-clip: padding-box;
  padding: 0 8px;
  padding-inline-start: calc(var(--dsh-sidebar-row-padding) - var(--dsh-sidebar-paint-inset));
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
  color: var(--dsw-alias-label-primary);
  text-decoration: none;
}
.mhs-session-row + .mhs-session-row {
  margin-top: 2px;
}
@media (hover: hover) {
  .mhs-row:hover {
    background-color: var(--dsw-alias-interactive-bg-hover);
  }
}
.mhs-session-row.mhs-selected {
  background-color: var(--dsw-alias-interactive-bg-hover);
}
.mhs-row-chevron {
  flex: none;
  display: none;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 20px;
  color: var(--dsw-alias-label-tertiary);
}
.mhs-chevron {
  transition: transform 150ms var(--ds-ease-in-out, ease-in-out);
}
.mhs-chevron-open {
  transform: rotate(90deg);
}
.mhs-row-folder {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 20px;
  color: var(--dsw-alias-label-tertiary);
}
@media (hover: hover) {
  .mhs-workspace-row:hover .mhs-row-chevron,
  .mhs-workspace-row:focus-within .mhs-row-chevron {
    display: inline-flex;
  }
  .mhs-workspace-row:hover .mhs-row-folder,
  .mhs-workspace-row:focus-within .mhs-row-folder {
    display: none;
  }
}
.mhs-folder-active {
  color: var(--dsw-alias-state-business-primary);
}
.mhs-row-title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 14px;
  line-height: 20px;
}
.mhs-row-meta {
  flex: none;
  font-size: 10px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
  font-variant-numeric: tabular-nums;
}
.mhs-row-time {
  flex: none;
  font-size: 10px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
  font-variant-numeric: tabular-nums;
  margin-inline-end: -1px;
}
.mhs-row-actions {
  flex: none;
  display: none;
  align-items: center;
  gap: 4px;
}
@media (hover: hover) {
  .mhs-row:hover .mhs-row-actions,
  .mhs-row:focus-within .mhs-row-actions {
    display: inline-flex;
  }
  .mhs-workspace-row.mhs-has-actions:hover .mhs-row-meta,
  .mhs-workspace-row.mhs-has-actions:focus-within .mhs-row-meta {
    display: none;
  }
}
@media (hover: none) {
  .mhs-row-actions {
    display: inline-flex;
  }
  .mhs-workspace-row.mhs-has-actions .mhs-row-meta {
    display: none;
  }
}
.mhs-action {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  margin: 0 -2px;
  border: none;
  border-radius: var(--dsw-radius-xs);
  padding: 0;
  background: transparent;
  cursor: pointer;
  color: var(--dsw-alias-label-tertiary);
}
.mhs-action:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}
@media (hover: hover) {
  .mhs-action:hover:not(:disabled) {
    color: var(--dsw-alias-label-primary);
  }
}
.mhs-status {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  width: auto;
  min-width: 16px;
  height: 20px;
}
.mhs-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--dsw-alias-state-idle-primary);
}
.mhs-dot-running {
  background: var(--dsw-alias-state-business-primary);
}
.mhs-dot-pending,
.mhs-dot-unread {
  background: var(--dsw-alias-state-warn-primary);
}
.mhs-dot-failed {
  background: var(--dsw-alias-state-error-primary);
}
.mhs-confirm {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 4px 8px 6px calc(var(--dsh-sidebar-row-padding) - var(--dsh-sidebar-paint-inset));
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.mhs-confirm-text {
  flex: 1 1 100%;
  min-width: 0;
  overflow-wrap: anywhere;
}
.mhs-link-button {
  flex: none;
  display: inline-flex;
  align-items: center;
  min-height: 24px;
  padding: 0 4px;
  border: none;
  border-radius: var(--dsw-radius-xs);
  background: transparent;
  color: var(--dsw-alias-state-business-primary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
}
.mhs-link-button:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}
.mhs-link-button.mhs-danger {
  color: var(--dsw-alias-state-error-primary);
}
@media (hover: hover) {
  .mhs-link-button:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}
.mhs-notices {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.mhs-empty {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  padding: 12px;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 20px;
}
.mhs-empty-title {
  margin: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 20px;
  font-weight: 500;
}
.mhs-empty-text {
  margin: 0;
  overflow-wrap: anywhere;
}
.mhs-loading {
  margin: 0;
  padding: 4px calc(var(--dsh-sidebar-row-padding) - var(--dsh-sidebar-paint-inset));
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.mhs-inline-error {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 4px calc(var(--dsh-sidebar-row-padding) - var(--dsh-sidebar-paint-inset));
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
.mhs-inline-error-detail {
  color: var(--dsw-alias-label-tertiary);
}
.mhs-host-errors,
.mhs-host-warnings {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 4px calc(var(--dsh-sidebar-row-padding) - var(--dsh-sidebar-paint-inset));
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
.mhs-host-errors {
  color: var(--dsw-alias-state-error-primary);
}
.mhs-host-warnings {
  color: var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary));
}
.mhs-host-error {
  color: var(--dsw-alias-state-error-primary);
}
.mhs-host-warning {
  color: var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary));
}
.mhs-remote-session {
  color: var(--dsw-alias-label-primary);
}
@media (pointer: coarse) {
  .mhs-row {
    height: 36px;
  }
  .mhs-action {
    width: 28px;
    height: 28px;
  }
  .mhs-root:not(.mhs-wide) .mhs-icon-button {
    width: 36px;
    height: 36px;
  }
  .mhs-link-button {
    min-height: 32px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .mhs-chevron {
    transition: none;
  }
  .mhs-list-area[data-sidebar-scrollbar-quiet] {
    transition: none;
  }
}`;
const SESSION_CSS = String.raw`
.mhsr-page {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-base);
  font-size: 14px;
  line-height: 1.6;
}
.mhsr-header {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 12px clamp(16px, 3vw, 28px);
  border-bottom: 0.5px solid var(--dsw-alias-border-l3);
}
.mhsr-heading {
  display: flex;
  flex: 1 1 200px;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.mhsr-title {
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 15px;
  line-height: 22px;
  font-weight: 500;
}
.mhsr-host {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
}
.mhsr-header-actions {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.mhsr-transcript {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  overflow-y: auto;
  padding: 16px clamp(16px, 3vw, 28px);
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);
}
.mhsr-notice {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
.mhsr-error {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
.mhsr-message {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.mhsr-user {
  align-items: flex-end;
}
.mhsr-user .mhsr-text {
  max-width: min(100%, 680px);
  padding: 8px 12px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-2);
}
.mhsr-text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.mhsr-reasoning {
  padding-left: 8px;
  border-left: 2px solid var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.mhsr-label {
  margin-right: 4px;
  font-weight: 500;
}
.mhsr-tool {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 8px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.mhsr-tool-error {
  border-color: var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
}
.mhsr-tool-name {
  font-weight: 500;
}
.mhsr-tool-result {
  max-height: 160px;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.mhsr-composer {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px clamp(16px, 3vw, 28px) 16px;
  border-top: 0.5px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-base);
}
.mhsr-input {
  box-sizing: border-box;
  width: 100%;
  min-height: 72px;
  max-height: 240px;
  padding: 8px 10px;
  border: 0.5px solid var(--dsw-alias-border-l4);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 14px;
  line-height: 22px;
  resize: vertical;
}
.mhsr-input::placeholder {
  color: var(--dsw-alias-label-tertiary);
}
.mhsr-input:focus-visible {
  outline: none;
  border-color: var(--dsw-alias-state-business-primary);
}
.mhsr-composer-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}
.mhsr-button {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 30px;
  padding: 0 12px;
  border: none;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
}
.mhsr-button:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}
.mhsr-button-primary {
  background: var(--dsw-alias-button-primary-fill);
  box-shadow: none;
  color: var(--dsw-alias-label-primary-foreground);
}
.mhsr-button-danger {
  box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
}
.mhsr-button:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
@media (hover: hover) {
  .mhsr-button:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
  }
  .mhsr-button-primary:hover:not(:disabled) {
    background: var(--dsw-alias-button-primary-hover);
  }
}
.mhsr-composer-error {
  margin: 0;
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
@media (pointer: coarse) {
  .mhsr-input {
    font-size: 16px;
  }
}`;
const HOST_PICKER_CSS = String.raw`
.mhp-root {
  position: relative;
  display: inline-flex;
  min-width: 0;
  max-width: 100%;
}
.mhp-trigger {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  max-width: min(100%, 240px);
  min-height: 28px;
  padding: 0 8px;
  border: none;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
}
.mhp-trigger[aria-expanded='true'] {
  background: var(--dsw-alias-interactive-bg-hover);
}
.mhp-trigger:disabled {
  cursor: default;
  color: var(--dsw-alias-label-quaternary);
}
.mhp-trigger-icon,
.mhp-trigger-chevron {
  flex: none;
  display: inline-flex;
  align-items: center;
  color: var(--dsw-alias-label-caption);
}
.mhp-trigger-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mhp-trigger-chevron .mhs-chevron {
  transform: rotate(90deg);
}
.mhp-trigger-chevron .mhs-chevron-open {
  transform: rotate(270deg);
}
.mhp-menu {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 30;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 300px;
  max-width: min(320px, calc(100vw - 24px));
  max-height: min(420px, 60vh);
  overflow: auto;
  padding: 6px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
  box-shadow: 0 4px 16px color-mix(in srgb, var(--dsw-alias-label-primary) 12%, transparent);
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 20px;
}
.mhp-menu[hidden] {
  display: none;
}
.mhp-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.mhp-host-row,
.mhp-workspace-row,
.mhp-action {
  box-sizing: border-box;
  border: none;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  cursor: pointer;
}
.mhp-host-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  min-height: 28px;
  padding: 0 8px;
  text-align: left;
}
.mhp-host-row.mhp-current {
  font-weight: 500;
}
.mhp-host-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mhp-host-count {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 16px;
}
.mhp-workspaces {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-left: 8px;
  min-width: 0;
}
.mhp-workspaces[hidden] {
  display: none;
}
.mhp-workspace-row {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 1px;
  width: 100%;
  padding: 5px 8px;
  text-align: left;
}
.mhp-workspace-row.mhp-current {
  background: var(--dsw-alias-bg-layer-2);
}
.mhp-workspace-title,
.mhp-workspace-path {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mhp-workspace-title {
  font-size: 13px;
  line-height: 18px;
}
.mhp-workspace-path {
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 16px;
}
.mhp-empty {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  padding: 4px 8px 6px;
}
.mhp-empty-text {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.mhp-action {
  min-height: 26px;
  padding: 0 8px;
  box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsw-alias-border-l4);
  font-size: 12px;
  line-height: 18px;
}
.mhp-error {
  margin: 0;
  padding: 6px 8px;
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
.mhp-host-row:disabled,
.mhp-workspace-row:disabled,
.mhp-action:disabled {
  cursor: default;
  opacity: 0.4;
}
.mhp-trigger:focus-visible,
.mhp-host-row:focus-visible,
.mhp-workspace-row:focus-visible,
.mhp-action:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
@media (hover: hover) {
  .mhp-trigger:hover:not(:disabled),
  .mhp-host-row:hover:not(:disabled),
  .mhp-workspace-row:hover:not(:disabled),
  .mhp-action:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}
@media (pointer: coarse) {
  .mhp-trigger {
    min-height: 32px;
  }
  .mhp-host-row {
    min-height: 32px;
  }
}
@media (max-width: 600px) {
  .mhp-trigger-label {
    display: none;
  }
}
`;

// src/ui/host-picker.ts
const EMPTY_WORKSPACES = [];
const EMPTY_MATCHES = {};
const EMPTY_RESOLUTION = {
	projectPath: "",
	hostIdsKey: "",
	matches: {},
	pending: 0
};
function buildHostGroups(hosts, workspaces, t) {
	const local = {
		key: "local",
		hostId: null,
		name: t("hostPicker.local"),
		workspaces: []
	};
	const groups = [local];
	const byHost = /* @__PURE__ */ new Map();
	for (const host of hosts) {
		if (host === null || host === void 0 || typeof host.id !== "string" || host.id === "") continue;
		if (byHost.has(host.id)) continue;
		const group = {
			key: host.id,
			hostId: host.id,
			name: typeof host.name === "string" && host.name !== "" ? host.name : host.id,
			workspaces: []
		};
		groups.push(group);
		byHost.set(host.id, group);
	}
	for (const workspace of workspaces) {
		if (workspace === null || workspace === void 0 || typeof workspace.workspaceId !== "string") continue;
		const parsed = parseVirtualSessionId(workspace.workspaceId);
		const group = parsed === null ? local : byHost.get(parsed.hostId);
		if (group !== void 0) group.workspaces.push(workspace);
	}
	return groups;
}
function hostOfId(id) {
	const parsed = parseVirtualSessionId(id);
	return parsed === null ? null : parsed.hostId;
}
function HostPicker(props) {
	const { t, sessionId, hubStore, openWorkspaceOnHost, initializeHostWorkspace } = props;
	const useSessionRetainInfo = props.useSessionRetainInfo;
	const useWorkspaces = props.useWorkspaces;
	const main = typeof useSessionRetainInfo === "function" ? useSessionRetainInfo((info) => sessionId === void 0 || (info?.retainedBy?.mainView ?? 0) > 0) : true;
	const workspaceItems = typeof useWorkspaces === "function" ? useWorkspaces((state) => state !== null && state !== void 0 && Array.isArray(state.items) ? state.items : EMPTY_WORKSPACES) : EMPTY_WORKSPACES;
	const workspacePhase = typeof useWorkspaces === "function" ? useWorkspaces((state) => state !== null && state !== void 0 && state.phase === "pending" ? "pending" : "ready") : "ready";
	const hub = useHubData(hubStore);
	const hosts = Array.isArray(hub.hosts) ? hub.hosts : [];
	const currentWorkspace = workspaceItems.find((workspace) => workspace !== null && workspace !== void 0 && typeof workspace.workspaceId === "string" && Array.isArray(workspace.sessionIds) && sessionId !== void 0 && workspace.sessionIds.includes(sessionId));
	const projectPath = currentWorkspace !== void 0 && typeof currentWorkspace.path === "string" && currentWorkspace.path !== "" ? currentWorkspace.path : null;
	const memberIds = workspaceMemberIds(currentWorkspace);
	const projectMode = projectPath !== null || memberIds.length > 0;
	const needsMemberLookup = projectMode && projectPath !== null && memberIds.length === 0 && workspaceHostCount(currentWorkspace) > 1;
	const hostIdsKey = hosts.map((host) => host !== null && host !== void 0 && typeof host.id === "string" && host.id !== "" ? host.id : "").filter((id) => id !== "").join("\n");
	const [open, setOpen] = useState(false);
	const [expanded, setExpanded] = useState(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState(null);
	const rootRef = useRef(null);
	const [resolution, setResolution] = useState(EMPTY_RESOLUTION);
	const resolutionCurrent = needsMemberLookup && projectPath !== null && resolution.projectPath === projectPath && resolution.hostIdsKey === hostIdsKey;
	const resolvedMatches = resolutionCurrent ? resolution.matches : EMPTY_MATCHES;
	const resolving = needsMemberLookup && (!resolutionCurrent || resolution.pending > 0);
	useEffect(() => {
		if (!open) return void 0;
		if (typeof document === "undefined" || typeof document.addEventListener !== "function") return void 0;
		const onPointerDown = (event) => {
			const root = rootRef.current;
			if (root !== null && root !== void 0 && typeof root.contains === "function" && root.contains(event.target)) return;
			setOpen(false);
			setExpanded(null);
		};
		const onKeyDown = (event) => {
			if (event.key === "Escape") {
				setOpen(false);
				setExpanded(null);
			}
		};
		document.addEventListener("pointerdown", onPointerDown);
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown);
			document.removeEventListener("keydown", onKeyDown);
		};
	}, [open]);
	useEffect(() => {
		if (!needsMemberLookup || projectPath === null) {
			setResolution((previous) => previous.projectPath === "" && previous.hostIdsKey === "" && previous.pending === 0 && Object.keys(previous.matches).length === 0 ? previous : EMPTY_RESOLUTION);
			return;
		}
		const lookupHostIds = [];
		for (const id of hostIdsKey === "" ? [] : hostIdsKey.split("\n")) if (id !== "" && !lookupHostIds.includes(id)) lookupHostIds.push(id);
		if (lookupHostIds.length === 0) {
			setResolution({
				projectPath,
				hostIdsKey,
				matches: {},
				pending: 0
			});
			return;
		}
		let cancelled = false;
		let controller = null;
		try {
			if (typeof AbortController === "function") controller = new AbortController();
		} catch {
			controller = null;
		}
		const signal = controller === null ? void 0 : controller.signal;
		setResolution({
			projectPath,
			hostIdsKey,
			matches: {},
			pending: lookupHostIds.length
		});
		for (const hostId of lookupHostIds) (async () => {
			let ids = [];
			try {
				const resolved = await fetchHostProjectWorkspaceIds(hostId, projectPath, signal);
				if (Array.isArray(resolved)) ids = resolved;
			} catch {
				ids = [];
			}
			if (cancelled) return;
			setResolution((previous) => {
				if (previous.projectPath !== projectPath || previous.hostIdsKey !== hostIdsKey) return previous;
				return {
					projectPath,
					hostIdsKey,
					matches: {
						...previous.matches,
						[hostId]: ids
					},
					pending: previous.pending > 0 ? previous.pending - 1 : 0
				};
			});
		})();
		return () => {
			cancelled = true;
			if (controller !== null) try {
				controller.abort();
			} catch {}
		};
	}, [
		hostIdsKey,
		projectPath,
		needsMemberLookup
	]);
	if (!main) return null;
	if (hosts.length === 0) return null;
	if (hub.transportStale === true) return null;
	const groups = buildHostGroups(hosts, workspaceItems, t);
	const currentHostId = sessionId === void 0 ? hostOfId(currentWorkspace?.workspaceId) : hostOfId(sessionId);
	const currentGroup = groups.find((group) => group.hostId === currentHostId);
	const currentName = currentGroup !== void 0 ? currentGroup.name : currentHostId !== null ? currentHostId : t("hostPicker.local");
	const workspaceById = /* @__PURE__ */ new Map();
	for (const workspace of workspaceItems) {
		if (workspace === null || workspace === void 0 || typeof workspace.workspaceId !== "string") continue;
		workspaceById.set(workspace.workspaceId, workspace);
	}
	const close = () => {
		setOpen(false);
		setExpanded(null);
		setError(null);
	};
	const openTarget = async (workspaceId, path) => {
		if (busy || typeof openWorkspaceOnHost !== "function") return;
		setBusy(true);
		setError(null);
		try {
			await openWorkspaceOnHost(workspaceId, sessionId, path);
			close();
		} catch (error) {
			try {
				console.warn("multi-host-hub: could not open host workspace:", error);
			} catch {}
			setError(t("hostPicker.error"));
		} finally {
			setBusy(false);
		}
	};
	const selectHost = (group) => {
		if (busy) return;
		setError(null);
		if (group.workspaces.length === 1) {
			const only = group.workspaces[0];
			if (only !== void 0 && typeof only.workspaceId === "string") openTarget(only.workspaceId);
			return;
		}
		setExpanded((previous) => previous === group.key ? null : group.key);
	};
	const projectMatches = (group) => {
		const ids = [];
		if (memberIds.length > 0) {
			for (const id of memberIds) if (hostOfId(id) === group.hostId && !ids.includes(id)) ids.push(id);
			return ids;
		}
		if (projectPath === null) return ids;
		for (const workspace of group.workspaces) {
			if (workspace === null || workspace === void 0 || typeof workspace.workspaceId !== "string") continue;
			if (typeof workspace.path !== "string" || workspace.path !== projectPath) continue;
			if (!ids.includes(workspace.workspaceId)) ids.push(workspace.workspaceId);
		}
		if (group.hostId !== null) {
			const resolved = resolvedMatches[group.hostId];
			if (Array.isArray(resolved)) for (const id of resolved) {
				if (typeof id !== "string" || id === "") continue;
				if (!ids.includes(id)) ids.push(id);
			}
		}
		return ids;
	};
	const selectProjectHost = (group, matches) => {
		if (busy || matches.length === 0 || group.hostId === currentHostId) return;
		setError(null);
		if (matches.length === 1) {
			const only = matches[0];
			if (only !== void 0) openTarget(only, projectPath ?? void 0);
			return;
		}
		setExpanded((previous) => previous === group.key ? null : group.key);
	};
	const createDefault = async (group) => {
		if (busy || typeof initializeHostWorkspace !== "function") return;
		setBusy(true);
		setError(null);
		try {
			const workspaceId = await initializeHostWorkspace(group.hostId);
			if (typeof workspaceId !== "string" || workspaceId === "") {
				setError(t("hostPicker.defaultFailed"));
				return;
			}
			if (typeof openWorkspaceOnHost === "function") await openWorkspaceOnHost(workspaceId, sessionId);
			close();
		} catch (error) {
			try {
				console.warn("multi-host-hub: could not create host default workspace:", error);
			} catch {}
			setError(t("hostPicker.defaultFailed"));
		} finally {
			setBusy(false);
		}
	};
	const errorNode = error !== null ? h("p", {
		className: "mhp-error",
		role: "alert"
	}, error) : null;
	const workspaceRow = (workspace, fallbackPath) => {
		const workspaceId = workspace !== null && workspace !== void 0 && typeof workspace.workspaceId === "string" ? workspace.workspaceId : "";
		return h("button", {
			key: workspaceId !== "" ? workspaceId : `mhp-path:${String(fallbackPath ?? "")}`,
			type: "button",
			className: `mhp-workspace-row${workspaceId !== "" && workspaceId === currentWorkspace?.workspaceId ? " mhp-current" : ""}`,
			disabled: busy,
			title: typeof workspace?.path === "string" ? workspace.path : void 0,
			onClick: () => {
				openTarget(workspaceId, fallbackPath ?? void 0);
			}
		}, h("span", { className: "mhp-workspace-title" }, workspaceLabel(workspace, t)), typeof workspace?.path === "string" && workspace.path !== "" ? h("span", { className: "mhp-workspace-path" }, workspace.path) : null);
	};
	const groupNode = (group) => {
		if (projectMode) {
			const matches = projectMatches(group);
			const isCurrent = group.hostId === currentHostId;
			const disabled = busy || isCurrent || matches.length === 0;
			return h("div", {
				key: group.key,
				className: "mhp-group"
			}, h("button", {
				type: "button",
				className: `mhp-host-row${isCurrent ? " mhp-current" : ""}`,
				"aria-expanded": matches.length > 1 ? expanded === group.key : void 0,
				disabled,
				title: matches.length === 0 ? workspacePhase !== "ready" || needsMemberLookup && resolving ? t("loading") : t("hostPicker.noProject") : void 0,
				onClick: () => {
					selectProjectHost(group, matches);
				}
			}, h("span", { className: "mhp-host-name" }, group.name)), h("div", {
				className: "mhp-workspaces",
				hidden: expanded !== group.key
			}, matches.length > 1 ? matches.map((workspaceId) => workspaceRow(workspaceById.get(workspaceId) ?? {
				workspaceId,
				path: projectPath ?? void 0
			}, projectPath)) : null));
		}
		return h("div", {
			key: group.key,
			className: "mhp-group"
		}, h("button", {
			type: "button",
			className: `mhp-host-row${group.hostId === currentHostId ? " mhp-current" : ""}`,
			"aria-expanded": group.workspaces.length === 1 ? void 0 : expanded === group.key,
			disabled: busy,
			onClick: () => {
				selectHost(group);
			}
		}, h("span", { className: "mhp-host-name" }, group.name), h("span", { className: "mhp-host-count" }, String(group.workspaces.length))), h("div", {
			className: "mhp-workspaces",
			hidden: expanded !== group.key
		}, group.workspaces.length === 0 ? workspacePhase !== "ready" ? h("p", { className: "mhp-empty-text" }, t("loading")) : h("div", { className: "mhp-empty" }, h("p", { className: "mhp-empty-text" }, t("hostPicker.noWorkspaces")), h("button", {
			type: "button",
			className: "mhp-action",
			disabled: busy,
			onClick: () => {
				createDefault(group);
			}
		}, t("hostPicker.createDefault"))) : group.workspaces.map((workspace) => workspaceRow(workspace, null))));
	};
	const groupNodes = groups.map(groupNode);
	return h(Fragment, null, h("style", null, HOST_PICKER_CSS), h("div", {
		className: "mhp-root",
		ref: rootRef
	}, h("button", {
		type: "button",
		className: "mhp-trigger",
		"aria-expanded": open,
		"aria-label": `${t("hostPicker.label")}: ${currentName}`,
		title: t("hostPicker.menu"),
		disabled: busy,
		onClick: () => {
			setOpen((value) => !value);
			setExpanded(null);
			setError(null);
		}
	}, h("span", {
		className: "mhp-trigger-icon",
		"aria-hidden": true
	}, h(HostIcon, { size: 14 })), h("span", { className: "mhp-trigger-label" }, currentName), h("span", {
		className: "mhp-trigger-chevron",
		"aria-hidden": true
	}, h(ChevronIcon, {
		size: 12,
		open
	}))), h("section", {
		className: "mhp-menu",
		"aria-label": t("hostPicker.menu"),
		hidden: !open
	}, errorNode, groupNodes)));
}

// src/ui/locale.ts
const NS = "multi-host-hub";
const PANEL_ID = "multi-host-hub";
const REMOTE_PANEL_ID = "multi-host-hub-session";
const en = {
	panel: "Multi-host hub",
	title: "Multi-host hub",
	refresh: "Refresh",
	refreshing: "Refreshing…",
	backToConversation: "Back to conversation",
	loading: "Loading…",
	loadError: "Could not load the hub.",
	retry: "Retry",
	"noHosts.title": "No hosts registered",
	"noHosts.body": "Add a DSH host URL and auth token on the Multi-host hub's Hosts page to see its workspaces and sessions in this sidebar.",
	openHosts: "Open hosts",
	"host.notificationsUnavailable": "Notifications unavailable",
	"project.noProject": "No project",
	"session.untitled": "Untitled session",
	"session.new": "New session",
	"session.running": "Running",
	"session.unread": "Unread",
	"session.failed": "Failed",
	"session.pendingInteraction": "Waiting for your response",
	"workspaces.title": "Workspaces",
	"workspaces.add": "Add workspace",
	"workspaces.refresh": "Refresh",
	"workspaces.empty": "No workspaces yet",
	"workspaces.emptyHint": "Add a workspace to start a session, or manage hosts in the Multi-host hub.",
	"workspaces.defaultName": "Default workspace",
	"workspaces.ungrouped": "Ungrouped",
	"workspaces.newSession": "New session",
	"workspaces.edit": "Edit workspace",
	"workspaces.delete": "Delete workspace",
	"workspaces.confirmDelete": "Delete",
	"workspaces.cancel": "Cancel",
	"workspaces.deleteWarning": "Delete {name} from this GUI? Its sessions and files are not removed.",
	"workspaces.deleteFailed": "Could not delete the workspace.",
	"workspaces.addFailed": "Could not add the workspace.",
	"hosts.title": "Hosts",
	"hosts.empty": "No hosts yet.",
	"hosts.emptyHint": "Add a DSH host with its URL and DSH token or sign-in URL. Settings stay on this host.",
	"hosts.add": "Add host",
	"hosts.edit": "Edit",
	"hosts.remove": "Remove",
	"hosts.confirmRemove": "Confirm removal",
	"hosts.removeWarning": "Remove {name} and its saved tokens from this GUI?",
	"hosts.cancel": "Cancel",
	"hosts.save": "Save",
	"hosts.saving": "Saving…",
	"hosts.saved": "Host saved.",
	"hosts.removed": "Host removed.",
	"hosts.oauthConnected": "Cloudflare Access connected.",
	"hosts.tokenSaved": "DSH token saved",
	"hosts.name": "Name",
	"hosts.url": "URL",
	"hosts.dshToken": "DSH token or sign-in URL",
	"hosts.namePlaceholder": "Work desktop",
	"hosts.urlPlaceholder": "https://dsh.example.com",
	"hosts.dshTokenPlaceholderNew": "DSH token or sign-in URL",
	"hosts.dshTokenPlaceholderKeep": "Leave blank to keep the saved token",
	"hosts.dshTokenHelp": "Paste the DSH token or the host sign-in URL that contains it. Pasting a sign-in URL fills the URL field when it is empty.",
	"hosts.oauth.help": "For a host behind Cloudflare Access, enable Managed OAuth on its Access application and allow {uri} as a redirect URI (see the README for the cf CLI steps), then use Sign in.",
	"hosts.oauth.signIn": "Sign in with Cloudflare Access",
	"hosts.oauth.reconnect": "Re-authenticate",
	"hosts.oauth.connected": "Cloudflare Access connected",
	"hosts.oauth.required": "Cloudflare Access sign-in is required.",
	"hosts.oauth.error.unavailable": "Managed OAuth is not available for this host. Enable it on its Access application and allow {uri} as a redirect URI (see the README for the cf CLI steps).",
	"hosts.oauth.error.registration": "Cloudflare Access client registration failed. Allow {uri} as a redirect URI on the host's Access application (see the README for the cf CLI steps).",
	"hosts.oauth.error.denied": "Cloudflare Access denied the sign-in.",
	"hosts.oauth.error.expired": "The sign-in session expired. Start sign-in again.",
	"hosts.oauth.error.token": "Could not complete Cloudflare Access sign-in. Try again.",
	"hosts.oauth.error.popupBlocked": "The browser blocked the sign-in window. Allow pop-ups for this site and try again.",
	"hosts.oauth.error.restart": "The hub host has not loaded the sign-in route yet. Restart DSH web and try again.",
	"hosts.oauth.error.generic": "Could not start Cloudflare Access sign-in.",
	"hosts.formTitleAdd": "Add host",
	"hosts.formTitleEdit": "Edit host",
	"hosts.error.name": "Enter a name of 80 characters or fewer.",
	"hosts.error.url": "Enter an http(s) URL without a query or fragment.",
	"hosts.error.dshToken": "Enter the host's DSH token or sign-in URL.",
	"hosts.error.authUrlMismatch": "The sign-in URL does not match the host URL. Update the URL or use the sign-in URL for this host.",
	"hosts.error.notFound": "The host no longer exists. Refresh and try again.",
	"hosts.error.storage": "Could not save host settings. Try again.",
	"hosts.error.generic": "The host settings were not accepted.",
	"error.access-required": "Cloudflare Access sign-in is required. Open the Multi-host hub Hosts page and sign in to this host.",
	"error.auth-failed": "The host rejected the auth token.",
	"error.timeout": "The host did not respond in time.",
	"error.unreachable": "Could not reach the host.",
	"error.forbidden": "The host refused the request. Check its trusted host settings.",
	"error.http": "The host returned an error.",
	"error.protocol": "The host returned an unexpected response.",
	"error.remote-error": "The host reported an error.",
	"sessionPanel.loading": "Loading conversation…",
	"sessionPanel.loadFailed": "Could not load the conversation.",
	"sessionPanel.reconnect": "Reconnect",
	"sessionPanel.empty": "No messages yet.",
	"sessionPanel.noSession": "No remote session selected.",
	"sessionPanel.placeholder": "Message this session…",
	"sessionPanel.send": "Send",
	"sessionPanel.sending": "Sending…",
	"sessionPanel.stop": "Stop",
	"sessionPanel.stopping": "Stopping…",
	"sessionPanel.sendFailed": "Could not send the message.",
	"sessionPanel.stopFailed": "Could not stop the session.",
	"sessionPanel.tool": "Tool",
	"sessionPanel.reasoning": "Reasoning",
	"sessionPanel.olderHidden": "Older messages are not loaded.",
	"sessionPanel.streamEnded": "The live stream ended.",
	"sessionPanel.title": "Remote session",
	"transport.stale": "The transport router is no longer available. Reload the page to apply the current plugin configuration.",
	"hostPicker.label": "Host",
	"hostPicker.menu": "Choose host",
	"hostPicker.local": "Local",
	"hostPicker.noWorkspaces": "No workspaces on this host",
	"hostPicker.noProject": "This project is not on this host",
	"hostPicker.createDefault": "Create default workspace",
	"hostPicker.error": "Could not switch to this host.",
	"hostPicker.defaultFailed": "Could not create a default workspace on this host."
};
const ja = {
	panel: "Multi-host hub",
	title: "Multi-host hub",
	refresh: "更新",
	refreshing: "更新中…",
	backToConversation: "会話に戻る",
	loading: "読み込み中…",
	loadError: "ハブを読み込めませんでした。",
	retry: "再試行",
	"noHosts.title": "ホストが登録されていません",
	"noHosts.body": "「Multi-host hub」のホストページで DSH ホストの URL と認証トークンを追加すると、このサイドバーにそのワークスペースとセッションが表示されます。",
	openHosts: "ホストを開く",
	"host.notificationsUnavailable": "通知を取得できません",
	"project.noProject": "プロジェクトなし",
	"session.untitled": "無題のセッション",
	"session.new": "新しいセッション",
	"session.running": "実行中",
	"session.unread": "未読",
	"session.failed": "失敗",
	"session.pendingInteraction": "応答待ち",
	"workspaces.title": "ワークスペース",
	"workspaces.add": "ワークスペースを追加",
	"workspaces.refresh": "更新",
	"workspaces.empty": "ワークスペースはまだありません",
	"workspaces.emptyHint": "ワークスペースを追加してセッションを開始するか、Multi-host hubでホストを管理します。",
	"workspaces.defaultName": "デフォルトワークスペース",
	"workspaces.ungrouped": "未分類",
	"workspaces.newSession": "新しいセッション",
	"workspaces.edit": "ワークスペースを編集",
	"workspaces.delete": "ワークスペースを削除",
	"workspaces.confirmDelete": "削除",
	"workspaces.cancel": "キャンセル",
	"workspaces.deleteWarning": "この GUI から {name} を削除しますか? セッションとファイルは削除されません。",
	"workspaces.deleteFailed": "ワークスペースを削除できませんでした。",
	"workspaces.addFailed": "ワークスペースを追加できませんでした。",
	"hosts.title": "ホスト",
	"hosts.empty": "ホストはまだありません。",
	"hosts.emptyHint": "DSH ホストの URL と認証トークンまたは認証 URL を追加します。設定はこのホストに保存されます。",
	"hosts.add": "ホストを追加",
	"hosts.edit": "編集",
	"hosts.remove": "削除",
	"hosts.confirmRemove": "削除を確定",
	"hosts.removeWarning": "{name} と保存済みトークンをこの GUI から削除しますか?",
	"hosts.cancel": "キャンセル",
	"hosts.save": "保存",
	"hosts.saving": "保存中…",
	"hosts.saved": "ホストを保存しました。",
	"hosts.removed": "ホストを削除しました。",
	"hosts.oauthConnected": "Cloudflare Access に接続しました。",
	"hosts.tokenSaved": "DSH トークン保存済み",
	"hosts.name": "名前",
	"hosts.url": "URL",
	"hosts.dshToken": "DSH 認証トークンまたは認証 URL",
	"hosts.namePlaceholder": "仕事用デスクトップ",
	"hosts.urlPlaceholder": "https://dsh.example.com",
	"hosts.dshTokenPlaceholderNew": "DSH 認証トークンまたは認証 URL",
	"hosts.dshTokenPlaceholderKeep": "空欄のまま保存済みトークンを使用",
	"hosts.dshTokenHelp": "DSH 認証トークン、またはトークンを含むホストの認証 URL を貼り付けます。認証 URL を貼り付けると、URL 欄が空のときは URL を自動入力します。",
	"hosts.oauth.help": "Cloudflare Access 配下のホストでは、Access アプリケーションで Managed OAuth を有効にしてリダイレクト URI に {uri} を追加してから「サインイン」を押してください（手順は README の cf CLI の項を参照）。",
	"hosts.oauth.signIn": "Cloudflare Access でサインイン",
	"hosts.oauth.reconnect": "再認証",
	"hosts.oauth.connected": "Cloudflare Access 接続済み",
	"hosts.oauth.required": "Cloudflare Access へのサインインが必要です。",
	"hosts.oauth.error.unavailable": "このホストでは Managed OAuth を利用できません。Access アプリケーションで有効にし、リダイレクト URI に {uri} を追加してください（手順は README の cf CLI の項を参照）。",
	"hosts.oauth.error.registration": "Cloudflare Access のクライアント登録に失敗しました。Access アプリケーションでリダイレクト URI に {uri} を追加してください（手順は README の cf CLI の項を参照）。",
	"hosts.oauth.error.denied": "Cloudflare Access によりサインインが拒否されました。",
	"hosts.oauth.error.expired": "サインインの有効期限が切れました。もう一度サインインしてください。",
	"hosts.oauth.error.token": "Cloudflare Access のサインインを完了できませんでした。もう一度お試しください。",
	"hosts.oauth.error.popupBlocked": "ブラウザーがサインイン ウィンドウをブロックしました。このサイトのポップアップを許可して再試行してください。",
	"hosts.oauth.error.restart": "ハブのホスト側がまだサインイン操作に更新されていません。DSH web を再起動してからもう一度お試しください。",
	"hosts.oauth.error.generic": "Cloudflare Access のサインインを開始できませんでした。",
	"hosts.formTitleAdd": "ホストを追加",
	"hosts.formTitleEdit": "ホストを編集",
	"hosts.error.name": "80 文字以内の名前を入力してください。",
	"hosts.error.url": "クエリやフラグメントを含まない http(s) URL を入力してください。",
	"hosts.error.dshToken": "ホストの DSH 認証トークンまたは認証 URL を入力してください。",
	"hosts.error.authUrlMismatch": "認証 URL がホストの URL と一致しません。URL を修正するか、このホストの認証 URL を使用してください。",
	"hosts.error.notFound": "ホストは存在しません。更新してからもう一度お試しください。",
	"hosts.error.storage": "ホスト設定を保存できませんでした。もう一度お試しください。",
	"hosts.error.generic": "ホスト設定が受け付けられませんでした。",
	"error.access-required": "Cloudflare Access へのサインインが必要です。「Multi-host hub」のホストページでこのホストにサインインしてください。",
	"error.auth-failed": "ホストが認証トークンを拒否しました。",
	"error.timeout": "ホストが時間内に応答しませんでした。",
	"error.unreachable": "ホストに接続できませんでした。",
	"error.forbidden": "ホストがリクエストを拒否しました。ホストの信頼設定を確認してください。",
	"error.http": "ホストがエラーを返しました。",
	"error.protocol": "ホストから予期しない応答が返りました。",
	"error.remote-error": "ホストがエラーを報告しました。",
	"sessionPanel.loading": "セッションを読み込み中…",
	"sessionPanel.loadFailed": "会話を読み込めませんでした。",
	"sessionPanel.reconnect": "再接続",
	"sessionPanel.empty": "メッセージはまだありません。",
	"sessionPanel.noSession": "リモートセッションが選択されていません。",
	"sessionPanel.placeholder": "このセッションにメッセージを送信…",
	"sessionPanel.send": "送信",
	"sessionPanel.sending": "送信中…",
	"sessionPanel.stop": "停止",
	"sessionPanel.stopping": "停止中…",
	"sessionPanel.sendFailed": "メッセージを送信できませんでした。",
	"sessionPanel.stopFailed": "セッションを停止できませんでした。",
	"sessionPanel.tool": "ツール",
	"sessionPanel.reasoning": "推論",
	"sessionPanel.olderHidden": "古いメッセージは読み込まれていません。",
	"sessionPanel.streamEnded": "ライブストリームが終了しました。",
	"sessionPanel.title": "リモートセッション",
	"transport.stale": "transport ルーターを利用できません。ページを再読み込みして現在のプラグイン設定を反映してください。",
	"hostPicker.label": "ホスト",
	"hostPicker.menu": "ホストを選択",
	"hostPicker.local": "ローカル",
	"hostPicker.noWorkspaces": "このホストにはワークスペースがありません",
	"hostPicker.noProject": "このホストにこのプロジェクトはありません",
	"hostPicker.createDefault": "デフォルトワークスペースを作成",
	"hostPicker.error": "このホストに切り替えられませんでした。",
	"hostPicker.defaultFailed": "このホストにデフォルトワークスペースを作成できませんでした。"
};

// src/ui/hub-page.ts
const HOST_ERROR_KEYS = {
	"invalid-name": "hosts.error.name",
	"invalid-url": "hosts.error.url",
	"invalid-token": "hosts.error.dshToken",
	"invalid-dsh-token": "hosts.error.dshToken",
	"auth-url-mismatch": "hosts.error.authUrlMismatch",
	"not-found": "hosts.error.notFound",
	storage: "hosts.error.storage"
};
function formErrorKey(code) {
	return typeof code === "string" && HOST_ERROR_KEYS[code] !== void 0 ? HOST_ERROR_KEYS[code] : "hosts.error.generic";
}
const OAUTH_ERROR_KEYS = {
	"oauth-unavailable": "hosts.oauth.error.unavailable",
	"oauth-registration-failed": "hosts.oauth.error.registration",
	"oauth-denied": "hosts.oauth.error.denied",
	"oauth-expired": "hosts.oauth.error.expired",
	"oauth-token-failed": "hosts.oauth.error.token",
	"oauth-popup-blocked": "hosts.oauth.error.popupBlocked",
	"bad-request": "hosts.oauth.error.restart",
	"not-found": "hosts.error.notFound"
};
function oauthErrorText(code, detail, redirectUri, t) {
	const base = t(typeof code === "string" && OAUTH_ERROR_KEYS[code] !== void 0 ? OAUTH_ERROR_KEYS[code] : "hosts.oauth.error.generic", { uri: redirectUri });
	const extra = typeof detail === "string" ? detail.trim() : "";
	return extra === "" ? base : `${base} (${extra})`;
}
function authUrlBase(raw) {
	const text = raw.trim();
	if (!/^https?:\/\//i.test(text)) return null;
	if (/[\s\u0000-\u001f\u007f]/.test(text)) return null;
	let parsed;
	try {
		parsed = new URL(text);
	} catch {
		return null;
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
	if (parsed.username !== "" || parsed.password !== "" || parsed.hash !== "") return null;
	const tokens = parsed.searchParams.getAll("token");
	if (tokens.length !== 1) return null;
	const token = tokens[0];
	if (token === void 0 || token.trim() === "" || /[\s\u0000-\u001f\u007f]/.test(token.trim())) return null;
	let path = parsed.pathname.replace(/\/+$/, "");
	if (path === "/connect") path = "";
	else if (path.endsWith("/connect")) path = path.slice(0, -8);
	return `${parsed.origin}${path}`;
}
function HostForm(props) {
	const { t, host, onSaved, onCancel } = props;
	const editing = host !== null;
	const [name, setName] = useState(host !== null ? host.name : "");
	const [url, setUrl] = useState(host !== null ? host.url : "");
	const [dshToken, setDshToken] = useState("");
	const [saving, setSaving] = useState(false);
	const [errorKey, setErrorKey] = useState(null);
	const autoUrlRef = useRef(null);
	const submit = useCallback(async (event) => {
		event.preventDefault();
		if (saving) return;
		setSaving(true);
		setErrorKey(null);
		const payload = {
			action: "save",
			name,
			url,
			dshToken
		};
		if (host !== null) payload.id = host.id;
		try {
			const result = await requestJson(ROUTE_PATHS.hosts, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(payload)
			});
			const data = result.data;
			if (!result.ok || !isObject(data) || data.ok !== true) {
				const code = isObject(data) && isObject(data.error) ? data.error.code : void 0;
				setErrorKey(formErrorKey(code));
				return;
			}
			await onSaved(isObject(data.host) ? data.host : null);
		} catch {
			setErrorKey("hosts.error.storage");
		} finally {
			setSaving(false);
		}
	}, [
		editing,
		host,
		name,
		url,
		dshToken,
		saving,
		onSaved
	]);
	return h("form", {
		className: "mhh-form",
		onSubmit: submit,
		noValidate: true
	}, h("h3", { className: "mhh-form-title" }, editing ? t("hosts.formTitleEdit") : t("hosts.formTitleAdd")), errorKey !== null ? h("p", {
		className: "mhh-form-error",
		role: "alert"
	}, t(errorKey)) : null, h("label", { className: "mhh-field" }, h("span", { className: "mhh-field-label" }, t("hosts.name")), h("input", {
		className: "mhh-input",
		type: "text",
		name: "name",
		value: name,
		placeholder: t("hosts.namePlaceholder"),
		autoComplete: "off",
		maxLength: 80,
		required: true,
		disabled: saving,
		onChange: (event) => {
			setName(event.target.value);
		}
	})), h("label", { className: "mhh-field" }, h("span", { className: "mhh-field-label" }, t("hosts.url")), h("input", {
		className: "mhh-input",
		type: "url",
		name: "url",
		value: url,
		placeholder: t("hosts.urlPlaceholder"),
		autoComplete: "off",
		inputMode: "url",
		spellCheck: false,
		maxLength: 2048,
		required: true,
		disabled: saving,
		onChange: (event) => {
			autoUrlRef.current = null;
			setUrl(event.target.value);
		}
	})), h("label", { className: "mhh-field" }, h("span", { className: "mhh-field-label" }, t("hosts.dshToken")), h("input", {
		className: "mhh-input",
		type: "password",
		name: "dshToken",
		value: dshToken,
		placeholder: editing ? t("hosts.dshTokenPlaceholderKeep") : t("hosts.dshTokenPlaceholderNew"),
		autoComplete: "off",
		spellCheck: false,
		maxLength: 4096,
		disabled: saving,
		onChange: (event) => {
			const value = event.target.value;
			setDshToken(value);
			const derived = authUrlBase(value);
			if (derived === null) return;
			if (url.trim() === "" || url === autoUrlRef.current) {
				autoUrlRef.current = derived;
				setUrl(derived);
			}
		}
	})), h("p", { className: "mhh-help" }, t("hosts.dshTokenHelp")), h("div", { className: "mhh-form-actions" }, h("button", {
		type: "submit",
		className: "mhh-btn mhh-btn-primary",
		disabled: saving
	}, saving ? t("hosts.saving") : t("hosts.save")), h("button", {
		type: "button",
		className: "mhh-btn",
		disabled: saving,
		onClick: onCancel
	}, t("hosts.cancel"))));
}
function HostsTab(props) {
	const { t, hosts, hostStatus, loaded, loading, onChanged } = props;
	const [editing, setEditing] = useState(null);
	const [confirming, setConfirming] = useState(null);
	const [busy, setBusy] = useState(false);
	const [errorKey, setErrorKey] = useState(null);
	const [oauthError, setOauthError] = useState(null);
	const [pendingFlow, setPendingFlow] = useState(null);
	const popupRef = useRef(null);
	const redirectUri = typeof window !== "undefined" && window.location ? `${window.location.origin}${OAUTH_CALLBACK_PATH}` : "";
	useEffect(() => {
		if (editing !== null && editing !== "new" && !hosts.some((host) => host.id === editing)) setEditing(null);
	}, [hosts, editing]);
	useEffect(() => {
		if (typeof window === "undefined") return void 0;
		const onMessage = (event) => {
			if (event.origin !== window.location.origin) return;
			const data = event.data;
			if (!isObject(data) || data.type !== "multi-host-hub:oauth") return;
			setPendingFlow(null);
			if (data.ok === true) {
				setOauthError(null);
				setErrorKey(null);
				onChanged("oauth");
			} else setOauthError({
				code: typeof data.code === "string" ? data.code : "oauth-token-failed",
				detail: typeof data.detail === "string" ? data.detail : ""
			});
		};
		window.addEventListener("message", onMessage);
		return () => {
			window.removeEventListener("message", onMessage);
		};
	}, [onChanged]);
	useEffect(() => {
		if (pendingFlow === null) return void 0;
		const flow = pendingFlow;
		let cancelled = false;
		const timer = setInterval(async () => {
			if (cancelled) return;
			try {
				const result = await requestJson(ROUTE_PATHS.hosts);
				if (cancelled || !result.ok || !isObject(result.data) || !Array.isArray(result.data.hosts)) return;
				const target = result.data.hosts.find((host) => isObject(host) && host.id === flow.hostId);
				const oauth = isObject(target) && isObject(target.oauth) ? target.oauth : null;
				if (oauth !== null && oauth.connected === true) {
					const expiresAt = typeof oauth.expiresAt === "number" ? oauth.expiresAt : null;
					if (flow.wasConnected !== true || expiresAt !== flow.expiresAt) {
						clearInterval(timer);
						setPendingFlow(null);
						setOauthError(null);
						await onChanged("oauth");
						return;
					}
				}
				if (popupRef.current !== null && popupRef.current.closed) {
					clearInterval(timer);
					setPendingFlow(null);
					onChanged("oauth");
				}
			} catch {}
		}, 1500);
		const timeout = setTimeout(() => {
			if (!cancelled) setPendingFlow(null);
		}, 3e5);
		return () => {
			cancelled = true;
			clearInterval(timer);
			clearTimeout(timeout);
		};
	}, [pendingFlow, onChanged]);
	const editingHost = editing !== null && editing !== "new" ? hosts.find((host) => host.id === editing) || null : null;
	const signIn = useCallback(async (host) => {
		setOauthError(null);
		setErrorKey(null);
		if (typeof window === "undefined" || typeof window.open !== "function") return;
		const popup = window.open("about:blank", "multi-host-hub-oauth", "popup,width=560,height=720");
		if (popup === null || popup === void 0) {
			setOauthError({
				code: "oauth-popup-blocked",
				detail: ""
			});
			return;
		}
		popupRef.current = popup;
		const hostOAuth = isObject(host.oauth) ? host.oauth : {
			connected: false,
			expiresAt: null
		};
		let result;
		try {
			result = await requestJson(ROUTE_PATHS.hosts, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					action: "oauth-start",
					id: host.id,
					origin: window.location.origin,
					locale: typeof document !== "undefined" && typeof document.documentElement.lang === "string" ? document.documentElement.lang : ""
				})
			});
		} catch {
			try {
				popup.close();
			} catch {}
			setOauthError({
				code: "",
				detail: ""
			});
			return;
		}
		if (!result.ok || !isObject(result.data) || result.data.ok !== true || typeof result.data.authorizeUrl !== "string") {
			const error = isObject(result.data) && isObject(result.data.error) ? result.data.error : {};
			try {
				popup.close();
			} catch {}
			setOauthError({
				code: typeof error.code === "string" ? error.code : "oauth-unavailable",
				detail: typeof error.detail === "string" ? error.detail : ""
			});
			return;
		}
		try {
			popup.location.href = result.data.authorizeUrl;
		} catch {}
		setPendingFlow({
			hostId: host.id,
			wasConnected: hostOAuth.connected === true,
			expiresAt: typeof hostOAuth.expiresAt === "number" ? hostOAuth.expiresAt : null
		});
	}, []);
	const remove = useCallback(async (id) => {
		setBusy(true);
		setErrorKey(null);
		try {
			const result = await requestJson(ROUTE_PATHS.hosts, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					action: "delete",
					id
				})
			});
			if (!result.ok || !isObject(result.data) || result.data.ok !== true) {
				const code = isObject(result.data) && isObject(result.data.error) ? result.data.error.code : void 0;
				setErrorKey(code === "not-found" ? "hosts.error.notFound" : "hosts.error.storage");
				return;
			}
			setConfirming(null);
			await onChanged("removed");
		} catch {
			setErrorKey("hosts.error.storage");
		} finally {
			setBusy(false);
		}
	}, [onChanged]);
	const saved = useCallback(async () => {
		setEditing(null);
		setOauthError(null);
		await onChanged("saved");
	}, [onChanged]);
	return h(Fragment, null, h("div", { className: "mhh-section-head" }, h("h2", { className: "mhh-section-title" }, t("hosts.title")), editing === null ? h("button", {
		type: "button",
		className: "mhh-btn mhh-btn-primary mhh-btn-small",
		onClick: () => {
			setEditing("new");
			setConfirming(null);
			setErrorKey(null);
		}
	}, t("hosts.add")) : null), errorKey !== null ? h("p", {
		className: "mhh-form-error",
		role: "alert"
	}, t(errorKey)) : null, oauthError !== null ? h("p", {
		className: "mhh-form-error",
		role: "alert"
	}, oauthErrorText(oauthError.code, oauthError.detail, redirectUri, t)) : null, h("p", { className: "mhh-help" }, t("hosts.oauth.help", { uri: redirectUri })), editing !== null ? h(HostForm, {
		key: editing,
		t,
		host: editingHost,
		onSaved: saved,
		onCancel: () => {
			if (!busy) {
				setEditing(null);
				setErrorKey(null);
			}
		}
	}) : null, !loaded ? loading ? h("p", {
		className: "mhh-loading",
		role: "status"
	}, t("loading")) : null : hosts.length === 0 ? editing === null ? h("div", { className: "mhh-empty" }, h("p", { className: "mhh-empty-title" }, t("hosts.empty")), h("p", { className: "mhh-empty-text" }, t("hosts.emptyHint"))) : null : h("ul", { className: "mhh-host-list" }, hosts.map((host) => {
		const isConfirming = confirming === host.id;
		const status = hostStatus !== void 0 && hostStatus !== null ? hostStatus[host.id] : void 0;
		const accessRequired = isObject(status) && status.status === "error" && isObject(status.error) && status.error.code === "access-required";
		const oauth = isObject(host.oauth) ? host.oauth : {
			connected: false,
			expiresAt: null
		};
		return h("li", {
			key: host.id,
			className: "mhh-host-row"
		}, h("div", { className: "mhh-host-main" }, h("span", { className: "mhh-host-name" }, host.name), h("span", { className: "mhh-host-url" }, host.url)), h("div", { className: "mhh-host-actions" }, h("span", { className: "mhh-badge mhh-badge-neutral" }, t("hosts.tokenSaved")), !isConfirming ? h(Fragment, null, h("button", {
			type: "button",
			className: "mhh-btn mhh-btn-small",
			disabled: busy,
			onClick: () => {
				setEditing(host.id);
				setConfirming(null);
				setErrorKey(null);
			}
		}, t("hosts.edit")), h("button", {
			type: "button",
			className: "mhh-btn mhh-btn-small",
			disabled: busy,
			onClick: () => {
				setConfirming(host.id);
				setErrorKey(null);
			}
		}, t("hosts.remove"))) : null), h("div", { className: "mhh-host-access" }, oauth.connected === true ? h(Fragment, null, h("span", { className: "mhh-badge mhh-badge-success" }, t("hosts.oauth.connected")), h("button", {
			type: "button",
			className: "mhh-btn mhh-btn-small",
			disabled: busy,
			onClick: () => {
				signIn(host);
			}
		}, t("hosts.oauth.reconnect"))) : accessRequired ? h(Fragment, null, h("span", { className: "mhh-host-access-text" }, t("hosts.oauth.required")), h("button", {
			type: "button",
			className: "mhh-btn mhh-btn-primary mhh-btn-small",
			disabled: busy,
			onClick: () => {
				signIn(host);
			}
		}, t("hosts.oauth.signIn"))) : null), isConfirming ? h("div", { className: "mhh-confirm" }, h("span", null, t("hosts.removeWarning", { name: host.name })), h("button", {
			type: "button",
			className: "mhh-btn mhh-btn-danger mhh-btn-small",
			disabled: busy,
			onClick: () => {
				remove(host.id);
			}
		}, t("hosts.confirmRemove")), h("button", {
			type: "button",
			className: "mhh-btn mhh-btn-small",
			disabled: busy,
			onClick: () => {
				setConfirming(null);
			}
		}, t("hosts.cancel"))) : null);
	})));
}
function HubPage(props) {
	const t = props.t;
	const closePanel = props.closePanel;
	const hubStore = props.hubStore;
	const { hosts, hostsLoaded, aggregate, loading, refreshing, loadError, transportStale } = useHubData(hubStore);
	const [activityKey, setActivityKey] = useState(null);
	const activityTimer = useRef(null);
	const announce = useCallback((key) => {
		setActivityKey(key);
		if (activityTimer.current !== null) clearTimeout(activityTimer.current);
		activityTimer.current = setTimeout(() => {
			activityTimer.current = null;
			setActivityKey(null);
		}, 4e3);
	}, []);
	const refreshNow = useCallback(async () => {
		if (!hubStore) return false;
		return hubStore.refresh(false);
	}, [hubStore]);
	const hostsChanged = useCallback(async (kind) => {
		if (await refreshNow()) announce(kind === "removed" ? "hosts.removed" : kind === "oauth" ? "hosts.oauthConnected" : "hosts.saved");
	}, [refreshNow, announce]);
	useEffect(() => () => {
		if (activityTimer.current !== null) clearTimeout(activityTimer.current);
	}, []);
	const hostStatus = useMemo(() => {
		const map = {};
		if (aggregate !== null && Array.isArray(aggregate.hosts)) {
			for (const host of aggregate.hosts) if (isObject(host) && typeof host.id === "string") map[host.id] = host;
		}
		return map;
	}, [aggregate]);
	return h("section", {
		className: "mhh-page",
		"aria-label": t("title"),
		"data-multi-host-hub": ""
	}, h("style", null, CSS), h("div", { className: "mhh-scroll" }, h("div", { className: "mhh-content" }, h("header", { className: "mhh-heading" }, h("h1", { className: "mhh-title" }, t("title")), h("div", { className: "mhh-heading-actions" }, h("button", {
		type: "button",
		className: "mhh-btn mhh-btn-small",
		disabled: refreshing,
		"aria-busy": refreshing,
		onClick: () => {
			refreshNow();
		}
	}, refreshing ? t("refreshing") : t("refresh")), h("button", {
		type: "button",
		className: "mhh-btn mhh-btn-small",
		onClick: () => {
			closePanel();
		}
	}, t("backToConversation")))), activityKey !== null ? h("p", {
		className: "mhh-activity",
		role: "status"
	}, t(activityKey)) : null, transportStale === true ? h("div", {
		className: "mhh-banner",
		role: "alert"
	}, h("span", null, t("transport.stale"))) : null, loadError !== null ? h("div", {
		className: "mhh-banner",
		role: "alert"
	}, h("span", null, t("loadError"), " ", h("span", { className: "mhh-detail" }, loadError)), h("button", {
		type: "button",
		className: "mhh-btn mhh-btn-small",
		onClick: () => {
			refreshNow();
		}
	}, t("retry"))) : null, h(HostsTab, {
		t,
		hosts,
		hostStatus,
		loaded: hostsLoaded,
		loading,
		onChanged: hostsChanged
	}))));
}

// src/ui/merged-badge.ts
const MERGED_BADGE_STYLE_ATTRIBUTE = "data-dsh-multi-host-hub-merged-badge";
function snapshotItems(snapshot) {
	if (Array.isArray(snapshot)) return snapshot;
	if (snapshot !== null && typeof snapshot === "object") {
		const items = snapshot.items;
		if (Array.isArray(items)) return items;
	}
	return [];
}
function mergedWorkspaceBadgeEntries(snapshot) {
	const entries = [];
	for (const item of snapshotItems(snapshot)) {
		if (item === null || typeof item !== "object") continue;
		const view = item;
		if (typeof view.workspaceId !== "string" || view.workspaceId === "") continue;
		const hostCount = workspaceHostCount(view);
		if (hostCount <= 1) continue;
		entries.push({
			workspaceId: view.workspaceId,
			hostCount
		});
	}
	return entries;
}
function escapeCssAttributeValue(value) {
	let escaped = "";
	for (const char of value) if (char === "\\") escaped += "\\\\";
	else if (char === "\"") escaped += "\\\"";
	else if (char === "\n") escaped += "\\a ";
	else if (char === "\r") escaped += "\\d ";
	else if (char === "\f") escaped += "\\c ";
	else if (char === "\0") escaped += "\\fffd ";
	else escaped += char;
	return escaped;
}
function mergedWorkspaceBadgeCss(snapshot) {
	const entries = mergedWorkspaceBadgeEntries(snapshot);
	if (entries.length === 0) return "";
	const rules = [];
	for (const { workspaceId, hostCount } of entries) {
		const projectText = `${`[data-row-key="workspace:${escapeCssAttributeValue(workspaceId)}"]`} > span:nth-child(3)`;
		rules.push(`${projectText} {
  flex-direction: row;
  align-items: center;
  gap: 6px;
}`);
		rules.push(`${projectText}::after {
  content: "${hostCount}";
  flex: none;
  box-sizing: border-box;
  min-width: 16px;
  padding: 0 4px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-tertiary);
  font-size: 10px;
  line-height: 16px;
  font-variant-numeric: tabular-nums;
  text-align: center;
}`);
	}
	return rules.join("\n");
}
function installMergedWorkspaceBadges(workspaces) {
	if (typeof document === "undefined") return () => {};
	const list = workspaces !== null && typeof workspaces === "object" ? workspaces.list : void 0;
	if (list === null || typeof list !== "object") return () => {};
	const workspaceList = list;
	if (typeof workspaceList.getSnapshot !== "function") return () => {};
	const doc = document;
	const parent = doc.head ?? doc.documentElement;
	if (parent === null || parent === void 0 || typeof doc.createElement !== "function") return () => {};
	const style = doc.createElement("style");
	style.setAttribute(MERGED_BADGE_STYLE_ATTRIBUTE, "");
	parent.appendChild(style);
	const update = () => {
		let snapshot = null;
		try {
			snapshot = workspaceList.getSnapshot?.();
		} catch {
			snapshot = null;
		}
		style.textContent = mergedWorkspaceBadgeCss(snapshot);
	};
	let unsubscribe = null;
	if (typeof workspaceList.subscribe === "function") try {
		unsubscribe = workspaceList.subscribe(update);
	} catch {
		unsubscribe = null;
	}
	update();
	let disposed = false;
	return () => {
		if (disposed) return;
		disposed = true;
		if (typeof unsubscribe === "function") try {
			unsubscribe();
		} catch {}
		style.remove();
	};
}

// src/ui/fallback/remote-session.ts
const EMPTY_TRANSCRIPT = {
	entries: [],
	toolNames: {},
	liveText: "",
	hasMore: false
};
function contentText(content) {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts = [];
	for (const block of content) {
		if (!isObject(block)) continue;
		if (block.type === "text" && typeof block.text === "string") parts.push(block.text);
	}
	return parts.join("\n");
}
function contentReasoning(content) {
	if (!Array.isArray(content)) return "";
	const parts = [];
	for (const block of content) {
		if (!isObject(block)) continue;
		if (block.type === "reasoning" && typeof block.text === "string") parts.push(block.text);
	}
	return parts.join("\n");
}
function buildTranscriptEntry(event, seq) {
	const data = isObject(event.data) ? event.data : {};
	if (event.type === "user/message") {
		const source = isObject(data.source) ? data.source : null;
		if (source === null || source.kind !== "user") return null;
		const text = contentText(data.content);
		if (text === "") return null;
		return {
			seq,
			kind: "user",
			text
		};
	}
	if (event.type === "assistant/message") {
		const content = (isObject(data.message) ? data.message : {}).content;
		const text = contentText(content);
		const reasoning = contentReasoning(content);
		if (text === "" && reasoning === "") return null;
		return {
			seq,
			kind: "assistant",
			text: text === "" ? void 0 : text,
			reasoning: reasoning === "" ? void 0 : reasoning
		};
	}
	if (event.type === "tool/result") {
		const message = isObject(data.message) ? data.message : {};
		const toolCallId = typeof data.toolCallId === "string" ? data.toolCallId : typeof message.toolCallId === "string" ? message.toolCallId : "";
		const text = contentText(data.content !== void 0 ? data.content : message.content);
		const isError = data.isError === true || message.isError === true;
		return {
			seq,
			kind: "tool",
			text: text === "" ? void 0 : text,
			toolCallId: toolCallId === "" ? void 0 : toolCallId,
			isError
		};
	}
	return null;
}
function applyTranscriptEvent(state, event) {
	const seq = typeof event.seq === "number" && Number.isFinite(event.seq) ? event.seq : 0;
	let next = state;
	if (event.type === "tool/call") {
		const data = isObject(event.data) ? event.data : {};
		const callId = typeof data.callId === "string" ? data.callId : "";
		const name = typeof data.name === "string" ? data.name : "";
		if (callId !== "" && name !== "") next = {
			...next,
			toolNames: {
				...next.toolNames,
				[callId]: name
			}
		};
	}
	if (event.surfaceOp === "append") {
		const entry = buildTranscriptEntry(event, seq);
		if (event.type === "assistant/message") next = {
			...next,
			liveText: ""
		};
		if (entry !== null) {
			const entries = next.entries.filter((existing) => existing.seq !== seq);
			entries.push(entry);
			entries.sort((left, right) => left.seq - right.seq);
			next = {
				...next,
				entries
			};
		}
	}
	return next;
}
function recordEvent(record) {
	if (!isObject(record) || record.type !== "event" || !isObject(record.event)) return null;
	return record.event;
}
function applyTranscriptFrame(state, frame) {
	if (frame.type === "snapshot") {
		let next = {
			entries: [],
			toolNames: {},
			liveText: "",
			hasMore: frame.hasMore === true
		};
		const events = [];
		if (Array.isArray(frame.records)) for (const record of frame.records) {
			const event = recordEvent(record);
			if (event !== null) events.push(event);
		}
		events.sort((left, right) => {
			return (typeof left.seq === "number" && Number.isFinite(left.seq) ? left.seq : 0) - (typeof right.seq === "number" && Number.isFinite(right.seq) ? right.seq : 0);
		});
		for (const event of events) next = applyTranscriptEvent(next, event);
		return next;
	}
	if (frame.type === "event" && isObject(frame.event)) return applyTranscriptEvent(state, frame.event);
	if (frame.type === "assistant-stream" && isObject(frame.frame)) {
		const inner = frame.frame;
		if (inner.type === "start") return {
			...state,
			liveText: ""
		};
		if (inner.type === "chunk") {
			const chunk = isObject(inner.chunk) ? inner.chunk : null;
			if (chunk !== null && chunk.type === "text-delta" && typeof chunk.text === "string") return {
				...state,
				liveText: state.liveText + chunk.text
			};
			return state;
		}
		if (inner.type === "end") return {
			...state,
			liveText: ""
		};
	}
	return state;
}
function panelErrorMessage(error, t, fallbackKey = "sessionPanel.loadFailed") {
	if (isObject(error) && typeof error.code === "string" && [
		"access-required",
		"auth-failed",
		"timeout",
		"unreachable",
		"forbidden",
		"http",
		"protocol",
		"remote-error"
	].includes(error.code)) return errorMessage(error, t);
	const detail = isObject(error) && typeof error.detail === "string" ? error.detail.trim() : "";
	const base = t(fallbackKey);
	return detail === "" ? base : `${base} (${detail})`;
}
function snapshotRunning(frame) {
	const assistantStream = isObject(frame.assistantStream) ? frame.assistantStream : null;
	if (assistantStream !== null && isObject(assistantStream.activeAttempt)) return true;
	let lastType = null;
	let lastSeq = Number.NEGATIVE_INFINITY;
	if (Array.isArray(frame.records)) for (const record of frame.records) {
		const event = recordEvent(record);
		if (event === null || event.type !== "turn/start" && event.type !== "turn/end") continue;
		const seq = typeof event.seq === "number" && Number.isFinite(event.seq) ? event.seq : 0;
		if (seq >= lastSeq) {
			lastSeq = seq;
			lastType = event.type;
		}
	}
	if (lastType === "turn/start") return true;
	if (lastType === "turn/end") return false;
	return null;
}
function RemoteSessionPanel(props) {
	const t = props.t;
	const closePanel = props.closePanel;
	const hubStore = props.hubStore;
	const data = useHubData(hubStore);
	const remote = data.remoteSession ?? null;
	const hostId = remote !== null ? remote.hostId : null;
	const sessionId = remote !== null ? remote.sessionId : null;
	const aggregate = data.aggregate;
	const aggregateSessions = aggregate !== null && Array.isArray(aggregate.sessions) ? aggregate.sessions : [];
	const aggregateHosts = aggregate !== null && Array.isArray(aggregate.hosts) ? aggregate.hosts : [];
	const session = hostId !== null && sessionId !== null ? aggregateSessions.find((item) => isObject(item) && item.hostId === hostId && item.sessionId === sessionId) : void 0;
	const hostById = /* @__PURE__ */ new Map();
	for (const hostEntry of data.hosts) if (isObject(hostEntry) && typeof hostEntry.id === "string" && typeof hostEntry.name === "string" && typeof hostEntry.url === "string") hostById.set(hostEntry.id, hostEntry);
	for (const hostEntry of aggregateHosts) if (isObject(hostEntry) && typeof hostEntry.id === "string" && !hostById.has(hostEntry.id)) hostById.set(hostEntry.id, hostEntry);
	const host = hostId !== null ? hostDisplay(hostById, {
		hostId,
		hostName: session?.hostName,
		hostUrl: session?.hostUrl
	}) : {
		name: "",
		url: ""
	};
	const title = session !== void 0 ? displayTitle(session.title, t) : t("session.untitled");
	const aggregateRunning = session !== void 0 && session.running === true;
	const [transcript, setTranscript] = useState(() => EMPTY_TRANSCRIPT);
	const [runningOverride, setRunningOverride] = useState(null);
	const [loading, setLoading] = useState(true);
	const [streamError, setStreamError] = useState(null);
	const [streamEnded, setStreamEnded] = useState(false);
	const [reloadToken, setReloadToken] = useState(0);
	const [input, setInput] = useState("");
	const [sending, setSending] = useState(false);
	const [stopping, setStopping] = useState(false);
	const [composerError, setComposerError] = useState(null);
	const running = runningOverride !== null ? runningOverride : aggregateRunning;
	const transcriptRef = useRef(null);
	const stickToBottomRef = useRef(true);
	const markRead = useCallback(() => {
		if (hostId === null || sessionId === null) return;
		if (!documentIsVisible()) return;
		(async () => {
			try {
				const result = await postSessionAction(hostId, sessionId, "markRead");
				if (result.ok && isObject(result.data) && result.data.ok === true) {
					if (hubStore && typeof hubStore.refresh === "function") await hubStore.refresh(true);
				}
			} catch {}
		})();
	}, [
		hostId,
		sessionId,
		hubStore
	]);
	const markReadRef = useRef(markRead);
	markReadRef.current = markRead;
	const sessionKey = hostId !== null && sessionId !== null ? `${hostId}:${sessionId}` : "";
	useEffect(() => {
		setTranscript(EMPTY_TRANSCRIPT);
		setRunningOverride(null);
		setLoading(hostId !== null && sessionId !== null);
		setStreamError(null);
		setStreamEnded(false);
		setComposerError(null);
		setSending(false);
		setStopping(false);
		setInput("");
		stickToBottomRef.current = true;
		if (hostId === null || sessionId === null) return void 0;
		markReadRef.current();
	}, [sessionKey]);
	useEffect(() => {
		if (hostId === null || sessionId === null) return void 0;
		const retry = () => {
			markReadRef.current();
		};
		if (typeof document !== "undefined") document.addEventListener("visibilitychange", retry);
		if (typeof window !== "undefined") window.addEventListener("focus", retry);
		return () => {
			if (typeof document !== "undefined") document.removeEventListener("visibilitychange", retry);
			if (typeof window !== "undefined") window.removeEventListener("focus", retry);
		};
	}, [sessionKey]);
	useEffect(() => {
		if (hostId === null || sessionId === null) return void 0;
		const controller = new AbortController();
		let active = true;
		let failed = false;
		const handleFrame = (frame) => {
			if (!isObject(frame)) return;
			if (frame.type === "error") {
				failed = true;
				const error = isObject(frame.error) ? frame.error : {};
				setStreamError({
					code: typeof error.code === "string" ? error.code : "remote-error",
					detail: typeof error.detail === "string" ? error.detail : ""
				});
				setLoading(false);
				return;
			}
			if (frame.type === "snapshot") {
				setLoading(false);
				setRunningOverride(snapshotRunning(frame));
			}
			if (frame.type === "event" && isObject(frame.event)) {
				const event = frame.event;
				if (event.type === "turn/start") setRunningOverride(true);
				if (event.type === "turn/end") {
					setRunningOverride(false);
					markReadRef.current();
				}
			}
			setTranscript((previous) => applyTranscriptFrame(previous, frame));
		};
		const run = async () => {
			try {
				const query = `hostId=${encodeURIComponent(hostId)}&sessionId=${encodeURIComponent(sessionId)}`;
				const response = await fetch(`${API_ROOT}${ROUTE_PATHS.sessionFollow}?${query}`, {
					method: "GET",
					headers: { accept: "application/x-ndjson" },
					cache: "no-store",
					signal: controller.signal
				});
				if (!response.ok) {
					let error = {
						code: "http",
						detail: `HTTP ${response.status}`
					};
					try {
						const body = await response.json();
						if (isObject(body) && isObject(body.error)) error = {
							code: typeof body.error.code === "string" ? body.error.code : "http",
							detail: typeof body.error.detail === "string" ? body.error.detail : ""
						};
					} catch {}
					failed = true;
					if (active) {
						setStreamError(error);
						setLoading(false);
					}
					return;
				}
				if (response.body === null || response.body === void 0) {
					failed = true;
					if (active) {
						setStreamError({
							code: "protocol",
							detail: ""
						});
						setLoading(false);
					}
					return;
				}
				const reader = response.body.getReader();
				const decoder = new TextDecoder();
				let buffer = "";
				for (;;) {
					const { value, done } = await reader.read();
					if (done) break;
					buffer += decoder.decode(value, { stream: true });
					let newline = buffer.indexOf("\n");
					while (newline !== -1) {
						const line = buffer.slice(0, newline).trim();
						buffer = buffer.slice(newline + 1);
						if (line !== "" && active) try {
							handleFrame(JSON.parse(line));
						} catch {}
						newline = buffer.indexOf("\n");
					}
				}
				buffer += decoder.decode();
				const tail = buffer.trim();
				if (tail !== "" && active) try {
					handleFrame(JSON.parse(tail));
				} catch {}
				if (active) {
					setLoading(false);
					if (!failed) setStreamEnded(true);
				}
			} catch (error) {
				if (!active || controller.signal.aborted) return;
				failed = true;
				setStreamError({
					code: error instanceof Error && error.name === "AbortError" ? "timeout" : "unreachable",
					detail: error instanceof Error ? error.message : String(error)
				});
				setLoading(false);
			}
		};
		run();
		return () => {
			active = false;
			controller.abort();
		};
	}, [sessionKey, reloadToken]);
	const onTranscriptScroll = useCallback((event) => {
		const element = event !== null && event !== void 0 && event.currentTarget !== void 0 && event.currentTarget !== null ? event.currentTarget : event?.target;
		if (element === null || element === void 0) return;
		const scrollHeight = typeof element.scrollHeight === "number" ? element.scrollHeight : 0;
		const scrollTop = typeof element.scrollTop === "number" ? element.scrollTop : 0;
		const clientHeight = typeof element.clientHeight === "number" ? element.clientHeight : 0;
		stickToBottomRef.current = scrollHeight - scrollTop - clientHeight <= 32;
	}, []);
	useEffect(() => {
		const element = transcriptRef.current;
		if (element === null || element === void 0) return;
		if (!stickToBottomRef.current) return;
		element.scrollTop = element.scrollHeight;
	}, [
		transcript,
		loading,
		streamError,
		streamEnded,
		sessionKey
	]);
	const send = useCallback(async () => {
		if (sending || stopping || hostId === null || sessionId === null) return;
		if (input.trim() === "") return;
		setSending(true);
		setComposerError(null);
		try {
			const result = await postSessionAction(hostId, sessionId, "prompt", {
				text: input,
				mode: "queue"
			});
			if (!result.ok || !isObject(result.data) || result.data.ok !== true) {
				const error = isObject(result.data) && isObject(result.data.error) ? result.data.error : null;
				setComposerError(error !== null ? panelErrorMessage(error, t, "sessionPanel.sendFailed") : t("sessionPanel.sendFailed"));
				return;
			}
			setInput("");
		} catch {
			setComposerError(t("sessionPanel.sendFailed"));
		} finally {
			setSending(false);
		}
	}, [
		sending,
		stopping,
		hostId,
		sessionId,
		input,
		t
	]);
	const stop = useCallback(async () => {
		if (stopping || sending || hostId === null || sessionId === null) return;
		setStopping(true);
		setComposerError(null);
		try {
			const result = await postSessionAction(hostId, sessionId, "cancel");
			if (!result.ok || !isObject(result.data) || result.data.ok !== true) {
				const error = isObject(result.data) && isObject(result.data.error) ? result.data.error : null;
				setComposerError(error !== null ? panelErrorMessage(error, t, "sessionPanel.stopFailed") : t("sessionPanel.stopFailed"));
			}
		} catch {
			setComposerError(t("sessionPanel.stopFailed"));
		} finally {
			setStopping(false);
		}
	}, [
		stopping,
		sending,
		hostId,
		sessionId,
		t
	]);
	const reconnect = useCallback(() => {
		setStreamError(null);
		setStreamEnded(false);
		setLoading(true);
		setReloadToken((value) => value + 1);
	}, []);
	const header = h("header", { className: "mhsr-header" }, h("div", { className: "mhsr-heading" }, h("h1", {
		className: "mhsr-title",
		title
	}, title), host.name !== "" ? h("span", { className: "mhsr-host" }, host.name) : null), h("div", { className: "mhsr-header-actions" }, h("button", {
		type: "button",
		className: "mhsr-button",
		onClick: closePanel
	}, t("backToConversation"))));
	if (remote === null) return h("section", {
		className: "mhsr-page",
		"aria-label": t("sessionPanel.title"),
		"data-multi-host-hub-session": ""
	}, h("style", null, SESSION_CSS), header, h("div", {
		className: "mhsr-transcript",
		role: "log",
		"aria-live": "polite"
	}, h("p", { className: "mhsr-notice" }, t("sessionPanel.noSession"))));
	const rows = [];
	if (transcript.hasMore) rows.push(h("p", {
		key: "older",
		className: "mhsr-notice"
	}, t("sessionPanel.olderHidden")));
	for (const entry of transcript.entries) if (entry.kind === "user") rows.push(h("div", {
		key: `entry:${entry.seq}`,
		className: "mhsr-message mhsr-user"
	}, h("div", { className: "mhsr-text" }, entry.text ?? "")));
	else if (entry.kind === "assistant") rows.push(h("div", {
		key: `entry:${entry.seq}`,
		className: "mhsr-message mhsr-assistant"
	}, entry.reasoning !== void 0 ? h("div", { className: "mhsr-reasoning" }, h("span", { className: "mhsr-label" }, t("sessionPanel.reasoning")), entry.reasoning) : null, entry.text !== void 0 ? h("div", { className: "mhsr-text" }, entry.text) : null));
	else {
		const toolName = entry.toolCallId !== void 0 && transcript.toolNames[entry.toolCallId] !== void 0 ? transcript.toolNames[entry.toolCallId] : t("sessionPanel.tool");
		rows.push(h("div", {
			key: `entry:${entry.seq}`,
			className: `mhsr-tool${entry.isError === true ? " mhsr-tool-error" : ""}`
		}, h("span", { className: "mhsr-tool-name" }, toolName), entry.text !== void 0 ? h("span", { className: "mhsr-tool-result" }, entry.text) : null));
	}
	if (transcript.liveText !== "") rows.push(h("div", {
		key: "live",
		className: "mhsr-message mhsr-assistant mhsr-live"
	}, h("div", { className: "mhsr-text" }, transcript.liveText)));
	if (streamError !== null) rows.push(h("div", {
		key: "error",
		className: "mhsr-error",
		role: "alert"
	}, h("span", null, panelErrorMessage(streamError, t)), h("button", {
		type: "button",
		className: "mhsr-button",
		onClick: reconnect
	}, t("sessionPanel.reconnect"))));
	else if (streamEnded) rows.push(h("div", {
		key: "ended",
		className: "mhsr-notice"
	}, h("span", null, t("sessionPanel.streamEnded")), " ", h("button", {
		type: "button",
		className: "mhsr-button",
		onClick: reconnect
	}, t("sessionPanel.reconnect"))));
	else if (loading && transcript.entries.length === 0 && transcript.liveText === "") rows.push(h("p", {
		key: "loading",
		className: "mhsr-notice",
		role: "status"
	}, t("sessionPanel.loading")));
	else if (transcript.entries.length === 0 && transcript.liveText === "") rows.push(h("p", {
		key: "empty",
		className: "mhsr-notice"
	}, t("sessionPanel.empty")));
	const onKeyDown = (event) => {
		if (event.key !== "Enter" || event.shiftKey) return;
		const native = event.nativeEvent;
		if (event.isComposing === true || native !== void 0 && native !== null && native.isComposing === true) return;
		event.preventDefault();
		send();
	};
	return h("section", {
		className: "mhsr-page",
		"aria-label": t("sessionPanel.title"),
		"data-multi-host-hub-session": ""
	}, h("style", null, SESSION_CSS), header, h("div", {
		className: "mhsr-transcript",
		role: "log",
		"aria-live": "polite",
		ref: transcriptRef,
		onScroll: onTranscriptScroll
	}, rows), h("div", { className: "mhsr-composer" }, h("textarea", {
		className: "mhsr-input",
		value: input,
		placeholder: t("sessionPanel.placeholder"),
		"aria-label": t("sessionPanel.placeholder"),
		rows: 3,
		disabled: sending,
		onChange: (event) => {
			setInput(event.target.value);
		},
		onKeyDown
	}), composerError !== null ? h("p", {
		className: "mhsr-composer-error",
		role: "alert"
	}, composerError) : null, h("div", { className: "mhsr-composer-actions" }, running ? h("button", {
		type: "button",
		className: "mhsr-button mhsr-button-danger",
		disabled: stopping || sending,
		onClick: () => {
			stop();
		}
	}, stopping ? t("sessionPanel.stopping") : t("sessionPanel.stop")) : null, h("button", {
		type: "button",
		className: "mhsr-button mhsr-button-primary",
		disabled: sending || stopping,
		onClick: () => {
			send();
		}
	}, sending ? t("sessionPanel.sending") : t("sessionPanel.send")))));
}

// src/ui/fallback/workspace-sidebar.ts
function statusDot(kind, label) {
	return h("span", {
		key: kind,
		className: `mhs-dot mhs-dot-${kind}`,
		role: "img",
		"aria-label": label,
		title: label
	});
}
function rowKeyHandler(action) {
	return (event) => {
		if (event.target !== event.currentTarget) return;
		if (event.key !== "Enter" && event.key !== " ") return;
		if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
		event.preventDefault();
		action();
	};
}
function actionButton(kind, label, name, onClick, Icon) {
	return h("button", {
		key: kind,
		type: "button",
		className: `mhs-action mhs-action-${kind}`,
		"aria-label": `${label}: ${name}`,
		title: label,
		onClick: (event) => {
			event.stopPropagation();
			onClick();
		},
		onKeyDown: (event) => {
			event.stopPropagation();
		}
	}, h(Icon, { size: 14 }));
}
function isLocalSessionVisible(summary, archived, currentSessionId) {
	if (!isObject(summary)) return false;
	if (typeof summary.id === "string" && summary.id.startsWith("mhh:")) return false;
	if (summary.origin === "subagent" || summary.origin === "side") return false;
	if (summary.blank === true && summary.id !== currentSessionId) return false;
	if (archived.has(summary.id)) return false;
	return true;
}
function visibleLocalSessions(ids, byId, archived, currentSessionId) {
	if (!Array.isArray(ids)) return [];
	const list = [];
	for (const id of ids) {
		const summary = byId[id];
		if (!isLocalSessionVisible(summary, archived, currentSessionId)) continue;
		list.push(summary);
	}
	list.sort((left, right) => (typeof right.updatedAt === "number" ? right.updatedAt : 0) - (typeof left.updatedAt === "number" ? left.updatedAt : 0));
	return list;
}
function LocalWorkspaceRow(props) {
	const workspace = props.workspace;
	const t = props.t;
	const useWorkspaceAccess = props.useWorkspaceAccess;
	const canCreate = useWorkspaceAccess(workspace.workspaceId, "session/create") !== false;
	const canRename = useWorkspaceAccess(workspace.workspaceId, "workspace/rename") !== false;
	const canDelete = useWorkspaceAccess(workspace.workspaceId, "workspace/delete") !== false;
	const label = workspaceLabel(workspace, t);
	const expanded = props.expanded === true;
	return h("div", {
		className: `mhs-row mhs-workspace-row${canCreate || canRename || canDelete ? " mhs-has-actions" : ""}`,
		role: "treeitem",
		tabIndex: 0,
		"aria-expanded": expanded,
		onClick: props.onToggle,
		onKeyDown: rowKeyHandler(props.onToggle)
	}, h("span", {
		className: "mhs-row-chevron",
		"aria-hidden": true
	}, h(ChevronIcon, { open: expanded })), h("span", {
		className: `mhs-row-folder${props.containsCurrent === true ? " mhs-folder-active" : ""}`,
		"aria-hidden": true
	}, expanded ? h(FolderOpenIcon) : h(FolderCloseIcon)), h("span", {
		className: "mhs-row-title",
		title: label
	}, label), typeof props.sessionCount === "number" && props.sessionCount > 0 ? h("span", { className: "mhs-row-meta" }, String(props.sessionCount)) : null, h("span", {
		className: "mhs-row-actions",
		onClick: (event) => {
			event.stopPropagation();
		}
	}, canCreate ? actionButton("newSession", t("workspaces.newSession"), label, () => props.onStartSession(workspace.workspaceId), NewSessionIcon) : null, canRename ? actionButton("edit", t("workspaces.edit"), label, () => props.onEdit(workspace.workspaceId), EditIcon) : null, canDelete ? actionButton("delete", t("workspaces.delete"), label, () => props.onDelete(workspace.workspaceId), DeleteIcon) : null));
}
function LocalSessionRow(props) {
	const t = props.t;
	const session = props.session;
	const status = props.status;
	const running = status !== void 0 && status !== null && typeof status.running === "boolean" ? status.running : session.running === true;
	const pending = status !== void 0 && status !== null && status.pendingInteraction !== void 0 && status.pendingInteraction !== null;
	const unread = status !== void 0 && status !== null && status.completionUnread === true;
	const failed = status !== void 0 && status !== null && status.completionFailed === true;
	const title = session.blank === true ? t("session.new") : displayTitle(session.title, t);
	const dots = [];
	if (running) dots.push(statusDot("running", t("session.running")));
	if (pending) dots.push(statusDot("pending", t("session.pendingInteraction")));
	if (unread) dots.push(statusDot("unread", t("session.unread")));
	if (failed) dots.push(statusDot("failed", t("session.failed")));
	const selected = props.selected === true;
	return h("div", {
		className: `mhs-row mhs-session-row${selected ? " mhs-selected" : ""}`,
		role: "treeitem",
		"aria-selected": selected,
		tabIndex: 0,
		onClick: () => props.onOpen(session.id),
		onKeyDown: rowKeyHandler(() => props.onOpen(session.id))
	}, h("span", { className: "mhs-status" }, dots), h("span", {
		className: "mhs-row-title",
		title
	}, title), h("span", { className: "mhs-row-time" }, compactTime(session.updatedAt)));
}
function RemoteWorkspaceRow(props) {
	const group = props.group;
	const expanded = props.expanded === true;
	const title = group.cwd !== null && typeof group.cwd === "string" && group.cwd !== "" ? group.cwd : group.label;
	return h("div", {
		className: "mhs-row mhs-workspace-row",
		role: "treeitem",
		tabIndex: 0,
		"aria-expanded": expanded,
		onClick: props.onToggle,
		onKeyDown: rowKeyHandler(props.onToggle)
	}, h("span", {
		className: "mhs-row-chevron",
		"aria-hidden": true
	}, h(ChevronIcon, { open: expanded })), h("span", {
		className: "mhs-row-folder",
		"aria-hidden": true
	}, expanded ? h(FolderOpenIcon) : h(FolderCloseIcon)), h("span", {
		className: "mhs-row-title",
		title
	}, group.label));
}
function RemoteSessionRow(props) {
	const t = props.t;
	const session = props.session;
	const host = props.host;
	const title = displayTitle(session.title, t);
	const selected = props.selected === true;
	const dots = [];
	if (session.running === true) dots.push(statusDot("running", t("session.running")));
	if (session.unread === true) dots.push(statusDot("unread", t("session.unread")));
	if (session.failed === true) dots.push(statusDot("failed", t("session.failed")));
	const hostName = host !== void 0 && host !== null && typeof host.name === "string" && host.name !== "" ? host.name : "";
	const label = hostName === "" ? title : `${title} (${hostName})`;
	return h("div", {
		className: `mhs-row mhs-session-row mhs-remote-session${selected ? " mhs-selected" : ""}`,
		role: "treeitem",
		"aria-selected": selected,
		tabIndex: 0,
		"aria-label": label,
		title: label,
		onClick: () => {
			props.onOpen(session.hostId, session.sessionId);
		},
		onKeyDown: rowKeyHandler(() => {
			props.onOpen(session.hostId, session.sessionId);
		})
	}, h("span", { className: "mhs-status" }, dots), h("span", { className: "mhs-row-title" }, title), h("span", { className: "mhs-row-time" }, compactTime(session.updatedAt)));
}
function PseudoGroupRow(props) {
	const expanded = props.expanded === true;
	const label = props.label;
	return h("div", {
		className: "mhs-row mhs-workspace-row",
		role: "treeitem",
		tabIndex: 0,
		"aria-expanded": expanded,
		onClick: props.onToggle,
		onKeyDown: rowKeyHandler(props.onToggle)
	}, h("span", {
		className: "mhs-row-chevron",
		"aria-hidden": true
	}, h(ChevronIcon, { open: expanded })), h("span", {
		className: "mhs-row-folder",
		"aria-hidden": true
	}, expanded ? h(FolderOpenIcon) : h(FolderCloseIcon)), h("span", {
		className: "mhs-row-title",
		title: label
	}, label));
}
function WorkspaceSidebar(props) {
	const wide = props.wide !== false;
	const t = props.t;
	const hubStore = props.hubStore;
	const uiWorkspace = props.uiWorkspace;
	const workspacesService = props.workspaces;
	const openHosts = typeof props.openHosts === "function" ? props.openHosts : () => {};
	const openRemoteSession = typeof props.openRemoteSession === "function" ? props.openRemoteSession : () => {};
	const markRemoteRead = typeof props.markRemoteRead === "function" ? props.markRemoteRead : () => {};
	const useSessions = props.useSessions;
	const useWorkspaces = props.useWorkspaces;
	const useSessionStatus = props.useSessionStatus;
	const usePanelInfo = props.usePanelInfo;
	const useSectionScroller = props.useSectionScroller;
	const useDirectoryFlowAvailable = props.useDirectoryFlowAvailable;
	const renderFactorySlot = props.renderFactorySlot;
	const hubData = useHubData(hubStore);
	const sectionScroller = useSectionScroller();
	const bindScrollerRef = sectionScroller !== null && sectionScroller !== void 0 && typeof sectionScroller.bindScrollerRef === "function" ? sectionScroller.bindScrollerRef : void 0;
	const sessionsSnapshot = useSessions((state) => state);
	const workspacesSnapshot = useWorkspaces((state) => state);
	const statuses = useSessionStatus((state) => state);
	const activePanelId = usePanelInfo((info) => info !== null && info !== void 0 && info.activePanelId !== void 0 ? info.activePanelId : null);
	const panelActive = activePanelId !== null;
	const remotePanelActive = activePanelId === REMOTE_PANEL_ID;
	const remoteSession = hubData.remoteSession ?? null;
	const activeRemoteHostId = remotePanelActive && remoteSession !== null ? remoteSession.hostId : null;
	const activeRemoteSessionId = remotePanelActive && remoteSession !== null ? remoteSession.sessionId : null;
	const canAddWorkspace = useDirectoryFlowAvailable((value) => value) !== false && typeof renderFactorySlot === "function";
	const refreshSessionsRef = useRef(typeof props.refreshSessions === "function" ? props.refreshSessions : null);
	refreshSessionsRef.current = typeof props.refreshSessions === "function" ? props.refreshSessions : null;
	const aggregateFetchedAt = hubData.aggregate !== null ? hubData.aggregate.fetchedAt : null;
	useEffect(() => {
		if (aggregateFetchedAt === null) return;
		const refresh = refreshSessionsRef.current;
		if (refresh === null) return;
		try {
			const pending = refresh();
			if (pending !== null && pending !== void 0 && typeof pending.catch === "function") pending.catch(() => {});
		} catch {}
	}, [aggregateFetchedAt]);
	const [expandedLocal, setExpandedLocal] = useState({});
	const [expandedRemote, setExpandedRemote] = useState({});
	const [ungroupedExpanded, setUngroupedExpanded] = useState(true);
	const [addOpen, setAddOpen] = useState(false);
	const [addBusy, setAddBusy] = useState(false);
	const [addError, setAddError] = useState(null);
	const [confirmDelete, setConfirmDelete] = useState(null);
	const [deleting, setDeleting] = useState(null);
	const [deleteError, setDeleteError] = useState(null);
	const byId = isObject(sessionsSnapshot) && isObject(sessionsSnapshot.byId) ? sessionsSnapshot.byId : {};
	let currentSession = void 0;
	for (const row of Object.values(byId)) if (isObject(row) && ((row.retainedBy && row.retainedBy.mainView) ?? 0) > 0) {
		currentSession = row;
		break;
	}
	if (currentSession !== void 0) {
		const seen = /* @__PURE__ */ new Set();
		while (currentSession !== void 0 && (currentSession.origin === "subagent" || currentSession.origin === "side") && typeof currentSession.parentId === "string" && !seen.has(currentSession.id)) {
			seen.add(currentSession.id);
			const parent = byId[currentSession.parentId];
			if (parent === void 0) break;
			currentSession = parent;
		}
	}
	const currentRowId = currentSession !== void 0 && typeof currentSession.id === "string" ? currentSession.id : void 0;
	let currentRemoteSession = void 0;
	if (currentRowId !== void 0 && hubData.aggregate !== null && Array.isArray(hubData.aggregate.sessions)) for (const session of hubData.aggregate.sessions) {
		if (!isObject(session) || typeof session.hostId !== "string" || typeof session.sessionId !== "string") continue;
		const virtual = virtualSessionId(session.hostId, session.sessionId);
		if (virtual !== "" && virtual === currentRowId) {
			currentRemoteSession = session;
			break;
		}
	}
	const currentRemoteUnread = currentRemoteSession !== void 0 && (currentRemoteSession.unread === true || currentRemoteSession.failed === true);
	const currentRemoteHostId = currentRemoteSession !== void 0 ? currentRemoteSession.hostId : "";
	const currentRemoteSessionId = currentRemoteSession !== void 0 ? currentRemoteSession.sessionId : "";
	const markRemoteReadRef = useRef(markRemoteRead);
	markRemoteReadRef.current = markRemoteRead;
	useEffect(() => {
		if (panelActive) return void 0;
		if (!currentRemoteUnread || currentRemoteHostId === "" || currentRemoteSessionId === "") return void 0;
		if (currentRowId === void 0 || parseVirtualSessionId(currentRowId) === null) return void 0;
		const attemptKey = markReadAttemptKey(currentRemoteHostId, currentRemoteSessionId, aggregateFetchedAt);
		const attempt = () => {
			if (!documentIsVisible()) return;
			const fn = markRemoteReadRef.current;
			if (typeof fn === "function") fn(currentRemoteHostId, currentRemoteSessionId, false, attemptKey);
		};
		attempt();
		const onVisibility = () => {
			attempt();
		};
		const onFocus = () => {
			attempt();
		};
		const hasDocumentListeners = typeof document !== "undefined" && typeof document.addEventListener === "function";
		const hasWindowListeners = typeof window !== "undefined" && typeof window.addEventListener === "function";
		if (hasDocumentListeners) document.addEventListener("visibilitychange", onVisibility);
		if (hasWindowListeners) window.addEventListener("focus", onFocus);
		return () => {
			if (hasDocumentListeners) document.removeEventListener("visibilitychange", onVisibility);
			if (hasWindowListeners) window.removeEventListener("focus", onFocus);
		};
	}, [
		panelActive,
		currentRemoteUnread,
		currentRemoteHostId,
		currentRemoteSessionId,
		currentRowId,
		aggregateFetchedAt
	]);
	const isActiveRemote = (session) => {
		if (activeRemoteHostId !== null && activeRemoteSessionId !== null && session.hostId === activeRemoteHostId && session.sessionId === activeRemoteSessionId) return true;
		if (currentRowId === void 0) return false;
		const virtual = virtualSessionId(session.hostId, session.sessionId);
		return virtual !== "" && currentRowId === virtual;
	};
	const selectedId = panelActive ? void 0 : currentRowId;
	const archived = new Set(isObject(workspacesSnapshot) && Array.isArray(workspacesSnapshot.archivedSessionIds) ? workspacesSnapshot.archivedSessionIds.filter((id) => typeof id === "string") : []);
	const workspaceItems = isObject(workspacesSnapshot) && Array.isArray(workspacesSnapshot.items) ? workspacesSnapshot.items.filter((item) => isObject(item) && typeof item.workspaceId === "string") : [];
	let currentWorkspaceId = null;
	if (currentRowId !== void 0) {
		for (const workspace of workspaceItems) if (Array.isArray(workspace.sessionIds) && workspace.sessionIds.includes(currentRowId)) {
			currentWorkspaceId = workspace.workspaceId;
			break;
		}
	}
	const toggleLocal = useCallback((workspaceId, defaultExpanded) => {
		setExpandedLocal((previous) => {
			const current = Object.prototype.hasOwnProperty.call(previous, workspaceId) ? previous[workspaceId] === true : defaultExpanded;
			return {
				...previous,
				[workspaceId]: !current
			};
		});
	}, []);
	const toggleRemote = useCallback((key, defaultExpanded) => {
		setExpandedRemote((previous) => {
			const current = Object.prototype.hasOwnProperty.call(previous, key) ? previous[key] === true : defaultExpanded;
			return {
				...previous,
				[key]: !current
			};
		});
	}, []);
	const toggleUngrouped = useCallback(() => {
		setUngroupedExpanded((value) => !value);
	}, []);
	const openSession = useCallback((sessionId) => {
		if (!uiWorkspace || typeof uiWorkspace.openSession !== "function") return;
		try {
			uiWorkspace.openSession(sessionId);
		} catch {}
	}, [uiWorkspace]);
	const startNewSession = useCallback((workspaceId) => {
		setExpandedLocal((previous) => ({
			...previous,
			[workspaceId]: true
		}));
		if (!uiWorkspace || typeof uiWorkspace.startSession !== "function") return;
		try {
			uiWorkspace.startSession(workspaceId, { clearPreviousDraft: false });
		} catch {}
	}, [uiWorkspace]);
	const editWorkspace = useCallback((workspaceId) => {
		if (!uiWorkspace || typeof uiWorkspace.editProject !== "function") return;
		try {
			uiWorkspace.editProject(workspaceId);
		} catch {}
	}, [uiWorkspace]);
	const removeWorkspace = useCallback(async (workspaceId) => {
		if (!workspacesService || typeof workspacesService.delete !== "function") {
			setDeleteError({
				workspaceId,
				message: t("workspaces.deleteFailed")
			});
			return;
		}
		setDeleting(workspaceId);
		setDeleteError(null);
		try {
			await workspacesService.delete(workspaceId);
			setConfirmDelete(null);
		} catch (error) {
			setDeleteError({
				workspaceId,
				message: error instanceof Error && error.message.trim() !== "" ? error.message : t("workspaces.deleteFailed")
			});
		} finally {
			setDeleting(null);
		}
	}, [workspacesService, t]);
	const addWorkspace = useCallback(async (path) => {
		if (!workspacesService || typeof workspacesService.create !== "function") {
			setAddOpen(false);
			setAddBusy(false);
			setAddError(t("workspaces.addFailed"));
			return;
		}
		setAddBusy(true);
		setAddError(null);
		try {
			const created = await workspacesService.create({ path });
			setAddOpen(false);
			setAddBusy(false);
			const workspaceId = isObject(created) && typeof created.workspaceId === "string" ? created.workspaceId : null;
			if (workspaceId !== null) {
				setExpandedLocal((previous) => ({
					...previous,
					[workspaceId]: true
				}));
				if (uiWorkspace && typeof uiWorkspace.startSession === "function") try {
					uiWorkspace.startSession(workspaceId, { clearPreviousDraft: false });
				} catch {}
			}
		} catch (error) {
			setAddOpen(false);
			setAddBusy(false);
			setAddError(error instanceof Error && error.message.trim() !== "" ? error.message : t("workspaces.addFailed"));
		}
	}, [
		workspacesService,
		uiWorkspace,
		t
	]);
	const refreshHub = useCallback(() => {
		if (hubStore && typeof hubStore.refresh === "function") hubStore.refresh(false);
	}, [hubStore]);
	const openAdd = useCallback(() => {
		setAddError(null);
		setAddBusy(false);
		setAddOpen(true);
	}, []);
	const cancelAdd = useCallback(() => {
		setAddOpen(false);
		setAddBusy(false);
		setAddError(null);
	}, []);
	const failAdd = useCallback((message) => {
		setAddOpen(false);
		setAddBusy(false);
		setAddError(typeof message === "string" && message !== "" ? message : t("workspaces.addFailed"));
	}, [t]);
	const isLocalExpanded = (workspaceId, defaultExpanded) => {
		if (Object.prototype.hasOwnProperty.call(expandedLocal, workspaceId)) return expandedLocal[workspaceId] === true;
		return defaultExpanded;
	};
	const isRemoteExpanded = (key, defaultExpanded) => {
		if (Object.prototype.hasOwnProperty.call(expandedRemote, key)) return expandedRemote[key] === true;
		return defaultExpanded;
	};
	const accounted = /* @__PURE__ */ new Set();
	for (const workspace of workspaceItems) if (Array.isArray(workspace.sessionIds)) {
		for (const id of workspace.sessionIds) if (typeof id === "string") accounted.add(id);
	}
	const ungrouped = [];
	if (isObject(sessionsSnapshot) && Array.isArray(sessionsSnapshot.ids)) for (const id of sessionsSnapshot.ids) {
		if (typeof id !== "string" || accounted.has(id)) continue;
		const summary = byId[id];
		if (!isLocalSessionVisible(summary, archived, currentRowId)) continue;
		ungrouped.push(summary);
	}
	ungrouped.sort((left, right) => (typeof right.updatedAt === "number" ? right.updatedAt : 0) - (typeof left.updatedAt === "number" ? left.updatedAt : 0));
	const aggregate = hubData.aggregate;
	const aggregateHosts = aggregate !== null && Array.isArray(aggregate.hosts) ? aggregate.hosts : [];
	const hostById = /* @__PURE__ */ new Map();
	for (const host of hubData.hosts) if (isObject(host) && typeof host.id === "string" && typeof host.name === "string" && typeof host.url === "string") hostById.set(host.id, host);
	for (const host of aggregateHosts) if (isObject(host) && typeof host.id === "string" && !hostById.has(host.id)) hostById.set(host.id, host);
	const remoteGroups = groupRemoteSessions(aggregate !== null && Array.isArray(aggregate.sessions) ? aggregate.sessions : [], t);
	const hostErrors = [];
	const hostWarnings = [];
	for (const host of aggregateHosts) {
		if (!isObject(host) || typeof host.id !== "string") continue;
		const hostName = typeof host.name === "string" && host.name !== "" ? host.name : host.id;
		if (host.status === "error" && host.error !== null && host.error !== void 0) hostErrors.push(h("li", {
			key: `error:${host.id}`,
			className: "mhs-host-error"
		}, `${hostName}: ${errorMessage(host.error, t)}`));
		if (host.notifications === "error") {
			const notificationError = host.notificationsError;
			const detail = isObject(notificationError) && (typeof notificationError.code === "string" || typeof notificationError.detail === "string") ? ` — ${errorMessage(notificationError, t)}` : "";
			hostWarnings.push(h("li", {
				key: `warning:${host.id}`,
				className: "mhs-host-warning"
			}, `${hostName}: ${t("host.notificationsUnavailable")}${detail}`));
		}
	}
	const remoteLoading = hubData.loading && aggregate === null;
	const localReady = isObject(sessionsSnapshot) && sessionsSnapshot.phase === "ready";
	const workspacesReady = isObject(workspacesSnapshot) && workspacesSnapshot.phase !== "pending" && workspacesSnapshot.state !== "loading";
	const localEmpty = workspaceItems.length === 0 && ungrouped.length === 0 && localReady && workspacesReady;
	const showNoHosts = hubData.hostsLoaded && hubData.hosts.length === 0 && hubData.loadError === null && localEmpty;
	const hasNotices = hostErrors.length > 0 || hostWarnings.length > 0 || showNoHosts || remoteLoading || hubData.loadError !== null;
	const remoteGroupTargets = /* @__PURE__ */ new Map();
	for (const group of remoteGroups) {
		if (group.cwd === null) continue;
		const target = workspaceItems.find((workspace) => typeof workspace.path === "string" && workspace.path === group.cwd);
		if (target !== void 0) remoteGroupTargets.set(group.key, target.workspaceId);
	}
	const localGroups = workspaceItems.map((workspace) => {
		const sessions = visibleLocalSessions(workspace.sessionIds, byId, archived, currentRowId);
		const containsCurrent = currentRowId !== void 0 && Array.isArray(workspace.sessionIds) && workspace.sessionIds.includes(currentRowId);
		const remoteSessions = remoteGroups.filter((group) => remoteGroupTargets.get(group.key) === workspace.workspaceId).flatMap((group) => group.sessions).sort((left, right) => (typeof right.updatedAt === "number" ? right.updatedAt : 0) - (typeof left.updatedAt === "number" ? left.updatedAt : 0));
		return {
			workspace,
			sessions,
			containsCurrent,
			remoteSessions,
			containsActiveRemote: remoteSessions.some(isActiveRemote)
		};
	});
	const unmatchedRemoteGroups = remoteGroups.filter((group) => !remoteGroupTargets.has(group.key));
	const renderLocalSession = (session) => h(LocalSessionRow, {
		key: session.id,
		t,
		session,
		selected: session.id === selectedId,
		status: mapValue(statuses, session.id),
		onOpen: openSession
	});
	const renderRemoteSession = (session) => {
		const host = hostDisplay(hostById, session);
		return h(RemoteSessionRow, {
			key: `remote:${session.hostId}:${session.sessionId}`,
			t,
			session,
			host,
			selected: isActiveRemote(session),
			onOpen: openRemoteSession
		});
	};
	const localBody = localEmpty && unmatchedRemoteGroups.length === 0 ? h("div", { className: "mhs-empty" }, h("p", { className: "mhs-empty-title" }, t("workspaces.empty")), h("p", { className: "mhs-empty-text" }, t("workspaces.emptyHint"))) : h(Fragment, null, localGroups.map((group) => {
		const workspace = group.workspace;
		const defaultExpanded = workspace.workspaceId === currentWorkspaceId || group.containsActiveRemote;
		const expanded = isLocalExpanded(workspace.workspaceId, defaultExpanded);
		const label = workspaceLabel(workspace, t);
		const isConfirming = confirmDelete === workspace.workspaceId;
		const workspaceError = deleteError !== null && deleteError.workspaceId === workspace.workspaceId ? deleteError : null;
		return h("div", {
			key: `local:${workspace.workspaceId}`,
			className: "mhs-workspace",
			role: "none"
		}, h(LocalWorkspaceRow, {
			t,
			workspace,
			expanded,
			containsCurrent: group.containsCurrent,
			sessionCount: group.sessions.length + group.remoteSessions.length,
			useWorkspaceAccess: props.useWorkspaceAccess,
			onToggle: () => {
				toggleLocal(workspace.workspaceId, defaultExpanded);
			},
			onStartSession: startNewSession,
			onEdit: editWorkspace,
			onDelete: (id) => {
				setConfirmDelete(id);
				setDeleteError(null);
			}
		}), isConfirming ? h("div", {
			className: "mhs-confirm",
			role: "group"
		}, h("span", { className: "mhs-confirm-text" }, t("workspaces.deleteWarning", { name: label })), h("button", {
			type: "button",
			className: "mhs-link-button mhs-danger",
			disabled: deleting === workspace.workspaceId,
			onClick: () => {
				removeWorkspace(workspace.workspaceId);
			}
		}, t("workspaces.confirmDelete")), h("button", {
			type: "button",
			className: "mhs-link-button",
			disabled: deleting === workspace.workspaceId,
			onClick: () => {
				setConfirmDelete(null);
				setDeleteError(null);
			}
		}, t("workspaces.cancel"))) : null, workspaceError !== null ? h("p", {
			className: "mhs-inline-error",
			role: "alert"
		}, workspaceError.message) : null, expanded ? h("div", {
			className: "mhs-session-group",
			role: "group"
		}, group.sessions.map(renderLocalSession), group.remoteSessions.map(renderRemoteSession)) : null);
	}), ungrouped.length > 0 ? h("div", {
		key: "ungrouped",
		className: "mhs-workspace",
		role: "none"
	}, h(PseudoGroupRow, {
		label: t("workspaces.ungrouped"),
		expanded: ungroupedExpanded,
		onToggle: toggleUngrouped
	}), ungroupedExpanded ? h("div", {
		className: "mhs-session-group",
		role: "group"
	}, ungrouped.map(renderLocalSession)) : null) : null, unmatchedRemoteGroups.map((group) => {
		const containsActiveRemote = group.sessions.some(isActiveRemote);
		const expanded = isRemoteExpanded(group.key, containsActiveRemote);
		return h("div", {
			key: `remote:${group.key}`,
			className: "mhs-workspace",
			role: "none"
		}, h(RemoteWorkspaceRow, {
			group,
			expanded,
			onToggle: () => {
				toggleRemote(group.key, containsActiveRemote);
			}
		}), expanded ? h("div", {
			className: "mhs-session-group",
			role: "group"
		}, group.sessions.map(renderRemoteSession)) : null);
	}));
	const notices = hasNotices ? h("div", {
		className: "mhs-notices",
		role: "none"
	}, hostErrors.length > 0 ? h("ul", { className: "mhs-host-errors" }, hostErrors) : null, hostWarnings.length > 0 ? h("ul", { className: "mhs-host-warnings" }, hostWarnings) : null, hubData.loadError !== null ? h("div", {
		className: "mhs-inline-error",
		role: "alert"
	}, h("span", { className: "mhs-inline-error-text" }, t("loadError")), hubData.loadError !== "" ? h("span", { className: "mhs-inline-error-detail" }, hubData.loadError) : null, h("button", {
		type: "button",
		className: "mhs-link-button",
		onClick: refreshHub
	}, t("retry"))) : null, showNoHosts ? h("div", { className: "mhs-empty" }, h("p", { className: "mhs-empty-title" }, t("noHosts.title")), h("p", { className: "mhs-empty-text" }, t("noHosts.body")), h("button", {
		type: "button",
		className: "mhs-link-button",
		onClick: () => {
			openHosts();
		}
	}, t("openHosts"))) : null, remoteLoading ? h("p", {
		className: "mhs-loading",
		role: "status"
	}, t("loading")) : null) : null;
	return h("section", {
		className: `mhs-root${wide ? " mhs-wide" : ""}`,
		"aria-label": t("workspaces.title"),
		"data-multi-host-sidebar": ""
	}, h("style", null, SIDEBAR_CSS), h("div", {
		className: "mhs-header",
		"data-sidebar-workspace-header": ""
	}, wide ? h("span", { className: "mhs-header-label" }, t("workspaces.title")) : null, h("div", { className: "mhs-header-actions" }, canAddWorkspace ? h("button", {
		type: "button",
		className: "mhs-icon-button",
		"aria-label": t("workspaces.add"),
		title: t("workspaces.add"),
		disabled: addBusy,
		onClick: openAdd
	}, h(PlusIcon, { size: wide ? 16 : 18 })) : null, h("button", {
		type: "button",
		className: "mhs-icon-button",
		"aria-label": t("workspaces.refresh"),
		title: t("workspaces.refresh"),
		disabled: hubData.refreshing,
		"aria-busy": hubData.refreshing,
		onClick: refreshHub
	}, h(RefreshIcon, { size: wide ? 16 : 18 })))), addError !== null ? h("div", {
		className: "mhs-inline-error",
		role: "alert"
	}, h("span", { className: "mhs-inline-error-text" }, addError), h("button", {
		type: "button",
		className: "mhs-link-button",
		onClick: () => {
			setAddError(null);
		}
	}, t("workspaces.cancel"))) : null, canAddWorkspace ? renderFactorySlot("directory.browser", {
		open: addOpen,
		busy: addBusy,
		onPicked: (path) => {
			addWorkspace(path);
		},
		onCancel: cancelAdd,
		onError: failAdd
	}, { fallback: null }) : null, wide ? h("div", {
		ref: bindScrollerRef,
		className: "mhs-list-area",
		"data-sidebar-list-area": ""
	}, h("div", {
		className: "mhs-list",
		role: "tree",
		"aria-label": t("workspaces.title")
	}, notices, localBody)) : null);
}

// src/ui/transport-probe.ts
function transportAvailable() {
	return typeof globalThis !== "undefined" && globalThis["__DSH_MULTI_HOST_TRANSPORT__"] === true;
}
async function probeTransport(store) {
	if (!transportAvailable()) return "unknown";
	try {
		const result = await requestJson(ROUTE_PATHS.transportSessions);
		if (result.status === 404) {
			store.markTransportStale();
			return "stale";
		}
		return result.ok ? "available" : "unknown";
	} catch {
		return "unknown";
	}
}

// src/ui/index.ts
const inject = [
	"slots",
	"locale",
	"layout",
	"uiWorkspace",
	"workspaces",
	"uiSession",
	"uiSession:sessionStatus",
	"sessions"
];
function apply(ctx) {
	ctx.effect(() => {
		const disposeEn = ctx.locale.register(NS, "en", en);
		const disposeJa = ctx.locale.register(NS, "ja", ja);
		return () => {
			disposeJa();
			disposeEn();
		};
	}, "multi-host-hub: dictionaries");
	const t = ctx.locale.bind(NS);
	const hubStore = createHubStore();
	const uiWorkspace = readService(ctx, "uiWorkspace");
	const workspaces = readService(ctx, "workspaces");
	const sessions = readService(ctx, "sessions");
	ctx.effect(() => installMergedWorkspaceBadges(workspaces), "multi-host-hub: merged workspace badges");
	const refreshSessions = () => {
		if (sessions === void 0 || sessions === null || typeof sessions.refresh !== "function") return void 0;
		try {
			return sessions.refresh();
		} catch {
			return;
		}
	};
	const markReadAttempts = /* @__PURE__ */ new Map();
	const markReadInFlight = /* @__PURE__ */ new Map();
	const refreshHubQuietly = () => {
		if (!hubStore || typeof hubStore.refresh !== "function") return;
		try {
			const pending = hubStore.refresh(true);
			if (pending !== null && pending !== void 0 && typeof pending.catch === "function") pending.catch(() => {});
		} catch {}
	};
	const waitForWorkspace = (workspaceId, timeoutMs = 5e3) => {
		const list = workspaces !== void 0 && workspaces !== null ? workspaces.list : void 0;
		const has = () => {
			try {
				const snapshot = list !== void 0 && list !== null && typeof list.getSnapshot === "function" ? list.getSnapshot() : null;
				return snapshot !== null && snapshot !== void 0 && Array.isArray(snapshot.items) && snapshot.items.some((item) => item !== null && item !== void 0 && item.workspaceId === workspaceId);
			} catch {
				return false;
			}
		};
		if (has()) return Promise.resolve(true);
		if (list === void 0 || list === null || typeof list.subscribe !== "function") return Promise.resolve(false);
		return new Promise((resolve) => {
			let settled = false;
			let timer = null;
			let unsubscribe = null;
			const finish = (value) => {
				if (settled) return;
				settled = true;
				if (timer !== null) clearTimeout(timer);
				if (typeof unsubscribe === "function") try {
					unsubscribe();
				} catch {}
				resolve(value);
			};
			try {
				unsubscribe = list.subscribe(() => {
					if (has()) finish(true);
				});
			} catch {
				finish(false);
				return;
			}
			if (has()) {
				finish(true);
				return;
			}
			timer = setTimeout(() => {
				finish(has());
			}, timeoutMs);
		});
	};
	const initializeHostWorkspace = async (hostId) => {
		if (hostId === null) {
			if (workspaces === void 0 || workspaces === null || typeof workspaces.initializeDefault !== "function") return null;
			const workspace = await workspaces.initializeDefault();
			return workspace !== void 0 && workspace !== null && typeof workspace.workspaceId === "string" ? workspace.workspaceId : null;
		}
		const result = await requestJson(ROUTE_PATHS.workspace, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ hostId })
		});
		if (!result.ok || !isObject(result.data) || result.data.ok !== true) return null;
		const workspace = isObject(result.data.workspace) ? result.data.workspace : null;
		const rawId = workspace !== null && typeof workspace.workspaceId === "string" ? workspace.workspaceId : "";
		if (rawId === "") return null;
		const virtualId = virtualSessionId(hostId, rawId);
		if (virtualId === "") return null;
		return await waitForWorkspace(virtualId) ? virtualId : null;
	};
	const moveDraft = (fromSessionId, toSessionId) => {
		if (fromSessionId === void 0 || fromSessionId === toSessionId) return;
		if (sessions === void 0 || sessions === null || typeof sessions.scope !== "function") return;
		const conversation = readService(ctx, "conversation");
		if (conversation === void 0 || conversation === null) return;
		const input = conversation.input;
		if (input === void 0 || input === null || typeof input.for !== "function") return;
		let fromScope;
		let toScope;
		try {
			fromScope = sessions.scope(fromSessionId);
			toScope = sessions.scope(toSessionId);
		} catch {
			return;
		}
		if (fromScope === void 0 || fromScope === null || toScope === void 0 || toScope === null) return;
		let from;
		let to;
		try {
			from = input.for(fromScope);
			to = input.for(toScope);
		} catch {
			return;
		}
		if (from === void 0 || from === null || to === void 0 || to === null) return;
		let state;
		try {
			state = from.state !== void 0 && from.state !== null && typeof from.state.getSnapshot === "function" ? from.state.getSnapshot() : null;
		} catch {
			state = null;
		}
		if (state === null || state === void 0) return;
		if (state.phase !== "plain" && state.phase !== "claimed") return;
		const attachmentIds = Array.isArray(state.attachmentIds) ? state.attachmentIds : [];
		if (attachmentIds.length > 0) {
			let accepted = false;
			try {
				accepted = typeof to.addAttachments === "function" && to.addAttachments(attachmentIds) === true;
			} catch {
				accepted = false;
			}
			if (!accepted) return;
		}
		if (attachmentIds.length > 0) try {
			const binding = typeof sessions.binding === "function" ? sessions.binding(toSessionId) : void 0;
			let ordinary = true;
			if (binding !== void 0 && binding !== null && binding.session !== void 0 && binding.session !== null && typeof binding.session.getSnapshot === "function") try {
				ordinary = binding.session.getSnapshot().subagent === null;
			} catch {
				ordinary = true;
			}
			if (typeof conversation.rebindDraftFiles === "function") conversation.rebindDraftFiles(toSessionId, attachmentIds, ordinary);
		} catch {}
		let draftInput = null;
		try {
			const snapshot = from.draftSnapshot;
			if (snapshot !== null && snapshot !== void 0 && typeof snapshot === "object" && typeof snapshot.text === "string") draftInput = snapshot;
		} catch {
			draftInput = null;
		}
		if (draftInput === null) draftInput = typeof state.draft === "string" ? state.draft : "";
		const draftText = typeof draftInput === "string" ? draftInput : draftInput.text;
		if (draftText !== "") try {
			to.setDraft(draftInput);
			from.setDraft("");
		} catch {
			if (typeof draftInput !== "string") try {
				to.setDraft(draftText);
				from.setDraft("");
			} catch {}
		}
		if (attachmentIds.length > 0 && typeof from.removeAttachment === "function") try {
			for (const id of attachmentIds) from.removeAttachment(id);
		} catch {}
	};
	const workspaceSnapshot = () => {
		if (workspaces === void 0 || workspaces === null) return null;
		const list = workspaces.list;
		if (list === void 0 || list === null || typeof list.getSnapshot !== "function") return null;
		try {
			return list.getSnapshot();
		} catch {
			return null;
		}
	};
	const workspaceIsListed = (workspaceId) => {
		const snapshot = workspaceSnapshot();
		return snapshot !== null && snapshot !== void 0 && Array.isArray(snapshot.items) && snapshot.items.some((item) => item !== null && item !== void 0 && item.workspaceId === workspaceId);
	};
	const archivedSessionIds = () => {
		const snapshot = workspaceSnapshot();
		return new Set(snapshot !== null && snapshot !== void 0 && Array.isArray(snapshot.archivedSessionIds) ? snapshot.archivedSessionIds.filter((id) => typeof id === "string") : []);
	};
	const reusableBlankSession = (hostId, path, archived) => {
		if (path === void 0 || path === "") return void 0;
		if (sessions === void 0 || sessions === null || sessions.list === void 0 || sessions.list === null) return void 0;
		if (typeof sessions.list.getSnapshot !== "function") return void 0;
		let snapshot = null;
		try {
			snapshot = sessions.list.getSnapshot();
		} catch {
			return;
		}
		if (!isObject(snapshot) || !isObject(snapshot.byId)) return void 0;
		const ids = Array.isArray(snapshot.ids) ? snapshot.ids : Object.keys(snapshot.byId);
		for (const id of ids) {
			if (typeof id !== "string" || id === "" || archived.has(id)) continue;
			const summary = snapshot.byId[id];
			if (!isObject(summary) || summary.blank !== true) continue;
			if (typeof summary.cwd !== "string" || summary.cwd !== path) continue;
			const parsed = parseVirtualSessionId(id);
			if ((parsed === null ? null : parsed.hostId) !== hostId) continue;
			return id;
		}
	};
	const beginNavigation = () => {
		const layout = ctx.layout;
		if (layout === void 0 || layout === null || typeof layout.beginNavigation !== "function") return void 0;
		try {
			const signal = layout.beginNavigation();
			return signal !== void 0 && signal !== null && typeof signal.aborted === "boolean" ? signal : void 0;
		} catch {
			return;
		}
	};
	const retainSourceSession = (fromSessionId) => {
		if (fromSessionId === void 0 || fromSessionId === "") return void 0;
		if (sessions === void 0 || sessions === null || typeof sessions.retain !== "function") return void 0;
		try {
			const reference = sessions.retain(fromSessionId, {
				source: "multiHostHubTransfer",
				connection: false
			});
			return reference !== void 0 && reference !== null && typeof reference.release === "function" ? reference : void 0;
		} catch {
			return;
		}
	};
	const releaseReference = (reference) => {
		if (reference === void 0) return;
		try {
			reference.release();
		} catch {}
	};
	const openMemberWorkspace = async (workspaceId, hostId, path, fromSessionId, moveDraftTo) => {
		if (sessions === void 0 || sessions === null || typeof sessions.create !== "function") return false;
		if (uiWorkspace === void 0 || uiWorkspace === null || typeof uiWorkspace.openSession !== "function") return false;
		const navigation = beginNavigation();
		const source = retainSourceSession(fromSessionId);
		try {
			const reuse = reusableBlankSession(hostId, path, archivedSessionIds());
			const created = await sessions.create(reuse === void 0 ? { workspaceId } : {
				workspaceId,
				sessionId: reuse
			});
			const toSessionId = typeof created === "string" ? created : "";
			if (toSessionId === "") return false;
			if (navigation !== void 0 && navigation.aborted === true) return true;
			uiWorkspace.openSession(toSessionId);
			moveDraftTo(toSessionId);
			return true;
		} finally {
			releaseReference(source);
		}
	};
	const openWorkspaceOnHost = async (workspaceId, fromSessionId, path) => {
		if (uiWorkspace === void 0 || uiWorkspace === null || typeof uiWorkspace.openWorkspace !== "function") throw new Error("uiWorkspace is unavailable");
		const moveDraftTo = (toSessionId) => {
			moveDraft(fromSessionId, toSessionId);
		};
		const parsed = parseVirtualSessionId(workspaceId);
		if (parsed !== null && !workspaceIsListed(workspaceId)) {
			try {
				if (await openMemberWorkspace(workspaceId, parsed.hostId, path, fromSessionId, moveDraftTo)) return;
			} catch (error) {
				try {
					console.warn("multi-host-hub: could not open the host workspace session:", error);
				} catch {}
				throw error;
			}
			throw new Error(`multi-host-hub: could not open the merged member workspace ${workspaceId}`);
		}
		await uiWorkspace.openWorkspace(workspaceId, moveDraftTo);
	};
	const markRemoteRead = (hostId, sessionId, refresh = false, attemptKey) => {
		if (typeof hostId !== "string" || hostId === "" || typeof sessionId !== "string" || sessionId === "") return;
		const sessionKey = `${hostId}:${sessionId}`;
		const existing = markReadInFlight.get(sessionKey);
		if (attemptKey !== void 0 && markReadAttempts.get(sessionKey) === attemptKey) {
			if (refresh === true) {
				if (existing !== void 0) existing.then(refreshHubQuietly);
				else refreshHubQuietly();
			}
			return;
		}
		if (existing !== void 0) {
			if (refresh === true) existing.then(refreshHubQuietly);
			return;
		}
		if (attemptKey !== void 0) markReadAttempts.set(sessionKey, attemptKey);
		let task = null;
		task = (async () => {
			try {
				const result = await postSessionAction(hostId, sessionId, "markRead");
				if (result.ok && isObject(result.data) && result.data.ok === true && refresh === true) refreshHubQuietly();
			} catch {} finally {
				if (task !== null && markReadInFlight.get(sessionKey) === task) markReadInFlight.delete(sessionKey);
			}
		})();
		markReadInFlight.set(sessionKey, task);
	};
	const directoryFlowAvailable = {
		getSnapshot: () => ctx.slots.entries("sidebar.workspaces.directoryFlow").length > 0,
		subscribe: (listener) => ctx.slots.subscribe("sidebar.workspaces.directoryFlow", listener)
	};
	ctx.slots.inject("main", () => ctx.slots.register({
		name: "main",
		key: PANEL_ID,
		locale: NS,
		inject: () => ({
			closePanel: () => {
				ctx.layout.selectPanel(null);
			},
			hubStore
		})
	}, HubPage));
	ctx.slots.inject("main", () => ctx.slots.register({
		name: "main",
		key: REMOTE_PANEL_ID,
		locale: NS,
		inject: () => ({
			closePanel: () => {
				ctx.layout.selectPanel(null);
			},
			hubStore
		})
	}, RemoteSessionPanel));
	ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({
		name: "sidebar.panellist",
		id: PANEL_ID,
		order: 5,
		label: () => t("panel"),
		locale: NS
	}, HubIcon));
	const transportInstalled = transportAvailable;
	if (!transportInstalled()) ctx.slots.inject("sidebar.workspaces", () => ctx.slots.register({
		name: "sidebar.workspaces",
		priority: -1,
		locale: NS,
		inject: () => ({
			hubStore,
			uiWorkspace,
			workspaces,
			refreshSessions,
			markRemoteRead,
			openHosts: () => {
				try {
					ctx.layout.selectPanel(PANEL_ID);
				} catch {}
			},
			openRemoteSession: async (hostId, sessionId) => {
				const virtualId = virtualSessionId(hostId, sessionId);
				if (virtualId !== "" && transportInstalled() && uiWorkspace && typeof uiWorkspace.openSession === "function") try {
					const list = sessions !== void 0 && sessions !== null && sessions.list !== void 0 && sessions.list !== null && typeof sessions.list.getSnapshot === "function" ? sessions.list.getSnapshot() : null;
					if (!(list !== null && (Array.isArray(list.ids) && list.ids.includes(virtualId) || isObject(list.byId) && Object.prototype.hasOwnProperty.call(list.byId, virtualId)))) {
						const pending = refreshSessions();
						if (pending !== null && pending !== void 0 && typeof pending.then === "function") try {
							await pending;
						} catch {}
					}
					uiWorkspace.openSession(virtualId);
					const snapshot = typeof hubStore.getSnapshot === "function" ? hubStore.getSnapshot() : null;
					const fetchedAt = snapshot !== null && snapshot !== void 0 && snapshot.aggregate !== null ? snapshot.aggregate.fetchedAt : null;
					markRemoteRead(hostId, sessionId, true, markReadAttemptKey(hostId, sessionId, fetchedAt));
					return;
				} catch {}
				hubStore.openRemoteSession(hostId, sessionId);
				try {
					ctx.layout.selectPanel(REMOTE_PANEL_ID);
				} catch {}
			},
			hooks: { directoryFlowAvailable }
		})
	}, WorkspaceSidebar));
	else {
		probeTransport(hubStore);
		const slots = ctx.slots;
		slots.inject("conversation.hero.options", () => slots.register({
			name: "conversation.hero.options",
			id: "multi-host-hub.host",
			order: 100,
			locale: NS,
			inject: () => ({
				hubStore,
				openWorkspaceOnHost,
				initializeHostWorkspace
			})
		}, HostPicker));
	}
	ctx.effect(() => () => {
		try {
			const panel = ctx.layout.panelInfo.getSnapshot();
			if (panel !== null && panel !== void 0 && (panel.activePanelId === "multi-host-hub" || panel.activePanelId === "multi-host-hub-session")) ctx.layout.selectPanel(null);
		} catch {}
		hubStore.closeRemoteSession();
	}, "multi-host-hub: leave panel");
}

exports.apply = apply;
exports.applyTranscriptEvent = applyTranscriptEvent;
exports.applyTranscriptFrame = applyTranscriptFrame;
exports.escapeCssAttributeValue = escapeCssAttributeValue;
exports.inject = inject;
exports.installMergedWorkspaceBadges = installMergedWorkspaceBadges;
exports.mergedWorkspaceBadgeCss = mergedWorkspaceBadgeCss;
exports.mergedWorkspaceBadgeEntries = mergedWorkspaceBadgeEntries;
exports.panelErrorMessage = panelErrorMessage;
    return module.exports;
  },
});
