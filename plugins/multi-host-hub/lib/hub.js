import { randomUUID } from "node:crypto";
import { HostError, connectApi, followSessionStatus, listSessions, normalizeBaseUrl, normalizeDshToken, parseAuthToken, parseDshAuthInput, toHostError } from "./remote.js";
import { OAuthError, buildAuthorizeUrl, discoverOAuth, exchangeOAuthCode, generatePkce, generateState, refreshOAuthToken, registerOAuthClient } from "./oauth.js";
import { CLOUDFLARE_API_BASE, CLOUDFLARE_OAUTH_AUTHORIZE_URL, CLOUDFLARE_OAUTH_CLIENT_ID, CLOUDFLARE_OAUTH_REDIRECT_URI, CLOUDFLARE_OAUTH_TOKEN_URL, CLOUDFLARE_RECORD_ID, appDomainMatchesHost, buildCloudflareAuthorizeUrl, cloudflareApiErrorDetail, isCloudflareAccountId, isCloudflareAppId, mergeAccessOAuthConfiguration, toAccessAppUpdateBody } from "./cloudflare.js";

// src/hub.ts
/**
* Host-side multi-host hub: persists host entries in the credentials store,
* keeps one notification stream per host, authenticates to hosts behind
* Cloudflare Access through Managed OAuth, and aggregates Session lists and
* unread read-state notifications for the browse page.
*/
/** Credential-record scope owned by this plugin. */
const SCOPE = "multi-host-hub";
const MAX_OUTPUT_SESSIONS = 500;
const MAX_READ_RECORDS = 2e3;
const AGGREGATE_CACHE_MS = 1500;
const MAX_REQUEST_BYTES = 16384;
const OAUTH_FLOW_TTL_MS = 6e5;
const OAUTH_REFRESH_MARGIN_MS = 6e4;
const MAX_PENDING_FLOWS = 50;
const OAUTH_CALLBACK_PATH = "/api/multi-host-hub/oauth/callback";
const CLOUDFLARE_REFRESH_MARGIN_MS = 6e4;
const CLOUDFLARE_REQUEST_TIMEOUT_MS = 25e3;
const CLOUDFLARE_TOKEN_RECORD_KEY = `${SCOPE}/${CLOUDFLARE_RECORD_ID}`;
const CLOUDFLARE_ACCOUNTS_PER_PAGE = 50;
const CLOUDFLARE_APPS_PER_PAGE = 1e3;
const CLOUDFLARE_MAX_PAGES = 20;
const CLOUDFLARE_VERIFY_RETRY_MS = 300;
/** Localized failure carrying a stable code for host mutations and requests. */
var HubError = class extends Error {
	code;
	detail;
	constructor(code, detail = "") {
		super(detail === "" ? code : `${code}: ${detail}`);
		this.name = "HubError";
		this.code = code;
		this.detail = detail;
	}
};
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function normalizeName(raw) {
	if (typeof raw !== "string") return null;
	const name = raw.trim();
	if (name === "" || name.length > 80 || /[\u0000-\u001f\u007f]/.test(name)) return null;
	return name;
}
function normalizeOrigin(raw) {
	if (typeof raw !== "string") return { error: "origin" };
	const text = raw.trim();
	if (text === "" || text.length > 512) return { error: "origin" };
	let url;
	try {
		url = new URL(text);
	} catch {
		return { error: "origin" };
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") return { error: "origin" };
	if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") return { error: "origin" };
	if (url.pathname !== "/" && url.pathname !== "") return { error: "origin" };
	return { value: url.origin };
}
function normalizeLocale(raw) {
	if (typeof raw !== "string") return "en";
	const lower = raw.trim().toLowerCase();
	if (lower.startsWith("ja")) return "ja";
	if (lower.startsWith("zh")) return "zh";
	return "en";
}
function readPayload(record) {
	if (!isRecord(record) || record.kind !== "grant" || !isRecord(record.payload)) return null;
	const { name, url, dshToken, token, oauth } = record.payload;
	return {
		name,
		url,
		dshToken,
		token,
		oauth
	};
}
function readAuthFields(payload) {
	if (typeof payload.dshToken === "string") {
		const dsh = normalizeDshToken(payload.dshToken);
		if ("error" in dsh) return { error: "token" };
		return { dshToken: dsh.value };
	}
	if (typeof payload.token === "string") {
		const parsed = parseAuthToken(payload.token);
		if ("error" in parsed) return { error: "token" };
		return { dshToken: parsed.dshToken };
	}
	return { error: "token" };
}
function normalizeOAuthState(raw) {
	if (!isRecord(raw)) return null;
	const clientId = typeof raw.clientId === "string" ? raw.clientId.trim() : "";
	const tokenEndpoint = typeof raw.tokenEndpoint === "string" ? raw.tokenEndpoint.trim() : "";
	const resource = typeof raw.resource === "string" ? raw.resource.trim() : "";
	const redirectUri = typeof raw.redirectUri === "string" ? raw.redirectUri.trim() : "";
	if (clientId === "" || tokenEndpoint === "" || resource === "" || redirectUri === "") return null;
	return {
		clientId,
		tokenEndpoint,
		resource,
		redirectUri,
		accessToken: typeof raw.accessToken === "string" ? raw.accessToken : "",
		refreshToken: typeof raw.refreshToken === "string" ? raw.refreshToken : "",
		expiresAt: typeof raw.expiresAt === "number" && Number.isFinite(raw.expiresAt) ? raw.expiresAt : 0,
		refreshing: null
	};
}
function snapshotOAuth(state) {
	return {
		clientId: state.clientId,
		tokenEndpoint: state.tokenEndpoint,
		resource: state.resource,
		redirectUri: state.redirectUri,
		accessToken: state.accessToken,
		refreshToken: state.refreshToken,
		expiresAt: state.expiresAt
	};
}
function readCloudflareTokens(record) {
	if (!isRecord(record) || record.kind !== "grant" || !isRecord(record.payload)) return null;
	const raw = record.payload.cloudflare;
	if (!isRecord(raw)) return null;
	const accessToken = typeof raw.accessToken === "string" ? raw.accessToken : "";
	const refreshToken = typeof raw.refreshToken === "string" ? raw.refreshToken : "";
	const expiresAt = typeof raw.expiresAt === "number" && Number.isFinite(raw.expiresAt) ? raw.expiresAt : 0;
	if (accessToken === "" && refreshToken === "") return null;
	return {
		accessToken,
		refreshToken,
		expiresAt
	};
}
function snapshotCloudflareTokens(tokens) {
	return {
		accessToken: tokens.accessToken,
		refreshToken: tokens.refreshToken,
		expiresAt: tokens.expiresAt
	};
}
function cloudflareOption(value, fallback) {
	if (typeof value !== "string") return fallback;
	return value.trim();
}
function requestOriginHeader(request) {
	const headers = request === void 0 || request === null ? void 0 : request.headers;
	if (headers === void 0 || headers === null || typeof headers.get !== "function") return "";
	const value = headers.get("origin");
	return typeof value === "string" ? value.trim() : "";
}
function delay(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
function isTerminalRefreshFailure(error) {
	if (error.network) return false;
	if (error.providerError === "invalid_grant" || error.providerError === "invalid_token") return true;
	return /^HTTP (400|401)\b/.test(error.detail);
}
function hasManagedOAuth(raw, callbackUri) {
	if (!isRecord(raw)) return false;
	if (raw.enabled !== true) return false;
	const registration = isRecord(raw.dynamic_client_registration) ? raw.dynamic_client_registration : {};
	if (registration.enabled !== true) return false;
	return (Array.isArray(registration.allowed_uris) ? registration.allowed_uris : []).includes(callbackUri);
}
function isAccessOAuthUpToDate(raw, callbackUri) {
	if (!hasManagedOAuth(raw, callbackUri)) return false;
	if (!isRecord(raw)) return false;
	const grant = isRecord(raw.grant) ? raw.grant : {};
	return typeof grant.access_token_lifetime === "string" && grant.access_token_lifetime !== "" && typeof grant.session_duration === "string" && grant.session_duration !== "";
}
function readSaveDshToken(input) {
	if (input.dshToken !== void 0) {
		if (typeof input.dshToken !== "string") return { error: "invalid-dsh-token" };
		const text = input.dshToken.trim();
		if (text === "") return { value: null };
		const parsed = parseDshAuthInput(text);
		if ("error" in parsed) return { error: "invalid-dsh-token" };
		return parsed.url === void 0 ? { value: parsed.dshToken } : {
			value: parsed.dshToken,
			url: parsed.url
		};
	}
	if (input.token !== void 0) {
		if (typeof input.token !== "string") return { error: "invalid-token" };
		const text = input.token.trim();
		if (text === "") return { value: null };
		const parsed = parseAuthToken(text);
		if ("error" in parsed) return { error: "invalid-token" };
		return { value: parsed.dshToken };
	}
	return { value: null };
}
function oauthHubError(error) {
	if (error instanceof HubError) return error;
	if (error instanceof OAuthError) return new HubError(error.code, error.detail);
	if (error instanceof HostError) return new HubError(error.code, error.detail);
	return new HubError("oauth-unavailable", error instanceof Error ? error.message : String(error));
}
function normalizeSessionRow(row, hostId) {
	if (!isRecord(row)) return null;
	const sessionId = typeof row.sessionId === "string" ? row.sessionId : "";
	if (sessionId === "" || sessionId.length > 256) return null;
	let title = null;
	if (isRecord(row.projections) && isRecord(row.projections.values) && typeof row.projections.values.title === "string") {
		const text = row.projections.values.title.trim();
		if (text !== "") title = text.slice(0, 300);
	}
	const cwd = typeof row.cwd === "string" && row.cwd.trim() !== "" ? row.cwd.slice(0, 1024) : null;
	return {
		hostId,
		sessionId,
		title,
		cwd,
		updatedAt: typeof row.updatedAt === "number" && Number.isFinite(row.updatedAt) ? row.updatedAt : 0,
		running: row.running === true,
		blank: row.blank === true,
		origin: typeof row.origin === "string" ? row.origin : null,
		unread: false,
		failed: false
	};
}
function normalizeReadState(value) {
	if (!isRecord(value)) return null;
	if (typeof value.sessionId !== "string" || value.sessionId === "" || value.sessionId.length > 256) return null;
	const completedTurn = typeof value.completedTurn === "number" && Number.isFinite(value.completedTurn) ? value.completedTurn : 0;
	const readTurn = typeof value.readTurn === "number" && Number.isFinite(value.readTurn) ? value.readTurn : 0;
	return {
		sessionId: value.sessionId,
		completedTurn,
		failed: value.failed === true,
		readTurn,
		manualUnread: value.manualUnread === true
	};
}
function sleep(ms, signal) {
	return new Promise((resolve) => {
		if (signal.aborted) {
			resolve();
			return;
		}
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		const onAbort = () => {
			clearTimeout(timer);
			resolve();
		};
		signal.addEventListener("abort", onAbort, { once: true });
	});
}
function jsonResponse(body, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			"content-type": "application/json; charset=utf-8",
			"cache-control": "no-store",
			"x-content-type-options": "nosniff"
		}
	});
}
function errorResponse(code, status = 400, detail = "") {
	return jsonResponse({
		ok: false,
		error: {
			code,
			detail
		}
	}, status);
}
function escapeHtml(value) {
	return String(value ?? "").replace(/[&<>"']/g, (character) => {
		switch (character) {
			case "&": return "&amp;";
			case "<": return "&lt;";
			case ">": return "&gt;";
			case "\"": return "&quot;";
			default: return "&#39;";
		}
	});
}
function htmlResponse(html, status = 200) {
	return new Response(html, {
		status,
		headers: {
			"content-type": "text/html; charset=utf-8",
			"cache-control": "no-store",
			"x-content-type-options": "nosniff",
			"content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'"
		}
	});
}
const CALLBACK_TEXT = {
	en: {
		okTitle: "Cloudflare Access connected",
		okBody: "You can close this tab and return to the Multi-host hub.",
		errorTitle: "Cloudflare Access sign-in failed",
		errorBody: "Return to the Multi-host hub and try again.",
		reasons: {
			"oauth-expired": "The sign-in session expired. Start the sign-in again from the hub.",
			"oauth-denied": "Cloudflare Access denied the sign-in.",
			"oauth-unavailable": "Managed OAuth is not available for this host. Use Cloudflare Access setup on the Hosts tab to enable it (see the README).",
			"oauth-registration-failed": "Client registration failed. Use Cloudflare Access setup on the Hosts tab to allow the hub callback URL as a redirect URI (see the README).",
			"oauth-token-failed": "The authorization code could not be exchanged for a token.",
			"not-found": "The host was removed before sign-in finished."
		}
	},
	ja: {
		okTitle: "Cloudflare Access に接続しました",
		okBody: "このタブを閉じてマルチホストハブに戻ってください。",
		errorTitle: "Cloudflare Access のサインインに失敗しました",
		errorBody: "マルチホストハブに戻ってもう一度お試しください。",
		reasons: {
			"oauth-expired": "サインインの有効期限が切れました。ハブからもう一度サインインしてください。",
			"oauth-denied": "Cloudflare Access によりサインインが拒否されました。",
			"oauth-unavailable": "このホストでは Managed OAuth を利用できません。「ホスト」タブの Cloudflare Access セットアップで有効にしてください（手順は README を参照）。",
			"oauth-registration-failed": "クライアント登録に失敗しました。「ホスト」タブの Cloudflare Access セットアップでハブのコールバック URL をリダイレクト URI に追加してください（手順は README を参照）。",
			"oauth-token-failed": "認可コードをトークンに交換できませんでした。",
			"not-found": "サインインの完了前にホストが削除されました。"
		}
	},
	zh: {
		okTitle: "已连接 Cloudflare Access",
		okBody: "可以关闭此标签页并返回多主机中心。",
		errorTitle: "Cloudflare Access 登录失败",
		errorBody: "请返回多主机中心并重试。",
		reasons: {
			"oauth-expired": "登录会话已过期。请从多主机中心重新开始登录。",
			"oauth-denied": "Cloudflare Access 拒绝了此次登录。",
			"oauth-unavailable": "此主机无法使用 Managed OAuth。请在“主机”标签页使用 Cloudflare Access 设置启用它（步骤见 README）。",
			"oauth-registration-failed": "客户端注册失败。请在“主机”标签页使用 Cloudflare Access 设置允许中心的回调 URL 作为重定向 URI（步骤见 README）。",
			"oauth-token-failed": "无法用授权码换取令牌。",
			"not-found": "登录完成前主机已被移除。"
		}
	}
};
function callbackPage(result) {
	const text = CALLBACK_TEXT[result.locale] ?? CALLBACK_TEXT.en;
	const ok = result.ok === true;
	const title = ok ? text.okTitle : text.errorTitle;
	const body = ok ? text.okBody : text.errorBody;
	const reason = ok ? "" : text.reasons[result.code ?? ""] ?? "";
	const detail = typeof result.detail === "string" ? result.detail.trim() : "";
	const hostName = typeof result.hostName === "string" && result.hostName !== "" ? `<p class="host">${escapeHtml(result.hostName)}</p>` : "";
	const reasonHtml = reason === "" ? "" : `<p>${escapeHtml(reason)}</p>`;
	const detailHtml = detail === "" ? "" : `<p class="detail">${escapeHtml(detail)}</p>`;
	const payload = JSON.stringify({
		type: "multi-host-hub:oauth",
		ok,
		hostId: result.hostId ?? null,
		code: ok ? null : result.code ?? null,
		detail: ok ? "" : detail
	}).replace(/</g, "\\u003c");
	const close = ok ? "if(window.opener&&!window.opener.closed){window.close();}" : "";
	return `<!doctype html>
<html lang="${escapeHtml(result.locale)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
body{font-family:system-ui,sans-serif;line-height:1.6;margin:0;padding:32px;color:#1f2937;background:#f8fafc}
main{max-width:480px;margin:0 auto;padding:24px;border:1px solid #dbe3ec;border-radius:10px;background:#fff}
h1{font-size:18px;margin:0 0 12px}
p{margin:8px 0}
.host{font-weight:600}
.detail{color:#6b7280;font-size:12px;overflow-wrap:anywhere}
</style>
</head>
<body>
<main>
<h1>${escapeHtml(title)}</h1>
<p>${escapeHtml(body)}</p>
${hostName}
${reasonHtml}
${detailHtml}
</main>
<script>(function(){var data=${payload};try{if(window.opener&&!window.opener.closed){window.opener.postMessage(data,window.location.origin);}${close}}catch(error){}})();<\/script>
</body>
</html>`;
}
function localeFromRequest(request) {
	return normalizeLocale(request.headers.get("accept-language") ?? "");
}
function createHub({ credentials, logger = console, fetchImpl = fetch, now = () => Date.now(), cloudflare }) {
	if (credentials === void 0 || credentials === null) throw new Error("multi-host-hub: credentials service is required");
	const cloudflareOptions = isRecord(cloudflare) ? cloudflare : {};
	const cloudflareConfig = {
		clientId: cloudflareOption(cloudflareOptions.clientId, CLOUDFLARE_OAUTH_CLIENT_ID),
		redirectUri: cloudflareOption(cloudflareOptions.redirectUri, CLOUDFLARE_OAUTH_REDIRECT_URI),
		authorizeUrl: cloudflareOption(cloudflareOptions.authorizeUrl, CLOUDFLARE_OAUTH_AUTHORIZE_URL),
		tokenUrl: cloudflareOption(cloudflareOptions.tokenUrl, CLOUDFLARE_OAUTH_TOKEN_URL),
		apiBase: cloudflareOption(cloudflareOptions.apiBase, CLOUDFLARE_API_BASE)
	};
	const warn = (message) => {
		try {
			logger.warn(`multi-host-hub: ${message}`);
		} catch {}
	};
	let hosts = [];
	const monitors = /* @__PURE__ */ new Map();
	const oauthStates = /* @__PURE__ */ new Map();
	const oauthFlows = /* @__PURE__ */ new Map();
	const cfFlows = /* @__PURE__ */ new Map();
	let cloudflareTokens;
	let cloudflareTokensLoad = null;
	let cloudflareRefresh = null;
	let disposed = false;
	let reconcileChain = Promise.resolve();
	let aggregateCache = null;
	let aggregateInFlight = null;
	function syncOAuthState(id, rawOAuth, hostUrl) {
		const existing = oauthStates.get(id);
		if (existing !== void 0) {
			if (existing.resource !== new URL(hostUrl).origin) oauthStates.delete(id);
			return;
		}
		const state = normalizeOAuthState(rawOAuth);
		if (state !== null) oauthStates.set(id, state);
	}
	async function loadHosts() {
		const entries = await credentials.listRecords();
		const result = [];
		for (const entry of entries) {
			const key = typeof entry?.key === "string" ? entry.key : "";
			if (!key.startsWith(`${"multi-host-hub"}/`)) continue;
			const id = key.slice(15);
			if (id === "cloudflare") continue;
			let record;
			try {
				record = await credentials.readRecord(key);
			} catch (error) {
				warn(`could not read host ${id}: ${error instanceof Error ? error.message : String(error)}`);
				continue;
			}
			const payload = readPayload(record);
			if (payload === null) continue;
			const name = normalizeName(payload.name) ?? id;
			const url = normalizeBaseUrl(payload.url);
			const auth = readAuthFields(payload);
			if ("error" in url || "error" in auth) {
				warn(`skipping host ${id} with invalid stored settings`);
				continue;
			}
			syncOAuthState(id, payload.oauth, url.value);
			result.push({
				id,
				name,
				url: url.value,
				dshToken: auth.dshToken
			});
		}
		result.sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
		return result;
	}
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
			httpCookie: null,
			cookiePromise: null,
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
			monitor.records.set(state.sessionId, state);
			if (monitor.records.size > MAX_READ_RECORDS) {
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
			try {
				const forceAccess = monitor.forceAccess === true;
				monitor.forceAccess = false;
				const auth = await authFor(monitor.host, monitor.abort, forceAccess);
				const connection = await connectApi(monitor.host.url, auth, monitor.abort, fetchImpl);
				if (monitor.stopped) break;
				stream = await followSessionStatus(monitor.host.url, auth, connection.cookie, monitor.abort);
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
	async function refreshOAuth(host, state, signal) {
		if (state.refreshing !== null) return state.refreshing;
		const pending = (async () => {
			try {
				const tokens = await refreshOAuthToken(state.tokenEndpoint, {
					clientId: state.clientId,
					refreshToken: state.refreshToken
				}, fetchImpl, signal);
				state.accessToken = tokens.accessToken;
				state.refreshToken = tokens.refreshToken === "" ? state.refreshToken : tokens.refreshToken;
				state.expiresAt = now() + tokens.expiresIn * 1e3;
				await persistOAuth(host.id, state);
				return state.accessToken;
			} catch (error) {
				if (error instanceof OAuthError) {
					if (error.network) {
						const timedOut = error.detail.includes("timed out") || error.detail.includes("aborted");
						throw new HostError(timedOut ? "timeout" : "unreachable", error.detail);
					}
					state.accessToken = "";
					state.refreshToken = "";
					state.expiresAt = 0;
					await persistOAuth(host.id, state);
					throw new HostError("access-required", error.detail);
				}
				throw toHostError(error);
			}
		})();
		state.refreshing = pending;
		try {
			return await pending;
		} finally {
			if (state.refreshing === pending) state.refreshing = null;
		}
	}
	async function authFor(host, signal, forceAccess = false) {
		const state = oauthStates.get(host.id);
		if (state === void 0) return {
			dshToken: host.dshToken,
			accessToken: ""
		};
		if (state.accessToken === "" && state.refreshToken === "") return {
			dshToken: host.dshToken,
			accessToken: ""
		};
		const nowMs = now();
		if (!forceAccess && state.accessToken !== "" && state.expiresAt - OAUTH_REFRESH_MARGIN_MS > nowMs) return {
			dshToken: host.dshToken,
			accessToken: state.accessToken
		};
		if (state.refreshToken !== "") {
			const accessToken = await refreshOAuth(host, state, signal ?? new AbortController().signal);
			return {
				dshToken: host.dshToken,
				accessToken
			};
		}
		if (state.accessToken !== "" && state.expiresAt > nowMs) return {
			dshToken: host.dshToken,
			accessToken: state.accessToken
		};
		throw new HostError("access-required", "Cloudflare Access re-authentication is required.");
	}
	async function persistOAuth(hostId, state) {
		try {
			await credentials.modifyRecord(`${SCOPE}/${hostId}`, async (current) => {
				if (current === void 0 || !isRecord(current.payload)) return void 0;
				return {
					...current,
					payload: {
						...current.payload,
						oauth: snapshotOAuth(state)
					}
				};
			});
		} catch (error) {
			warn(`could not store OAuth tokens for ${hostId}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	async function loadCloudflareTokens() {
		if (cloudflareTokens !== void 0) return cloudflareTokens;
		if (cloudflareTokensLoad !== null) return cloudflareTokensLoad;
		const pending = (async () => {
			try {
				cloudflareTokens = readCloudflareTokens(await credentials.readRecord(CLOUDFLARE_TOKEN_RECORD_KEY));
			} catch (error) {
				warn(`could not read Cloudflare tokens: ${error instanceof Error ? error.message : String(error)}`);
				return null;
			}
			return cloudflareTokens;
		})();
		cloudflareTokensLoad = pending;
		try {
			return await pending;
		} finally {
			if (cloudflareTokensLoad === pending) cloudflareTokensLoad = null;
		}
	}
	function invalidateCloudflareTokens() {
		cloudflareTokens = void 0;
		cloudflareTokensLoad = null;
	}
	async function persistCloudflareTokens(tokens, options = {}) {
		const snapshot = snapshotCloudflareTokens(tokens);
		try {
			await credentials.modifyRecord(CLOUDFLARE_TOKEN_RECORD_KEY, async (current) => {
				const base = isRecord(current) ? current : {
					kind: "grant",
					payload: {}
				};
				const payload = isRecord(base.payload) ? base.payload : {};
				return {
					...base,
					kind: "grant",
					payload: {
						...payload,
						cloudflare: snapshotCloudflareTokens(snapshot)
					}
				};
			});
		} catch (error) {
			if (options.keepInMemory === true) cloudflareTokens = snapshot;
			throw new HubError("storage", error instanceof Error ? error.message : String(error));
		}
		cloudflareTokens = snapshot;
	}
	async function clearCloudflareTokens() {
		cloudflareTokens = null;
		try {
			await credentials.deleteRecord(CLOUDFLARE_TOKEN_RECORD_KEY);
		} catch (error) {
			warn(`could not clear Cloudflare tokens: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	async function refreshCloudflareToken() {
		if (cloudflareRefresh !== null) return cloudflareRefresh;
		const pending = (async () => {
			const tokens = await loadCloudflareTokens();
			if (tokens === null || tokens.refreshToken === "") {
				await clearCloudflareTokens();
				throw new HubError("cf-login-required");
			}
			let refreshed;
			try {
				refreshed = await refreshOAuthToken(cloudflareConfig.tokenUrl, {
					clientId: cloudflareConfig.clientId,
					refreshToken: tokens.refreshToken
				}, fetchImpl, AbortSignal.timeout(CLOUDFLARE_REQUEST_TIMEOUT_MS));
			} catch (error) {
				const detail = error instanceof OAuthError ? error.detail : error instanceof Error ? error.message : String(error);
				if (error instanceof OAuthError && isTerminalRefreshFailure(error)) {
					await clearCloudflareTokens();
					throw new HubError("cf-login-required", detail);
				}
				throw new HubError("cf-api-failed", detail);
			}
			const next = {
				accessToken: refreshed.accessToken,
				refreshToken: refreshed.refreshToken === "" ? tokens.refreshToken : refreshed.refreshToken,
				expiresAt: now() + refreshed.expiresIn * 1e3
			};
			try {
				await persistCloudflareTokens(next, { keepInMemory: true });
			} catch (error) {
				warn(`could not store refreshed Cloudflare tokens: ${error instanceof Error ? error.message : String(error)}`);
			}
			return next.accessToken;
		})();
		cloudflareRefresh = pending;
		try {
			return await pending;
		} finally {
			if (cloudflareRefresh === pending) cloudflareRefresh = null;
		}
	}
	async function cloudflareAccessToken(forceRefresh) {
		if (forceRefresh) return refreshCloudflareToken();
		const tokens = await loadCloudflareTokens();
		if (tokens === null) throw new HubError("cf-login-required");
		const nowMs = now();
		if (tokens.accessToken !== "" && tokens.expiresAt - CLOUDFLARE_REFRESH_MARGIN_MS > nowMs) return tokens.accessToken;
		if (tokens.refreshToken === "") {
			if (tokens.accessToken !== "" && tokens.expiresAt > nowMs) return tokens.accessToken;
			await clearCloudflareTokens();
			throw new HubError("cf-login-required");
		}
		return refreshCloudflareToken();
	}
	async function cloudflareApi(method, path, options = {}) {
		return (await cloudflareApiEnvelope(method, path, options)).result;
	}
	async function cloudflareApiEnvelope(method, path, options = {}) {
		const signal = options.signal ?? AbortSignal.timeout(CLOUDFLARE_REQUEST_TIMEOUT_MS);
		let accessToken = await cloudflareAccessToken(false);
		for (let attempt = 0; attempt < 2; attempt += 1) {
			let response;
			try {
				response = await fetchImpl(`${cloudflareConfig.apiBase.replace(/\/+$/, "")}${path}`, {
					method,
					headers: {
						accept: "application/json",
						authorization: `Bearer ${accessToken}`,
						...options.body === void 0 ? {} : { "content-type": "application/json" }
					},
					...options.body === void 0 ? {} : { body: JSON.stringify(options.body) },
					signal
				});
			} catch (error) {
				throw new HubError("cf-api-failed", error instanceof Error ? error.message : String(error));
			}
			let payload = null;
			try {
				payload = await response.json();
			} catch {
				payload = null;
			}
			if (response.status === 401) {
				if (attempt === 0) {
					accessToken = await cloudflareAccessToken(true);
					continue;
				}
				throw new HubError("cf-login-required", cloudflareApiErrorDetail(payload, response.status));
			}
			if (response.status === 403) throw new HubError("cf-forbidden", cloudflareApiErrorDetail(payload, response.status));
			if (!response.ok || !isRecord(payload) || payload.success !== true) throw new HubError("cf-api-failed", cloudflareApiErrorDetail(payload, response.status));
			return {
				result: payload.result,
				info: isRecord(payload.result_info) ? payload.result_info : null
			};
		}
		throw new HubError("cf-api-failed", "Cloudflare API request was not authorized.");
	}
	async function cloudflareListPages(path, perPage) {
		const rows = [];
		for (let page = 1; page <= CLOUDFLARE_MAX_PAGES; page += 1) {
			const before = rows.length;
			const envelope = await cloudflareApiEnvelope("GET", `${path}?per_page=${perPage}&page=${page}`);
			if (Array.isArray(envelope.result)) rows.push(...envelope.result);
			const info = envelope.info;
			if (info === null || rows.length === before) break;
			const totalPages = typeof info.total_pages === "number" && Number.isFinite(info.total_pages) ? info.total_pages : null;
			if (totalPages !== null) {
				if (page >= totalPages) break;
				continue;
			}
			const totalCount = typeof info.total_count === "number" && Number.isFinite(info.total_count) ? info.total_count : null;
			if (totalCount === null || rows.length >= totalCount) break;
		}
		return rows;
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
			const auth = await authFor(monitor.host, signal, forceAccess);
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
	function applyHosts(next) {
		const desired = new Map(next.map((host) => [host.id, host]));
		for (const [id, monitor] of [...monitors.entries()]) {
			const host = desired.get(id);
			if (host === void 0 || host.url !== monitor.host.url || host.dshToken !== monitor.host.dshToken) {
				monitor.stop();
				monitors.delete(id);
			}
		}
		for (const id of [...oauthStates.keys()]) {
			const host = desired.get(id);
			if (host === void 0) {
				oauthStates.delete(id);
				continue;
			}
			const state = oauthStates.get(id);
			if (state !== void 0 && state.resource !== new URL(host.url).origin) oauthStates.delete(id);
		}
		for (const [state, flow] of [...oauthFlows.entries()]) if (!desired.has(flow.hostId)) oauthFlows.delete(state);
		for (const [state, flow] of [...cfFlows.entries()]) if (!desired.has(flow.hostId)) cfFlows.delete(state);
		hosts = next;
		for (const host of next) if (!monitors.has(host.id)) startMonitor(host);
	}
	function refreshHosts() {
		reconcileChain = reconcileChain.then(async () => {
			if (disposed) return;
			const next = await loadHosts();
			if (disposed) return;
			applyHosts(next);
		}).catch((error) => {
			warn(`could not load hosts: ${error instanceof Error ? error.message : String(error)}`);
		});
		return reconcileChain;
	}
	function invalidateAggregate() {
		aggregateCache = null;
	}
	async function computeAggregate() {
		await refreshHosts();
		const currentHosts = [...hosts];
		const entries = await Promise.all(currentHosts.map(async (host) => {
			const monitor = monitors.get(host.id);
			if (monitor === void 0) return {
				host,
				rows: [],
				error: new HostError("unreachable", "monitor unavailable")
			};
			const signal = AbortSignal.any([monitor.abort, AbortSignal.timeout(2e4)]);
			try {
				return {
					host,
					rows: await sessionsFor(monitor, signal),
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
			const monitor = monitors.get(host.id);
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
			const visible = normalized.filter((item) => item.origin !== "subagent" && item.origin !== "side" && !item.blank).sort((left, right) => right.updatedAt - left.updatedAt).slice(0, MAX_OUTPUT_SESSIONS).map((item) => ({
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
		if (cached !== null && now() - cached.at < AGGREGATE_CACHE_MS) return cached.body;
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
	async function saveHost(input) {
		const name = normalizeName(input.name);
		if (name === null) throw new HubError("invalid-name");
		const token = readSaveDshToken(input);
		if ("error" in token) throw new HubError(token.error);
		let url;
		if (token.url !== void 0 && (input.url === void 0 || typeof input.url === "string" && input.url.trim() === "")) url = { value: token.url };
		else {
			const normalizedUrl = normalizeBaseUrl(input.url);
			if ("error" in normalizedUrl) throw new HubError("invalid-url");
			if (token.url !== void 0 && normalizedUrl.value !== token.url) throw new HubError("auth-url-mismatch");
			url = normalizedUrl;
		}
		const creating = input.id === void 0;
		const id = creating ? `host-${randomUUID()}` : String(input.id);
		if (!/^host-[a-z0-9-]{1,80}$/.test(id)) throw new HubError("invalid-id");
		if (creating && token.value === null) throw new HubError("invalid-dsh-token");
		let urlChanged = false;
		try {
			await credentials.modifyRecord(`${SCOPE}/${id}`, async (current) => {
				if (creating) {
					if (current !== void 0) throw new HubError("invalid-id");
					return {
						kind: "grant",
						payload: {
							name,
							url: url.value,
							dshToken: token.value
						}
					};
				}
				if (current === void 0) throw new HubError("not-found");
				const stored = readPayload(current);
				const existingAuth = stored === null ? { error: "token" } : readAuthFields(stored);
				const existingUrl = stored === null ? { error: "url" } : normalizeBaseUrl(stored.url);
				urlChanged = ("error" in existingUrl ? null : existingUrl.value) !== url.value;
				const existingDsh = "error" in existingAuth ? null : existingAuth.dshToken;
				const nextDsh = token.value ?? existingDsh;
				if (nextDsh === null || nextDsh === "") throw new HubError("invalid-dsh-token");
				const payload = {
					...current.payload,
					name,
					url: url.value,
					dshToken: nextDsh
				};
				delete payload.token;
				delete payload.accessToken;
				if (urlChanged) delete payload.oauth;
				return {
					...current,
					payload
				};
			});
		} catch (error) {
			if (error instanceof HubError) throw error;
			throw new HubError("storage", error instanceof Error ? error.message : String(error));
		}
		if (urlChanged) {
			oauthStates.delete(id);
			for (const [state, flow] of [...oauthFlows.entries()]) if (flow.hostId === id) oauthFlows.delete(state);
			for (const [state, flow] of [...cfFlows.entries()]) if (flow.hostId === id) cfFlows.delete(state);
		}
		invalidateAggregate();
		await refreshHosts();
		return {
			id,
			name,
			url: url.value
		};
	}
	async function deleteHost(rawId) {
		const id = typeof rawId === "string" ? rawId : "";
		if (!/^host-[a-z0-9-]{1,80}$/.test(id)) throw new HubError("invalid-id");
		const key = `${SCOPE}/${id}`;
		let current;
		try {
			current = await credentials.readRecord(key);
		} catch (error) {
			throw new HubError("storage", error instanceof Error ? error.message : String(error));
		}
		if (current === void 0) throw new HubError("not-found");
		try {
			await credentials.deleteRecord(key);
		} catch (error) {
			throw new HubError("storage", error instanceof Error ? error.message : String(error));
		}
		const monitor = monitors.get(id);
		if (monitor !== void 0) {
			monitor.stop();
			monitors.delete(id);
		}
		oauthStates.delete(id);
		for (const [state, flow] of [...oauthFlows.entries()]) if (flow.hostId === id) oauthFlows.delete(state);
		for (const [state, flow] of [...cfFlows.entries()]) if (flow.hostId === id) cfFlows.delete(state);
		invalidateAggregate();
		await refreshHosts();
	}
	async function startOAuth(input) {
		const id = typeof input.id === "string" ? input.id : "";
		if (!/^host-[a-z0-9-]{1,80}$/.test(id)) throw new HubError("invalid-id");
		const origin = normalizeOrigin(input.origin);
		if ("error" in origin) throw new HubError("invalid-origin");
		await refreshHosts();
		const host = hosts.find((entry) => entry.id === id);
		if (host === void 0) throw new HubError("not-found");
		const redirectUri = `${origin.value}${OAUTH_CALLBACK_PATH}`;
		const signal = AbortSignal.timeout(25e3);
		let metadata;
		try {
			metadata = await discoverOAuth(host.url, fetchImpl, signal);
		} catch (error) {
			throw oauthHubError(error);
		}
		let clientId = "";
		const existing = oauthStates.get(id);
		if (existing !== void 0 && existing.redirectUri === redirectUri && existing.tokenEndpoint === metadata.tokenEndpoint && existing.resource === metadata.resource) clientId = existing.clientId;
		if (clientId === "") try {
			clientId = (await registerOAuthClient(metadata, {
				redirectUri,
				fetchImpl,
				signal
			})).clientId;
		} catch (error) {
			throw oauthHubError(error);
		}
		const pkce = generatePkce();
		const state = generateState();
		const nowMs = now();
		for (const [key, flow] of [...oauthFlows.entries()]) if (nowMs - flow.createdAt > OAUTH_FLOW_TTL_MS) oauthFlows.delete(key);
		while (oauthFlows.size >= MAX_PENDING_FLOWS) {
			const oldest = oauthFlows.keys().next();
			if (oldest.done || oldest.value === void 0) break;
			oauthFlows.delete(oldest.value);
		}
		oauthFlows.set(state, {
			hostId: id,
			verifier: pkce.verifier,
			clientId,
			tokenEndpoint: metadata.tokenEndpoint,
			resource: metadata.resource,
			redirectUri,
			locale: normalizeLocale(input.locale),
			createdAt: nowMs
		});
		return {
			authorizeUrl: buildAuthorizeUrl(metadata, {
				clientId,
				redirectUri,
				challenge: pkce.challenge,
				state
			}),
			redirectUri
		};
	}
	async function completeOAuth(params) {
		const flow = typeof params.state === "string" ? oauthFlows.get(params.state) : void 0;
		if (flow === void 0) throw new HubError("oauth-expired");
		oauthFlows.delete(params.state);
		if (now() - flow.createdAt > OAUTH_FLOW_TTL_MS) throw new HubError("oauth-expired");
		if (typeof params.error === "string" && params.error !== "") {
			const description = typeof params.errorDescription === "string" && params.errorDescription !== "" ? params.errorDescription : params.error;
			throw new HubError(params.error === "access_denied" ? "oauth-denied" : "oauth-token-failed", description);
		}
		if (typeof params.code !== "string" || params.code === "") throw new HubError("oauth-token-failed", "missing authorization code");
		await refreshHosts();
		const host = hosts.find((entry) => entry.id === flow.hostId);
		if (host === void 0) throw new HubError("not-found");
		let tokens;
		try {
			tokens = await exchangeOAuthCode(flow.tokenEndpoint, {
				code: params.code,
				clientId: flow.clientId,
				redirectUri: flow.redirectUri,
				verifier: flow.verifier
			}, fetchImpl, AbortSignal.timeout(25e3));
		} catch (error) {
			throw oauthHubError(error);
		}
		const oauth = {
			clientId: flow.clientId,
			tokenEndpoint: flow.tokenEndpoint,
			resource: flow.resource,
			redirectUri: flow.redirectUri,
			accessToken: tokens.accessToken,
			refreshToken: tokens.refreshToken,
			expiresAt: now() + tokens.expiresIn * 1e3,
			refreshing: null
		};
		oauthStates.set(flow.hostId, oauth);
		await persistOAuth(flow.hostId, oauth);
		const monitor = monitors.get(flow.hostId);
		if (monitor !== void 0) {
			monitor.stop();
			monitors.delete(flow.hostId);
		}
		invalidateAggregate();
		await refreshHosts();
		return {
			hostId: flow.hostId,
			hostName: host.name
		};
	}
	function requireCloudflareConfigured() {
		if (cloudflareConfig.clientId === "") throw new HubError("cf-not-configured");
	}
	function pruneCloudflareFlows(nowMs) {
		for (const [key, flow] of [...cfFlows.entries()]) if (nowMs - flow.createdAt > OAUTH_FLOW_TTL_MS) cfFlows.delete(key);
		while (cfFlows.size >= MAX_PENDING_FLOWS) {
			const oldest = cfFlows.keys().next();
			if (oldest.done || oldest.value === void 0) break;
			cfFlows.delete(oldest.value);
		}
	}
	async function startCloudflareLogin(input) {
		requireCloudflareConfigured();
		const id = typeof input.id === "string" ? input.id : "";
		if (!/^host-[a-z0-9-]{1,80}$/.test(id)) throw new HubError("invalid-id");
		await refreshHosts();
		if (hosts.find((entry) => entry.id === id) === void 0) throw new HubError("not-found");
		const pkce = generatePkce();
		const state = generateState();
		const nowMs = now();
		pruneCloudflareFlows(nowMs);
		cfFlows.set(state, {
			hostId: id,
			verifier: pkce.verifier,
			redirectUri: cloudflareConfig.redirectUri,
			createdAt: nowMs
		});
		return {
			authorizeUrl: buildCloudflareAuthorizeUrl(cloudflareConfig, {
				challenge: pkce.challenge,
				state
			}),
			redirectUri: cloudflareConfig.redirectUri
		};
	}
	async function completeCloudflareLogin(params) {
		requireCloudflareConfigured();
		const flow = typeof params.state === "string" ? cfFlows.get(params.state) : void 0;
		if (flow === void 0) throw new HubError("cf-expired");
		cfFlows.delete(params.state);
		if (now() - flow.createdAt > OAUTH_FLOW_TTL_MS) throw new HubError("cf-expired");
		if (typeof params.error === "string" && params.error !== "") {
			const description = typeof params.errorDescription === "string" && params.errorDescription !== "" ? params.errorDescription : params.error;
			throw new HubError(params.error === "access_denied" ? "cf-denied" : "cf-token-failed", description);
		}
		if (typeof params.code !== "string" || params.code === "") throw new HubError("cf-token-failed", "missing authorization code");
		let tokens;
		try {
			tokens = await exchangeOAuthCode(cloudflareConfig.tokenUrl, {
				code: params.code,
				clientId: cloudflareConfig.clientId,
				redirectUri: flow.redirectUri,
				verifier: flow.verifier
			}, fetchImpl, AbortSignal.timeout(CLOUDFLARE_REQUEST_TIMEOUT_MS));
		} catch (error) {
			const detail = error instanceof OAuthError ? error.detail : error instanceof Error ? error.message : String(error);
			throw new HubError("cf-token-failed", detail);
		}
		await persistCloudflareTokens({
			accessToken: tokens.accessToken,
			refreshToken: tokens.refreshToken,
			expiresAt: now() + tokens.expiresIn * 1e3
		});
	}
	async function listCloudflareAccounts() {
		requireCloudflareConfigured();
		const result = await cloudflareListPages("/accounts", CLOUDFLARE_ACCOUNTS_PER_PAGE);
		const accounts = [];
		if (Array.isArray(result)) for (const entry of result) {
			if (!isRecord(entry) || !isCloudflareAccountId(entry.id)) continue;
			const name = typeof entry.name === "string" && entry.name.trim() !== "" ? entry.name.trim() : entry.id;
			accounts.push({
				id: entry.id,
				name
			});
		}
		return accounts;
	}
	async function listCloudflareApps(input) {
		requireCloudflareConfigured();
		const hostId = typeof input.hostId === "string" ? input.hostId : "";
		if (!/^host-[a-z0-9-]{1,80}$/.test(hostId)) throw new HubError("invalid-id");
		const accountId = typeof input.accountId === "string" ? input.accountId : "";
		if (!isCloudflareAccountId(accountId)) throw new HubError("invalid-id");
		await refreshHosts();
		const host = hosts.find((entry) => entry.id === hostId);
		if (host === void 0) throw new HubError("not-found");
		const hostHostname = new URL(host.url).hostname.toLowerCase();
		const result = await cloudflareListPages(`/accounts/${accountId}/access/apps`, CLOUDFLARE_APPS_PER_PAGE);
		const apps = [];
		if (Array.isArray(result)) for (const entry of result) {
			if (!isRecord(entry) || !isCloudflareAppId(entry.id)) continue;
			const domain = typeof entry.domain === "string" ? entry.domain : "";
			apps.push({
				id: entry.id,
				name: typeof entry.name === "string" ? entry.name : "",
				domain,
				type: typeof entry.type === "string" ? entry.type : "",
				matchesHost: appDomainMatchesHost(domain, hostHostname)
			});
		}
		apps.sort((left, right) => Number(right.matchesHost) - Number(left.matchesHost));
		return apps;
	}
	async function resolveCloudflareSetupInput(input, request) {
		const hostId = typeof input.hostId === "string" ? input.hostId : "";
		if (!/^host-[a-z0-9-]{1,80}$/.test(hostId)) throw new HubError("invalid-id");
		const accountId = typeof input.accountId === "string" ? input.accountId : "";
		if (!isCloudflareAccountId(accountId)) throw new HubError("invalid-id");
		const appId = typeof input.appId === "string" ? input.appId : "";
		if (!isCloudflareAppId(appId)) throw new HubError("invalid-id");
		const origin = normalizeOrigin(input.origin);
		if ("error" in origin) throw new HubError("invalid-origin");
		const requestOrigin = requestOriginHeader(request);
		if (requestOrigin !== "") {
			const header = normalizeOrigin(requestOrigin);
			if ("error" in header || header.value !== origin.value) throw new HubError("invalid-origin");
		}
		await refreshHosts();
		const host = hosts.find((entry) => entry.id === hostId);
		if (host === void 0) throw new HubError("not-found");
		return {
			host,
			accountId,
			appId,
			origin: origin.value
		};
	}
	async function getCloudflareApp(accountId, appId) {
		const result = await cloudflareApi("GET", `/accounts/${accountId}/access/apps/${appId}`);
		if (!isRecord(result)) throw new HubError("cf-api-failed", "Cloudflare returned an invalid Access application.");
		return result;
	}
	async function previewCloudflareSetup(input, request) {
		requireCloudflareConfigured();
		const { host, accountId, appId, origin } = await resolveCloudflareSetupInput(input, request);
		const app = await getCloudflareApp(accountId, appId);
		const merged = mergeAccessOAuthConfiguration(app.oauth_configuration, `${origin}${OAUTH_CALLBACK_PATH}`);
		const domain = typeof app.domain === "string" ? app.domain : "";
		return {
			app: {
				name: typeof app.name === "string" ? app.name : "",
				domain
			},
			matchesHost: appDomainMatchesHost(domain, new URL(host.url).hostname),
			...merged.preview
		};
	}
	async function applyCloudflareSetup(input, request) {
		requireCloudflareConfigured();
		const { host, accountId, appId, origin } = await resolveCloudflareSetupInput(input, request);
		const app = await getCloudflareApp(accountId, appId);
		const callbackUri = `${origin}${OAUTH_CALLBACK_PATH}`;
		if (!isAccessOAuthUpToDate(app.oauth_configuration, callbackUri)) {
			const merged = mergeAccessOAuthConfiguration(app.oauth_configuration, callbackUri);
			const body = toAccessAppUpdateBody(app);
			body.oauth_configuration = merged.oauthConfiguration;
			await cloudflareApi("PUT", `/accounts/${accountId}/access/apps/${appId}`, { body });
			let saved = await getCloudflareApp(accountId, appId);
			if (!hasManagedOAuth(saved.oauth_configuration, callbackUri)) {
				await delay(CLOUDFLARE_VERIFY_RETRY_MS);
				saved = await getCloudflareApp(accountId, appId);
			}
			if (!hasManagedOAuth(saved.oauth_configuration, callbackUri)) throw new HubError("cf-api-failed", "Cloudflare did not keep the Managed OAuth settings on the Access application.");
		}
		let verified = false;
		try {
			await discoverOAuth(host.url, fetchImpl, AbortSignal.timeout(CLOUDFLARE_REQUEST_TIMEOUT_MS));
			verified = true;
		} catch {
			verified = false;
		}
		return { verified };
	}
	async function handleHosts(request) {
		if (request.method === "GET") {
			await refreshHosts();
			return jsonResponse({ hosts: hosts.map((host) => {
				const oauth = oauthStates.get(host.id);
				return {
					id: host.id,
					name: host.name,
					url: host.url,
					oauth: oauth === void 0 ? {
						connected: false,
						expiresAt: null
					} : {
						connected: oauth.accessToken !== "" || oauth.refreshToken !== "",
						expiresAt: oauth.expiresAt > 0 ? oauth.expiresAt : null
					}
				};
			}) });
		}
		if (request.method !== "POST") return errorResponse("bad-request", 405);
		let text;
		try {
			text = await request.text();
		} catch {
			return errorResponse("bad-request", 400);
		}
		if (text.length > MAX_REQUEST_BYTES) return errorResponse("too-large", 413);
		let input;
		try {
			input = JSON.parse(text);
		} catch {
			return errorResponse("bad-request", 400);
		}
		if (!isRecord(input)) return errorResponse("bad-request", 400);
		try {
			if (input.action === "save") return jsonResponse({
				ok: true,
				host: await saveHost(input)
			});
			if (input.action === "delete") {
				await deleteHost(input.id);
				return jsonResponse({ ok: true });
			}
			if (input.action === "oauth-start") {
				const started = await startOAuth(input);
				return jsonResponse({
					ok: true,
					authorizeUrl: started.authorizeUrl,
					redirectUri: started.redirectUri
				});
			}
			if (input.action === "cf-login-start") {
				const started = await startCloudflareLogin(input);
				return jsonResponse({
					ok: true,
					authorizeUrl: started.authorizeUrl,
					redirectUri: started.redirectUri
				});
			}
			if (input.action === "cf-login-complete") {
				await completeCloudflareLogin({
					state: typeof input.state === "string" ? input.state : "",
					code: typeof input.code === "string" ? input.code : "",
					error: typeof input.error === "string" ? input.error : "",
					errorDescription: typeof input.error_description === "string" ? input.error_description : ""
				});
				return jsonResponse({ ok: true });
			}
			if (input.action === "cf-setup-accounts") return jsonResponse({
				ok: true,
				accounts: await listCloudflareAccounts()
			});
			if (input.action === "cf-setup-apps") return jsonResponse({
				ok: true,
				apps: await listCloudflareApps(input)
			});
			if (input.action === "cf-setup-preview") return jsonResponse({
				ok: true,
				preview: await previewCloudflareSetup(input, request)
			});
			if (input.action === "cf-setup-apply") return jsonResponse({
				ok: true,
				applied: true,
				verified: (await applyCloudflareSetup(input, request)).verified
			});
			throw new HubError("bad-request");
		} catch (error) {
			const failure = error instanceof HubError ? error : new HubError("storage", error instanceof Error ? error.message : String(error));
			const status = failure.code === "not-found" ? 404 : failure.code === "storage" ? 500 : 400;
			return errorResponse(failure.code, status, failure.detail);
		}
	}
	async function handleAggregate() {
		try {
			return jsonResponse(await aggregate());
		} catch (error) {
			return errorResponse("storage", 500, error instanceof Error ? error.message : String(error));
		}
	}
	async function handleOAuthCallback(request) {
		let url;
		try {
			url = new URL(request.url);
		} catch {
			return htmlResponse(callbackPage({
				ok: false,
				locale: "en",
				code: "oauth-token-failed",
				detail: "invalid callback URL"
			}), 400);
		}
		const state = url.searchParams.get("state") ?? "";
		const pending = oauthFlows.get(state);
		const locale = pending?.locale ?? localeFromRequest(request);
		const code = url.searchParams.get("code") ?? "";
		const error = url.searchParams.get("error") ?? "";
		const errorDescription = url.searchParams.get("error_description") ?? "";
		try {
			const completed = await completeOAuth({
				state,
				code,
				error,
				errorDescription
			});
			return htmlResponse(callbackPage({
				ok: true,
				locale,
				hostId: completed.hostId,
				hostName: completed.hostName
			}));
		} catch (failure) {
			const codeName = failure instanceof HubError ? failure.code : "oauth-token-failed";
			const detail = failure instanceof HubError ? failure.detail : failure instanceof Error ? failure.message : String(failure);
			return htmlResponse(callbackPage({
				ok: false,
				locale,
				hostId: pending?.hostId ?? null,
				code: codeName,
				detail
			}), 400);
		}
	}
	async function start() {
		await refreshHosts();
	}
	function dispose() {
		if (disposed) return;
		disposed = true;
		for (const monitor of monitors.values()) monitor.stop();
		monitors.clear();
		oauthFlows.clear();
		cfFlows.clear();
		oauthStates.clear();
		invalidateCloudflareTokens();
		cloudflareRefresh = null;
		aggregateCache = null;
		aggregateInFlight = null;
	}
	return {
		start,
		dispose,
		refreshHosts,
		invalidateAggregate,
		invalidateCloudflareTokens,
		handleHosts,
		handleAggregate,
		handleOAuthCallback
	};
}

export { HubError, SCOPE, createHub };