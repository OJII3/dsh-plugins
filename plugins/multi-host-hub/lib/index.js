import { readFileSync } from "node:fs";
import { SCOPE, createHub } from "./hub.js";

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
	let transportScript = null;
	try {
		const script = readFileSync(new URL("./transport.js", import.meta.url), "utf8");
		if (/<\/script/i.test(script)) ctx.logger?.warn("multi-host-hub: transport script contains <\/script; skipping injection");
		else transportScript = script;
	} catch (error) {
		ctx.logger?.warn(`multi-host-hub: could not read transport script: ${error instanceof Error ? error.message : String(error)}`);
	}
	if (transportScript !== null) {
		const script = transportScript;
		ctx.on("webserver/index-inject", (table, peer) => {
			if (peer?.principal?.kind !== "owner") return;
			if (!Array.isArray(table)) return;
			table.push({
				kind: "script",
				placement: "head",
				text: script
			});
		}, { prepend: true });
	}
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
	ctx.effect(() => ctx.connection.fetch.register({
		path: "/api/multi-host-hub/session",
		methods: ["POST"],
		requestBody: "buffered",
		fetch: (request) => hub.handleSession(request)
	}), "multi-host-hub: session route");
	ctx.effect(() => ctx.connection.fetch.register({
		path: "/api/multi-host-hub/session/follow",
		methods: ["GET"],
		requestBody: "buffered",
		fetch: (request) => hub.handleSessionFollow(request)
	}), "multi-host-hub: session follow route");
	ctx.effect(() => ctx.connection.fetch.register({
		path: "/api/multi-host-hub/transport/sessions",
		methods: ["GET"],
		requestBody: "buffered",
		fetch: (request) => hub.handleTransportSessions(request)
	}), "multi-host-hub: transport sessions route");
	ctx.effect(() => ctx.connection.fetch.register({
		path: "/api/multi-host-hub/transport/rpc",
		methods: ["POST"],
		requestBody: "buffered",
		fetch: (request) => hub.handleTransportRpc(request)
	}), "multi-host-hub: transport rpc route");
	ctx.effect(() => ctx.connection.fetch.register({
		path: "/api/multi-host-hub/transport/stream",
		methods: ["POST"],
		requestBody: "buffered",
		fetch: (request) => hub.handleTransportStream(request)
	}), "multi-host-hub: transport stream route");
	ctx.effect(() => ctx.connection.fetch.register({
		path: "/api/multi-host-hub/transport/stream/item",
		methods: ["POST"],
		requestBody: "buffered",
		fetch: (request) => hub.handleTransportStreamItem(request)
	}), "multi-host-hub: transport stream item route");
	ctx.effect(() => ctx.connection.fetch.register({
		path: "/api/multi-host-hub/transport/stream/end",
		methods: ["POST"],
		requestBody: "buffered",
		fetch: (request) => hub.handleTransportStreamEnd(request)
	}), "multi-host-hub: transport stream end route");
	ctx.effect(() => ctx.connection.fetch.register({
		path: "/api/multi-host-hub/transport/upload",
		methods: ["POST"],
		requestBody: "streaming",
		fetch: (request) => hub.handleTransportUpload(request)
	}), "multi-host-hub: transport upload route");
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