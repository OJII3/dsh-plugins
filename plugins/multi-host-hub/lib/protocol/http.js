// src/protocol/http.ts
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function normalizeHostId(raw) {
	if (typeof raw !== "string") return null;
	if (raw === "" || raw.length > 200 || /[\u0000-\u001f\u007f]/.test(raw)) return null;
	return raw;
}
function normalizeSessionId(raw) {
	if (typeof raw !== "string") return null;
	if (raw === "" || raw.length > 256 || /[\u0000-\u001f\u007f]/.test(raw)) return null;
	return raw;
}
function normalizeConnectionId(raw) {
	if (typeof raw !== "string") return null;
	if (raw === "" || raw.length > 200 || /[\u0000-\u001f\u007f]/.test(raw)) return null;
	return raw;
}
function jsonResponse(body, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			"content-type": "application/json; charset=utf-8",
			"cache-control": "no-store",
			"x-content-type-options": "nosniff"
		}
	});
}
function errorResponse(code, status = 400, detail = "") {
	return jsonResponse({
		ok: false,
		error: {
			code,
			detail
		}
	}, status);
}

export { errorResponse, isRecord, jsonResponse, normalizeConnectionId, normalizeHostId, normalizeSessionId };