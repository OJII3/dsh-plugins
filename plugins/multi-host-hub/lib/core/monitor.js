import { followSessionStatus } from "../remote-host/api.js";
import { HostError, toHostError } from "../protocol/errors.js";
import { MAX_READ_RECORDS } from "./constants.js";
import { isRecord } from "../protocol/http.js";
import { normalizeReadState, sleep } from "./util.js";

// src/core/monitor.ts
function createMonitor(deps) {
	const monitors = /* @__PURE__ */ new Map();
	function markAccessRefresh(monitor) {
		monitor.forceAccess = true;
	}
	function startMonitor(host) {
		const controller = new AbortController();
		const monitor = {
			host,
			abort: controller.signal,
			controller,
			stopped: false,
			records: /* @__PURE__ */ new Map(),
			notifications: "pending",
			notificationsError: null,
			stream: null,
			forceAccess: false,
			stop: () => {}
		};
		monitor.stop = () => {
			if (monitor.stopped) return;
			monitor.stopped = true;
			controller.abort();
			try {
				monitor.stream?.cancel();
			} catch {}
		};
		monitors.set(host.id, monitor);
		runStatusMonitor(monitor);
		return monitor;
	}
	function applyStatusItem(monitor, value) {
		if (!isRecord(value)) return;
		if (value.type === "baseline") {
			const next = /* @__PURE__ */ new Map();
			if (Array.isArray(value.items)) for (const item of value.items.slice(0, MAX_READ_RECORDS)) {
				const state = normalizeReadState(item);
				if (state !== null) next.set(state.sessionId, state);
			}
			monitor.records = next;
			monitor.notifications = "ok";
			monitor.notificationsError = null;
		} else if (value.type === "changed") {
			const state = normalizeReadState(value.state);
			if (state === null) return;
			const previous = monitor.records.get(state.sessionId);
			monitor.records.set(state.sessionId, state);
			if (state.completedTurn > (previous?.completedTurn ?? 0)) deps.onCompleted?.({
				hostId: monitor.host.id,
				sessionId: state.sessionId,
				completedTurn: state.completedTurn,
				failed: state.failed
			});
			if (monitor.records.size > 2e3) {
				const oldest = monitor.records.keys().next();
				if (!oldest.done && oldest.value !== void 0) monitor.records.delete(oldest.value);
			}
			monitor.notifications = "ok";
			monitor.notificationsError = null;
		}
	}
	async function runStatusMonitor(monitor) {
		let attempt = 0;
		while (!monitor.stopped) {
			let stream = null;
			let cookie;
			try {
				const forceAccess = monitor.forceAccess === true;
				monitor.forceAccess = false;
				const auth = await deps.authFor(monitor.host, monitor.abort, forceAccess);
				cookie = await deps.cookieFor(monitor.host, auth, monitor.abort);
				if (monitor.stopped) break;
				stream = await followSessionStatus(monitor.host.url, auth, cookie, monitor.abort);
				monitor.stream = stream;
				let resolveDone = () => {};
				const done = new Promise((resolve) => {
					resolveDone = resolve;
				});
				let ended = false;
				stream.on("item", (value) => {
					applyStatusItem(monitor, value);
					if (monitor.notifications === "ok") attempt = 0;
				});
				stream.on("error", (error) => {
					monitor.notifications = "error";
					monitor.notificationsError = toHostError(error);
					resolveDone();
				});
				stream.on("end", () => {
					ended = true;
					resolveDone();
				});
				stream.on("close", () => resolveDone());
				await done;
				if (!monitor.stopped && monitor.notifications !== "error") {
					monitor.notifications = "error";
					monitor.notificationsError = new HostError("unreachable", ended ? "status stream ended" : "status stream disconnected");
				}
			} catch (error) {
				const failure = toHostError(error);
				if (failure.accessRefresh) markAccessRefresh(monitor);
				if (cookie !== void 0 && (failure.refresh || failure.code === "auth-failed")) await deps.invalidateDshCookie(monitor.host.id, cookie);
				if (!monitor.stopped) {
					monitor.notifications = "error";
					monitor.notificationsError = failure;
				}
			} finally {
				monitor.stream = null;
				try {
					stream?.cancel();
				} catch {}
			}
			if (monitor.stopped) break;
			attempt = Math.min(attempt + 1, 5);
			await sleep(Math.min(3e4, 2e3 * 2 ** (attempt - 1)), monitor.abort);
		}
	}
	function stop(id) {
		const monitor = monitors.get(id);
		if (monitor === void 0) return;
		monitor.stop();
		monitors.delete(id);
	}
	function stopAll() {
		for (const monitor of monitors.values()) monitor.stop();
		monitors.clear();
	}
	return {
		get: (id) => monitors.get(id),
		has: (id) => monitors.has(id),
		list: () => [...monitors.values()],
		start: startMonitor,
		stop,
		stopAll
	};
}

export { createMonitor };