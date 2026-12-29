import { createHash, randomBytes } from "node:crypto";

// src/oauth.ts
/**
* Cloudflare Access Managed OAuth helpers for the multi-host hub. Implements
* protected resource discovery (RFC 9728), authorization server metadata
* (RFC 8414), dynamic client registration (RFC 7591), and the authorization
* code flow with PKCE (RFC 7636).
*/
const REQUEST_TIMEOUT_MS = 15e3;
const PROBE_TIMEOUT_MS = 1e4;
/** Failure carrying a stable code the hub maps to a user-facing error. */
var OAuthError = class extends Error {
	code;
	detail;
	providerError;
	network;
	constructor(code, detail = "", providerError = "", network = false) {
		super(detail === "" ? code : `${code}: ${detail}`);
		this.name = "OAuthError";
		this.code = code;
		this.detail = detail;
		this.providerError = providerError;
		this.network = network;
	}
};
function deadline(parent, ms) {
	const timeout = AbortSignal.timeout(ms);
	return parent === void 0 ? timeout : AbortSignal.any([parent, timeout]);
}
function networkDetail(error) {
	if (error instanceof Error) {
		if (error.name === "TimeoutError" || error.name === "AbortError") return "request timed out";
		return error.message;
	}
	return String(error);
}
async function readJson(response) {
	try {
		const value = await response.json();
		return typeof value === "object" && value !== null && !Array.isArray(value) ? value : null;
	} catch {
		return null;
	}
}
function oauthFailure(payload, status) {
	if (payload !== null) {
		const providerError = typeof payload.error === "string" ? payload.error : "";
		const parts = [providerError, typeof payload.error_description === "string" ? payload.error_description : ""].filter((part) => part !== "");
		if (parts.length > 0) return {
			detail: `HTTP ${status}: ${parts.join(": ")}`,
			providerError
		};
	}
	return {
		detail: `HTTP ${status}`,
		providerError: ""
	};
}
function endpointUrl(value) {
	if (typeof value !== "string" || value === "") return null;
	try {
		const url = new URL(value);
		if (url.protocol !== "https:" && url.protocol !== "http:") return null;
		return url.toString();
	} catch {
		return null;
	}
}
async function discoverOAuth(base, fetchImpl = fetch, signal) {
	const origin = new URL(base).origin;
	let probe;
	try {
		probe = await fetchImpl(`${origin}/`, {
			method: "GET",
			redirect: "manual",
			headers: { accept: "application/json" },
			signal: deadline(signal, PROBE_TIMEOUT_MS)
		});
	} catch (error) {
		throw new OAuthError("oauth-unavailable", networkDetail(error), "", true);
	}
	let probeBody = "";
	try {
		probeBody = await probe.text();
	} catch {}
	if (probe.status >= 300 && probe.status < 400) {
		const location = probe.headers.get("location") ?? "";
		if (/cloudflareaccess\.com/i.test(location)) throw new OAuthError("oauth-unavailable", "Managed OAuth is not enabled for this host; enable it on the host's Access application and allow the hub callback URL as a redirect URI (see the README).");
	}
	const headerMatch = (probe.headers.get("www-authenticate") ?? "").match(/resource_metadata="([^"]+)"/i);
	let resourceMetadataUrl = headerMatch === null ? null : headerMatch[1] ?? null;
	if (resourceMetadataUrl === null && probe.status === 401) try {
		const parsed = JSON.parse(probeBody);
		if (typeof parsed?.resource_metadata === "string") resourceMetadataUrl = parsed.resource_metadata;
	} catch {}
	if (resourceMetadataUrl === null) resourceMetadataUrl = `${origin}/.well-known/cloudflare-access-protected-resource`;
	let metadataLocation;
	try {
		metadataLocation = new URL(resourceMetadataUrl);
	} catch {
		throw new OAuthError("oauth-unavailable", "Cloudflare Access returned an invalid resource metadata URL.");
	}
	if (metadataLocation.protocol !== "https:" && metadataLocation.protocol !== "http:") throw new OAuthError("oauth-unavailable", "Cloudflare Access returned an unsupported resource metadata URL.");
	if (metadataLocation.origin !== origin) throw new OAuthError("oauth-unavailable", "Cloudflare Access returned a resource metadata URL outside the host origin.");
	let metadataResponse;
	try {
		metadataResponse = await fetchImpl(metadataLocation, {
			method: "GET",
			headers: { accept: "application/json" },
			signal: deadline(signal, PROBE_TIMEOUT_MS)
		});
	} catch (error) {
		throw new OAuthError("oauth-unavailable", networkDetail(error), "", true);
	}
	const resourceMetadata = await readJson(metadataResponse);
	if (!metadataResponse.ok || resourceMetadata === null) throw new OAuthError("oauth-unavailable", `protected resource metadata returned HTTP ${metadataResponse.status}.`);
	let authorizationServer = (Array.isArray(resourceMetadata.authorization_servers) ? resourceMetadata.authorization_servers.filter((server) => endpointUrl(server) !== null) : [])[0];
	if (authorizationServer === void 0 && typeof resourceMetadata.team_domain === "string") authorizationServer = endpointUrl(`https://${resourceMetadata.team_domain}`) ?? void 0;
	if (authorizationServer === void 0) throw new OAuthError("oauth-unavailable", "protected resource metadata names no authorization server.");
	const metadataUrl = `${authorizationServer.replace(/\/+$/, "")}/.well-known/oauth-authorization-server`;
	let serverResponse;
	try {
		serverResponse = await fetchImpl(metadataUrl, {
			method: "GET",
			headers: { accept: "application/json" },
			signal: deadline(signal, PROBE_TIMEOUT_MS)
		});
	} catch (error) {
		throw new OAuthError("oauth-unavailable", networkDetail(error), "", true);
	}
	const metadata = await readJson(serverResponse);
	if (!serverResponse.ok || metadata === null) throw new OAuthError("oauth-unavailable", `authorization server metadata returned HTTP ${serverResponse.status}.`);
	const authorizationEndpoint = endpointUrl(metadata.authorization_endpoint);
	const tokenEndpoint = endpointUrl(metadata.token_endpoint);
	const registrationEndpoint = endpointUrl(metadata.registration_endpoint);
	const grantTypes = Array.isArray(metadata.grant_types_supported) ? metadata.grant_types_supported : [];
	const authMethods = Array.isArray(metadata.token_endpoint_auth_methods_supported) ? metadata.token_endpoint_auth_methods_supported : [];
	const challengeMethods = Array.isArray(metadata.code_challenge_methods_supported) ? metadata.code_challenge_methods_supported : [];
	if (authorizationEndpoint === null || tokenEndpoint === null || registrationEndpoint === null) throw new OAuthError("oauth-unavailable", "authorization server metadata is missing OAuth endpoints.");
	if (!authMethods.includes("none") || !challengeMethods.includes("S256") || !grantTypes.includes("authorization_code")) throw new OAuthError("oauth-unavailable", "authorization server does not support public clients with PKCE.");
	return {
		authorizationServer: authorizationServer.replace(/\/+$/, ""),
		resource: origin,
		authorizationEndpoint,
		tokenEndpoint,
		registrationEndpoint
	};
}
async function registerOAuthClient(metadata, options) {
	const fetchImpl = options.fetchImpl ?? fetch;
	let response;
	try {
		response = await fetchImpl(metadata.registrationEndpoint, {
			method: "POST",
			headers: {
				accept: "application/json",
				"content-type": "application/json"
			},
			body: JSON.stringify({
				redirect_uris: [options.redirectUri],
				token_endpoint_auth_method: "none",
				grant_types: ["authorization_code"],
				response_types: ["code"],
				resource: metadata.resource,
				client_name: "DSH multi-host hub"
			}),
			signal: deadline(options.signal, REQUEST_TIMEOUT_MS)
		});
	} catch (error) {
		throw new OAuthError("oauth-registration-failed", networkDetail(error), "", true);
	}
	const payload = await readJson(response);
	if (!response.ok || payload === null || typeof payload.client_id !== "string" || payload.client_id === "") {
		const failure = oauthFailure(payload, response.status);
		throw new OAuthError("oauth-registration-failed", `${failure.detail} (redirect URI ${options.redirectUri})`, failure.providerError);
	}
	return { clientId: payload.client_id };
}
function generatePkce() {
	for (;;) {
		const verifier = randomBytes(32).toString("base64url");
		const challenge = createHash("sha256").update(verifier).digest("base64url");
		if (/^[A-Za-z0-9]/.test(challenge)) return {
			verifier,
			challenge
		};
	}
}
function generateState() {
	return randomBytes(24).toString("base64url");
}
function buildAuthorizeUrl(metadata, flow) {
	const url = new URL(metadata.authorizationEndpoint);
	url.searchParams.set("client_id", flow.clientId);
	url.searchParams.set("redirect_uri", flow.redirectUri);
	url.searchParams.set("response_type", "code");
	url.searchParams.set("code_challenge", flow.challenge);
	url.searchParams.set("code_challenge_method", "S256");
	url.searchParams.set("resource", metadata.resource);
	url.searchParams.set("state", flow.state);
	return url.toString();
}
async function exchangeOAuthCode(tokenEndpoint, params, fetchImpl = fetch, signal) {
	return tokenRequest(tokenEndpoint, new URLSearchParams({
		grant_type: "authorization_code",
		code: params.code,
		client_id: params.clientId,
		redirect_uri: params.redirectUri,
		code_verifier: params.verifier
	}), "oauth-token-failed", fetchImpl, signal);
}
async function refreshOAuthToken(tokenEndpoint, params, fetchImpl = fetch, signal) {
	return tokenRequest(tokenEndpoint, new URLSearchParams({
		grant_type: "refresh_token",
		refresh_token: params.refreshToken,
		client_id: params.clientId
	}), "oauth-token-failed", fetchImpl, signal);
}
async function tokenRequest(tokenEndpoint, body, errorCode, fetchImpl, signal) {
	let response;
	try {
		response = await fetchImpl(tokenEndpoint, {
			method: "POST",
			headers: {
				accept: "application/json",
				"content-type": "application/x-www-form-urlencoded"
			},
			body: body.toString(),
			signal: deadline(signal, REQUEST_TIMEOUT_MS)
		});
	} catch (error) {
		throw new OAuthError(errorCode, networkDetail(error), "", true);
	}
	const payload = await readJson(response);
	if (!response.ok || payload === null || typeof payload.access_token !== "string" || payload.access_token === "") {
		const failure = oauthFailure(payload, response.status);
		throw new OAuthError(errorCode, failure.detail, failure.providerError);
	}
	const expiresIn = typeof payload.expires_in === "number" && Number.isFinite(payload.expires_in) && payload.expires_in > 0 ? payload.expires_in : 900;
	return {
		accessToken: payload.access_token,
		refreshToken: typeof payload.refresh_token === "string" ? payload.refresh_token : "",
		expiresIn
	};
}

export { OAuthError, buildAuthorizeUrl, discoverOAuth, exchangeOAuthCode, generatePkce, generateState, refreshOAuthToken, registerOAuthClient };