import { HostError, HubError, toHostError } from "../protocol/errors.js";
import { isHostId } from "../protocol/ids.js";
import { OAUTH_CALLBACK_PATH } from "../protocol/routes.js";
import { OAuthError, buildAuthorizeUrl, discoverOAuth, exchangeOAuthCode, generatePkce, generateState, refreshOAuthToken, registerOAuthClient } from "../oauth.js";
import { isRecord } from "../protocol/http.js";
import { exchangeDshSession } from "../remote.js";
import { MAX_PENDING_FLOWS, OAUTH_FLOW_TTL_MS, OAUTH_REFRESH_MARGIN_MS, SCOPE } from "./constants.js";
import { normalizeDshCookie, normalizeLocale, normalizeOAuthFlow, normalizeOAuthState, normalizeOrigin, oauthHubError, snapshotOAuth } from "./util.js";

// src/core/auth.ts
function abortFailure(signal) {
	const reason = signal.reason;
	if (reason instanceof HostError) return reason;
	return new HostError("timeout", "");
}
async function raceWithSignal(promise, signal) {
	if (signal === void 0) return promise;
	if (signal.aborted) throw abortFailure(signal);
	let onAbort = null;
	const aborted = new Promise((_resolve, reject) => {
		onAbort = () => reject(abortFailure(signal));
		signal.addEventListener("abort", onAbort, { once: true });
	});
	try {
		return await Promise.race([promise, aborted]);
	} finally {
		if (onAbort !== null) signal.removeEventListener("abort", onAbort);
	}
}
function createAuth(deps) {
	const { credentials, fetchImpl, now, warn } = deps;
	const oauthStates = /* @__PURE__ */ new Map();
	const oauthFlows = /* @__PURE__ */ new Map();
	const consumedStates = /* @__PURE__ */ new Set();
	const stalePendingAttempts = /* @__PURE__ */ new Set();
	const dshCookies = /* @__PURE__ */ new Map();
	const dshCookiePending = /* @__PURE__ */ new Map();
	const hostGenerations = /* @__PURE__ */ new Map();
	const knownHosts = /* @__PURE__ */ new Map();
	function bumpHostGeneration(hostId) {
		hostGenerations.set(hostId, (hostGenerations.get(hostId) ?? 0) + 1);
		dshCookiePending.delete(hostId);
		dshCookies.delete(hostId);
	}
	function syncOAuthState(id, rawOAuth, hostUrl) {
		const existing = oauthStates.get(id);
		if (existing !== void 0) {
			if (existing.resource !== new URL(hostUrl).origin) oauthStates.delete(id);
			return;
		}
		const state = normalizeOAuthState(rawOAuth);
		if (state !== null) oauthStates.set(id, state);
	}
	function syncDshCookie(hostId, raw) {
		const cookie = normalizeDshCookie(raw);
		if (cookie === null) return;
		const existing = dshCookies.get(hostId);
		if (existing !== void 0 && existing.expiresAt >= cookie.expiresAt) return;
		dshCookies.set(hostId, cookie);
	}
	async function persistDshCookie(hostId, cookie, generation) {
		try {
			await credentials.modifyRecord(`${SCOPE}/${hostId}`, async (current) => {
				if ((hostGenerations.get(hostId) ?? 0) !== generation) return void 0;
				if (current === void 0 || !isRecord(current.payload)) return void 0;
				return {
					...current,
					payload: {
						...current.payload,
						dshCookie: {
							cookie: cookie.cookie,
							expiresAt: cookie.expiresAt
						}
					}
				};
			});
		} catch (error) {
			warn(`could not store DSH session cookie for ${hostId}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	async function invalidateDshCookie(hostId, cookie) {
		if (cookie === void 0) dshCookies.delete(hostId);
		else {
			const current = dshCookies.get(hostId);
			if (current !== void 0 && current.cookie === cookie) dshCookies.delete(hostId);
		}
		try {
			await credentials.modifyRecord(`${SCOPE}/${hostId}`, async (current) => {
				if (current === void 0 || !isRecord(current.payload)) return void 0;
				const stored = current.payload.dshCookie;
				if (stored === void 0) return void 0;
				if (cookie !== void 0 && (!isRecord(stored) || stored.cookie !== cookie)) return void 0;
				const payload = { ...current.payload };
				delete payload.dshCookie;
				return {
					...current,
					payload
				};
			});
		} catch (error) {
			warn(`could not clear DSH session cookie for ${hostId}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	async function cookieFor(host, auth, signal) {
		const current = dshCookies.get(host.id);
		if (current !== void 0 && current.expiresAt - 6e4 > now()) return current.cookie;
		if (signal?.aborted === true) throw abortFailure(signal);
		let pending = dshCookiePending.get(host.id);
		if (pending === void 0) {
			const generation = hostGenerations.get(host.id) ?? 0;
			pending = (async () => {
				const connection = await exchangeDshSession(host.url, auth, void 0, fetchImpl, "answer");
				if ((hostGenerations.get(host.id) ?? 0) !== generation) throw new HostError("auth-failed", "host changed during DSH session exchange");
				dshCookies.set(host.id, connection);
				await persistDshCookie(host.id, connection, generation);
				if ((hostGenerations.get(host.id) ?? 0) !== generation) {
					await invalidateDshCookie(host.id, connection.cookie);
					throw new HostError("auth-failed", "host changed during DSH session exchange");
				}
				return connection.cookie;
			})();
			dshCookiePending.set(host.id, pending);
			const cleanup = () => {
				if (dshCookiePending.get(host.id) === pending) dshCookiePending.delete(host.id);
			};
			pending.then(cleanup, cleanup);
		}
		return raceWithSignal(pending, signal);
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
		for (const [id, url] of [...knownHosts.entries()]) {
			const host = desired.get(id);
			if (host === void 0 || host.url !== url) bumpHostGeneration(id);
		}
		for (const id of [...dshCookies.keys()]) if (!desired.has(id)) dshCookies.delete(id);
		knownHosts.clear();
		for (const host of hosts) knownHosts.set(host.id, host.url);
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
		bumpHostGeneration(id);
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
	async function refreshOAuth(host, state) {
		if (state.refreshing !== null) return state.refreshing;
		const generation = hostGenerations.get(host.id) ?? 0;
		const changed = () => (hostGenerations.get(host.id) ?? 0) !== generation;
		const pending = (async () => {
			try {
				const tokens = await refreshOAuthToken(state.tokenEndpoint, {
					clientId: state.clientId,
					refreshToken: state.refreshToken
				}, fetchImpl);
				if (changed()) throw new HostError("auth-failed", "host changed during OAuth refresh");
				state.accessToken = tokens.accessToken;
				state.refreshToken = tokens.refreshToken === "" ? state.refreshToken : tokens.refreshToken;
				state.expiresAt = now() + tokens.expiresIn * 1e3;
				await persistOAuth(host.id, state, generation);
				if (changed()) throw new HostError("auth-failed", "host changed during OAuth refresh");
				return state.accessToken;
			} catch (error) {
				if (error instanceof HostError) throw error;
				if (error instanceof OAuthError) {
					if (error.network) {
						const timedOut = error.detail.includes("timed out") || error.detail.includes("aborted");
						throw new HostError(timedOut ? "timeout" : "unreachable", error.detail);
					}
					if (changed()) throw new HostError("auth-failed", "host changed during OAuth refresh");
					state.accessToken = "";
					state.refreshToken = "";
					state.expiresAt = 0;
					await persistOAuth(host.id, state, generation);
					throw new HostError("access-required", error.detail);
				}
				throw toHostError(error);
			}
		})();
		state.refreshing = pending;
		const cleanup = () => {
			if (state.refreshing === pending) state.refreshing = null;
		};
		pending.then(cleanup, cleanup);
		return pending;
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
			if (signal?.aborted === true) throw abortFailure(signal);
			const accessToken = await raceWithSignal(refreshOAuth(host, state), signal);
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
	async function persistOAuth(hostId, state, generation) {
		try {
			await credentials.modifyRecord(`${SCOPE}/${hostId}`, async (current) => {
				if (generation !== void 0 && (hostGenerations.get(hostId) ?? 0) !== generation) return void 0;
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
		const ids = /* @__PURE__ */ new Set([
			...hostGenerations.keys(),
			...dshCookiePending.keys(),
			...dshCookies.keys(),
			...knownHosts.keys()
		]);
		for (const id of ids) bumpHostGeneration(id);
		oauthFlows.clear();
		oauthStates.clear();
		consumedStates.clear();
		stalePendingAttempts.clear();
		knownHosts.clear();
	}
	return {
		syncOAuthState,
		restorePendingFlow,
		syncDshCookie,
		invalidateDshCookie,
		cookieFor,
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