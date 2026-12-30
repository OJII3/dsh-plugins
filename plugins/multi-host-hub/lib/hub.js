import { randomUUID } from "node:crypto";
import { HostError, authorizationHeaders, connectApi, followSessionStatus, followStream, isAccessChallengeParts, joinUrl, listSessions, normalizeBaseUrl, normalizeDshToken, parseAuthToken, parseDshAuthInput, rpcCall, toHostError } from "./remote.js";
import { OAuthError, buildAuthorizeUrl, discoverOAuth, exchangeOAuthCode, generatePkce, generateState, refreshOAuthToken, registerOAuthClient } from "./oauth.js";

// src/hub.ts
/**
* Host-side multi-host hub: persists host entries in the credentials store,
* keeps one notification stream per host, authenticates to hosts behind
* Cloudflare Access through Managed OAuth, and aggregates Session lists and
* unread read-state notifications for the browse page.
*/
const REMOTE_EVENT_STREAM_ENDPOINT = "$events";
const REMOTE_EVENT_RESULT_ENDPOINT = "$events/result";
const REMOTE_EVENT_STREAM_PAYLOAD = { args: {} };
const FILE_UPLOAD_PATH = "/api/session/uploadFileBinary";
/** Credential-record scope owned by this plugin. */
const SCOPE = "multi-host-hub";
const MAX_OUTPUT_SESSIONS = 500;
const MAX_READ_RECORDS = 2e3;
const AGGREGATE_CACHE_MS = 1500;
const MAX_REQUEST_BYTES = 16384;
const MAX_SESSION_REQUEST_BYTES = 262144;
const MAX_TRANSPORT_RPC_BYTES = 1048576;
const MAX_TRANSPORT_STREAM_BYTES = 262144;
const MAX_TRANSPORT_STREAM_ITEM_BYTES = 262144;
const MAX_UPLOAD_NAME_LENGTH = 512;
const MAX_UPLOAD_MEDIA_TYPE_LENGTH = 128;
const MAX_PROMPT_LENGTH = 1e5;
const MAX_FOLLOW_PENDING_FRAMES = 1e3;
const MAX_TRANSPORT_PENDING_FRAMES = 1e3;
const READ_THROUGH_TURN = 0x7fffffff;
const OAUTH_FLOW_TTL_MS = 6e5;
const OAUTH_REFRESH_MARGIN_MS = 6e4;
const MAX_PENDING_FLOWS = 50;
const OAUTH_CALLBACK_PATH = "/api/multi-host-hub/oauth/callback";
const TRANSPORT_RPC_PREFIXES = [
	"session/",
	"sessionStatus/",
	"commands/",
	"userQuestions/",
	"skills/",
	"fileReferences/",
	"workspaceFiles/",
	"officePreview/",
	"agentPresets/",
	"goals/",
	"actionCards/",
	"worktreeUi/",
	"sessionReferenceResolver/",
	"fileUploads/",
	"workspace/",
	"terminal/",
	"subagents/",
	"job/",
	"sessionAutoResume/",
	"toolResults/",
	"messageFeedback/",
	"sessionFeedback/"
];
const TRANSPORT_STREAM_PREFIXES = [
	"session/",
	"sessionStatus/",
	"userQuestions/",
	"workspaceFiles/",
	"officePreview/",
	"worktreeUi/",
	"workspace/",
	"terminal/",
	"job/",
	"toolResults/",
	"sessionAutoResume/",
	"subagents/"
];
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
function normalizeHostId(raw) {
	if (typeof raw !== "string") return null;
	if (raw === "" || raw.length > 200 || /[\u0000-\u001f\u007f]/.test(raw)) return null;
	return raw;
}
function normalizeSessionId(raw) {
	if (typeof raw !== "string") return null;
	if (raw === "" || raw.length > 256 || /[\u0000-\u001f\u007f]/.test(raw)) return null;
	return raw;
}
function normalizeConnectionId(raw) {
	if (typeof raw !== "string") return null;
	if (raw === "" || raw.length > 200 || /[\u0000-\u001f\u007f]/.test(raw)) return null;
	return raw;
}
function normalizeUploadParam(raw, maxLength) {
	if (raw === "" || raw.length > maxLength || /[\u0000-\u001f\u007f]/.test(raw)) return null;
	return raw;
}
function validTransportEndpoint(endpoint) {
	if (endpoint === "" || endpoint.length > 200) return false;
	if (/[\s\u0000-\u001f\u007f?#\\]/.test(endpoint)) return false;
	return endpoint.split("/").every((segment) => segment !== "" && segment !== "." && segment !== ".." && /^[A-Za-z0-9_$.-]+$/.test(segment));
}
function isAllowedRpcEndpoint(endpoint) {
	if (typeof endpoint !== "string") return false;
	if (endpoint === REMOTE_EVENT_RESULT_ENDPOINT) return true;
	return TRANSPORT_RPC_PREFIXES.some((prefix) => endpoint.startsWith(prefix)) && validTransportEndpoint(endpoint);
}
function isAllowedStreamEndpoint(endpoint) {
	if (typeof endpoint !== "string") return false;
	if (endpoint === REMOTE_EVENT_STREAM_ENDPOINT) return true;
	return TRANSPORT_STREAM_PREFIXES.some((prefix) => endpoint.startsWith(prefix)) && validTransportEndpoint(endpoint);
}
function sessionFailureStatus(failure) {
	if (failure instanceof HubError) {
		if (failure.code === "not-found") return 404;
		if (failure.code === "too-large") return 413;
		if (failure.code === "storage") return 500;
		return 400;
	}
	if (failure.code === "access-required" || failure.code === "auth-failed") return 401;
	if (failure.code === "forbidden") return 403;
	if (failure.code === "timeout") return 504;
	if (failure.code === "not-found") return 404;
	return 502;
}
function readPayload(record) {
	if (!isRecord(record) || record.kind !== "grant" || !isRecord(record.payload)) return null;
	const { name, url, dshToken, token, oauth, oauthPending } = record.payload;
	return {
		name,
		url,
		dshToken,
		token,
		oauth,
		oauthPending
	};
}
function readAuthFields(payload) {
	if (typeof payload.dshToken === "string") {
		const dsh = parseDshAuthInput(payload.dshToken);
		if (!("error" in dsh)) return dsh.url === void 0 ? { dshToken: dsh.dshToken } : {
			dshToken: dsh.dshToken,
			url: dsh.url
		};
		if (!/^https?:\/\//i.test(payload.dshToken.trim())) {
			const legacy = normalizeDshToken(payload.dshToken);
			if (!("error" in legacy)) return { dshToken: legacy.value };
		}
		return { error: "token" };
	}
	if (typeof payload.token === "string") {
		const parsed = parseAuthToken(payload.token);
		if (!("error" in parsed)) return { dshToken: parsed.dshToken };
		const text = payload.token.trim();
		if (/^https?:\/\//i.test(text)) {
			const signIn = parseDshAuthInput(text);
			if (!("error" in signIn)) return signIn.url === void 0 ? { dshToken: signIn.dshToken } : {
				dshToken: signIn.dshToken,
				url: signIn.url
			};
		}
		return { error: "token" };
	}
	return { error: "token" };
}
function resolveHostUrl(rawUrl, auth) {
	if (auth.url !== void 0) return { value: auth.url };
	const stored = normalizeBaseUrl(rawUrl);
	if (!("error" in stored)) return stored;
	if (typeof rawUrl === "string") {
		const parsed = parseDshAuthInput(rawUrl);
		if (!("error" in parsed) && parsed.url !== void 0) return { value: parsed.url };
	}
	return { error: "url" };
}
function normalizeOAuthFlow(raw, hostId) {
	if (!isRecord(raw)) return null;
	const readString = (value) => typeof value === "string" ? value.trim() : "";
	const state = readString(raw.state);
	const verifier = readString(raw.verifier);
	const clientId = readString(raw.clientId);
	const tokenEndpoint = readString(raw.tokenEndpoint);
	const resource = readString(raw.resource);
	const redirectUri = readString(raw.redirectUri);
	if (state === "" || verifier === "" || clientId === "" || tokenEndpoint === "" || resource === "" || redirectUri === "") return null;
	if (typeof raw.createdAt !== "number" || !Number.isFinite(raw.createdAt)) return null;
	return {
		state,
		flow: {
			hostId,
			verifier,
			clientId,
			tokenEndpoint,
			resource,
			redirectUri,
			locale: normalizeLocale(raw.locale),
			createdAt: raw.createdAt
		}
	};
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
			"oauth-unavailable": "Managed OAuth is not available for this host. Enable Managed OAuth on its Access application and allow the hub callback URL as a redirect URI (see the README).",
			"oauth-registration-failed": "Client registration failed. Allow the hub callback URL as a redirect URI on the host's Access application (see the README).",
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
			"oauth-unavailable": "このホストでは Managed OAuth を利用できません。Access アプリケーションで Managed OAuth を有効にし、ハブのコールバック URL をリダイレクト URI に追加してください（手順は README を参照）。",
			"oauth-registration-failed": "クライアント登録に失敗しました。Access アプリケーションでハブのコールバック URL をリダイレクト URI に追加してください（手順は README を参照）。",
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
			"oauth-unavailable": "此主机无法使用 Managed OAuth。请在其 Access 应用上启用 Managed OAuth 并允许中心的回调 URL 作为重定向 URI（步骤见 README）。",
			"oauth-registration-failed": "客户端注册失败。请在主机的 Access 应用上允许中心的回调 URL 作为重定向 URI（步骤见 README）。",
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
function createHub({ credentials, logger = console, fetchImpl = fetch, now = () => Date.now(), transportSessionsTimeoutMs, transportSessionsMaxPerHost }) {
	if (credentials === void 0 || credentials === null) throw new Error("multi-host-hub: credentials service is required");
	const hostSessionsTimeoutMs = typeof transportSessionsTimeoutMs === "number" && Number.isFinite(transportSessionsTimeoutMs) ? Math.max(1, transportSessionsTimeoutMs) : 2500;
	const transportSessionsLimit = typeof transportSessionsMaxPerHost === "number" && Number.isFinite(transportSessionsMaxPerHost) ? Math.max(1, Math.floor(transportSessionsMaxPerHost)) : 1e4;
	const warn = (message) => {
		try {
			logger.warn(`multi-host-hub: ${message}`);
		} catch {}
	};
	let hosts = [];
	const monitors = /* @__PURE__ */ new Map();
	const oauthStates = /* @__PURE__ */ new Map();
	const oauthFlows = /* @__PURE__ */ new Map();
	const consumedStates = /* @__PURE__ */ new Set();
	const stalePendingAttempts = /* @__PURE__ */ new Set();
	let disposed = false;
	let reconcileChain = Promise.resolve();
	let aggregateCache = null;
	let aggregateInFlight = null;
	let transportSessionsCache = null;
	let transportSessionsInFlight = null;
	const followStreams = /* @__PURE__ */ new Set();
	const eventConnections = /* @__PURE__ */ new Map();
	const eventOpenGenerations = /* @__PURE__ */ new Map();
	const transportStreamConnections = /* @__PURE__ */ new Map();
	function syncOAuthState(id, rawOAuth, hostUrl) {
		const existing = oauthStates.get(id);
		if (existing !== void 0) {
			if (existing.resource !== new URL(hostUrl).origin) oauthStates.delete(id);
			return;
		}
		const state = normalizeOAuthState(rawOAuth);
		if (state !== null) oauthStates.set(id, state);
	}
	function pruneOAuthFlows(nowMs) {
		for (const [state, flow] of [...oauthFlows.entries()]) if (nowMs - flow.createdAt > OAUTH_FLOW_TTL_MS) oauthFlows.delete(state);
	}
	function evictOAuthFlows() {
		while (oauthFlows.size > MAX_PENDING_FLOWS) {
			let oldestState;
			let oldestAt = Number.POSITIVE_INFINITY;
			for (const [state, flow] of oauthFlows) if (flow.createdAt < oldestAt) {
				oldestAt = flow.createdAt;
				oldestState = state;
			}
			if (oldestState === void 0) break;
			oauthFlows.delete(oldestState);
		}
	}
	function restoreOAuthFlow(state, flow) {
		if (consumedStates.has(state)) return;
		if (oauthFlows.has(state)) return;
		const nowMs = now();
		if (nowMs - flow.createdAt > OAUTH_FLOW_TTL_MS) return;
		pruneOAuthFlows(nowMs);
		oauthFlows.set(state, flow);
		evictOAuthFlows();
	}
	async function clearStaleOAuthPending(hostId, state) {
		const attemptKey = `${hostId}:${state}`;
		if (stalePendingAttempts.has(attemptKey)) return false;
		stalePendingAttempts.add(attemptKey);
		try {
			await credentials.modifyRecord(`${SCOPE}/${hostId}`, async (current) => {
				if (current === void 0 || !isRecord(current.payload)) return void 0;
				const pendingRaw = current.payload.oauthPending;
				if (pendingRaw === void 0 || pendingRaw === null) return void 0;
				const pending = normalizeOAuthFlow(pendingRaw, hostId);
				if (pending !== null) {
					if (now() - pending.flow.createdAt <= OAUTH_FLOW_TTL_MS) return void 0;
					if (oauthFlows.has(pending.state)) return void 0;
					if (state !== "" && pending.state !== state) return void 0;
				} else {
					const pendingState = isRecord(pendingRaw) && typeof pendingRaw.state === "string" ? pendingRaw.state.trim() : "";
					if (pendingState !== "" && oauthFlows.has(pendingState)) return void 0;
					if (state !== "" && pendingState !== state) return void 0;
				}
				const payload = { ...current.payload };
				delete payload.oauthPending;
				return {
					...current,
					payload
				};
			});
			stalePendingAttempts.delete(attemptKey);
			return true;
		} catch (error) {
			warn(`could not clear stale pending OAuth sign-in for ${hostId}: ${error instanceof Error ? error.message : String(error)}`);
			return false;
		}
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
			const auth = readAuthFields(payload);
			if ("error" in auth) {
				warn(`skipping host ${id} with invalid stored settings`);
				continue;
			}
			const url = resolveHostUrl(payload.url, auth);
			if ("error" in url) {
				warn(`skipping host ${id} with invalid stored settings`);
				continue;
			}
			syncOAuthState(id, payload.oauth, url.value);
			const pendingRaw = payload.oauthPending;
			const pending = normalizeOAuthFlow(pendingRaw, id);
			if (pending !== null) {
				if (now() - pending.flow.createdAt <= OAUTH_FLOW_TTL_MS) restoreOAuthFlow(pending.state, pending.flow);
				else if (!oauthFlows.has(pending.state)) {
					if (await clearStaleOAuthPending(id, pending.state)) consumedStates.delete(pending.state);
				}
			} else if (pendingRaw !== void 0 && pendingRaw !== null) {
				const pendingState = isRecord(pendingRaw) && typeof pendingRaw.state === "string" ? pendingRaw.state.trim() : "";
				if (!(pendingState !== "" && oauthFlows.has(pendingState))) {
					if (await clearStaleOAuthPending(id, pendingState)) {
						if (pendingState !== "") consumedStates.delete(pendingState);
					}
				}
			}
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
	async function persistOAuthPending(hostId, state, flow) {
		try {
			await credentials.modifyRecord(`${SCOPE}/${hostId}`, async (current) => {
				if (current === void 0 || !isRecord(current.payload)) return void 0;
				return {
					...current,
					payload: {
						...current.payload,
						oauthPending: {
							state,
							verifier: flow.verifier,
							clientId: flow.clientId,
							tokenEndpoint: flow.tokenEndpoint,
							resource: flow.resource,
							redirectUri: flow.redirectUri,
							locale: flow.locale,
							createdAt: flow.createdAt
						}
					}
				};
			});
		} catch (error) {
			warn(`could not store pending OAuth sign-in for ${hostId}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	async function clearOAuthPending(hostId, state) {
		try {
			await credentials.modifyRecord(`${SCOPE}/${hostId}`, async (current) => {
				if (current === void 0 || !isRecord(current.payload)) return void 0;
				const pending = current.payload.oauthPending;
				if (!isRecord(pending) || pending.state !== state) return void 0;
				const payload = { ...current.payload };
				delete payload.oauthPending;
				return {
					...current,
					payload
				};
			});
			return true;
		} catch (error) {
			warn(`could not clear pending OAuth sign-in for ${hostId}: ${error instanceof Error ? error.message : String(error)}`);
			return false;
		}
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
	async function callRemoteRaw(hostId, endpoint, args, signal) {
		await refreshHosts();
		const host = hosts.find((entry) => entry.id === hostId);
		if (host === void 0) throw new HubError("not-found");
		const monitor = monitors.get(hostId);
		let forceAccess = false;
		for (let attempt = 0; attempt < 3; attempt += 1) try {
			const auth = await authFor(host, signal, forceAccess);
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
		await refreshHosts();
		const host = hosts.find((entry) => entry.id === hostId);
		if (host === void 0) throw new HubError("not-found");
		let forceAccess = false;
		for (let attempt = 0; attempt < 3; attempt += 1) try {
			const auth = await authFor(host, signal, forceAccess);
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
		await refreshHosts();
		const host = hosts.find((entry) => entry.id === hostId);
		if (host === void 0) throw new HubError("not-found");
		let forceAccess = false;
		for (let attempt = 0; attempt < 3; attempt += 1) try {
			const auth = await authFor(host, signal, forceAccess);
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
			const cleanup = () => {
				if (cleaned) return;
				cleaned = true;
				if (eventConnections.get(key) === entry) eventConnections.delete(key);
				queueMicrotask(() => {
					try {
						stream.cancel();
					} catch {}
				});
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
		await refreshHosts();
		const host = hosts.find((entry) => entry.id === hostId);
		if (host === void 0) throw new HubError("not-found");
		let forceAccess = false;
		for (let attempt = 0; attempt < 3; attempt += 1) try {
			const auth = await authFor(host, signal, forceAccess);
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
		transportSessionsCache = null;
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
				const existingUrl = stored === null ? { error: "url" } : resolveHostUrl(stored.url, "error" in existingAuth ? {} : existingAuth);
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
				if (urlChanged) {
					delete payload.oauth;
					delete payload.oauthPending;
				}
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
		const flow = {
			hostId: id,
			verifier: pkce.verifier,
			clientId,
			tokenEndpoint: metadata.tokenEndpoint,
			resource: metadata.resource,
			redirectUri,
			locale: normalizeLocale(input.locale),
			createdAt: nowMs
		};
		pruneOAuthFlows(nowMs);
		oauthFlows.set(state, flow);
		evictOAuthFlows();
		await persistOAuthPending(id, state, flow);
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
		const state = typeof params.state === "string" ? params.state : "";
		if (state === "" || consumedStates.has(state)) throw new HubError("oauth-expired");
		let found = oauthFlows.get(state);
		if (found === void 0) {
			await refreshHosts();
			if (consumedStates.has(state)) throw new HubError("oauth-expired");
			found = oauthFlows.get(state);
			if (found === void 0) throw new HubError("oauth-expired");
		}
		const flow = found;
		oauthFlows.delete(state);
		consumedStates.add(state);
		if (await clearOAuthPending(flow.hostId, state)) {
			await reconcileChain;
			consumedStates.delete(state);
		}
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
			throw new HubError("bad-request");
		} catch (error) {
			const failure = error instanceof HubError ? error : new HubError("storage", error instanceof Error ? error.message : String(error));
			const status = failure.code === "not-found" ? 404 : failure.code === "storage" ? 500 : 400;
			return errorResponse(failure.code, status, failure.detail);
		}
	}
	async function handleSession(request) {
		if (request.method !== "POST") return errorResponse("bad-request", 405);
		let text;
		try {
			text = await request.text();
		} catch {
			return errorResponse("bad-request", 400);
		}
		if (text.length > MAX_SESSION_REQUEST_BYTES) return errorResponse("too-large", 413);
		let input;
		try {
			input = JSON.parse(text);
		} catch {
			return errorResponse("bad-request", 400);
		}
		if (!isRecord(input)) return errorResponse("bad-request", 400);
		const hostId = normalizeHostId(input.hostId);
		const sessionId = normalizeSessionId(input.sessionId);
		if (hostId === null || sessionId === null) return errorResponse("bad-request", 400);
		const action = input.action;
		if (action !== "prompt" && action !== "cancel" && action !== "markRead") return errorResponse("bad-request", 400);
		let endpoint;
		let args;
		if (action === "prompt") {
			if (typeof input.text !== "string" || input.text.length > MAX_PROMPT_LENGTH || input.text.trim() === "") return errorResponse("bad-request", 400);
			const mode = input.mode === void 0 ? "queue" : input.mode;
			if (mode !== "queue" && mode !== "steer") return errorResponse("bad-request", 400);
			endpoint = "session/prompt";
			args = { request: {
				requestId: randomUUID(),
				sessionId,
				mode,
				content: [{
					type: "text",
					text: input.text
				}]
			} };
		} else if (action === "cancel") {
			endpoint = "session/cancel";
			args = { request: { sessionId } };
		} else {
			endpoint = "sessionStatus/mark";
			args = {
				sessionId,
				action: {
					type: "read",
					throughTurn: READ_THROUGH_TURN
				}
			};
		}
		const signal = AbortSignal.any([request.signal, AbortSignal.timeout(3e4)]);
		try {
			await callRemote(hostId, endpoint, args, signal);
			invalidateAggregate();
			return jsonResponse({ ok: true });
		} catch (error) {
			const failure = error instanceof HubError ? error : toHostError(error);
			return errorResponse(failure.code, sessionFailureStatus(failure), failure.detail);
		}
	}
	async function handleSessionFollow(request) {
		if (request.method !== "GET") return errorResponse("bad-request", 405);
		let url;
		try {
			url = new URL(request.url);
		} catch {
			return errorResponse("bad-request", 400);
		}
		const hostId = normalizeHostId(url.searchParams.get("hostId"));
		const sessionId = normalizeSessionId(url.searchParams.get("sessionId"));
		if (hostId === null || sessionId === null) return errorResponse("bad-request", 400);
		let stream;
		try {
			stream = await openRemoteFollow(hostId, sessionId, request.signal);
		} catch (error) {
			const failure = error instanceof HubError ? error : toHostError(error);
			return errorResponse(failure.code, sessionFailureStatus(failure), failure.detail);
		}
		const encoder = new TextEncoder();
		const encode = (value) => encoder.encode(`${JSON.stringify(value)}\n`);
		let controllerRef = null;
		let pending = [];
		let finished = false;
		let followHandle = null;
		const flush = () => {
			const controller = controllerRef;
			if (controller === null) return;
			while (pending.length > 0) {
				const desired = controller.desiredSize;
				if (desired === null || desired <= 0) return;
				const chunk = pending.shift();
				if (chunk === void 0) return;
				try {
					controller.enqueue(chunk);
				} catch {
					finish(true);
					return;
				}
			}
		};
		function onAbort() {
			finish(true);
		}
		function finish(close) {
			if (finished) return;
			finished = true;
			request.signal.removeEventListener("abort", onAbort);
			if (followHandle !== null) followStreams.delete(followHandle);
			try {
				stream.cancel();
			} catch {}
			if (close) {
				const controller = controllerRef;
				if (controller !== null) try {
					while (pending.length > 0) {
						const chunk = pending.shift();
						if (chunk !== void 0) controller.enqueue(chunk);
					}
					controller.close();
				} catch {}
			}
			pending = [];
		}
		const queue = (value) => {
			if (finished) return;
			pending.push(encode(value));
			if (pending.length > MAX_FOLLOW_PENDING_FRAMES) {
				pending = [encode({
					type: "error",
					error: {
						code: "too-large",
						detail: "stream backlog"
					}
				})];
				finish(true);
				return;
			}
			flush();
		};
		followHandle = { stop: () => finish(true) };
		followStreams.add(followHandle);
		if (request.signal.aborted) finish(true);
		else request.signal.addEventListener("abort", onAbort, { once: true });
		const body = new ReadableStream({
			start(controller) {
				controllerRef = controller;
				if (finished) {
					try {
						controller.close();
					} catch {}
					return;
				}
				stream.on("item", (value) => {
					if (value === void 0) return;
					queue(value);
				});
				stream.on("error", (error) => {
					const failure = toHostError(error);
					queue({
						type: "error",
						error: {
							code: failure.code,
							detail: failure.detail
						}
					});
					finish(true);
				});
				stream.on("end", () => {
					finish(true);
				});
				stream.on("close", () => {
					finish(true);
				});
			},
			pull() {
				flush();
			},
			cancel() {
				finish(false);
			}
		});
		return new Response(body, {
			status: 200,
			headers: {
				"content-type": "application/x-ndjson; charset=utf-8",
				"cache-control": "no-store",
				"x-content-type-options": "nosniff"
			}
		});
	}
	async function handleAggregate() {
		try {
			return jsonResponse(await aggregate());
		} catch (error) {
			return errorResponse("storage", 500, error instanceof Error ? error.message : String(error));
		}
	}
	async function computeTransportSessions() {
		const currentHosts = [...hosts];
		return { hosts: await Promise.all(currentHosts.map(async (host) => {
			const monitor = monitors.get(host.id);
			if (monitor === void 0) return {
				id: host.id,
				name: host.name,
				items: [],
				error: {
					code: "unreachable",
					detail: "monitor unavailable"
				}
			};
			const signal = AbortSignal.any([monitor.abort, AbortSignal.timeout(hostSessionsTimeoutMs)]);
			try {
				const rows = await sessionsFor(monitor, signal);
				return {
					id: host.id,
					name: host.name,
					items: rows.slice(0, transportSessionsLimit),
					error: null
				};
			} catch (error) {
				const failure = toHostError(error);
				return {
					id: host.id,
					name: host.name,
					items: [],
					error: {
						code: failure.code,
						detail: failure.detail
					}
				};
			}
		})) };
	}
	async function transportSessions() {
		const cached = transportSessionsCache;
		if (cached !== null && now() - cached.at < AGGREGATE_CACHE_MS) return cached.body;
		if (transportSessionsInFlight !== null) return transportSessionsInFlight;
		let pending;
		pending = computeTransportSessions().then((body) => {
			transportSessionsCache = {
				at: now(),
				body
			};
			return body;
		}).finally(() => {
			if (transportSessionsInFlight === pending) transportSessionsInFlight = null;
		});
		transportSessionsInFlight = pending;
		return pending;
	}
	async function handleTransportSessions(request) {
		if (request !== void 0 && request.method !== "GET") return errorResponse("bad-request", 405);
		try {
			await refreshHosts();
			return jsonResponse(await transportSessions());
		} catch (error) {
			return errorResponse("storage", 500, error instanceof Error ? error.message : String(error));
		}
	}
	async function handleTransportRpc(request) {
		if (request.method !== "POST") return errorResponse("bad-request", 405);
		let text;
		try {
			text = await request.text();
		} catch {
			return errorResponse("bad-request", 400);
		}
		if (text.length > MAX_TRANSPORT_RPC_BYTES) return errorResponse("too-large", 413);
		let input;
		try {
			input = JSON.parse(text);
		} catch {
			return errorResponse("bad-request", 400);
		}
		if (!isRecord(input)) return errorResponse("bad-request", 400);
		const hostId = normalizeHostId(input.hostId);
		if (hostId === null) return errorResponse("bad-request", 400);
		if (!isAllowedRpcEndpoint(input.endpoint)) return errorResponse("bad-request", 400);
		if (!isRecord(input.args)) return errorResponse("bad-request", 400);
		let connectionId = null;
		if (input.connectionId !== void 0) {
			connectionId = normalizeConnectionId(input.connectionId);
			if (connectionId === null) return errorResponse("bad-request", 400);
		}
		const endpoint = input.endpoint;
		if (endpoint === REMOTE_EVENT_RESULT_ENDPOINT && connectionId === null) return errorResponse("bad-request", 400);
		const signal = AbortSignal.any([request.signal, AbortSignal.timeout(3e4)]);
		try {
			let result;
			if (endpoint === REMOTE_EVENT_RESULT_ENDPOINT) {
				if (!eventConnections.has(`${hostId}:${connectionId}`)) return jsonResponse({
					ok: false,
					error: {
						code: "events/unavailable",
						message: "events connection is not open",
						details: {}
					}
				});
				result = await callRemoteEventsResult(hostId, connectionId, input.args, signal);
			} else result = await callRemoteRaw(hostId, endpoint, input.args, signal);
			if (result.ok) {
				if (endpoint === "session/prompt" || endpoint === "session/cancel" || endpoint === "sessionStatus/mark") invalidateAggregate();
				return jsonResponse({
					ok: true,
					value: result.value
				});
			}
			return jsonResponse({
				ok: false,
				error: {
					code: result.error.code === "" ? "remote-error" : result.error.code,
					message: result.error.message,
					details: isRecord(result.error.details) ? result.error.details : {}
				}
			});
		} catch (error) {
			if (endpoint === REMOTE_EVENT_RESULT_ENDPOINT && error instanceof HubError && error.code === "events-unavailable") return jsonResponse({
				ok: false,
				error: {
					code: "events/unavailable",
					message: "events connection is not open",
					details: {}
				}
			});
			const failure = error instanceof HubError ? error : toHostError(error);
			return errorResponse(failure.code, sessionFailureStatus(failure), failure.detail);
		}
	}
	async function handleTransportStream(request) {
		if (request.method !== "POST") return errorResponse("bad-request", 405);
		let text;
		try {
			text = await request.text();
		} catch {
			return errorResponse("bad-request", 400);
		}
		if (text.length > MAX_TRANSPORT_STREAM_BYTES) return errorResponse("too-large", 413);
		let input;
		try {
			input = JSON.parse(text);
		} catch {
			return errorResponse("bad-request", 400);
		}
		if (!isRecord(input)) return errorResponse("bad-request", 400);
		const hostId = normalizeHostId(input.hostId);
		if (hostId === null) return errorResponse("bad-request", 400);
		if (!isAllowedStreamEndpoint(input.endpoint)) return errorResponse("bad-request", 400);
		if (!isRecord(input.args)) return errorResponse("bad-request", 400);
		let connectionId = null;
		if (input.connectionId !== void 0) {
			connectionId = normalizeConnectionId(input.connectionId);
			if (connectionId === null) return errorResponse("bad-request", 400);
		}
		if (input.endpoint === REMOTE_EVENT_STREAM_ENDPOINT && connectionId === null) return errorResponse("bad-request", 400);
		let stream;
		try {
			stream = input.endpoint === REMOTE_EVENT_STREAM_ENDPOINT ? await openRemoteEvents(hostId, connectionId, request.signal) : await openRemoteStreamRaw(hostId, input.endpoint, input.args, request.signal);
		} catch (error) {
			const failure = error instanceof HubError ? error : toHostError(error);
			return errorResponse(failure.code, sessionFailureStatus(failure), failure.detail);
		}
		const encoder = new TextEncoder();
		const encode = (value) => encoder.encode(`${JSON.stringify(value)}\n`);
		let controllerRef = null;
		let pending = [];
		let finished = false;
		let terminal = false;
		let followHandle = null;
		let streamConnection = null;
		if (input.endpoint !== REMOTE_EVENT_STREAM_ENDPOINT && connectionId !== null) {
			const key = `${hostId}:${connectionId}`;
			const existing = transportStreamConnections.get(key);
			if (existing !== void 0) {
				transportStreamConnections.delete(key);
				try {
					existing.stream.cancel();
				} catch {}
			}
			streamConnection = {
				hostId,
				connectionId,
				stream
			};
			transportStreamConnections.set(key, streamConnection);
		}
		const flush = () => {
			const controller = controllerRef;
			if (controller === null) return;
			while (pending.length > 0) {
				const desired = controller.desiredSize;
				if (desired === null || desired <= 0) return;
				const chunk = pending.shift();
				if (chunk === void 0) return;
				try {
					controller.enqueue(chunk);
				} catch {
					finish(true);
					return;
				}
			}
		};
		function onAbort() {
			finish(true);
		}
		function finish(close) {
			if (finished) return;
			finished = true;
			request.signal.removeEventListener("abort", onAbort);
			if (followHandle !== null) followStreams.delete(followHandle);
			if (streamConnection !== null) {
				const key = `${streamConnection.hostId}:${streamConnection.connectionId}`;
				if (transportStreamConnections.get(key) === streamConnection) transportStreamConnections.delete(key);
			}
			try {
				stream.cancel();
			} catch {}
			if (close) {
				const controller = controllerRef;
				if (controller !== null) try {
					while (pending.length > 0) {
						const chunk = pending.shift();
						if (chunk !== void 0) controller.enqueue(chunk);
					}
					controller.close();
				} catch {}
			}
			pending = [];
		}
		const queue = (value) => {
			if (finished) return;
			pending.push(encode(value));
			if (pending.length > MAX_TRANSPORT_PENDING_FRAMES) {
				pending = [encode({
					type: "error",
					error: {
						code: "too-large",
						message: "stream backlog",
						details: {}
					}
				})];
				terminal = true;
				finish(true);
				return;
			}
			flush();
		};
		followHandle = { stop: () => finish(true) };
		followStreams.add(followHandle);
		if (request.signal.aborted) finish(true);
		else request.signal.addEventListener("abort", onAbort, { once: true });
		const body = new ReadableStream({
			start(controller) {
				controllerRef = controller;
				if (finished) {
					try {
						controller.close();
					} catch {}
					return;
				}
				stream.on("item", (value) => {
					if (value === void 0) return;
					queue({
						type: "item",
						value
					});
				});
				stream.on("error", (error) => {
					const failure = toHostError(error);
					const remote = failure.remote;
					const errorFrame = remote !== void 0 ? {
						code: remote.code,
						message: remote.message,
						details: isRecord(remote.details) ? remote.details : {}
					} : {
						code: failure.code,
						message: failure.detail,
						details: {}
					};
					terminal = true;
					queue({
						type: "error",
						error: errorFrame
					});
					finish(true);
				});
				stream.on("end", () => {
					if (!terminal) {
						terminal = true;
						queue({ type: "end" });
					}
					finish(true);
				});
				stream.on("close", () => {
					if (!terminal) {
						terminal = true;
						queue({ type: "end" });
					}
					finish(true);
				});
			},
			pull() {
				flush();
			},
			cancel() {
				finish(false);
			}
		});
		return new Response(body, {
			status: 200,
			headers: {
				"content-type": "application/x-ndjson; charset=utf-8",
				"cache-control": "no-store",
				"x-content-type-options": "nosniff"
			}
		});
	}
	async function handleTransportStreamItem(request) {
		if (request.method !== "POST") return errorResponse("bad-request", 405);
		let text;
		try {
			text = await request.text();
		} catch {
			return errorResponse("bad-request", 400);
		}
		if (Buffer.byteLength(text, "utf8") > MAX_TRANSPORT_STREAM_ITEM_BYTES) return errorResponse("too-large", 413);
		let input;
		try {
			input = JSON.parse(text);
		} catch {
			return errorResponse("bad-request", 400);
		}
		if (!isRecord(input)) return errorResponse("bad-request", 400);
		const hostId = normalizeHostId(input.hostId);
		if (hostId === null) return errorResponse("bad-request", 400);
		const connectionId = normalizeConnectionId(input.connectionId);
		if (connectionId === null) return errorResponse("bad-request", 400);
		if (!Object.prototype.hasOwnProperty.call(input, "value")) return errorResponse("bad-request", 400);
		const key = `${hostId}:${connectionId}`;
		const connection = transportStreamConnections.get(key);
		if (connection === void 0) return errorResponse("not-found", 404);
		if (connection.stream.sendItem === void 0) return errorResponse("not-connected", 409);
		try {
			connection.stream.sendItem(input.value);
		} catch (error) {
			const failure = toHostError(error);
			if (transportStreamConnections.get(key) === connection) transportStreamConnections.delete(key);
			return errorResponse(failure.code, 409, failure.detail);
		}
		return jsonResponse({ ok: true });
	}
	async function handleTransportStreamEnd(request) {
		if (request.method !== "POST") return errorResponse("bad-request", 405);
		let text;
		try {
			text = await request.text();
		} catch {
			return errorResponse("bad-request", 400);
		}
		if (text.length > MAX_TRANSPORT_STREAM_BYTES) return errorResponse("too-large", 413);
		let input;
		try {
			input = JSON.parse(text);
		} catch {
			return errorResponse("bad-request", 400);
		}
		if (!isRecord(input)) return errorResponse("bad-request", 400);
		const hostId = normalizeHostId(input.hostId);
		if (hostId === null) return errorResponse("bad-request", 400);
		const connectionId = normalizeConnectionId(input.connectionId);
		if (connectionId === null) return errorResponse("bad-request", 400);
		const key = `${hostId}:${connectionId}`;
		const connection = transportStreamConnections.get(key);
		if (connection === void 0) return errorResponse("not-found", 404);
		if (connection.stream.sendEnd === void 0) return errorResponse("not-connected", 409);
		try {
			connection.stream.sendEnd();
		} catch (error) {
			const failure = toHostError(error);
			if (transportStreamConnections.get(key) === connection) transportStreamConnections.delete(key);
			return errorResponse(failure.code, 409, failure.detail);
		}
		return jsonResponse({ ok: true });
	}
	async function handleTransportUpload(request) {
		if (request.method !== "POST") return errorResponse("bad-request", 405);
		let url;
		try {
			url = new URL(request.url);
		} catch {
			return errorResponse("bad-request", 400);
		}
		const hostId = normalizeHostId(url.searchParams.get("hostId"));
		if (hostId === null) return errorResponse("bad-request", 400);
		const sessionId = normalizeSessionId(url.searchParams.get("sessionId"));
		if (sessionId === null) return errorResponse("bad-request", 400);
		const nameParam = url.searchParams.get("name");
		const name = nameParam === null ? null : normalizeUploadParam(nameParam, MAX_UPLOAD_NAME_LENGTH);
		if (nameParam !== null && name === null) return errorResponse("bad-request", 400);
		const mediaTypeParam = url.searchParams.get("mediaType");
		const mediaType = mediaTypeParam === null ? null : normalizeUploadParam(mediaTypeParam, MAX_UPLOAD_MEDIA_TYPE_LENGTH);
		if (mediaTypeParam !== null && mediaType === null) return errorResponse("bad-request", 400);
		try {
			await refreshHosts();
		} catch (error) {
			const failure = error instanceof HubError ? error : toHostError(error);
			return errorResponse(failure.code, sessionFailureStatus(failure), failure.detail);
		}
		const host = hosts.find((entry) => entry.id === hostId);
		if (host === void 0) return errorResponse("not-found", 404);
		const monitor = monitors.get(hostId);
		const bodyReplayable = request.body === null;
		let forceAccess = false;
		for (let attempt = 0; attempt < 3; attempt += 1) {
			let auth;
			let cookie;
			try {
				auth = await authFor(host, request.signal, forceAccess);
				forceAccess = false;
				cookie = monitor !== void 0 ? await cookieFor(monitor, auth, request.signal) : (await connectApi(host.url, auth, request.signal, fetchImpl)).cookie;
			} catch (error) {
				const failure = toHostError(error);
				if ((failure.accessRefresh || failure.refresh) && attempt < 2) {
					if (failure.accessRefresh) forceAccess = true;
					if (failure.refresh && monitor !== void 0) monitor.httpCookie = null;
					continue;
				}
				return errorResponse(failure.code, sessionFailureStatus(failure), failure.detail);
			}
			const target = new URL(joinUrl(host.url, FILE_UPLOAD_PATH.replace(/^\/+/, "")));
			target.searchParams.set("sessionId", sessionId);
			if (name !== null) target.searchParams.set("name", name);
			if (mediaType !== null) target.searchParams.set("mediaType", mediaType);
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
				signal: request.signal
			};
			if (request.body !== null) {
				init.body = request.body;
				init.duplex = "half";
			}
			let response;
			try {
				response = await fetchImpl(target, init);
			} catch (error) {
				const failure = toHostError(error);
				return errorResponse(failure.code, sessionFailureStatus(failure), failure.detail);
			}
			if (isAccessChallengeParts(response.status, (header) => response.headers.get(header) ?? void 0)) {
				try {
					await response.body?.cancel();
				} catch {}
				if (bodyReplayable && attempt < 2) {
					forceAccess = true;
					continue;
				}
				const suffix = bodyReplayable ? "" : " (streaming upload body cannot be replayed)";
				return errorResponse("access-required", 401, `HTTP ${response.status}${suffix}`);
			}
			if (response.status === 401) {
				try {
					await response.body?.cancel();
				} catch {}
				if (monitor !== void 0) monitor.httpCookie = null;
				if (bodyReplayable && attempt < 2) continue;
				return errorResponse("auth-failed", 401, `HTTP 401${bodyReplayable ? "" : " (streaming upload body cannot be replayed)"}`);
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
		return errorResponse("auth-failed", 401);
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
		let pending = oauthFlows.get(state);
		if (pending === void 0 && state !== "") {
			await refreshHosts();
			pending = oauthFlows.get(state);
		}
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
		for (const connection of [...eventConnections.values()]) try {
			connection.stream.cancel();
		} catch {}
		eventConnections.clear();
		eventOpenGenerations.clear();
		for (const connection of [...transportStreamConnections.values()]) try {
			connection.stream.cancel();
		} catch {}
		transportStreamConnections.clear();
		for (const handle of [...followStreams]) handle.stop();
		followStreams.clear();
		for (const monitor of monitors.values()) monitor.stop();
		monitors.clear();
		oauthFlows.clear();
		oauthStates.clear();
		consumedStates.clear();
		stalePendingAttempts.clear();
		aggregateCache = null;
		aggregateInFlight = null;
		transportSessionsCache = null;
		transportSessionsInFlight = null;
	}
	return {
		start,
		dispose,
		refreshHosts,
		invalidateAggregate,
		handleHosts,
		handleAggregate,
		handleOAuthCallback,
		handleSession,
		handleSessionFollow,
		handleTransportSessions,
		handleTransportRpc,
		handleTransportStream,
		handleTransportStreamItem,
		handleTransportStreamEnd,
		handleTransportUpload
	};
}

export { HubError, SCOPE, createHub };