window.__ModuleLoader__.load({
  id: "@ojii3/dsh-plugin-pwa-push",
  factory(require) {
    'use strict';
    var module = { exports: {} };
    var exports = module.exports;
Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });
let react = require("react");
let react_jsx_runtime = require("react/jsx-runtime");

// src/shared.ts
const INFO_PATH = "/api/pwa-push/info";
const SUBSCRIBE_PATH = "/api/pwa-push/subscribe";
const UNSUBSCRIBE_PATH = "/api/pwa-push/unsubscribe";
const TEST_PATH = "/api/pwa-push/test";
const SERVICE_WORKER_PATH = "/api/pwa-push/sw.js";
const SERVICE_WORKER_SCOPE = "/api/pwa-push/";
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function validVirtualPart(value, maxLength) {
	return value !== "" && value.length <= maxLength && !/[\s\u0000-\u001f\u007f:]/.test(value);
}
function virtualSessionId(hostId, sessionId) {
	if (!validVirtualPart(hostId, 200) || !validVirtualPart(sessionId, 256)) return "";
	return `mhh:${hostId}:${sessionId}`;
}

// src/client/click.ts
const NOTIFICATION_OPEN_EVENT = "dsh:session-notification";
const VISIBILITY_QUERY_EVENT = "dsh:session-visibility-query";
const VISIBILITY_RESPONSE_EVENT = "dsh:session-visibility";
const OPEN_TIMEOUT_MS = 2e4;
function sessionIdFromMessage(data) {
	if (!isRecord(data) || data.type !== NOTIFICATION_OPEN_EVENT) return void 0;
	return typeof data.sessionId === "string" && data.sessionId !== "" ? data.sessionId : void 0;
}
function takeSessionFromHash(target) {
	try {
		const hash = target.location.hash.startsWith("#") ? target.location.hash.slice(1) : target.location.hash;
		if (hash === "") return void 0;
		const params = new URLSearchParams(hash);
		const raw = params.get("session");
		if (raw === null || raw === "") return void 0;
		params.delete("session");
		const url = new URL(target.location.href);
		url.hash = params.toString() === "" ? "" : `#${params.toString()}`;
		target.history.replaceState(target.history.state, "", url.href);
		return raw;
	} catch {
		return;
	}
}
function notificationSessionCandidates(sessionId, hostIds) {
	const candidates = [sessionId];
	for (const hostId of hostIds) {
		const virtual = virtualSessionId(hostId, sessionId);
		if (virtual !== "") candidates.push(virtual);
	}
	return candidates;
}
function installNotificationClicks(target, deps) {
	let pendingToken = 0;
	let releasePending;
	const tryOpen = (sessionId, hostIds) => {
		let byId;
		try {
			byId = deps.sessions.list.getSnapshot()?.byId;
		} catch {
			byId = void 0;
		}
		if (byId === void 0) return false;
		for (const candidate of notificationSessionCandidates(sessionId, hostIds)) {
			if (!Object.prototype.hasOwnProperty.call(byId, candidate)) continue;
			try {
				deps.openSession(candidate);
				return true;
			} catch {}
		}
		return false;
	};
	const open = (sessionId) => {
		const token = ++pendingToken;
		releasePending?.();
		releasePending = void 0;
		if (tryOpen(sessionId, [])) return;
		(async () => {
			let hostIds = await deps.getHostIds();
			if (token !== pendingToken) return;
			if (tryOpen(sessionId, hostIds)) return;
			let hostRefresh;
			let timeout;
			let stop;
			const finish = () => {
				if (token === pendingToken) releasePending = void 0;
				if (hostRefresh !== void 0) clearTimeout(hostRefresh);
				if (timeout !== void 0) clearTimeout(timeout);
				stop?.();
				stop = void 0;
			};
			releasePending = finish;
			try {
				stop = deps.sessions.list.subscribe(() => {
					if (token !== pendingToken) return;
					if (tryOpen(sessionId, hostIds)) finish();
				});
			} catch {
				stop = void 0;
			}
			if (hostIds.length === 0) hostRefresh = setTimeout(() => {
				if (token !== pendingToken) return;
				deps.getHostIds().then((next) => {
					if (token !== pendingToken) return;
					hostIds = next;
					if (tryOpen(sessionId, hostIds)) finish();
				}, () => {});
			}, 2e3);
			timeout = setTimeout(finish, OPEN_TIMEOUT_MS);
		})();
	};
	const launched = takeSessionFromHash(target);
	if (launched !== void 0) open(launched);
	const container = target.navigator.serviceWorker;
	const onMessage = (event) => {
		const sessionId = sessionIdFromMessage(event.data);
		if (sessionId !== void 0) open(sessionId);
	};
	container?.addEventListener("message", onMessage);
	return () => {
		pendingToken += 1;
		releasePending?.();
		releasePending = void 0;
		container?.removeEventListener("message", onMessage);
	};
}
function installVisibilityResponder(target, sessions) {
	const container = target.navigator.serviceWorker;
	if (container === void 0) return () => {};
	const viewed = (sessionId) => {
		if (target.document.visibilityState !== "visible" || !target.document.hasFocus()) return false;
		try {
			const byId = sessions.list.getSnapshot()?.byId ?? {};
			if (Object.values(byId).find((row) => (row?.retainedBy?.mainView ?? 0) > 0)?.id !== sessionId) return false;
			return sessions.binding?.(sessionId)?.session.getSnapshot().openState === "open";
		} catch {
			return false;
		}
	};
	const onMessage = (event) => {
		const data = event.data;
		if (!isRecord(data) || data.type !== VISIBILITY_QUERY_EVENT) return;
		if (typeof data.sessionId !== "string" || data.sessionId === "") return;
		const port = event.ports[0];
		if (port === void 0) return;
		port.postMessage({
			type: VISIBILITY_RESPONSE_EVENT,
			sessionId: data.sessionId,
			visible: viewed(data.sessionId)
		});
	};
	container.addEventListener("message", onMessage);
	return () => {
		container.removeEventListener("message", onMessage);
	};
}

// src/client/locale.ts
const NS = "pwaPush";
const en = {
	"settings.title": "Session notifications",
	"settings.description": "Notifies you when the main agent finishes its turn or needs input, even when the app is closed. Subagents are excluded. Also covers remote hosts managed by Multi-host hub.",
	"settings.blocked": "Notifications are blocked in browser settings.",
	"settings.unsupported": "This browser does not support push notifications.",
	"settings.inactive": "Turn on to receive notifications even when the app is closed.",
	"settings.permission": "Turn on and allow browser notifications.",
	"settings.active": "Background push is active.",
	"settings.syncing": "Updating the push subscription…",
	"settings.retrying": "Retrying the connection to the Host…",
	"settings.error": "Push setup failed. Check the connection and try again.",
	"settings.install": "On iOS, add this app to the Home Screen to receive push notifications.",
	"settings.remoteHosts": "Also covers remote hosts",
	"settings.devices": "Subscribed devices",
	"settings.test": "Send test notification",
	"settings.testing": "Sending…",
	"settings.testSent": "Test notification sent.",
	"settings.testPartial": "Test notification reached only some devices.",
	"settings.testNone": "No subscribed devices.",
	"settings.testFailed": "Test notification could not be sent."
};
const ja = {
	"settings.title": "セッション通知",
	"settings.description": "アプリを閉じていても、メインエージェントのターン完了や入力要求を通知します。サブエージェントは除外されます。Multi-host hubのリモートホストも対象です。",
	"settings.blocked": "ブラウザの設定で通知がブロックされています。",
	"settings.unsupported": "このブラウザはプッシュ通知に対応していません。",
	"settings.inactive": "アプリを閉じていても通知を受け取るにはオンにしてください。",
	"settings.permission": "オンにして、ブラウザの通知を許可してください。",
	"settings.active": "バックグラウンドのプッシュ通知が有効です。",
	"settings.syncing": "プッシュ購読を更新中…",
	"settings.retrying": "Host への接続を再試行中…",
	"settings.error": "プッシュ通知を設定できませんでした。接続を確認して再試行してください。",
	"settings.install": "iOS ではホーム画面に追加するとプッシュ通知を受け取れます。",
	"settings.remoteHosts": "対象のリモートホスト",
	"settings.devices": "購読中のデバイス",
	"settings.test": "テスト通知を送信",
	"settings.testing": "送信中…",
	"settings.testSent": "テスト通知を送信しました。",
	"settings.testPartial": "一部のデバイスにのみテスト通知を送信しました。",
	"settings.testNone": "購読中のデバイスはありません。",
	"settings.testFailed": "テスト通知を送信できませんでした。"
};

// src/client/state.ts
function testOutcomeFor(result) {
	if (result.total === 0) return result.sent > 0 ? "sent" : "none";
	if (result.sent >= result.total) return "sent";
	if (result.sent > 0) return "partial";
	return "failed";
}
const PREFERENCE_KEY = "dsh.pwa-push.enabled.v1";
const REFRESH_INTERVAL_MS = 3e4;
const INFO_TIMEOUT_MS = 15e3;
const SUBSCRIBE_TIMEOUT_MS = 2e4;
const ACTIVE_TIMEOUT_MS = 8e3;
function tryStorageGet(storage, key) {
	if (storage === void 0) return void 0;
	try {
		const value = storage.getItem(key);
		return value === null || value === "" ? void 0 : value;
	} catch {
		return;
	}
}
function tryStorageSet(storage, key, value) {
	if (storage === void 0) return;
	try {
		storage.setItem(key, value);
	} catch {}
}
function decodeBase64Url(value) {
	if (!/^[A-Za-z0-9_-]+$/u.test(value)) return void 0;
	const padded = value.replaceAll("-", "+").replaceAll("_", "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
	try {
		const binary = atob(padded);
		const bytes = new Uint8Array(new ArrayBuffer(binary.length));
		for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
		return bytes;
	} catch {
		return;
	}
}
function sameKey(subscription, publicKey) {
	const current = subscription.options?.applicationServerKey;
	if (current === null || current === void 0) return false;
	const expected = decodeBase64Url(publicKey);
	if (expected === void 0) return false;
	const actual = new Uint8Array(current);
	if (actual.length !== expected.length) return false;
	for (let index = 0; index < actual.length; index += 1) if (actual[index] !== expected[index]) return false;
	return true;
}
function serializeSubscription(subscription) {
	let json;
	try {
		json = subscription.toJSON();
	} catch {
		return;
	}
	const endpoint = json.endpoint ?? subscription.endpoint;
	const keys = json.keys;
	if (typeof endpoint !== "string" || endpoint === "") return void 0;
	if (keys === void 0 || typeof keys.p256dh !== "string" || typeof keys.auth !== "string") return void 0;
	return {
		endpoint,
		expirationTime: (typeof json.expirationTime === "number" ? json.expirationTime : subscription.expirationTime) ?? null,
		keys: {
			p256dh: keys.p256dh,
			auth: keys.auth
		}
	};
}
function withTimeout(promise, timeoutMs, message) {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			reject(new Error(message));
		}, timeoutMs);
		promise.then((value) => {
			clearTimeout(timer);
			resolve(value);
		}, (error) => {
			clearTimeout(timer);
			reject(error);
		});
	});
}
function waitForActive(registration, timeoutMs) {
	if (registration.active !== null && registration.active !== void 0) return Promise.resolve();
	const worker = registration.installing ?? registration.waiting;
	if (worker === null || worker === void 0) return Promise.resolve();
	return new Promise((resolve) => {
		let settled = false;
		const finish = () => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			worker.removeEventListener("statechange", onChange);
			resolve();
		};
		const onChange = () => {
			if (worker.state === "activated" || worker.state === "redundant") finish();
		};
		const timer = setTimeout(finish, timeoutMs);
		worker.addEventListener("statechange", onChange);
		if (worker.state === "activated" || worker.state === "redundant") finish();
	});
}
function installHintOf(target) {
	const navigator = target.navigator;
	const userAgent = navigator.userAgent;
	if (!(/iPad|iPhone|iPod/u.test(userAgent) || navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) return false;
	if (navigator.standalone === true) return false;
	return target.document.defaultView?.matchMedia?.("(display-mode: standalone)").matches !== true;
}
var PushSync = class {
	options;
	supported;
	storage;
	listeners = /* @__PURE__ */ new Set();
	snapshot;
	running = null;
	queued = false;
	started = false;
	disposed = false;
	releaseListeners;
	interval;
	lastSent;
	migratedKey;
	registrationUpdated = false;
	constructor(options) {
		this.options = options;
		const target = options.target;
		this.supported = target.isSecureContext !== false && target.navigator.serviceWorker !== void 0 && typeof target.PushManager === "function" && target.Notification !== void 0;
		try {
			this.storage = target.localStorage;
		} catch {
			this.storage = void 0;
		}
		const permission = this.currentPermission();
		const preference = this.readPreference();
		this.snapshot = {
			supported: this.supported,
			permission,
			preference,
			enabled: this.supported && preference && permission === "granted",
			requesting: false,
			state: this.supported ? "inactive" : "unsupported",
			installHint: installHintOf(target),
			subscriptions: 0,
			hub: false,
			hosts: 0
		};
	}
	getSnapshot = () => this.snapshot;
	subscribe = (listener) => {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	};
	publish(next) {
		this.snapshot = next;
		for (const listener of [...this.listeners]) try {
			listener();
		} catch {}
	}
	start() {
		if (this.started || this.disposed) return;
		this.started = true;
		if (!this.supported) return;
		const target = this.options.target;
		const onVisibility = () => {
			if (target.document.visibilityState === "visible") this.syncNow(false);
		};
		const onFocus = () => {
			this.syncNow(false);
		};
		const onOnline = () => {
			this.syncNow(false);
		};
		const container = target.navigator.serviceWorker;
		const onMessage = (event) => {
			if (!isRecord(event.data) || event.data.type !== "dsh:push-subscription-changed") return;
			this.syncNow(true);
		};
		const stopLocale = this.options.locale.subscribe(() => {
			this.syncNow(false);
		});
		let stopPermission;
		let permissionDisposed = false;
		try {
			const permissions = target.navigator.permissions;
			if (permissions !== void 0) permissions.query({ name: "notifications" }).then((status) => {
				if (permissionDisposed) return;
				const onChange = () => {
					this.syncNow(false);
				};
				status.addEventListener("change", onChange);
				stopPermission = () => {
					status.removeEventListener("change", onChange);
				};
			}, () => {});
		} catch {}
		target.document.addEventListener("visibilitychange", onVisibility);
		target.addEventListener("focus", onFocus);
		target.addEventListener("online", onOnline);
		container?.addEventListener("message", onMessage);
		this.releaseListeners = () => {
			permissionDisposed = true;
			target.document.removeEventListener("visibilitychange", onVisibility);
			target.removeEventListener("focus", onFocus);
			target.removeEventListener("online", onOnline);
			container?.removeEventListener("message", onMessage);
			stopLocale();
			stopPermission?.();
		};
		this.interval = target.setInterval(() => {
			if (target.document.visibilityState === "visible") this.syncNow(false);
		}, REFRESH_INTERVAL_MS);
		this.syncNow(true);
	}
	dispose() {
		if (this.disposed) return;
		this.disposed = true;
		this.releaseListeners?.();
		this.releaseListeners = void 0;
		if (this.interval !== void 0) this.options.target.clearInterval(this.interval);
		this.interval = void 0;
		this.listeners.clear();
	}
	syncNow(force = false) {
		if (!this.supported || this.disposed) return Promise.resolve();
		if (this.running !== null) {
			this.queued = true;
			return this.running;
		}
		const run = this.refresh(force).catch((error) => {
			this.options.warn?.("pwa-push: push subscription sync failed", error);
			this.publish({
				...this.snapshot,
				state: this.snapshot.enabled ? "retrying" : "error",
				error: error instanceof Error ? error.message : String(error)
			});
		}).finally(() => {
			this.running = null;
			if (this.queued && !this.disposed) {
				this.queued = false;
				this.syncNow(false);
			}
		});
		this.running = run;
		return run;
	}
	setEnabled = async (next) => {
		if (!this.supported) return;
		if (!next) {
			this.writePreference(false);
			this.publish({
				...this.snapshot,
				preference: false,
				enabled: false
			});
			await this.syncNow(true);
			return;
		}
		let permission = this.currentPermission();
		if (permission === "default") {
			const ctor = this.options.target.Notification;
			if (ctor === void 0) return;
			this.publish({
				...this.snapshot,
				requesting: true
			});
			try {
				permission = await ctor.requestPermission();
			} catch {
				permission = this.currentPermission();
			}
			this.publish({
				...this.snapshot,
				requesting: false,
				permission
			});
		}
		if (permission !== "granted") {
			this.writePreference(false);
			this.publish({
				...this.snapshot,
				preference: false,
				enabled: false
			});
			return;
		}
		this.writePreference(true);
		this.publish({
			...this.snapshot,
			preference: true,
			enabled: true
		});
		await this.syncNow(true);
	};
	testNow = async () => {
		const body = await this.postJson(TEST_PATH, {});
		return {
			sent: isRecord(body) && typeof body.sent === "number" ? body.sent : 0,
			total: isRecord(body) && typeof body.total === "number" ? body.total : 0
		};
	};
	getHostIds = async () => {
		try {
			return (await this.fetchInfo()).hosts.map((host) => host.id);
		} catch {
			return [];
		}
	};
	async refresh(force) {
		const permission = this.currentPermission();
		const preference = this.readPreference();
		const enabled = permission === "granted" && preference;
		const refreshingState = force || this.snapshot.state !== "active" ? "syncing" : this.snapshot.state;
		this.publish({
			...this.snapshot,
			permission,
			preference,
			enabled,
			state: refreshingState
		});
		if (!enabled) {
			await this.removeSubscription();
			const info = await this.fetchInfo().catch(() => void 0);
			if (info !== void 0) await this.migrateLegacyRegistrations(info.publicKey);
			this.publish({
				...this.snapshot,
				permission,
				preference,
				enabled: false,
				state: "inactive",
				subscriptions: info?.subscriptions ?? 0,
				hub: info?.hub ?? false,
				hosts: info?.hosts.length ?? 0
			});
			return;
		}
		const info = await this.fetchInfo();
		if (!info.enabled || info.publicKey === null) {
			this.publish({
				...this.snapshot,
				permission,
				preference,
				enabled,
				state: "error",
				subscriptions: info.subscriptions,
				hub: info.hub,
				hosts: info.hosts.length,
				error: "Push is unavailable on this Host."
			});
			return;
		}
		await this.migrateLegacyRegistrations(info.publicKey);
		const registration = await this.ensureRegistration();
		let existing = await registration.pushManager.getSubscription();
		const publicKey = info.publicKey;
		if (existing !== null && !sameKey(existing, publicKey)) {
			try {
				await this.postJson(UNSUBSCRIBE_PATH, { endpoint: existing.endpoint });
			} catch (error) {
				this.options.warn?.("pwa-push: old subscription removal failed", error);
			}
			await existing.unsubscribe();
			existing = null;
			this.lastSent = void 0;
		}
		if (existing === null) {
			const key = decodeBase64Url(publicKey);
			if (key === void 0) throw new Error("Host VAPID public key is invalid");
			existing = await withTimeout(registration.pushManager.subscribe({
				userVisibleOnly: true,
				applicationServerKey: key
			}), SUBSCRIBE_TIMEOUT_MS, "browser push subscription timed out");
		}
		const subscription = serializeSubscription(existing);
		if (subscription === void 0) throw new Error("browser push subscription is incomplete");
		const locale = this.options.locale.getLocale().active;
		const previous = this.lastSent;
		const unchanged = previous !== void 0 && previous.endpoint === subscription.endpoint && previous.p256dh === subscription.keys.p256dh && previous.auth === subscription.keys.auth && previous.locale === locale;
		if (force || !unchanged || info.subscriptions === 0) {
			await this.postJson(SUBSCRIBE_PATH, {
				subscription,
				locale
			});
			this.lastSent = {
				endpoint: subscription.endpoint,
				p256dh: subscription.keys.p256dh,
				auth: subscription.keys.auth,
				locale
			};
		}
		this.publish({
			...this.snapshot,
			permission,
			preference,
			enabled: true,
			state: "active",
			subscriptions: Math.max(info.subscriptions, 1),
			hub: info.hub,
			hosts: info.hosts.length
		});
	}
	async ensureRegistration() {
		const container = this.options.target.navigator.serviceWorker;
		if (container === void 0) throw new Error("Service Worker support is unavailable");
		let registration = await this.registrationForScope();
		let created = false;
		if (registration === void 0) {
			registration = await container.register(SERVICE_WORKER_PATH, { scope: SERVICE_WORKER_SCOPE });
			if (new URL(registration.scope).pathname !== "/api/pwa-push/") throw new Error("Push Service Worker is not registered for the plugin scope");
			created = true;
		}
		if (created) this.registrationUpdated = true;
		else if (!this.registrationUpdated) {
			this.registrationUpdated = true;
			if (typeof registration.update === "function") try {
				Promise.resolve(registration.update()).catch(() => {});
			} catch {}
		}
		await waitForActive(registration, ACTIVE_TIMEOUT_MS);
		return registration;
	}
	async registrationForScope() {
		const container = this.options.target.navigator.serviceWorker;
		if (container === void 0) return void 0;
		try {
			const registration = await container.getRegistration(SERVICE_WORKER_SCOPE);
			if (registration === void 0 || registration === null) return void 0;
			if (new URL(registration.scope).pathname !== "/api/pwa-push/") return void 0;
			return registration;
		} catch (error) {
			this.options.warn?.("pwa-push: push registration lookup failed", error);
			return;
		}
	}
	async removeHostSubscription(subscription) {
		try {
			await this.postJson(UNSUBSCRIBE_PATH, { endpoint: subscription.endpoint });
		} catch (error) {
			this.options.warn?.("pwa-push: Host subscription removal failed", error);
		}
		try {
			await subscription.unsubscribe();
		} catch {}
		this.lastSent = void 0;
	}
	async removeSubscription() {
		const registration = await this.registrationForScope();
		if (registration === void 0) return;
		const pushManager = registration.pushManager;
		if (pushManager === void 0 || typeof pushManager.getSubscription !== "function") return;
		let subscription;
		try {
			subscription = await pushManager.getSubscription();
		} catch (error) {
			this.options.warn?.("pwa-push: push subscription lookup failed", error);
			return;
		}
		if (subscription === null) return;
		await this.removeHostSubscription(subscription);
	}
	async migrateLegacyRegistrations(publicKey) {
		if (publicKey === null || this.migratedKey === publicKey) return;
		const container = this.options.target.navigator.serviceWorker;
		if (container === void 0 || typeof container.getRegistrations !== "function") {
			this.migratedKey = publicKey;
			return;
		}
		let registrations;
		try {
			registrations = await container.getRegistrations();
		} catch (error) {
			this.options.warn?.("pwa-push: legacy registration inspection failed", error);
			return;
		}
		this.migratedKey = publicKey;
		for (const registration of registrations) try {
			const pathname = new URL(registration.scope).pathname;
			if (pathname.startsWith("/api/pwa-push/") && pathname !== "/api/pwa-push/") {
				const pushManager = registration.pushManager;
				const subscription = pushManager === void 0 ? null : await pushManager.getSubscription();
				if (subscription !== null) await this.removeHostSubscription(subscription);
				await registration.unregister();
				continue;
			}
			if (pathname !== "/") continue;
			const pushManager = registration.pushManager;
			if (pushManager === void 0) continue;
			const subscription = await pushManager.getSubscription();
			if (subscription === null || !sameKey(subscription, publicKey)) continue;
			await this.removeHostSubscription(subscription);
		} catch (error) {
			this.options.warn?.("pwa-push: legacy subscription cleanup failed", error);
		}
	}
	async fetchInfo() {
		const response = await this.options.target.fetch(INFO_PATH, {
			method: "GET",
			credentials: "same-origin",
			cache: "no-store",
			headers: { accept: "application/json" },
			signal: AbortSignal.timeout(INFO_TIMEOUT_MS)
		});
		if (!response.ok) throw new Error(`push info request failed (${response.status})`);
		const body = await response.json();
		if (!isRecord(body) || typeof body.enabled !== "boolean" || typeof body.hub !== "boolean" || typeof body.subscriptions !== "number" || !Array.isArray(body.hosts)) throw new Error("push info response is malformed");
		const publicKey = typeof body.publicKey === "string" && body.publicKey !== "" ? body.publicKey : null;
		const hosts = body.hosts.filter((host) => isRecord(host) && typeof host.id === "string" && typeof host.name === "string");
		return {
			enabled: body.enabled,
			publicKey,
			...body.reason === "unavailable" ? { reason: "unavailable" } : {},
			subscriptions: body.subscriptions,
			hub: body.hub,
			hosts
		};
	}
	async postJson(path, body) {
		const response = await this.options.target.fetch(path, {
			method: "POST",
			credentials: "same-origin",
			cache: "no-store",
			headers: {
				"content-type": "application/json",
				accept: "application/json"
			},
			body: JSON.stringify(body),
			signal: AbortSignal.timeout(INFO_TIMEOUT_MS)
		});
		const parsed = await response.json().catch(() => void 0);
		if (!response.ok || isRecord(parsed) && parsed.ok === false) {
			const detail = isRecord(parsed) && typeof parsed.error === "string" ? parsed.error : `HTTP ${response.status}`;
			throw new Error(detail);
		}
		return parsed;
	}
	currentPermission() {
		return this.options.target.Notification?.permission ?? "unsupported";
	}
	readPreference() {
		return tryStorageGet(this.storage, PREFERENCE_KEY) === "1";
	}
	writePreference(value) {
		tryStorageSet(this.storage, PREFERENCE_KEY, value ? "1" : "0");
	}
};

// src/client/row.tsx
const rowStyle = {
	display: "flex",
	alignItems: "center",
	justifyContent: "space-between",
	gap: "24px",
	padding: "16px 0",
	borderBottom: "0.5px solid var(--dsw-alias-border-l2)"
};
const textStyle = { minWidth: 0 };
const titleStyle = {
	fontSize: "14px",
	lineHeight: "20px"
};
const descriptionStyle = {
	marginTop: "4px",
	color: "var(--dsw-alias-label-secondary)",
	fontSize: "12px",
	lineHeight: "18px"
};
const hintStyle = {
	marginTop: "4px",
	color: "var(--dsw-alias-label-secondary)",
	fontSize: "12px",
	lineHeight: "18px"
};
const errorStyle = {
	marginTop: "4px",
	color: "var(--dsw-alias-label-error)",
	fontSize: "12px",
	lineHeight: "18px"
};
const buttonStyle = {
	marginTop: "8px",
	border: "0.5px solid var(--dsw-alias-border-l2)",
	borderRadius: "6px",
	padding: "4px 10px",
	background: "transparent",
	color: "inherit",
	font: "inherit",
	fontSize: "12px",
	cursor: "pointer"
};
const switchStyle = {
	boxSizing: "border-box",
	position: "relative",
	flex: "0 0 auto",
	width: "36px",
	height: "20px",
	padding: "2px",
	border: 0,
	borderRadius: "999px",
	cursor: "pointer"
};
const thumbStyle = {
	display: "block",
	width: "16px",
	height: "16px",
	borderRadius: "50%",
	background: "var(--dsw-alias-label-primary-foreground)",
	transition: "transform 120ms ease"
};
function Switch({ checked, disabled, label, onChange }) {
	return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
		type: "button",
		role: "switch",
		"aria-checked": checked,
		"aria-label": label,
		disabled,
		className: "dsh-pwa-push-switch",
		style: {
			...switchStyle,
			background: checked ? "var(--dsw-alias-brand-primary)" : "var(--dsw-alias-border-l3)",
			opacity: disabled ? .5 : 1,
			cursor: disabled ? "default" : "pointer"
		},
		onClick: () => {
			onChange(!checked);
		},
		children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { style: {
			...thumbStyle,
			transform: checked ? "translateX(16px)" : "none"
		} })
	});
}
function PushRow({ t, getSnapshot, subscribe, setEnabled, testNow }) {
	const snapshot = (0, react.useSyncExternalStore)(subscribe, getSnapshot);
	const [testState, setTestState] = (0, react.useState)("idle");
	const changeEnabled = (0, react.useCallback)((next) => {
		setTestState("idle");
		setEnabled(next);
	}, [setEnabled]);
	(0, react.useEffect)(() => {
		if (snapshot.state !== "active") setTestState("idle");
	}, [snapshot.state]);
	const sendTest = (0, react.useCallback)(() => {
		setTestState("testing");
		testNow().then(({ sent, total }) => {
			setTestState(testOutcomeFor({
				sent,
				total
			}));
		}, () => {
			setTestState("failed");
		});
	}, [testNow]);
	const checked = snapshot.preference && snapshot.permission === "granted";
	const disabled = !snapshot.supported || snapshot.requesting || snapshot.permission === "denied";
	const hints = [];
	if (!snapshot.supported) {
		if (!snapshot.installHint) hints.push({
			text: t("settings.unsupported"),
			error: true
		});
	} else if (snapshot.permission === "denied") hints.push({
		text: t("settings.blocked"),
		error: true
	});
	else if (snapshot.state === "active") {
		hints.push({
			text: t("settings.active"),
			error: false
		});
		if (snapshot.hub && snapshot.hosts > 0) hints.push({
			text: `${t("settings.remoteHosts")} (${snapshot.hosts})`,
			error: false
		});
		if (snapshot.subscriptions > 1) hints.push({
			text: `${t("settings.devices")} (${snapshot.subscriptions})`,
			error: false
		});
	} else if (snapshot.state === "syncing") hints.push({
		text: t("settings.syncing"),
		error: false
	});
	else if (snapshot.state === "retrying") hints.push({
		text: t("settings.retrying"),
		error: false
	});
	else if (snapshot.state === "error") hints.push({
		text: t("settings.error"),
		error: true
	});
	else if (snapshot.permission === "default") hints.push({
		text: t("settings.permission"),
		error: false
	});
	else if (!snapshot.preference) hints.push({
		text: t("settings.inactive"),
		error: false
	});
	if (snapshot.installHint) hints.push({
		text: t("settings.install"),
		error: false
	});
	if (testState === "sent") hints.push({
		text: t("settings.testSent"),
		error: false
	});
	if (testState === "partial") hints.push({
		text: t("settings.testPartial"),
		error: false
	});
	if (testState === "none") hints.push({
		text: t("settings.testNone"),
		error: false
	});
	if (testState === "failed") hints.push({
		text: t("settings.testFailed"),
		error: true
	});
	return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
		style: rowStyle,
		children: [
			/* @__PURE__ */ (0, react_jsx_runtime.jsx)("style", { children: ".dsh-pwa-push-switch:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: 2px; }" }),
			/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				style: textStyle,
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						style: titleStyle,
						children: t("settings.title")
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						style: descriptionStyle,
						children: t("settings.description")
					}),
					hints.map((hint, index) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						style: hint.error ? errorStyle : hintStyle,
						role: hint.error ? "alert" : void 0,
						children: hint.text
					}, index)),
					snapshot.state === "active" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						type: "button",
						style: buttonStyle,
						disabled: testState === "testing",
						onClick: sendTest,
						children: testState === "testing" ? t("settings.testing") : t("settings.test")
					})
				]
			}),
			/* @__PURE__ */ (0, react_jsx_runtime.jsx)(Switch, {
				checked,
				disabled,
				label: t("settings.title"),
				onChange: changeEnabled
			})
		]
	});
}

// src/client/index.ts
const inject = [
	"slots",
	"locale",
	"sessions",
	"uiWorkspace"
];
function isEmbeddedCarrier() {
	const globals = globalThis;
	return globals.dshDesktop !== void 0 || globals.__DSH_LIVESHARE_VIEWER__ !== void 0;
}
function apply(ctx) {
	if (typeof window === "undefined" || isEmbeddedCarrier()) return;
	ctx.effect(() => {
		const disposeEn = ctx.locale.register(NS, "en", en);
		const disposeJa = ctx.locale.register(NS, "ja", ja);
		return () => {
			disposeJa();
			disposeEn();
		};
	}, "pwa-push: dictionaries");
	const controller = new PushSync({
		target: window,
		locale: ctx.locale,
		warn: (message, error) => {
			console.warn(message, error);
		}
	});
	ctx.effect(() => {
		controller.start();
		return () => {
			controller.dispose();
		};
	}, "pwa-push: push subscription");
	ctx.effect(() => installNotificationClicks(window, {
		sessions: ctx.sessions,
		openSession: (sessionId) => {
			ctx.uiWorkspace.openSession(sessionId);
		},
		getHostIds: () => controller.getHostIds()
	}), "pwa-push: notification clicks");
	ctx.effect(() => installVisibilityResponder(window, ctx.sessions), "pwa-push: notification visibility");
	ctx.slots.inject("settings.general.group.notifications.item", () => ctx.slots.register({
		name: "settings.general.group.notifications.item",
		id: "pwa-push",
		order: 0,
		locale: NS,
		inject: () => ({
			getSnapshot: controller.getSnapshot,
			subscribe: controller.subscribe,
			setEnabled: controller.setEnabled,
			testNow: controller.testNow
		})
	}, PushRow));
}

exports.apply = apply;
exports.inject = inject;
    return module.exports;
  },
});
