import { HostError, toHostError } from "../protocol/errors.js";
import { AGGREGATE_CACHE_MS } from "../protocol/contracts.js";
import { MAX_OUTPUT_SESSIONS } from "./constants.js";
import { normalizeSessionRow } from "./util.js";

// src/core/aggregate.ts
function createAggregate(deps) {
	const { now } = deps;
	let aggregateCache = null;
	let aggregateInFlight = null;
	const listeners = /* @__PURE__ */ new Set();
	function invalidate() {
		aggregateCache = null;
		for (const listener of [...listeners]) try {
			listener();
		} catch {}
	}
	function onInvalidate(listener) {
		listeners.add(listener);
		return () => {
			listeners.delete(listener);
		};
	}
	async function computeAggregate() {
		await deps.refreshHosts();
		const currentHosts = [...deps.listHosts()];
		const entries = await Promise.all(currentHosts.map(async (host) => {
			const monitor = deps.getMonitor(host.id);
			if (monitor === void 0) return {
				host,
				rows: [],
				error: new HostError("unreachable", "monitor unavailable")
			};
			const signal = AbortSignal.any([monitor.abort, AbortSignal.timeout(2e4)]);
			try {
				return {
					host,
					rows: await deps.sessionsFor(monitor, signal),
					error: null
				};
			} catch (error) {
				return {
					host,
					rows: [],
					error: toHostError(error)
				};
			}
		}));
		const sessions = [];
		const notifications = [];
		const hostViews = [];
		for (const { host, rows, error } of entries) {
			const monitor = deps.getMonitor(host.id);
			const normalized = [];
			for (const row of rows) {
				const item = normalizeSessionRow(row, host.id);
				if (item !== null) normalized.push(item);
			}
			const byId = new Map(normalized.map((item) => [item.sessionId, item]));
			const states = monitor?.records ?? /* @__PURE__ */ new Map();
			for (const item of normalized) {
				const state = states.get(item.sessionId);
				if (state === void 0) continue;
				const unread = state.manualUnread || state.completedTurn > state.readTurn;
				item.unread = unread;
				item.failed = unread && state.failed;
			}
			const visible = normalized.filter((item) => item.origin !== "subagent" && item.origin !== "side" && !item.blank).sort((left, right) => right.updatedAt - left.updatedAt).slice(0, 500).map((item) => ({
				...item,
				hostName: host.name,
				hostUrl: host.url
			}));
			sessions.push(...visible);
			if (error === null && monitor?.notifications === "ok") for (const state of states.values()) {
				if (!(state.manualUnread || state.completedTurn > state.readTurn)) continue;
				const item = byId.get(state.sessionId);
				if (item === void 0 || item.origin === "subagent" || item.blank) continue;
				notifications.push({
					hostId: host.id,
					hostName: host.name,
					hostUrl: host.url,
					sessionId: state.sessionId,
					title: item.title,
					kind: state.failed ? "failed" : "completed",
					completedTurn: state.completedTurn,
					updatedAt: item.updatedAt
				});
			}
			hostViews.push({
				id: host.id,
				name: host.name,
				url: host.url,
				status: error === null ? "ok" : "error",
				error: error === null ? null : {
					code: error.code,
					detail: error.detail
				},
				notifications: monitor?.notifications ?? "pending",
				notificationsError: monitor?.notificationsError instanceof HostError ? {
					code: monitor.notificationsError.code,
					detail: monitor.notificationsError.detail
				} : null
			});
		}
		sessions.sort((left, right) => right.updatedAt - left.updatedAt);
		notifications.sort((left, right) => right.updatedAt - left.updatedAt);
		return {
			fetchedAt: now(),
			hosts: hostViews,
			sessions,
			notifications
		};
	}
	async function aggregate() {
		const cached = aggregateCache;
		if (cached !== null && now() - cached.at < 1500) return cached.body;
		if (aggregateInFlight !== null) return aggregateInFlight;
		let pending;
		pending = computeAggregate().then((body) => {
			aggregateCache = {
				at: now(),
				body
			};
			return body;
		}).finally(() => {
			if (aggregateInFlight === pending) aggregateInFlight = null;
		});
		aggregateInFlight = pending;
		return pending;
	}
	function monitorHostViews() {
		return deps.listHosts().map((host) => {
			const monitor = deps.getMonitor(host.id);
			const notifications = monitor?.notifications ?? "pending";
			const notificationsError = monitor?.notificationsError instanceof HostError ? {
				code: monitor.notificationsError.code,
				detail: monitor.notificationsError.detail
			} : null;
			const status = monitor === void 0 || notifications === "error" ? "error" : "ok";
			const error = monitor === void 0 ? {
				code: "unreachable",
				detail: "monitor unavailable"
			} : notifications === "error" ? notificationsError : null;
			return {
				id: host.id,
				name: host.name,
				url: host.url,
				status,
				error,
				notifications,
				notificationsError
			};
		});
	}
	function dispose() {
		aggregateCache = null;
		aggregateInFlight = null;
		listeners.clear();
	}
	return {
		invalidate,
		onInvalidate,
		aggregate,
		monitorHostViews,
		dispose
	};
}

export { createAggregate };