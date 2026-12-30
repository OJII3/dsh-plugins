import { SCOPE } from "./core/constants.js";
import { createHub } from "./hub.js";
import { AGGREGATE_PATH, HOSTS_PATH, OAUTH_CALLBACK_PATH, SESSION_FOLLOW_PATH, SESSION_PATH, WORKSPACE_PATH } from "./protocol/routes.js";

// src/index.ts
/** Stable plugin name. */
const name = "multi-host-hub";
/** Host services required by the hub. */
const inject = ["connection", "credentials"];
async function apply(ctx) {
	const hub = createHub({
		credentials: ctx.credentials,
		logger: ctx.logger ?? console
	});
	ctx.effect(() => ctx.provide("multiHostHub", hub.service), "multi-host-hub: multiHostHub service");
	ctx.effect(() => ctx.connection.fetch.register({
		path: HOSTS_PATH,
		methods: ["GET", "POST"],
		requestBody: "buffered",
		fetch: (request) => hub.handleHosts(request)
	}), "multi-host-hub: hosts route");
	ctx.effect(() => ctx.connection.fetch.register({
		path: AGGREGATE_PATH,
		methods: ["GET"],
		requestBody: "buffered",
		fetch: () => hub.handleAggregate()
	}), "multi-host-hub: aggregate route");
	ctx.effect(() => ctx.connection.fetch.register({
		path: OAUTH_CALLBACK_PATH,
		methods: ["GET"],
		requestBody: "buffered",
		fetch: (request) => hub.handleOAuthCallback(request)
	}), "multi-host-hub: oauth callback route");
	ctx.effect(() => ctx.connection.fetch.register({
		path: SESSION_PATH,
		methods: ["POST"],
		requestBody: "buffered",
		fetch: (request) => hub.handleSession(request)
	}), "multi-host-hub: session route");
	ctx.effect(() => ctx.connection.fetch.register({
		path: SESSION_FOLLOW_PATH,
		methods: ["GET"],
		requestBody: "buffered",
		fetch: (request) => hub.handleSessionFollow(request)
	}), "multi-host-hub: session follow route");
	ctx.effect(() => ctx.connection.fetch.register({
		path: WORKSPACE_PATH,
		methods: ["POST"],
		requestBody: "buffered",
		fetch: (request) => hub.handleWorkspace(request)
	}), "multi-host-hub: workspace route");
	ctx.effect(() => () => {
		hub.dispose();
	}, "multi-host-hub: monitors");
	ctx.on("credentials/record-updated", (key) => {
		if (!String(key).startsWith(`${"multi-host-hub"}/`)) return;
		hub.invalidateAggregate();
		hub.refreshHosts().catch(() => {});
	});
	await hub.start();
}

export { apply, inject, name };