import { Buffer } from "node:buffer";

// src/helpers.ts
const DOMAIN_NAME = "project_model_memory";
const WORKSPACE_TABLE_NAME = "workspaces";
const APPLIED_TABLE_NAME = "applied_sessions";
const WORKSPACE_DOMAIN = "workspace";
const WORKSPACE_TABLE = "workspaces";
const USED_PROJECTION_KEY = "projectModelMemoryUsed";
function storageKey(id) {
	return Buffer.from(String(id), "utf8").toString("base64url");
}
function normalizeSelection(value) {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return void 0;
	const { provider, model, reasoningEffort } = value;
	if (typeof provider !== "string" || provider.length === 0) return void 0;
	if (typeof model !== "string" || model.length === 0) return void 0;
	if (reasoningEffort !== void 0 && (typeof reasoningEffort !== "string" || reasoningEffort.length === 0)) return void 0;
	return reasoningEffort === void 0 ? {
		provider,
		model
	} : {
		provider,
		model,
		reasoningEffort
	};
}
function sameSelection(left, right) {
	if (left === null || left === void 0 || right === null || right === void 0) return false;
	return left.provider === right.provider && left.model === right.model && left.reasoningEffort === right.reasoningEffort;
}
function selectionFromRequestHeader(data) {
	if (data === null || typeof data !== "object") return void 0;
	const header = data.header;
	if (header === null || typeof header !== "object") return void 0;
	const headerRecord = header;
	const config = headerRecord.config;
	if (config === null || typeof config !== "object") return void 0;
	const configRecord = config;
	const defaults = headerRecord.adapterDefaults;
	const defaultedEffort = defaults !== null && typeof defaults === "object" && defaults.reasoningEffort === true;
	return normalizeSelection({
		provider: configRecord.provider,
		model: configRecord.model,
		reasoningEffort: defaultedEffort ? void 0 : configRecord.reasoningEffort
	});
}
function selectionFromSessionEvent(event) {
	if (event === null || typeof event !== "object") return void 0;
	const record = event;
	if (record.type === "model/selection") return normalizeSelection(record.data);
	if (record.type === "request/header") return selectionFromRequestHeader(record.data);
}
function catalogKey(selection) {
	return `${selection.provider}\u0000${selection.model}`;
}
function makeSchema(validate) {
	const schema = {
		safeParse(value) {
			try {
				return {
					success: true,
					data: validate(value)
				};
			} catch (error) {
				return {
					success: false,
					error: error instanceof Error ? error : schemaError(String(error))
				};
			}
		},
		parse(value) {
			const result = schema.safeParse(value);
			if (!result.success) throw result.error;
			return result.data;
		}
	};
	return schema;
}
function schemaError(message) {
	const error = new Error(message);
	error.name = "SchemaError";
	error.issues = [{
		message,
		path: []
	}];
	return error;
}
const SELECTION_VALUE_SCHEMA = makeSchema((value) => {
	const selection = normalizeSelection(value);
	if (selection === void 0) throw schemaError("invalid model selection record");
	return selection;
});
function normalizeAppliedRecord(value) {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return void 0;
	const record = value;
	if (typeof record.workspaceId !== "string" || record.workspaceId.length === 0) return void 0;
	const selection = normalizeSelection(record.selection);
	if (selection === void 0) return void 0;
	return {
		workspaceId: record.workspaceId,
		selection
	};
}
const APPLIED_RECORD_SCHEMA = makeSchema((value) => {
	const record = normalizeAppliedRecord(value);
	if (record === void 0) throw schemaError("invalid applied model record");
	return record;
});
const DOMAIN_SPEC = {
	name: DOMAIN_NAME,
	version: 1,
	layout: "per-record",
	invalidRecords: "backup-and-skip",
	tables: {
		[WORKSPACE_TABLE_NAME]: { valueSchema: SELECTION_VALUE_SCHEMA },
		[APPLIED_TABLE_NAME]: { valueSchema: APPLIED_RECORD_SCHEMA }
	}
};
const USED_STATE_SCHEMA = makeSchema((value) => {
	if (value === null || typeof value !== "object" || Array.isArray(value)) throw schemaError("invalid project-model-memory state");
	const record = value;
	if (typeof record.requested !== "boolean" || typeof record.started !== "boolean") throw schemaError("invalid project-model-memory state");
	let selection = null;
	if (record.selection !== null && record.selection !== void 0) {
		const normalized = normalizeSelection(record.selection);
		if (normalized === void 0) throw schemaError("invalid project-model-memory state");
		selection = normalized;
	}
	return {
		selection,
		requested: record.requested,
		started: record.started
	};
});
const USED_PROJECTION_DEFINITION = {
	key: USED_PROJECTION_KEY,
	stateVersion: 2,
	stateSchema: USED_STATE_SCHEMA,
	init() {
		return {
			selection: null,
			requested: false,
			started: false
		};
	},
	apply(state, event) {
		if (event === null || typeof event !== "object") return state;
		const record = event;
		if (record.type === "model/selection") {
			const selection = normalizeSelection(record.data);
			if (selection === void 0) return state;
			if (state.selection !== null && sameSelection(state.selection, selection)) return state;
			return {
				...state,
				selection
			};
		}
		if (record.type === "request/header") return state.requested ? state : {
			...state,
			requested: true
		};
		if (record.type === "turn/start") return state.started ? state : {
			...state,
			started: true
		};
		return state;
	}
};
function isUnusedState(state) {
	if (state === null || typeof state !== "object") return false;
	const record = state;
	return record.selection === null && record.requested === false && record.started === false;
}
function hasRecordedSelection(state) {
	if (state === null || typeof state !== "object") return false;
	const record = state;
	return record.selection !== null && record.selection !== void 0;
}
function selectionMatchesState(state, selection) {
	if (state === null || typeof state !== "object") return false;
	const recorded = state.selection;
	return recorded !== null && recorded !== void 0 && sameSelection(recorded, selection);
}
function isReplaceableAppliedState(state, appliedSelection) {
	if (state === null || typeof state !== "object") return false;
	const record = state;
	if (record.started !== false || record.requested !== false) return false;
	if (record.selection === null || record.selection === void 0) return false;
	if (appliedSelection === null || appliedSelection === void 0) return false;
	return sameSelection(record.selection, appliedSelection);
}
function isPluginAppliedSelection(state, appliedSelection) {
	if (state === null || typeof state !== "object") return false;
	const recorded = state.selection;
	if (recorded === null || recorded === void 0) return false;
	if (appliedSelection === null || appliedSelection === void 0) return false;
	return sameSelection(recorded, appliedSelection);
}
function canApplyOnCreated(source, eligible) {
	if (!eligible) return false;
	return source === "startup" || source === "resume";
}
function workspacePutFromChange(change) {
	if (change === null || typeof change !== "object") return void 0;
	const record = change;
	if (record.domain !== "workspace" || record.table !== "workspaces" || record.operation !== "put") return void 0;
	if (typeof record.key !== "string" || record.key.length === 0) return void 0;
	const value = record.value;
	if (value === null || typeof value !== "object" || Array.isArray(value)) return void 0;
	const rawIds = value.sessionIds;
	const sessionIds = Array.isArray(rawIds) ? rawIds.filter((id) => typeof id === "string") : [];
	return {
		workspaceId: record.key,
		sessionIds
	};
}
function workspaceDeleteFromChange(change) {
	if (change === null || typeof change !== "object") return void 0;
	const record = change;
	if (record.domain !== "workspace" || record.table !== "workspaces" || record.operation !== "deleted") return void 0;
	if (typeof record.key !== "string" || record.key.length === 0) return void 0;
	return record.key;
}
function deletedSessionIds(request) {
	if (request === null || typeof request !== "object") return [];
	const raw = request.sessionIds;
	return Array.isArray(raw) ? raw.filter((id) => typeof id === "string") : [];
}

// src/index.ts
const name = "project-model-memory";
const inject = [
	"storageDomain",
	"sessionProjections",
	"llm"
];
const CATALOG_TTL_MS = 3e4;
async function apply(ctx) {
	const domain = await ctx.storageDomain.open(DOMAIN_SPEC);
	try {
		await mount(ctx, domain);
	} catch (error) {
		await domain.close().catch(() => {});
		throw error;
	}
}
async function mount(ctx, domain) {
	const workspaceTable = domain.table(WORKSPACE_TABLE_NAME);
	const appliedTable = domain.table(APPLIED_TABLE_NAME);
	const projection = await ctx.sessionProjections.register(USED_PROJECTION_DEFINITION);
	let active = true;
	let writeTail = Promise.resolve();
	const applyingSessions = /* @__PURE__ */ new WeakSet();
	const appliedByKey = /* @__PURE__ */ new Map();
	const warnedSessions = /* @__PURE__ */ new WeakSet();
	const logWarn = (message) => {
		ctx.logger.warn(`project-model-memory: ${message}`);
	};
	const ignoreRejection = (label, promise) => {
		promise.catch((error) => logWarn(`${label} failed: ${String(error)}`));
	};
	try {
		for (const [key, stored] of appliedTable.entries()) {
			const record = normalizeAppliedRecord(stored);
			if (record !== void 0) appliedByKey.set(key, record);
		}
	} catch (error) {
		logWarn(`failed to load applied model state: ${String(error)}`);
	}
	ctx.effect(() => async () => {
		active = false;
		await writeTail;
		try {
			await domain.close();
		} catch (error) {
			logWarn(`failed to close storage domain: ${String(error)}`);
		}
	}, "project-model-memory.storage");
	const enqueue = (task) => {
		const run = async () => {
			try {
				await task();
			} catch (error) {
				logWarn(`storage task failed: ${String(error)}`);
			}
		};
		writeTail = writeTail.then(run, run);
	};
	const catalogEntries = /* @__PURE__ */ new Map();
	const catalogChecks = /* @__PURE__ */ new Map();
	const catalogErrorLogged = /* @__PURE__ */ new Set();
	const readCatalog = (selection) => {
		const entry = catalogEntries.get(catalogKey(selection));
		return entry === void 0 ? void 0 : entry.valid;
	};
	const isCatalogFresh = (selection) => {
		const entry = catalogEntries.get(catalogKey(selection));
		return entry !== void 0 && Date.now() - entry.checkedAt < CATALOG_TTL_MS;
	};
	const checkCatalog = (selection) => {
		const key = catalogKey(selection);
		const pending = catalogChecks.get(key);
		if (pending !== void 0) return pending;
		const check = (async () => {
			try {
				const valid = await ctx.llm.isModelInCatalog(selection.provider, selection.model);
				catalogEntries.set(key, {
					valid,
					checkedAt: Date.now()
				});
				catalogErrorLogged.delete(key);
				return valid;
			} catch (error) {
				if (!catalogErrorLogged.has(key)) {
					catalogErrorLogged.add(key);
					logWarn(`model catalog check failed for ${selection.provider}/${selection.model}: ${String(error)}`);
				}
				return;
			} finally {
				catalogChecks.delete(key);
			}
		})();
		catalogChecks.set(key, check);
		return check;
	};
	const warmCatalog = (selection) => {
		if (!isCatalogFresh(selection)) ignoreRejection("catalog check", checkCatalog(selection));
	};
	const readMemory = (workspaceId) => {
		try {
			return workspaceTable.get(storageKey(String(workspaceId)));
		} catch (error) {
			if (active) logWarn(`failed to read remembered model: ${String(error)}`);
			return;
		}
	};
	const readApplied = (sessionId) => appliedByKey.get(storageKey(String(sessionId))) ?? null;
	const rememberApplied = (session, workspaceId, selection) => {
		const key = storageKey(String(session.id));
		const next = {
			workspaceId: String(workspaceId),
			selection
		};
		const current = appliedByKey.get(key);
		appliedByKey.set(key, next);
		if (current !== void 0 && current.workspaceId === next.workspaceId && sameSelection(current.selection, selection)) return;
		enqueue(async () => {
			const latest = appliedByKey.get(key);
			if (latest === void 0 || latest.workspaceId !== next.workspaceId || !sameSelection(latest.selection, selection)) return;
			await appliedTable.put(key, next);
		});
	};
	const forgetApplied = (sessionId) => {
		const key = storageKey(String(sessionId));
		if (!appliedByKey.has(key)) return;
		appliedByKey.delete(key);
		enqueue(async () => {
			if (appliedByKey.has(key)) return;
			await appliedTable.delete(key);
		});
	};
	const warnSession = (session, error) => {
		if (session !== null && typeof session === "object") {
			if (warnedSessions.has(session)) return;
			warnedSessions.add(session);
		}
		logWarn(`failed to inspect session '${String(session?.id)}': ${String(error)}`);
	};
	const readSessionState = (session) => {
		try {
			return projection.stateOf(session);
		} catch (error) {
			warnSession(session, error);
			return;
		}
	};
	const isEligibleForMemory = (session) => {
		const state = readSessionState(session);
		if (state === void 0) return false;
		if (isUnusedState(state)) return true;
		return isReplaceableAppliedState(state, readApplied(session.id)?.selection ?? null);
	};
	const isLiveAgent = (agent) => {
		const agents = ctx.get("agents");
		if (agents === void 0) return true;
		return agents.get(agent.id) === agent;
	};
	const applySelection = (agent, workspaceId, selection) => {
		if (!active || !isLiveAgent(agent)) return false;
		if (!isEligibleForMemory(agent.session)) return false;
		try {
			applyingSessions.add(agent.session);
			agent.model.select(selection);
		} catch (error) {
			logWarn(`failed to apply remembered model to session '${String(agent.id)}': ${String(error)}`);
			return false;
		} finally {
			applyingSessions.delete(agent.session);
		}
		rememberApplied(agent.session, workspaceId, selection);
		return true;
	};
	const validateThenApply = async (agent, workspaceId, selection) => {
		if (await checkCatalog(selection) !== true || !active) return false;
		if (!isLiveAgent(agent) || !isEligibleForMemory(agent.session)) return false;
		const current = readMemory(workspaceId);
		if (current === void 0 || !sameSelection(current, selection)) return false;
		return applySelection(agent, workspaceId, selection);
	};
	const scheduleApply = (agent, workspaceId) => {
		if (!active || !isLiveAgent(agent) || !isEligibleForMemory(agent.session)) return false;
		const selection = readMemory(workspaceId);
		if (selection === void 0) return false;
		warmCatalog(selection);
		const cached = readCatalog(selection);
		if (cached === true) return applySelection(agent, workspaceId, selection);
		if (cached === false) {
			if (!isCatalogFresh(selection)) ignoreRejection("apply remembered model", validateThenApply(agent, workspaceId, selection));
			return false;
		}
		ignoreRejection("apply remembered model", validateThenApply(agent, workspaceId, selection));
		return false;
	};
	const applyMemoryToWorkspace = (workspaceId) => {
		if (!active) return;
		const registry = ctx.get("workspaceRegistry");
		if (registry === void 0 || typeof registry.get !== "function") return;
		const workspace = registry.get(workspaceId);
		if (workspace === void 0) return;
		const agents = ctx.get("agents");
		if (agents === void 0) return;
		for (const sessionId of workspace.sessionIds ?? []) {
			const agent = agents.get(sessionId);
			if (agent !== void 0) scheduleApply(agent, workspaceId);
		}
	};
	const saveSelection = (workspaceId, selection) => {
		if (!active) return;
		const key = storageKey(String(workspaceId));
		enqueue(async () => {
			const registry = ctx.get("workspaceRegistry");
			if (registry !== void 0 && typeof registry.get === "function" && registry.get(workspaceId) === void 0) return;
			const existing = readMemory(workspaceId);
			if (sameSelection(existing, selection)) return;
			await workspaceTable.put(key, selection);
			warmCatalog(selection);
			applyMemoryToWorkspace(workspaceId);
		});
	};
	const deleteMemory = (workspaceId) => {
		if (!active) return;
		const key = storageKey(String(workspaceId));
		const appliedKeys = [];
		for (const [appliedKey, record] of appliedByKey) if (record.workspaceId === String(workspaceId)) {
			appliedByKey.delete(appliedKey);
			appliedKeys.push(appliedKey);
		}
		enqueue(async () => {
			await workspaceTable.delete(key);
			if (appliedKeys.length > 0) await appliedTable.deleteMany(appliedKeys);
		});
	};
	let cleanupScheduled = false;
	let cleanupDone = false;
	let cleanupForcePending = false;
	const scheduleCleanup = (force = false, registry = ctx.get("workspaceRegistry")) => {
		if (!active) return;
		if (cleanupScheduled) {
			if (force) cleanupForcePending = true;
			return;
		}
		if (cleanupDone && !force) return;
		if (registry === void 0) return;
		cleanupScheduled = true;
		cleanupDone = false;
		cleanupForcePending = false;
		enqueue(async () => {
			try {
				if (!active) return;
				const liveIds = /* @__PURE__ */ new Set();
				const liveKeys = /* @__PURE__ */ new Set();
				for (const workspace of registry.list()) {
					liveIds.add(String(workspace.id));
					liveKeys.add(storageKey(String(workspace.id)));
				}
				const stale = [];
				for (const key of workspaceTable.keys()) if (!liveKeys.has(key)) stale.push(key);
				const staleApplied = [];
				for (const [key, record] of appliedByKey) if (!liveIds.has(record.workspaceId)) {
					appliedByKey.delete(key);
					staleApplied.push(key);
				}
				if (stale.length > 0) await workspaceTable.deleteMany(stale);
				if (staleApplied.length > 0) await appliedTable.deleteMany(staleApplied);
				cleanupDone = true;
			} catch (error) {
				logWarn(`failed to remove stale remembered models: ${String(error)}`);
			} finally {
				cleanupScheduled = false;
				if (cleanupForcePending) {
					cleanupForcePending = false;
					scheduleCleanup(true);
				}
			}
		});
	};
	const warmStoredSelections = () => {
		try {
			for (const [, stored] of workspaceTable.entries()) {
				const selection = normalizeSelection(stored);
				if (selection !== void 0) warmCatalog(selection);
			}
		} catch (error) {
			logWarn(`failed to read stored model selections: ${String(error)}`);
		}
	};
	ctx.on("session/event", (session, event) => {
		if (!active) return;
		try {
			if (event === null || typeof event !== "object") return;
			const type = event.type;
			if (type === "model/selection") {
				if (applyingSessions.has(session)) return;
				forgetApplied(session.id);
				const selection = selectionFromSessionEvent(event);
				if (selection === void 0) return;
				const registry = ctx.get("workspaceRegistry");
				if (registry === void 0) return;
				const workspace = registry.resolveBySession(session.id);
				if (workspace === void 0) return;
				saveSelection(workspace.id, selection);
				scheduleCleanup();
				return;
			}
			if (type === "request/header") {
				const applied = readApplied(session.id);
				const selection = selectionFromSessionEvent(event);
				if (selection === void 0) return;
				const registry = ctx.get("workspaceRegistry");
				if (registry === void 0) return;
				const workspace = registry.resolveBySession(session.id);
				if (workspace === void 0) return;
				const state = readSessionState(session);
				if (state === void 0 || !hasRecordedSelection(state)) return;
				if (!selectionMatchesState(state, selection)) return;
				if (isPluginAppliedSelection(state, applied?.selection ?? null)) return;
				saveSelection(workspace.id, selection);
				scheduleCleanup();
			}
		} catch (error) {
			logWarn(`failed to observe session event: ${String(error)}`);
		}
	});
	ctx.on("agent/created", ({ agent, source }) => {
		if (!active) return;
		try {
			const registry = ctx.get("workspaceRegistry");
			if (registry === void 0) return;
			scheduleCleanup();
			const workspace = registry.resolveBySession(agent.id);
			if (workspace === void 0) return;
			const eligible = isEligibleForMemory(agent.session);
			if (!canApplyOnCreated(source, eligible)) return;
			scheduleApply(agent, workspace.id);
		} catch (error) {
			logWarn(`failed to initialize model for session '${String(agent.id)}': ${String(error)}`);
		}
	});
	ctx.on("agent/inbox/inserted", ({ agent }) => {
		if (!active) return;
		try {
			const registry = ctx.get("workspaceRegistry");
			if (registry === void 0) return;
			const workspace = registry.resolveBySession(agent.id);
			if (workspace === void 0) return;
			scheduleCleanup();
			scheduleApply(agent, workspace.id);
		} catch (error) {
			logWarn(`failed to prepare model for session '${String(agent.id)}': ${String(error)}`);
		}
	});
	ctx.on("domain/changed", (change) => {
		if (!active) return;
		try {
			const deletedId = workspaceDeleteFromChange(change);
			if (deletedId !== void 0) {
				deleteMemory(deletedId);
				return;
			}
			const put = workspacePutFromChange(change);
			if (put === void 0) return;
			scheduleCleanup();
			const selection = readMemory(put.workspaceId);
			if (selection === void 0) return;
			warmCatalog(selection);
			const agents = ctx.get("agents");
			if (agents === void 0) return;
			for (const sessionId of put.sessionIds) {
				const agent = agents.get(sessionId);
				if (agent === void 0) continue;
				scheduleApply(agent, put.workspaceId);
			}
		} catch (error) {
			logWarn(`failed to observe workspace change: ${String(error)}`);
		}
	});
	ctx.on("workspace/session-deleted", (request) => {
		if (!active) return;
		try {
			for (const sessionId of deletedSessionIds(request)) forgetApplied(sessionId);
		} catch (error) {
			logWarn(`failed to clear deleted session state: ${String(error)}`);
		}
	});
	ctx.inject(["workspaceRegistry"], (workspaceCtx) => {
		scheduleCleanup(true, workspaceCtx.workspaceRegistry);
	});
	scheduleCleanup();
	warmStoredSelections();
}

export { apply, inject, name };