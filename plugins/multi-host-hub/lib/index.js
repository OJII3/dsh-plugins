import { SCOPE, createHub } from "./hub.js";
import { resolveCloudflareConfig } from "./cloudflare.js";

// src/index.ts
/** Stable plugin name. */
const name = "multi-host-hub";
/** Host services required by the hub. */
const inject = ["connection", "credentials"];
async function apply(ctx) {
	const hub = createHub({
		credentials: ctx.credentials,
		logger: ctx.logger ?? console,
		cloudflare: resolveCloudflareConfig(typeof process === "undefined" ? {} : process.env)
	});
	ctx.effect(() => ctx.connection.fetch.register({
		path: "/api/multi-host-hub/hosts",
		methods: ["GET", "POST"],
		requestBody: "buffered",
		fetch: (request) => hub.handleHosts(request)
	}), "multi-host-hub: hosts route");
	ctx.effect(() => ctx.connection.fetch.register({
		path: "/api/multi-host-hub/aggregate",
		methods: ["GET"],
		requestBody: "buffered",
		fetch: () => hub.handleAggregate()
	}), "multi-host-hub: aggregate route");
	ctx.effect(() => ctx.connection.fetch.register({
		path: "/api/multi-host-hub/oauth/callback",
		methods: ["GET"],
		requestBody: "buffered",
		fetch: (request) => hub.handleOAuthCallback(request)
	}), "multi-host-hub: oauth callback route");
	ctx.effect(() => () => {
		hub.dispose();
	}, "multi-host-hub: monitors");
	ctx.on("credentials/record-updated", (key) => {
		const recordKey = String(key);
		if (!recordKey.startsWith(`${"multi-host-hub"}/`)) return;
		if (recordKey === `${"multi-host-hub"}/${"cloudflare"}`) hub.invalidateCloudflareTokens();
		hub.invalidateAggregate();
		hub.refreshHosts().catch(() => {});
	});
	await hub.start();
}

export { apply, inject, name };