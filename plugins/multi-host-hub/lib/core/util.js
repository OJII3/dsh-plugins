import { OAuthError } from "../remote-host/oauth.js";
import { normalizeBaseUrl, normalizeDshToken, parseAuthToken, parseDshAuthInput } from "../remote-host/api.js";
import { HostError, HubError, sessionFailureStatus } from "../protocol/errors.js";
import { errorResponse, isRecord, jsonResponse, normalizeConnectionId, normalizeHostId, normalizeSessionId } from "../protocol/http.js";

// src/core/util.ts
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
	const { name, url, dshToken, token, oauth, oauthPending, dshCookie } = record.payload;
	return {
		name,
		url,
		dshToken,
		token,
		oauth,
		oauthPending,
		dshCookie
	};
}
function normalizeDshCookie(raw) {
	if (!isRecord(raw)) return null;
	if (typeof raw.cookie !== "string") return null;
	const cookie = raw.cookie.trim();
	if (cookie === "" || cookie.length > 8192) return null;
	if (/[\u0000-\u001f\u007f]/.test(cookie)) return null;
	if (typeof raw.expiresAt !== "number" || !Number.isFinite(raw.expiresAt)) return null;
	return {
		cookie,
		expiresAt: raw.expiresAt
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

export { HubError, errorResponse, isRecord, jsonResponse, normalizeConnectionId, normalizeDshCookie, normalizeHostId, normalizeLocale, normalizeName, normalizeOAuthFlow, normalizeOAuthState, normalizeOrigin, normalizeReadState, normalizeSessionId, normalizeSessionRow, oauthHubError, readAuthFields, readPayload, readSaveDshToken, resolveHostUrl, sessionFailureStatus, sleep, snapshotOAuth };