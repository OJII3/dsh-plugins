// src/protocol/errors.ts
/** Localized failure carrying a stable code for host mutations and requests. */
var HubError = class extends Error {
	code;
	detail;
	constructor(code, detail = "") {
		super(detail === "" ? code : `${code}: ${detail}`);
		this.name = "HubError";
		this.code = code;
		this.detail = detail;
	}
};
/** Failure carrying a stable code the Client localizes, plus technical detail. */
var HostError = class extends Error {
	code;
	detail;
	refresh;
	accessRefresh;
	remote;
	constructor(code, detail = "", flags = {}) {
		super(detail === "" ? code : `${code}: ${detail}`);
		this.name = "HostError";
		this.code = code;
		this.detail = detail;
		this.refresh = flags.refresh === true;
		this.accessRefresh = flags.accessRefresh === true;
		if (flags.remote !== void 0) this.remote = flags.remote;
	}
};
function toHostError(error) {
	if (error instanceof HostError) return error;
	if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) return new HostError("timeout", "");
	if (error instanceof Error) return new HostError("unreachable", error.message);
	return new HostError("unreachable", String(error));
}
function sessionFailureStatus(failure) {
	if (failure instanceof HubError) {
		if (failure.code === "not-found") return 404;
		if (failure.code === "too-large") return 413;
		if (failure.code === "storage") return 500;
		return 400;
	}
	if (failure.code === "access-required" || failure.code === "auth-failed") return 401;
	if (failure.code === "forbidden") return 403;
	if (failure.code === "timeout") return 504;
	if (failure.code === "not-found") return 404;
	return 502;
}

export { HostError, HubError, sessionFailureStatus, toHostError };