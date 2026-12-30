import { randomUUID } from "node:crypto";
import { HubError, sessionFailureStatus, toHostError } from "../protocol/errors.js";
import { MAX_FOLLOW_PENDING_FRAMES, MAX_PROMPT_LENGTH, MAX_SESSION_REQUEST_BYTES, READ_THROUGH_TURN } from "./constants.js";
import { errorResponse, isRecord, jsonResponse, normalizeHostId, normalizeSessionId } from "../protocol/http.js";

// src/core/session-follow.ts
function createSessionFollow(deps) {
	const followStreams = /* @__PURE__ */ new Set();
	async function handleSession(request) {
		if (request.method !== "POST") return errorResponse("bad-request", 405);
		let text;
		try {
			text = await request.text();
		} catch {
			return errorResponse("bad-request", 400);
		}
		if (text.length > 262144) return errorResponse("too-large", 413);
		let input;
		try {
			input = JSON.parse(text);
		} catch {
			return errorResponse("bad-request", 400);
		}
		if (!isRecord(input)) return errorResponse("bad-request", 400);
		const hostId = normalizeHostId(input.hostId);
		const sessionId = normalizeSessionId(input.sessionId);
		if (hostId === null || sessionId === null) return errorResponse("bad-request", 400);
		const action = input.action;
		if (action !== "prompt" && action !== "cancel" && action !== "markRead") return errorResponse("bad-request", 400);
		let endpoint;
		let args;
		if (action === "prompt") {
			if (typeof input.text !== "string" || input.text.length > 1e5 || input.text.trim() === "") return errorResponse("bad-request", 400);
			const mode = input.mode === void 0 ? "queue" : input.mode;
			if (mode !== "queue" && mode !== "steer") return errorResponse("bad-request", 400);
			endpoint = "session/prompt";
			args = { request: {
				requestId: randomUUID(),
				sessionId,
				mode,
				content: [{
					type: "text",
					text: input.text
				}]
			} };
		} else if (action === "cancel") {
			endpoint = "session/cancel";
			args = { request: { sessionId } };
		} else {
			endpoint = "sessionStatus/mark";
			args = {
				sessionId,
				action: {
					type: "read",
					throughTurn: READ_THROUGH_TURN
				}
			};
		}
		const signal = AbortSignal.any([request.signal, AbortSignal.timeout(3e4)]);
		try {
			await deps.callRemote(hostId, endpoint, args, signal);
			deps.invalidate();
			return jsonResponse({ ok: true });
		} catch (error) {
			const failure = error instanceof HubError ? error : toHostError(error);
			return errorResponse(failure.code, sessionFailureStatus(failure), failure.detail);
		}
	}
	async function handleSessionFollow(request) {
		if (request.method !== "GET") return errorResponse("bad-request", 405);
		let url;
		try {
			url = new URL(request.url);
		} catch {
			return errorResponse("bad-request", 400);
		}
		const hostId = normalizeHostId(url.searchParams.get("hostId"));
		const sessionId = normalizeSessionId(url.searchParams.get("sessionId"));
		if (hostId === null || sessionId === null) return errorResponse("bad-request", 400);
		let stream;
		try {
			stream = await deps.openRemoteFollow(hostId, sessionId, request.signal);
		} catch (error) {
			const failure = error instanceof HubError ? error : toHostError(error);
			return errorResponse(failure.code, sessionFailureStatus(failure), failure.detail);
		}
		const encoder = new TextEncoder();
		const encode = (value) => encoder.encode(`${JSON.stringify(value)}\n`);
		let controllerRef = null;
		let pending = [];
		let finished = false;
		let followHandle = null;
		const flush = () => {
			const controller = controllerRef;
			if (controller === null) return;
			while (pending.length > 0) {
				const desired = controller.desiredSize;
				if (desired === null || desired <= 0) return;
				const chunk = pending.shift();
				if (chunk === void 0) return;
				try {
					controller.enqueue(chunk);
				} catch {
					finish(true);
					return;
				}
			}
		};
		function onAbort() {
			finish(true);
		}
		function finish(close) {
			if (finished) return;
			finished = true;
			request.signal.removeEventListener("abort", onAbort);
			if (followHandle !== null) followStreams.delete(followHandle);
			try {
				stream.cancel();
			} catch {}
			if (close) {
				const controller = controllerRef;
				if (controller !== null) try {
					while (pending.length > 0) {
						const chunk = pending.shift();
						if (chunk !== void 0) controller.enqueue(chunk);
					}
					controller.close();
				} catch {}
			}
			pending = [];
		}
		const queue = (value) => {
			if (finished) return;
			pending.push(encode(value));
			if (pending.length > 1e3) {
				pending = [encode({
					type: "error",
					error: {
						code: "too-large",
						detail: "stream backlog"
					}
				})];
				finish(true);
				return;
			}
			flush();
		};
		followHandle = { stop: () => finish(true) };
		followStreams.add(followHandle);
		if (request.signal.aborted) finish(true);
		else request.signal.addEventListener("abort", onAbort, { once: true });
		const body = new ReadableStream({
			start(controller) {
				controllerRef = controller;
				if (finished) {
					try {
						controller.close();
					} catch {}
					return;
				}
				stream.on("item", (value) => {
					if (value === void 0) return;
					queue(value);
				});
				stream.on("error", (error) => {
					const failure = toHostError(error);
					queue({
						type: "error",
						error: {
							code: failure.code,
							detail: failure.detail
						}
					});
					finish(true);
				});
				stream.on("end", () => {
					finish(true);
				});
				stream.on("close", () => {
					finish(true);
				});
			},
			pull() {
				flush();
			},
			cancel() {
				finish(false);
			}
		});
		return new Response(body, {
			status: 200,
			headers: {
				"content-type": "application/x-ndjson; charset=utf-8",
				"cache-control": "no-store",
				"x-content-type-options": "nosniff"
			}
		});
	}
	function dispose() {
		for (const handle of [...followStreams]) handle.stop();
		followStreams.clear();
	}
	return {
		handleSession,
		handleSessionFollow,
		dispose
	};
}

export { createSessionFollow };