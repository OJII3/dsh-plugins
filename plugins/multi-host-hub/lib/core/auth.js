import { isHostId } from "../protocol/ids.js";
import { OAUTH_CALLBACK_PATH } from "../protocol/routes.js";
import { OAuthError, buildAuthorizeUrl, discoverOAuth, exchangeOAuthCode, generatePkce, generateState, refreshOAuthToken, registerOAuthClient } from "../oauth.js";
import { isRecord } from "../protocol/http.js";
import { HostError, HubError, toHostError } from "../protocol/errors.js";
import { MAX_PENDING_FLOWS, OAUTH_FLOW_TTL_MS, OAUTH_REFRESH_MARGIN_MS, SCOPE } from "./constants.js";
import { normalizeLocale, normalizeOAuthFlow, normalizeOAuthState, normalizeOrigin, oauthHubError, snapshotOAuth } from "./util.js";

// src/core/auth.ts
function createAuth(deps) {
	const { credentials, fetchImpl, now, warn } = deps;
	const oauthStates = /* @__PURE__ */ new Map();
	const oauthFlows = /* @__PURE__ */ new Map();
	const consumedStates = /* @__PURE__ */ new Set();
	const stalePendingAttempts = /* @__PURE__ */ new Set();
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
		for (const [state, flow] of [...oauthFlows.entries()]) if (nowMs - flow.createdAt > 6e5) oauthFlows.delete(state);
	}
	function evictOAuthFlows() {
		while (oauthFlows.size > 50) {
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
		if (nowMs - flow.createdAt > 6e5) return;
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
					if (now() - pending.flow.createdAt <= 6e5) return void 0;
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
	async function restorePendingFlow(hostId, rawPending) {
		const pending = normalizeOAuthFlow(rawPending, hostId);
		if (pending !== null) {
			if (now() - pending.flow.createdAt <= 6e5) restoreOAuthFlow(pending.state, pending.flow);
			else if (!oauthFlows.has(pending.state)) {
				if (await clearStaleOAuthPending(hostId, pending.state)) consumedStates.delete(pending.state);
			}
		} else if (rawPending !== void 0 && rawPending !== null) {
			const pendingState = isRecord(rawPending) && typeof rawPending.state === "string" ? rawPending.state.trim() : "";
			if (!(pendingState !== "" && oauthFlows.has(pendingState))) {
				if (await clearStaleOAuthPending(hostId, pendingState)) {
					if (pendingState !== "") consumedStates.delete(pendingState);
				}
			}
		}
	}
	function retainHosts(hosts) {
		const desired = new Map(hosts.map((host) => [host.id, host]));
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
	}
	function dropHost(id) {
		oauthStates.delete(id);
		for (const [state, flow] of [...oauthFlows.entries()]) if (flow.hostId === id) oauthFlows.delete(state);
	}
	function oauthView(id) {
		const oauth = oauthStates.get(id);
		return oauth === void 0 ? {
			connected: false,
			expiresAt: null
		} : {
			connected: oauth.accessToken !== "" || oauth.refreshToken !== "",
			expiresAt: oauth.expiresAt > 0 ? oauth.expiresAt : null
		};
	}
	function getFlow(state) {
		return oauthFlows.get(state);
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
		if (!forceAccess && state.accessToken !== "" && state.expiresAt - 6e4 > nowMs) return {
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
	async function startOAuth(input) {
		const id = typeof input.id === "string" ? input.id : "";
		if (!isHostId(id)) throw new HubError("invalid-id");
		const origin = normalizeOrigin(input.origin);
		if ("error" in origin) throw new HubError("invalid-origin");
		await deps.refreshHosts();
		const host = deps.findHost(id);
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
			await deps.refreshHosts();
			if (consumedStates.has(state)) throw new HubError("oauth-expired");
			found = oauthFlows.get(state);
			if (found === void 0) throw new HubError("oauth-expired");
		}
		const flow = found;
		oauthFlows.delete(state);
		consumedStates.add(state);
		if (await clearOAuthPending(flow.hostId, state)) {
			await deps.awaitHostsSettled();
			consumedStates.delete(state);
		}
		if (now() - flow.createdAt > 6e5) throw new HubError("oauth-expired");
		if (typeof params.error === "string" && params.error !== "") {
			const description = typeof params.errorDescription === "string" && params.errorDescription !== "" ? params.errorDescription : params.error;
			throw new HubError(params.error === "access_denied" ? "oauth-denied" : "oauth-token-failed", description);
		}
		if (typeof params.code !== "string" || params.code === "") throw new HubError("oauth-token-failed", "missing authorization code");
		await deps.refreshHosts();
		const host = deps.findHost(flow.hostId);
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
		deps.stopMonitor(flow.hostId);
		deps.invalidate();
		await deps.refreshHosts();
		return {
			hostId: flow.hostId,
			hostName: host.name
		};
	}
	function dispose() {
		oauthFlows.clear();
		oauthStates.clear();
		consumedStates.clear();
		stalePendingAttempts.clear();
	}
	return {
		syncOAuthState,
		restorePendingFlow,
		retainHosts,
		dropHost,
		oauthView,
		getFlow,
		authFor,
		startOAuth,
		completeOAuth,
		dispose
	};
}

export { createAuth };