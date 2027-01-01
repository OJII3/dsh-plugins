// src/protocol/contracts.ts
const TRANSPORT_RPC_PREFIXES = [
	"session/",
	"sessionStatus/",
	"commands/",
	"userQuestions/",
	"skills/",
	"fileReferences/",
	"workspaceFiles/",
	"officePreview/",
	"agentPresets/",
	"goals/",
	"actionCards/",
	"worktreeUi/",
	"sessionReferenceResolver/",
	"fileUploads/",
	"workspace/",
	"terminal/",
	"subagents/",
	"job/",
	"sessionAutoResume/",
	"toolResults/",
	"messageFeedback/",
	"sessionFeedback/",
	"forgePanel/"
];
const TRANSPORT_STREAM_PREFIXES = [
	"session/",
	"sessionStatus/",
	"userQuestions/",
	"workspaceFiles/",
	"officePreview/",
	"worktreeUi/",
	"workspace/",
	"terminal/",
	"job/",
	"toolResults/",
	"sessionAutoResume/",
	"subagents/",
	"forgePanel/"
];
function validTransportEndpoint(endpoint) {
	if (endpoint === "" || endpoint.length > 200) return false;
	if (/[\s\u0000-\u001f\u007f?#\\]/.test(endpoint)) return false;
	return endpoint.split("/").every((segment) => segment !== "" && segment !== "." && segment !== ".." && /^[A-Za-z0-9_$.-]+$/.test(segment));
}
function isAllowedRpcEndpoint(endpoint) {
	if (typeof endpoint !== "string") return false;
	if (endpoint === "$events/result") return true;
	return TRANSPORT_RPC_PREFIXES.some((prefix) => endpoint.startsWith(prefix)) && validTransportEndpoint(endpoint);
}
function isAllowedStreamEndpoint(endpoint) {
	if (typeof endpoint !== "string") return false;
	if (endpoint === "$events") return true;
	return TRANSPORT_STREAM_PREFIXES.some((prefix) => endpoint.startsWith(prefix)) && validTransportEndpoint(endpoint);
}
const MAX_UPLOAD_NAME_LENGTH = 512;
const MAX_UPLOAD_MEDIA_TYPE_LENGTH = 128;
/** Validate one optional upload query parameter; `null` when unusable. */
function normalizeUploadParam(raw, maxLength) {
	if (raw === "" || raw.length > maxLength || /[\u0000-\u001f\u007f]/.test(raw)) return null;
	return raw;
}
const AGGREGATE_CACHE_MS = 1500;
const CACHE_INVALIDATING_ENDPOINTS = /* @__PURE__ */ new Set([
	"session/prompt",
	"session/cancel",
	"session/updateQueue",
	"session/resumeQueue",
	"sessionStatus/mark"
]);
const ERROR_CODES = {
	badRequest: "bad-request",
	notFound: "not-found",
	tooLarge: "too-large",
	storage: "storage",
	unreachable: "unreachable",
	timeout: "timeout",
	notConnected: "not-connected",
	remoteError: "remote-error",
	eventsUnavailable: "events/unavailable",
	accessRequired: "access-required",
	authFailed: "auth-failed",
	forbidden: "forbidden",
	http: "http",
	protocol: "protocol",
	invalidName: "invalid-name",
	invalidUrl: "invalid-url",
	invalidId: "invalid-id",
	invalidOrigin: "invalid-origin",
	invalidDshToken: "invalid-dsh-token",
	invalidToken: "invalid-token",
	authUrlMismatch: "auth-url-mismatch",
	oauthUnavailable: "oauth-unavailable",
	oauthExpired: "oauth-expired",
	oauthDenied: "oauth-denied",
	oauthRegistrationFailed: "oauth-registration-failed",
	oauthTokenFailed: "oauth-token-failed",
	oauthPopupBlocked: "oauth-popup-blocked"
};

export { AGGREGATE_CACHE_MS, CACHE_INVALIDATING_ENDPOINTS, ERROR_CODES, MAX_UPLOAD_MEDIA_TYPE_LENGTH, MAX_UPLOAD_NAME_LENGTH, TRANSPORT_RPC_PREFIXES, TRANSPORT_STREAM_PREFIXES, isAllowedRpcEndpoint, isAllowedStreamEndpoint, normalizeUploadParam };