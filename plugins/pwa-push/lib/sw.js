(function(exports) {

Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });
// src/shared.ts
	function isRecord(value) {
		return typeof value === "object" && value !== null && !Array.isArray(value);
	}

// src/sw.ts
	const VISIBILITY_TIMEOUT_MS = 1e3;
	const VISIBILITY_QUERY_TYPE = "dsh:session-visibility-query";
	const VISIBILITY_RESPONSE_TYPE = "dsh:session-visibility";
	const NOTIFICATION_OPEN_TYPE = "dsh:session-notification";
	const SUBSCRIPTION_CHANGED_TYPE = "dsh:push-subscription-changed";
	/** Parse one push payload and drop anything that cannot become a notification. */
	function parsePushPayload(raw) {
		if (!isRecord(raw)) return void 0;
		const title = typeof raw.title === "string" ? raw.title : "";
		const body = typeof raw.body === "string" ? raw.body : "";
		if (title === "" || body === "") return void 0;
		const sessionId = typeof raw.sessionId === "string" ? raw.sessionId : "";
		return {
			sessionId,
			title,
			body,
			tag: typeof raw.tag === "string" && raw.tag !== "" ? raw.tag : sessionId === "" ? "dsh-session" : `dsh-session-${sessionId}`,
			test: raw.test === true
		};
	}
	function parsePushEventData(data) {
		if (data === null || data === void 0) return void 0;
		let raw;
		try {
			raw = data.json();
		} catch {
			return;
		}
		return parsePushPayload(raw);
	}
	function notificationOptionsFor(payload, origin) {
		const icon = new URL("/icon-192.png", origin).href;
		return {
			body: payload.body,
			tag: payload.tag,
			renotify: true,
			icon,
			badge: icon,
			data: {
				sessionId: payload.sessionId,
				test: payload.test
			}
		};
	}
	function sameOrigin(client, origin) {
		try {
			return new URL(client.url).origin === origin;
		} catch {
			return false;
		}
	}
	async function windowClients(scope) {
		try {
			const clients = await scope.clients.matchAll({
				type: "window",
				includeUncontrolled: true
			});
			return Array.isArray(clients) ? clients : [];
		} catch {
			return [];
		}
	}
	/**
	* Ask visible and focused same-origin windows whether they are showing the session.
	* Suppresses only on an explicit visible:true answer within the timeout.
	*/
	function querySessionVisibility(clients, sessionId, options) {
		const targets = clients.filter((client) => sameOrigin(client, options.origin) && client.visibilityState === "visible" && client.focused === true && typeof client.postMessage === "function");
		if (targets.length === 0 || sessionId === "") return Promise.resolve(false);
		const timeoutMs = options.timeoutMs ?? VISIBILITY_TIMEOUT_MS;
		return new Promise((resolve) => {
			let settled = false;
			let remaining = targets.length;
			const channels = [];
			let timer;
			const finish = (visible) => {
				if (settled) return;
				settled = true;
				if (timer !== void 0) clearTimeout(timer);
				for (const port of channels) {
					port.onmessage = null;
					try {
						port.close();
					} catch {}
				}
				resolve(visible);
			};
			timer = setTimeout(() => {
				finish(false);
			}, timeoutMs);
			for (const client of targets) {
				let channel;
				try {
					channel = new MessageChannel();
				} catch {
					remaining -= 1;
					continue;
				}
				const port = channel.port1;
				channels.push(port);
				let answered = false;
				port.onmessage = (event) => {
					if (settled || answered) return;
					answered = true;
					remaining -= 1;
					const data = event.data;
					if (isRecord(data) && data.type === VISIBILITY_RESPONSE_TYPE && data.sessionId === sessionId && data.visible === true) {
						finish(true);
						return;
					}
					if (remaining <= 0) finish(false);
				};
				try {
					client.postMessage?.({
						type: VISIBILITY_QUERY_TYPE,
						sessionId
					}, [channel.port2]);
				} catch {
					answered = true;
					remaining -= 1;
					port.onmessage = null;
					try {
						port.close();
					} catch {}
				}
			}
			if (remaining <= 0) finish(false);
		});
	}
	function handlePushEvent(event, scope, options = {}) {
		const payload = parsePushEventData(event.data);
		if (payload === void 0) {
			event.waitUntil(Promise.resolve());
			return;
		}
		const task = (async () => {
			if (await querySessionVisibility(await windowClients(scope), payload.sessionId, {
				origin: scope.location.origin,
				timeoutMs: options.visibilityTimeoutMs ?? VISIBILITY_TIMEOUT_MS
			})) return;
			await scope.registration.showNotification(payload.title, notificationOptionsFor(payload, scope.location.origin));
		})().catch(() => {});
		event.waitUntil(task);
	}
	function handleNotificationClick(event, scope) {
		try {
			event.notification.close();
		} catch {}
		const data = event.notification.data;
		const sessionId = isRecord(data) && typeof data.sessionId === "string" ? data.sessionId : "";
		const test = isRecord(data) && data.test === true;
		const task = (async () => {
			const origin = scope.location.origin;
			const clients = (await windowClients(scope)).filter((client) => sameOrigin(client, origin));
			const target = clients.find((client) => client.focused === true) ?? clients[0];
			if (target !== void 0) {
				try {
					await target.focus?.();
				} catch {}
				if (sessionId !== "" && !test) try {
					target.postMessage?.({
						type: NOTIFICATION_OPEN_TYPE,
						sessionId
					});
				} catch {}
				return;
			}
			const url = new URL("/", origin);
			if (sessionId !== "" && !test) url.hash = `session=${encodeURIComponent(sessionId)}`;
			try {
				await scope.clients.openWindow(url.href);
			} catch {}
		})().catch(() => {});
		event.waitUntil(task);
	}
	function handlePushSubscriptionChange(event, scope) {
		const task = (async () => {
			if (event.newSubscription === null || event.newSubscription === void 0) {
				const options = event.oldSubscription?.options;
				const key = options?.applicationServerKey;
				if (key !== null && key !== void 0) {
					const pushManager = scope.registration.pushManager;
					if (pushManager !== void 0) try {
						await pushManager.subscribe(options);
					} catch {}
				}
			}
			const origin = scope.location.origin;
			for (const client of await windowClients(scope)) {
				if (!sameOrigin(client, origin)) continue;
				try {
					client.postMessage?.({ type: SUBSCRIPTION_CHANGED_TYPE });
				} catch {}
			}
		})().catch(() => {});
		event.waitUntil(task);
	}
	function installServiceWorkerListeners(scope, options = {}) {
		scope.addEventListener("install", (event) => {
			event.waitUntil(scope.skipWaiting());
		});
		scope.addEventListener("activate", (event) => {
			event.waitUntil(scope.clients.claim());
		});
		scope.addEventListener("push", (event) => {
			handlePushEvent(event, scope, options);
		});
		scope.addEventListener("notificationclick", (event) => {
			handleNotificationClick(event, scope);
		});
		scope.addEventListener("pushsubscriptionchange", (event) => {
			handlePushSubscriptionChange(event, scope);
		});
	}
	/** Detect a real worker global by the capabilities the listeners rely on. */
	function isServiceWorkerScope(value) {
		if (!isRecord(value)) return false;
		const { registration, clients, skipWaiting, addEventListener } = value;
		return isRecord(registration) && typeof registration.showNotification === "function" && isRecord(clients) && typeof clients.matchAll === "function" && typeof skipWaiting === "function" && typeof addEventListener === "function";
	}
	const workerGlobal = globalThis;
	if (isServiceWorkerScope(workerGlobal)) installServiceWorkerListeners(workerGlobal);

exports.handleNotificationClick = handleNotificationClick;
exports.handlePushEvent = handlePushEvent;
exports.handlePushSubscriptionChange = handlePushSubscriptionChange;
exports.installServiceWorkerListeners = installServiceWorkerListeners;
exports.isServiceWorkerScope = isServiceWorkerScope;
exports.notificationOptionsFor = notificationOptionsFor;
exports.parsePushEventData = parsePushEventData;
exports.parsePushPayload = parsePushPayload;
exports.querySessionVisibility = querySessionVisibility;
return exports;
})({});