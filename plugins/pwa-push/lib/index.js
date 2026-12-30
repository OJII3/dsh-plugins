import { basename } from "node:path";
import { createCipheriv, createECDH, createHash, createPrivateKey, hkdfSync, randomBytes, randomUUID, sign } from "node:crypto";

// src/shared.ts
const INFO_PATH = "/api/pwa-push/info";
const SUBSCRIBE_PATH = "/api/pwa-push/subscribe";
const UNSUBSCRIBE_PATH = "/api/pwa-push/unsubscribe";
const TEST_PATH = "/api/pwa-push/test";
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

// src/hub.ts
/** Hub-side remote turn and input-request observation for push notifications. */
const SUMMARY_TTL_MS = 3e4;
const RECONCILE_INTERVAL_MS = 6e4;
const SEEN_INPUT_TTL_MS = 6e5;
const LIST_TIMEOUT_MS = 1e4;
function sleep(ms, signal) {
	if (signal.aborted) return Promise.resolve();
	return new Promise((resolve) => {
		const timer = setTimeout(done, ms);
		function done() {
			clearTimeout(timer);
			signal.removeEventListener("abort", done);
			resolve();
		}
		signal.addEventListener("abort", done, { once: true });
	});
}
function parseSessionInfo(row) {
	if (!isRecord(row)) return void 0;
	const sessionId = typeof row.sessionId === "string" ? row.sessionId : "";
	if (sessionId === "") return void 0;
	const origin = typeof row.origin === "string" ? row.origin : void 0;
	const cwd = typeof row.cwd === "string" && row.cwd !== "" ? row.cwd : void 0;
	const projections = isRecord(row.projections) ? row.projections : void 0;
	const values = projections !== void 0 && isRecord(projections.values) ? projections.values : void 0;
	const title = values !== void 0 && typeof values.title === "string" && values.title.trim() !== "" ? values.title.trim() : void 0;
	return {
		sessionId,
		info: {
			...origin === void 0 ? {} : { origin },
			blank: row.blank === true,
			...title === void 0 ? {} : { title },
			...cwd === void 0 ? {} : { cwd }
		}
	};
}
/** Watches remote Session completions and pending inputs while the hub Host runs. */
var HubNotificationBridge = class {
	options;
	watchers = /* @__PURE__ */ new Map();
	inputTimers = /* @__PURE__ */ new Map();
	seenInputs = /* @__PURE__ */ new Map();
	cancelledInputs = /* @__PURE__ */ new Set();
	summaries = /* @__PURE__ */ new Map();
	watcherErrors = /* @__PURE__ */ new Map();
	stopCompleted;
	stopInvalidate;
	interval;
	stopped = false;
	constructor(options) {
		this.options = options;
	}
	start() {
		if (this.stopped) return;
		this.stopCompleted = this.options.hub.onSessionCompleted?.((completion) => {
			this.onCompleted(completion);
		});
		this.stopInvalidate = this.options.hub.onInvalidate?.(() => {
			this.summaries.clear();
			this.reconcile();
		});
		this.interval = setInterval(() => {
			this.reconcile();
		}, RECONCILE_INTERVAL_MS);
		this.interval.unref?.();
		const refresh = this.options.hub.refreshHosts?.();
		if (refresh !== void 0) refresh.then(() => this.reconcile(), () => this.reconcile());
		else this.reconcile();
	}
	stop() {
		if (this.stopped) return;
		this.stopped = true;
		if (this.interval !== void 0) clearInterval(this.interval);
		this.interval = void 0;
		this.stopCompleted?.();
		this.stopCompleted = void 0;
		this.stopInvalidate?.();
		this.stopInvalidate = void 0;
		for (const hostId of [...this.watchers.keys()]) this.stopWatcher(hostId);
		for (const timer of this.inputTimers.values()) clearTimeout(timer);
		this.inputTimers.clear();
		this.seenInputs.clear();
		this.cancelledInputs.clear();
		this.summaries.clear();
		this.watcherErrors.clear();
	}
	async reconcile() {
		if (this.stopped) return;
		const hosts = new Set(this.options.hub.hosts().map((host) => host.id));
		for (const hostId of [...this.watchers.keys()]) if (!hosts.has(hostId)) this.stopWatcher(hostId);
		for (const hostId of hosts) if (!this.watchers.has(hostId)) this.startWatcher(hostId);
		this.pruneSeen();
	}
	startWatcher(hostId) {
		if (this.stopped || this.watchers.has(hostId)) return;
		const entry = {
			controller: new AbortController(),
			stream: null,
			stopped: false
		};
		this.watchers.set(hostId, entry);
		this.runWatcher(hostId, entry);
	}
	stopWatcher(hostId) {
		const entry = this.watchers.get(hostId);
		if (entry === void 0) return;
		entry.stopped = true;
		entry.controller.abort();
		try {
			entry.stream?.cancel();
		} catch {}
		this.watchers.delete(hostId);
	}
	async runWatcher(hostId, entry) {
		let attempt = 0;
		while (!entry.stopped && !this.stopped) {
			const remote = this.options.hub.remote(hostId);
			if (remote === null) break;
			let stream;
			try {
				stream = await remote.openEvents(randomUUID(), entry.controller.signal);
				if (entry.stopped || this.stopped) {
					try {
						stream.cancel();
					} catch {}
					break;
				}
				entry.stream = stream;
				attempt = 0;
				this.watcherErrors.delete(hostId);
				await new Promise((resolve) => {
					let settled = false;
					const finish = () => {
						if (settled) return;
						settled = true;
						resolve();
					};
					stream?.on("item", (value) => {
						this.onEventFrame(hostId, value);
					});
					stream?.on("error", finish);
					stream?.on("end", finish);
					stream?.on("close", finish);
					entry.controller.signal.addEventListener("abort", finish, { once: true });
				});
			} catch (error) {
				if (entry.stopped || this.stopped) break;
				const message = error instanceof Error ? error.name : "event stream failed";
				if (this.watcherErrors.get(hostId) !== message) {
					this.watcherErrors.set(hostId, message);
					this.options.logger.warn(`pwa-push: remote input watcher for ${hostId} failed (${message})`);
				}
			} finally {
				if (entry.stream === stream) entry.stream = null;
				try {
					stream?.cancel();
				} catch {}
			}
			if (entry.stopped || this.stopped) break;
			attempt = Math.min(attempt + 1, 5);
			await sleep(Math.min(3e4, 2e3 * 2 ** (attempt - 1)), entry.controller.signal);
		}
		if (this.watchers.get(hostId) === entry) this.watchers.delete(hostId);
	}
	onEventFrame(hostId, value) {
		if (this.stopped || !isRecord(value) || typeof value.type !== "string") return;
		if (value.type === "cancel") {
			if (typeof value.eventId !== "string") return;
			const key = `${hostId}:${value.eventId}`;
			this.cancelledInputs.add(key);
			const timer = this.inputTimers.get(key);
			if (timer !== void 0) {
				clearTimeout(timer);
				this.inputTimers.delete(key);
			}
			return;
		}
		if (value.type !== "waterfall") return;
		if (value.event !== "approval/request" && value.event !== "user-questions/request") return;
		if (typeof value.eventId !== "string" || value.eventId === "") return;
		if (typeof value.agentId !== "string" || value.agentId === "") return;
		const key = `${hostId}:${value.eventId}`;
		if (this.seenInputs.has(key)) return;
		if (this.cancelledInputs.has(key)) return;
		this.seenInputs.set(key, Date.now());
		const kind = value.event === "approval/request" ? "approval" : "question";
		this.scheduleInput(hostId, value.agentId, key, kind);
	}
	async scheduleInput(hostId, sessionId, key, kind) {
		const info = await this.summaryFor(hostId, sessionId);
		if (info === void 0 || info.origin === "subagent" || info.blank || this.stopped) return;
		if (this.cancelledInputs.has(key)) return;
		const virtual = virtualSessionId(hostId, sessionId);
		if (virtual === "") return;
		const timer = setTimeout(() => {
			this.inputTimers.delete(key);
			if (this.stopped) return;
			this.options.notify({
				sessionId: virtual,
				sessionTitle: this.titleOf(info),
				event: {
					kind: "input",
					interactionKind: kind
				}
			});
		}, this.options.inputDelayMs);
		this.inputTimers.set(key, timer);
	}
	async onCompleted(completion) {
		if (this.stopped) return;
		const info = await this.summaryFor(completion.hostId, completion.sessionId);
		if (info === void 0 || info.origin === "subagent" || info.blank || this.stopped) return;
		const virtual = virtualSessionId(completion.hostId, completion.sessionId);
		if (virtual === "") return;
		this.options.notify({
			sessionId: virtual,
			sessionTitle: this.titleOf(info),
			event: {
				kind: "turn",
				failed: completion.failed
			}
		});
	}
	async summaryFor(hostId, sessionId) {
		if (this.stopped) return void 0;
		let cache = this.summaries.get(hostId);
		if (cache === void 0 || Date.now() - cache.at > SUMMARY_TTL_MS) cache = await this.loadSummaries(hostId);
		if (cache === void 0) return void 0;
		if (cache.sessions.has(sessionId)) return cache.sessions.get(sessionId);
		return (await this.loadSummaries(hostId))?.sessions.get(sessionId);
	}
	async loadSummaries(hostId) {
		const remote = this.options.hub.remote(hostId);
		if (remote === null) return void 0;
		try {
			const rows = await remote.listSessions(AbortSignal.timeout(LIST_TIMEOUT_MS));
			const sessions = /* @__PURE__ */ new Map();
			for (const row of rows) {
				const parsed = parseSessionInfo(row);
				if (parsed !== void 0) sessions.set(parsed.sessionId, parsed.info);
			}
			const cache = {
				at: Date.now(),
				sessions
			};
			this.summaries.set(hostId, cache);
			return cache;
		} catch (error) {
			this.options.logger.warn(`pwa-push: could not read sessions for ${hostId} (${error instanceof Error ? error.name : "unknown"})`);
			return;
		}
	}
	titleOf(info) {
		if (info.title !== void 0 && info.title !== "") return info.title;
		if (info.cwd !== void 0 && info.cwd !== "") {
			const base = basename(info.cwd);
			if (base !== "") return base;
		}
	}
	pruneSeen() {
		const cutoff = Date.now() - SEEN_INPUT_TTL_MS;
		for (const [key, at] of this.seenInputs) if (at < cutoff) {
			this.seenInputs.delete(key);
			this.cancelledInputs.delete(key);
		}
	}
};

// src/web-push.ts
/** Minimal RFC 8030/8291/8292 Web Push sender built on Node crypto. */
function base64Url(bytes) {
	return Buffer.from(bytes).toString("base64url");
}
/** Generate a P-256 VAPID key pair in the base64url form expected by PushManager. */
function generateVapidKeys() {
	const ecdh = createECDH("prime256v1");
	ecdh.generateKeys();
	return {
		publicKey: base64Url(ecdh.getPublicKey()),
		privateKey: base64Url(ecdh.getPrivateKey())
	};
}
/** Build the VAPID authorization JWT for one push endpoint. */
function vapidJwt(endpoint, subject, keys) {
	const now = Math.floor(Date.now() / 1e3);
	const input = `${base64Url(Buffer.from(JSON.stringify({
		typ: "JWT",
		alg: "ES256"
	})))}.${base64Url(Buffer.from(JSON.stringify({
		iat: now,
		exp: now + 43200,
		aud: new URL(endpoint).origin,
		sub: subject
	})))}`;
	const publicKey = Buffer.from(keys.publicKey, "base64url");
	const privateKey = createPrivateKey({
		format: "jwk",
		key: {
			kty: "EC",
			crv: "P-256",
			x: base64Url(publicKey.subarray(1, 33)),
			y: base64Url(publicKey.subarray(33, 65)),
			d: keys.privateKey
		}
	});
	return `${input}.${base64Url(sign("sha256", Buffer.from(input), {
		key: privateKey,
		dsaEncoding: "ieee-p1363"
	}))}`;
}
/** Encrypt one JSON payload for a browser subscription using RFC 8291 aes128gcm. */
function encryptPayload(plaintext, subscription) {
	const userAgentPublic = Buffer.from(subscription.keys.p256dh, "base64url");
	const authSecret = Buffer.from(subscription.keys.auth, "base64url");
	const ephemeral = createECDH("prime256v1");
	ephemeral.generateKeys();
	const applicationPublic = ephemeral.getPublicKey();
	const sharedSecret = ephemeral.computeSecret(userAgentPublic);
	const keyInfo = Buffer.concat([
		Buffer.from("WebPush: info\0"),
		userAgentPublic,
		applicationPublic
	]);
	const ikm = Buffer.from(hkdfSync("sha256", sharedSecret, authSecret, keyInfo, 32));
	const salt = randomBytes(16);
	const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
	const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
	const plain = Buffer.concat([Buffer.from(plaintext, "utf8"), Buffer.from([2])]);
	const cipher = createCipheriv("aes-128-gcm", cek, nonce);
	const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
	const header = Buffer.concat([
		salt,
		Buffer.from([
			0,
			0,
			16,
			0
		]),
		Buffer.from([65]),
		applicationPublic
	]);
	return Buffer.concat([
		header,
		ciphertext,
		cipher.getAuthTag()
	]);
}
/** Send one encrypted payload to one browser subscription. */
async function sendPush(subscription, payload, keys, subject, ttlSeconds, timeoutMs, fetchImpl = fetch) {
	const body = encryptPayload(payload, subscription);
	let response;
	try {
		response = await fetchImpl(subscription.endpoint, {
			method: "POST",
			headers: {
				authorization: `vapid t=${vapidJwt(subscription.endpoint, subject, keys)}, k=${keys.publicKey}`,
				"content-encoding": "aes128gcm",
				ttl: String(ttlSeconds),
				urgency: "normal",
				"content-type": "application/octet-stream"
			},
			body: Uint8Array.from(body),
			redirect: "error",
			signal: AbortSignal.timeout(timeoutMs)
		});
	} catch (error) {
		return {
			ok: false,
			error: error instanceof Error ? error.name : "request failed"
		};
	}
	if (response.status === 201 || response.status === 202) {
		try {
			await response.body?.cancel();
		} catch {}
		return {
			ok: true,
			status: response.status
		};
	}
	try {
		await response.body?.cancel();
	} catch {}
	return {
		ok: false,
		status: response.status,
		error: `push service returned ${response.status}`
	};
}

// src/notify.ts
/** Builds localized notification payloads and delivers them through Web Push. */
const COPY = {
	en: {
		turnCompleted: "Turn completed",
		turnFailed: "Turn failed",
		approval: "Approval requested",
		question: "Question waiting",
		input: "Input requested",
		test: "Test notification",
		fallbackTitle: "DeepSeek Harness"
	},
	ja: {
		turnCompleted: "ターンが完了しました",
		turnFailed: "ターンが失敗しました",
		approval: "承認が求められています",
		question: "回答が求められています",
		input: "入力が求められています",
		test: "テスト通知",
		fallbackTitle: "DeepSeek Harness"
	},
	zh: {
		turnCompleted: "回合已完成",
		turnFailed: "回合失败",
		approval: "请求批准",
		question: "等待回答",
		input: "请求输入",
		test: "测试通知",
		fallbackTitle: "DeepSeek Harness"
	}
};
const MAX_PUSH_PAYLOAD_BYTES = 3993;
const MAX_TAG_BYTES = 128;
function copyFor(locale) {
	const language = locale.toLowerCase().split("-")[0];
	if (language === "ja") return COPY.ja;
	if (language === "zh") return COPY.zh;
	return COPY.en;
}
function truncateUtf8(text, maxBytes) {
	if (maxBytes <= 0) return "";
	if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
	let retained = "";
	let bytes = 0;
	for (const character of text) {
		const size = Buffer.byteLength(character, "utf8");
		if (bytes + size > maxBytes) break;
		retained += character;
		bytes += size;
	}
	return retained;
}
function tagFor(sessionId) {
	const plain = `dsh-session-${sessionId}`;
	if (Buffer.byteLength(plain, "utf8") <= MAX_TAG_BYTES) return plain;
	return `dsh-session-${createHash("sha256").update(sessionId).digest("base64url").slice(0, 32)}`;
}
function bodyFor(event, copy) {
	if (event.kind === "turn") return event.failed ? copy.turnFailed : copy.turnCompleted;
	if (event.kind === "test") return copy.test;
	if (event.interactionKind === "approval") return copy.approval;
	if (event.interactionKind === "question") return copy.question;
	return copy.input;
}
/** Build one Web Push JSON payload within the 3993-byte plaintext limit. */
function buildPayload(draft, locale, titleMaxBytes) {
	const copy = copyFor(locale);
	const body = bodyFor(draft.event, copy);
	const sessionId = draft.sessionId;
	const tag = tagFor(sessionId);
	const fallbackTitle = copy.fallbackTitle;
	let titleSource = draft.sessionTitle?.trim() ?? "";
	if (titleSource === "") titleSource = fallbackTitle;
	const titleBudget = Math.max(1, Math.min(titleMaxBytes, MAX_PUSH_PAYLOAD_BYTES));
	let title = truncateUtf8(titleSource, titleBudget);
	if (title === "") title = truncateUtf8(fallbackTitle, titleBudget);
	let payload = {
		version: 1,
		sessionId,
		title,
		body,
		tag
	};
	let json = JSON.stringify(payload);
	while (Buffer.byteLength(json, "utf8") > MAX_PUSH_PAYLOAD_BYTES && title.length > 0) {
		title = truncateUtf8(title, Math.max(0, Buffer.byteLength(title, "utf8") - 8));
		payload = {
			...payload,
			title
		};
		json = JSON.stringify(payload);
	}
	return Buffer.byteLength(json, "utf8") > MAX_PUSH_PAYLOAD_BYTES ? void 0 : json;
}
/** Delivers notification drafts to every stored browser subscription. */
var NotificationService = class {
	options;
	pending = /* @__PURE__ */ new Set();
	closing = false;
	constructor(options) {
		this.options = options;
	}
	async deliver(draft) {
		if (this.closing) return 0;
		let keys;
		let subscriptions;
		try {
			keys = await this.options.vapid.loadOrCreate(generateVapidKeys);
			subscriptions = await this.options.store.load();
		} catch (error) {
			this.options.logger.warn(`pwa-push: push storage is unavailable (${error instanceof Error ? error.name : "unknown"})`);
			return 0;
		}
		if (subscriptions.length === 0) return 0;
		const send = this.options.send ?? sendPush;
		const dead = [];
		let sent = 0;
		await Promise.all(subscriptions.map(async (subscription) => {
			const payload = buildPayload(draft, subscription.locale, this.options.titleMaxBytes);
			if (payload === void 0) {
				this.options.logger.warn("pwa-push: notification payload exceeds the Web Push size limit");
				return;
			}
			const result = await send(subscription, payload, keys, this.options.subject, this.options.ttlSeconds, this.options.timeoutMs);
			if (result.ok) {
				sent += 1;
				return;
			}
			if (result.status === 404 || result.status === 410) {
				dead.push(subscription.endpoint);
				return;
			}
			this.options.logger.warn(result.status === void 0 ? `pwa-push: push delivery failed (${result.error ?? "request failed"})` : `pwa-push: push delivery failed with status ${result.status}`);
		}));
		if (dead.length > 0) try {
			await this.options.store.prune(dead);
		} catch (error) {
			this.options.logger.warn(`pwa-push: expired subscriptions could not be pruned (${error instanceof Error ? error.name : "unknown"})`);
		}
		return sent;
	}
	deliverInBackground(draft) {
		const tracked = this.deliver(draft).catch((error) => {
			this.options.logger.warn(`pwa-push: delivery failed (${error instanceof Error ? error.name : "unknown"})`);
		}).finally(() => {
			this.pending.delete(tracked);
		});
		this.pending.add(tracked);
	}
	async sendTest() {
		return this.deliver({
			sessionId: "pwa-push-test",
			sessionTitle: "DeepSeek Harness",
			event: { kind: "test" }
		});
	}
	async shutdown() {
		this.closing = true;
		await Promise.allSettled([...this.pending]);
	}
};

// src/store.ts
/** Credentials-backed VAPID keys and Web Push subscriptions. */
const SCOPE = "pwa-push";
const SUBSCRIPTION_PREFIX = `${SCOPE}/sub-`;
const VAPID_KEY = `${SCOPE}/vapid`;
const MAX_ENDPOINT_LENGTH = 2048;
const LOCALE = /^[A-Za-z0-9-]{1,35}$/u;
const BASE64URL = /^[A-Za-z0-9_-]+$/u;
var PushStoreError = class extends Error {
	code;
	constructor(message, code) {
		super(message);
		this.name = "PushStoreError";
		this.code = code;
	}
};
function isValidLocale(value) {
	return typeof value === "string" && LOCALE.test(value);
}
function isValidPushEndpoint(endpoint) {
	if (typeof endpoint !== "string") return false;
	if (endpoint.length === 0 || endpoint.length > MAX_ENDPOINT_LENGTH || /\s/u.test(endpoint)) return false;
	let url;
	try {
		url = new URL(endpoint);
	} catch {
		return false;
	}
	if (url.protocol !== "https:" || url.hostname.length === 0) return false;
	if (url.username !== "" || url.password !== "") return false;
	if (url.port !== "") return false;
	const host = url.hostname.toLowerCase().replace(/\.$/u, "");
	if (host === "localhost" || host.endsWith(".localhost")) return false;
	if (host.startsWith("[") && host.endsWith("]")) return false;
	if (/^\d{1,3}(?:\.\d{1,3}){3}$/u.test(host)) return false;
	return !host.includes(":");
}
function decodeBase64Url(value) {
	if (!BASE64URL.test(value)) return void 0;
	try {
		return Buffer.from(value, "base64url");
	} catch {
		return;
	}
}
function validKeys(keys) {
	if (!isRecord(keys)) return false;
	const { p256dh, auth } = keys;
	if (typeof p256dh !== "string" || typeof auth !== "string") return false;
	const publicKey = decodeBase64Url(p256dh);
	const secret = decodeBase64Url(auth);
	return publicKey?.length === 65 && publicKey[0] === 4 && secret?.length === 16;
}
function normalizeSubscription(input) {
	if (!isRecord(input)) throw new PushStoreError("subscription must be an object", "invalid");
	const { endpoint, expirationTime, keys } = input;
	if (!isValidPushEndpoint(endpoint)) throw new PushStoreError("subscription endpoint is invalid", "invalid");
	if (expirationTime !== null && (typeof expirationTime !== "number" || !Number.isFinite(expirationTime) || expirationTime < 0)) throw new PushStoreError("subscription expirationTime is invalid", "invalid");
	if (!validKeys(keys)) throw new PushStoreError("subscription keys are invalid", "invalid");
	return {
		endpoint,
		expirationTime,
		keys: {
			p256dh: keys.p256dh,
			auth: keys.auth
		}
	};
}
function recordKey(endpoint) {
	const digest = createHash("sha256").update(endpoint).digest("hex").slice(0, 32);
	return `${SUBSCRIPTION_PREFIX}${digest}`;
}
function parseRecord(value) {
	if (!isRecord(value) || value.kind !== "grant" || !isRecord(value.payload)) return void 0;
	const { endpoint, expirationTime, keys, locale, createdAt, updatedAt } = value.payload;
	if (!isValidPushEndpoint(endpoint) || !isValidLocale(locale)) return void 0;
	if (typeof createdAt !== "number" || !Number.isFinite(createdAt)) return void 0;
	if (typeof updatedAt !== "number" || !Number.isFinite(updatedAt)) return void 0;
	let normalized;
	try {
		normalized = normalizeSubscription({
			endpoint,
			expirationTime,
			keys
		});
	} catch {
		return;
	}
	return {
		endpoint: normalized.endpoint,
		expirationTime: normalized.expirationTime,
		keys: normalized.keys,
		locale,
		createdAt,
		updatedAt
	};
}
/** Stores one Web Push subscription per endpoint. */
var PushSubscriptionStore = class {
	credentials;
	logger;
	maxSubscriptions;
	constructor(credentials, logger, maxSubscriptions) {
		this.credentials = credentials;
		this.logger = logger;
		this.maxSubscriptions = maxSubscriptions;
	}
	async load() {
		const entries = await this.credentials.listRecords();
		const subscriptions = [];
		for (const entry of entries) {
			if (!entry.key.startsWith(SUBSCRIPTION_PREFIX)) continue;
			const record = parseRecord(await this.credentials.readRecord(entry.key));
			if (record === void 0) {
				this.logger.warn("pwa-push: dropped a malformed stored subscription record");
				continue;
			}
			subscriptions.push(record);
		}
		return subscriptions;
	}
	async get(endpoint) {
		if (!isValidPushEndpoint(endpoint)) return void 0;
		return parseRecord(await this.credentials.readRecord(recordKey(endpoint)));
	}
	async upsert(subscription, locale, now) {
		if (!isValidLocale(locale)) throw new PushStoreError("locale is invalid", "invalid");
		const normalized = normalizeSubscription(subscription);
		const existing = await this.get(normalized.endpoint);
		if (existing === void 0 && (await this.load()).length >= this.maxSubscriptions) throw new PushStoreError("subscription capacity is full", "capacity");
		const createdAt = existing?.createdAt ?? now;
		await this.credentials.modifyRecord(recordKey(normalized.endpoint), () => ({
			kind: "grant",
			payload: {
				endpoint: normalized.endpoint,
				expirationTime: normalized.expirationTime,
				keys: normalized.keys,
				locale,
				createdAt,
				updatedAt: now
			}
		}));
	}
	async remove(endpoint) {
		if (!isValidPushEndpoint(endpoint)) throw new PushStoreError("endpoint is invalid", "invalid");
		await this.credentials.deleteRecord(recordKey(endpoint));
	}
	async prune(endpoints) {
		for (const endpoint of endpoints) if (isValidPushEndpoint(endpoint)) await this.credentials.deleteRecord(recordKey(endpoint));
	}
};
function validVapidKeys(value) {
	if (!isRecord(value)) return false;
	const { publicKey, privateKey } = value;
	if (typeof publicKey !== "string" || typeof privateKey !== "string") return false;
	const pub = decodeBase64Url(publicKey);
	const priv = decodeBase64Url(privateKey);
	return pub?.length === 65 && pub[0] === 4 && priv?.length === 32;
}
/** Loads or creates the Host VAPID key pair under one credentials record. */
var VapidKeyStore = class {
	credentials;
	constructor(credentials) {
		this.credentials = credentials;
	}
	async loadOrCreate(generate) {
		let resolved;
		await this.credentials.modifyRecord(VAPID_KEY, (current) => {
			if (isRecord(current) && current.kind === "grant" && isRecord(current.payload) && validVapidKeys(current.payload)) {
				resolved = {
					publicKey: current.payload.publicKey,
					privateKey: current.payload.privateKey
				};
				return;
			}
			const generated = generate();
			resolved = generated;
			return {
				kind: "grant",
				payload: generated
			};
		});
		if (resolved === void 0) throw new Error("VAPID key generation did not produce a key pair");
		return resolved;
	}
};

// src/triggers.ts
/** Local main-agent turn completion and input-request triggers. */
/** Observes local Session events and emits one notification per finished agent interval or pending input. */
var LocalNotificationTriggers = class {
	options;
	running = /* @__PURE__ */ new Set();
	lastTurnFailed = /* @__PURE__ */ new Map();
	inputs = /* @__PURE__ */ new Map();
	constructor(options) {
		this.options = options;
	}
	onTurnEnd(sessionId, failed) {
		this.lastTurnFailed.set(sessionId, failed);
	}
	onAgentStatus(session, status) {
		if (session.header.origin === "subagent") return;
		if (status === "running") {
			this.running.add(session.id);
			return;
		}
		if (status !== "idle" || !this.running.delete(session.id)) return;
		const failed = this.lastTurnFailed.get(session.id) ?? false;
		this.lastTurnFailed.delete(session.id);
		this.options.notify({
			sessionId: session.id,
			sessionTitle: this.options.titleOf(session),
			event: {
				kind: "turn",
				failed
			}
		});
	}
	observeInput(session, kind, next) {
		if (session.header.origin === "subagent") return next();
		const requestId = randomUUID();
		let state = this.inputs.get(session.id);
		if (state === void 0) {
			state = {
				pending: /* @__PURE__ */ new Map(),
				notified: false
			};
			this.inputs.set(session.id, state);
		}
		state.pending.set(requestId, kind);
		if (state.timer === void 0 && !state.notified) {
			const current = state;
			current.timer = setTimeout(() => {
				current.timer = void 0;
				if (current.pending.size === 0 || current.notified) return;
				current.notified = true;
				this.options.notify({
					sessionId: session.id,
					sessionTitle: this.options.titleOf(session),
					event: {
						kind: "input",
						interactionKind: this.effectiveKind(current.pending)
					}
				});
			}, this.options.inputDelayMs);
		}
		const settle = () => {
			const current = this.inputs.get(session.id);
			if (current !== state) return;
			current.pending.delete(requestId);
			if (current.pending.size > 0) return;
			if (current.timer !== void 0) clearTimeout(current.timer);
			this.inputs.delete(session.id);
		};
		try {
			return Promise.resolve(next()).finally(settle);
		} catch (error) {
			settle();
			throw error;
		}
	}
	forget(sessionId) {
		this.running.delete(sessionId);
		this.lastTurnFailed.delete(sessionId);
		const state = this.inputs.get(sessionId);
		if (state?.timer !== void 0) clearTimeout(state.timer);
		this.inputs.delete(sessionId);
	}
	dispose() {
		for (const state of this.inputs.values()) if (state.timer !== void 0) clearTimeout(state.timer);
		this.inputs.clear();
		this.running.clear();
		this.lastTurnFailed.clear();
	}
	effectiveKind(pending) {
		let kind = "input";
		for (const value of pending.values()) {
			if (value === "approval") return "approval";
			if (value === "question") kind = "question";
		}
		return kind;
	}
};

// src/index.ts
/** Self-contained Web Push notifications for local and Multi-host hub Sessions. */
const SUBJECT = "https://github.com/OJII3/dsh-plugins";
const TTL_SECONDS = 86400;
const TITLE_MAX_BYTES = 120;
const SEND_TIMEOUT_MS = 1e4;
const MAX_SUBSCRIPTIONS = 32;
const INPUT_DELAY_MS = 1500;
const MAX_BODY_BYTES = 65536;
/** Stable plugin name. */
const name = "pwa-push";
/** Host services required by the PWA push plugin. */
const inject = ["connection", "credentials"];
var HttpError = class extends Error {
	status;
	constructor(message, status) {
		super(message);
		this.status = status;
		this.name = "HttpError";
	}
};
function jsonResponse(body, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			"content-type": "application/json; charset=utf-8",
			"cache-control": "no-store"
		}
	});
}
function errorResponse(error, status) {
	return jsonResponse({
		ok: false,
		error
	}, status);
}
async function readJson(request) {
	const text = await request.text();
	if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) throw new HttpError("request body is too large", 413);
	try {
		return JSON.parse(text);
	} catch {
		throw new HttpError("request body must be JSON", 400);
	}
}
function titleOf(ctx, session) {
	const title = (ctx.get?.("sessionTitle"))?.get?.(session)?.title;
	if (typeof title === "string" && title.trim() !== "") return title.trim();
	const cwd = session.header.cwd;
	if (typeof cwd === "string" && cwd !== "") {
		const base = basename(cwd);
		if (base !== "") return base;
	}
}
function apply(ctx) {
	const logger = ctx.logger ?? console;
	const store = new PushSubscriptionStore(ctx.credentials, logger, MAX_SUBSCRIPTIONS);
	const vapid = new VapidKeyStore(ctx.credentials);
	const notifications = new NotificationService({
		store,
		vapid,
		subject: SUBJECT,
		ttlSeconds: TTL_SECONDS,
		titleMaxBytes: TITLE_MAX_BYTES,
		timeoutMs: SEND_TIMEOUT_MS,
		logger
	});
	const triggers = new LocalNotificationTriggers({
		notify: (draft) => {
			notifications.deliverInBackground(draft);
		},
		titleOf: (session) => titleOf(ctx, session),
		inputDelayMs: INPUT_DELAY_MS
	});
	ctx.on("session/event", (session, event) => {
		if (event?.type !== "turn/end") return;
		triggers.onTurnEnd(session.id, event.data?.reason?.kind === "error");
	});
	ctx.on("agent/status", (payload) => {
		const agent = payload?.agent;
		if (agent?.session === void 0) return;
		triggers.onAgentStatus(agent.session, payload.status);
	});
	ctx.on("agent/disposed", (payload) => {
		const sessionId = payload?.agent?.session?.id;
		if (typeof sessionId === "string") triggers.forget(sessionId);
	});
	ctx.on("session/disposed", (session) => {
		triggers.forget(session.id);
	});
	ctx.on("approval/request", (request, next) => {
		return triggers.observeInput(request.agent.session, "approval", next);
	}, { prepend: true });
	ctx.on("user-questions/request", (request, next) => {
		const agent = request.agent;
		if (agent === void 0) return next();
		return triggers.observeInput(agent.session, "question", next);
	}, { prepend: true });
	const handleInfo = async () => {
		try {
			const keys = await vapid.loadOrCreate(generateVapidKeys);
			const subscriptions = await store.load();
			const hub = ctx.get?.("multiHostHub");
			return jsonResponse({
				enabled: true,
				publicKey: keys.publicKey,
				subscriptions: subscriptions.length,
				hub: hub !== void 0,
				hosts: hub?.hosts().map((host) => ({
					id: host.id,
					name: host.name
				})) ?? []
			});
		} catch (error) {
			logger.warn(`pwa-push: push state is unavailable (${error instanceof Error ? error.name : "unknown"})`);
			return jsonResponse({
				enabled: false,
				publicKey: null,
				reason: "unavailable",
				subscriptions: 0,
				hub: false,
				hosts: []
			});
		}
	};
	const handleSubscribe = async (request) => {
		try {
			const body = await readJson(request);
			if (!isRecord(body) || !isRecord(body.subscription) || !isValidLocale(body.locale)) throw new HttpError("subscription and locale are required", 400);
			await store.upsert(body.subscription, body.locale, Date.now());
			return jsonResponse({ ok: true });
		} catch (error) {
			if (error instanceof HttpError) return errorResponse(error.message, error.status);
			if (error instanceof PushStoreError) return errorResponse(error.message, 400);
			logger.warn(`pwa-push: subscription could not be stored (${error instanceof Error ? error.name : "unknown"})`);
			return errorResponse("subscription could not be stored", 500);
		}
	};
	const handleUnsubscribe = async (request) => {
		try {
			const body = await readJson(request);
			if (!isRecord(body) || !isValidPushEndpoint(body.endpoint)) throw new HttpError("endpoint is invalid", 400);
			await store.remove(body.endpoint);
			return jsonResponse({ ok: true });
		} catch (error) {
			if (error instanceof HttpError) return errorResponse(error.message, error.status);
			if (error instanceof PushStoreError) return errorResponse(error.message, 400);
			logger.warn(`pwa-push: subscription could not be removed (${error instanceof Error ? error.name : "unknown"})`);
			return errorResponse("subscription could not be removed", 500);
		}
	};
	const handleTest = async () => {
		try {
			return jsonResponse({
				ok: true,
				sent: await notifications.sendTest()
			});
		} catch (error) {
			logger.warn(`pwa-push: test notification failed (${error instanceof Error ? error.name : "unknown"})`);
			return errorResponse("test notification failed", 500);
		}
	};
	ctx.effect(() => ctx.connection.fetch.register({
		path: INFO_PATH,
		methods: ["GET"],
		requestBody: "buffered",
		fetch: () => handleInfo()
	}), "pwa-push: info route");
	ctx.effect(() => ctx.connection.fetch.register({
		path: SUBSCRIBE_PATH,
		methods: ["POST"],
		requestBody: "buffered",
		fetch: handleSubscribe
	}), "pwa-push: subscribe route");
	ctx.effect(() => ctx.connection.fetch.register({
		path: UNSUBSCRIBE_PATH,
		methods: ["POST"],
		requestBody: "buffered",
		fetch: handleUnsubscribe
	}), "pwa-push: unsubscribe route");
	ctx.effect(() => ctx.connection.fetch.register({
		path: TEST_PATH,
		methods: ["POST"],
		requestBody: "buffered",
		fetch: () => handleTest()
	}), "pwa-push: test route");
	ctx.inject(["multiHostHub"], (hubCtx) => {
		const bridge = new HubNotificationBridge({
			hub: hubCtx.multiHostHub,
			notify: (draft) => {
				notifications.deliverInBackground(draft);
			},
			logger,
			inputDelayMs: INPUT_DELAY_MS
		});
		hubCtx.effect(() => {
			bridge.start();
			return () => {
				bridge.stop();
			};
		}, "pwa-push: hub notifications");
	});
	ctx.effect(() => () => {
		triggers.dispose();
		notifications.shutdown();
	}, "pwa-push: notification lifetime");
}

export { apply, inject, name };