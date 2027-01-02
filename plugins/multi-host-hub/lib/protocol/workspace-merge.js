// src/protocol/workspace-merge.ts
const WORKSPACE_HOST_COUNT_FIELD = "multiHostHubHostCount";
function workspaceHostCount(view) {
	if (view === null || typeof view !== "object") return 1;
	const value = view[WORKSPACE_HOST_COUNT_FIELD];
	if (typeof value !== "number" || !Number.isFinite(value) || value <= 1) return 1;
	return Math.floor(value);
}
const WORKSPACE_MEMBER_IDS_FIELD = "multiHostHubWorkspaceIds";
function workspaceMemberIds(view) {
	if (view === null || typeof view !== "object") return [];
	const value = view[WORKSPACE_MEMBER_IDS_FIELD];
	if (!Array.isArray(value)) return [];
	const ids = [];
	for (const id of value) {
		if (typeof id !== "string" || id === "") continue;
		if (ids.includes(id)) continue;
		ids.push(id);
	}
	return ids;
}

export { WORKSPACE_HOST_COUNT_FIELD, WORKSPACE_MEMBER_IDS_FIELD, workspaceHostCount, workspaceMemberIds };