// src/protocol/workspace-merge.ts
const WORKSPACE_HOST_COUNT_FIELD = "multiHostHubHostCount";
function workspaceHostCount(view) {
	if (view === null || typeof view !== "object") return 1;
	const value = view[WORKSPACE_HOST_COUNT_FIELD];
	if (typeof value !== "number" || !Number.isFinite(value) || value <= 1) return 1;
	return Math.floor(value);
}

export { WORKSPACE_HOST_COUNT_FIELD, workspaceHostCount };