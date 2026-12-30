import { MAX_REQUEST_BYTES } from "./constants.js";
import { HostError, HubError, sessionFailureStatus } from "../protocol/errors.js";
import { errorResponse, isRecord, jsonResponse, normalizeHostId } from "../protocol/http.js";
import { callbackPage, htmlResponse, localeFromRequest } from "./util.js";

// src/core/routes.ts
function createRoutes(deps) {
	async function handleHosts(request) {
		if (request.method === "GET") {
			await deps.refreshHosts();
			return jsonResponse({ hosts: deps.listHosts().map((host) => {
				return {
					id: host.id,
					name: host.name,
					url: host.url,
					oauth: deps.oauthView(host.id)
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
		if (text.length > 16384) return errorResponse("too-large", 413);
		let input;
		try {
			input = JSON.parse(text);
		} catch {
			return errorResponse("bad-request", 400);
		}
		if (!isRecord(input)) return errorResponse("bad-request", 400);
		try {
			if (input.action === "save") {
				const host = await deps.saveHost(input);
				return jsonResponse({
					ok: true,
					host
				});
			}
			if (input.action === "delete") {
				await deps.deleteHost(input.id);
				return jsonResponse({ ok: true });
			}
			if (input.action === "oauth-start") {
				const started = await deps.startOAuth(input);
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
	async function handleAggregate() {
		try {
			const body = await deps.aggregate();
			return jsonResponse(body);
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
		let pending = deps.getOAuthFlow(state);
		if (pending === void 0 && state !== "") {
			await deps.refreshHosts();
			pending = deps.getOAuthFlow(state);
		}
		const locale = pending?.locale ?? localeFromRequest(request);
		const code = url.searchParams.get("code") ?? "";
		const error = url.searchParams.get("error") ?? "";
		const errorDescription = url.searchParams.get("error_description") ?? "";
		try {
			const completed = await deps.completeOAuth({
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
	async function handleWorkspace(request) {
		if (request.method !== "POST") return errorResponse("bad-request", 405);
		let text;
		try {
			text = await request.text();
		} catch {
			return errorResponse("bad-request", 400);
		}
		if (text.length > 16384) return errorResponse("too-large", 413);
		let input;
		try {
			input = JSON.parse(text);
		} catch {
			return errorResponse("bad-request", 400);
		}
		if (!isRecord(input)) return errorResponse("bad-request", 400);
		const hostId = normalizeHostId(input.hostId);
		if (hostId === null) return errorResponse("bad-request", 400);
		try {
			const workspace = await deps.initializeWorkspace(hostId);
			return jsonResponse({
				ok: true,
				workspace: workspace ?? null
			});
		} catch (error) {
			const failure = error instanceof HubError || error instanceof HostError ? error : new HubError("storage", error instanceof Error ? error.message : String(error));
			return errorResponse(failure.code, sessionFailureStatus(failure), failure.detail);
		}
	}
	return {
		handleHosts,
		handleAggregate,
		handleOAuthCallback,
		handleWorkspace
	};
}

export { createRoutes };