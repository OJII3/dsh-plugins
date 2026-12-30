// src/virtual-session.ts
/** Virtual Session identities that route a remote Session through the local client transport. */
const VIRTUAL_SESSION_PREFIX = "mhh:";
const INVALID_PART = /[\s\u0000-\u001f\u007f:]/;
function validPart(value, maxLength) {
	return typeof value === "string" && value !== "" && value.length <= maxLength && !INVALID_PART.test(value);
}
function validHostPart(value) {
	return validPart(value, 200);
}
function validSessionPart(value) {
	return validPart(value, 256);
}
/** Build the virtual Session id for a remote host and Session, or `''` for unusable parts. */
function virtualSessionId(hostId, sessionId) {
	if (!validHostPart(hostId) || !validSessionPart(sessionId)) return "";
	return `${VIRTUAL_SESSION_PREFIX}${hostId}:${sessionId}`;
}
/** Parse a virtual Session id; `null` for local or malformed ids. */
function parseVirtualSessionId(id) {
	if (typeof id !== "string" || !id.startsWith("mhh:")) return null;
	const rest = id.slice(4);
	const separator = rest.indexOf(":");
	if (separator <= 0) return null;
	const hostId = rest.slice(0, separator);
	const sessionId = rest.slice(separator + 1);
	if (!validHostPart(hostId) || !validSessionPart(sessionId)) return null;
	return {
		hostId,
		sessionId
	};
}

export { VIRTUAL_SESSION_PREFIX, parseVirtualSessionId, virtualSessionId };