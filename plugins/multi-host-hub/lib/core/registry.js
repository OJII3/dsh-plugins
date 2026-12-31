import { randomUUID } from "node:crypto";
import { isHostId } from "../protocol/ids.js";
import { HubError } from "../protocol/errors.js";
import { normalizeBaseUrl } from "../remote-host/api.js";
import { SCOPE } from "./constants.js";
import { normalizeName, readAuthFields, readPayload, readSaveDshToken, resolveHostUrl } from "./util.js";

// src/core/registry.ts
const LEGACY_CLOUDFLARE_ID = "cloudflare";
function createRegistry(deps) {
	const { credentials, warn } = deps;
	let hosts = [];
	let disposed = false;
	let reconcileChain = Promise.resolve();
	async function loadHosts() {
		const entries = await credentials.listRecords();
		const result = [];
		for (const entry of entries) {
			const key = typeof entry?.key === "string" ? entry.key : "";
			if (!key.startsWith(`${"multi-host-hub"}/`)) continue;
			const id = key.slice(SCOPE.length + 1);
			if (id === LEGACY_CLOUDFLARE_ID) continue;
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
			deps.auth.syncOAuthState(id, payload.oauth, url.value);
			await deps.auth.restorePendingFlow(id, payload.oauthPending);
			deps.auth.syncDshCookie(id, payload.dshCookie);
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
	function applyHosts(next) {
		const desired = new Map(next.map((host) => [host.id, host]));
		for (const monitor of deps.monitor.list()) {
			const host = desired.get(monitor.host.id);
			if (host === void 0 || host.url !== monitor.host.url || host.dshToken !== monitor.host.dshToken) deps.monitor.stop(monitor.host.id);
		}
		deps.auth.retainHosts(next);
		hosts = next;
		for (const host of next) if (!deps.monitor.has(host.id)) deps.monitor.start(host);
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
		if (!isHostId(id)) throw new HubError("invalid-id");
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
					delete payload.dshCookie;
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
		if (urlChanged) deps.auth.dropHost(id);
		deps.invalidate();
		await refreshHosts();
		return {
			id,
			name,
			url: url.value
		};
	}
	async function deleteHost(rawId) {
		const id = typeof rawId === "string" ? rawId : "";
		if (!isHostId(id)) throw new HubError("invalid-id");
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
		deps.monitor.stop(id);
		deps.auth.dropHost(id);
		deps.invalidate();
		await refreshHosts();
	}
	function dispose() {
		disposed = true;
	}
	return {
		list: () => hosts,
		find: (id) => hosts.find((entry) => entry.id === id),
		refreshHosts,
		settled: () => reconcileChain,
		saveHost,
		deleteHost,
		dispose
	};
}

export { createRegistry };