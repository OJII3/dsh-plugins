import { EMPTY_RESPONSE_CODE, LlmAdapter, LlmError, ProviderRequestId, ReasoningEffortId, RetryPolicySchema, ToolCallId, attributionHeaders, contentHasImage, isContextWindowExceededError, isQuotaExceededError, offloadedImageText, projectOffloadedImages, requestImageHandleText, resolveImageAttachmentAccess, resolveRetryPolicy } from "@deepseek-ai/dsh-llm";
import { extractTextContent, requestImageBudgetFailure, uniqueRequestImageRefs } from "@deepseek-ai/dsh-llm/message";
import { longEdgeDimensions, requestImageDimensions } from "@deepseek-ai/dsh-attachment";
import z from "@deepseek-ai/schemastery";
import { credentialRef, isCredentialRefName, normalizeApiKey, resolveCredentialRef } from "@deepseek-ai/dsh-credentials";

// src/images.ts
function imageRequestTargetFor(snapshot, image) {
	const dimensions = requestImageDimensions(image.width, image.height, snapshot.requestImagePixelBudget);
	const capped = longEdgeDimensions(dimensions.width, dimensions.height, snapshot.requestImageMaxDimension);
	return {
		width: capped.width,
		height: capped.height,
		maxImageBytes: snapshot.requestImageMaxBytes,
		imageTargetBytes: snapshot.requestImageLimitBytes
	};
}
async function prepareImages(history, snapshot, model, attachments, resolveImageAccess, signal) {
	const access = (ref) => attachments === void 0 ? void 0 : resolveImageAccess(attachments, ref);
	const messages = projectOffloadedImages(history, (ref) => offloadedImageText(ref, access(ref)));
	const refs = uniqueRequestImageRefs(messages);
	const versions = /* @__PURE__ */ new Map();
	if (refs.length === 0) return {
		messages,
		versions
	};
	if (model.inputModalities?.includes("image") !== true || attachments === void 0) throw new LlmError("Fireworks Nexus image input requires an image-capable model and the attachment service", "UNSUPPORTED_CONTENT");
	if (messages.some((message) => message.role !== "user" && message.role !== "tool" && contentHasImage(message.content))) throw new LlmError("Fireworks Nexus supports images only in user messages and tool results", "UNSUPPORTED_CONTENT");
	for (const ref of refs) versions.set(ref.attachmentId, await attachments.readImageRequest(ref, imageRequestTargetFor(snapshot, ref), signal));
	const failure = requestImageBudgetFailure(messages, versions, {
		representation: "base64",
		maxBytes: snapshot.maxRequestImageBytes,
		maxImages: snapshot.maxRequestImages,
		countQuantum: snapshot.imageOffloadCountQuantum
	}, "Fireworks Nexus request images exceed the route image budget");
	if (failure !== void 0) throw LlmError.fromFailure(failure);
	return {
		messages,
		versions
	};
}

// src/model-info.ts
function effortDisplayName(id) {
	switch (id) {
		case "off": return "Off";
		case "low": return "Low";
		case "medium": return "Medium";
		case "high": return "High";
		case "xhigh": return "Extra high";
		case "max": return "Max";
		default: return `${id.charAt(0).toUpperCase()}${id.slice(1)}`;
	}
}
function reasoningInfo(snapshot, configured) {
	if (configured?.reasoningEfforts === void 0 || configured.reasoningEfforts === false) return void 0;
	const effortsMap = configured.reasoningEfforts;
	const efforts = Object.keys(effortsMap).map((id) => ({
		id: ReasoningEffortId(id),
		name: effortDisplayName(id)
	}));
	const candidate = configured?.defaultReasoningEffort ?? snapshot.reasoningEffort;
	const defaultEffort = candidate !== void 0 && efforts.some((effort) => effort.id === candidate) ? ReasoningEffortId(candidate) : void 0;
	return {
		efforts,
		...defaultEffort === void 0 ? {} : { defaultEffort }
	};
}
function catalogModelInfo(provider, model, snapshot) {
	return {
		provider,
		id: model.id,
		name: model.name ?? model.id,
		...model.description === void 0 ? {} : { description: model.description },
		inputModalities: [...model.inputModalities ?? snapshot.defaultInputModalities]
	};
}
function modelInfo(snapshot, provider, model) {
	const configured = snapshot.models.find((entry) => entry.id === model);
	const inputModalities = [...configured?.inputModalities ?? snapshot.defaultInputModalities];
	const contextWindow = configured?.contextWindow ?? snapshot.defaultContextWindow;
	const maxTokens = configured?.maxTokens ?? snapshot.defaultMaxTokens;
	const reasoning = reasoningInfo(snapshot, configured);
	return {
		provider,
		id: model,
		name: configured?.name ?? model,
		...configured?.description === void 0 ? {} : { description: configured.description },
		inputModalities,
		context: { contextWindow },
		defaultMaxTokens: maxTokens,
		...reasoning === void 0 ? {} : { reasoning }
	};
}

// src/serialize.ts
function unsupported(detail) {
	throw new LlmError(`Fireworks Nexus cannot represent ${detail}`, "UNSUPPORTED_CONTENT");
}
function systemText(content, label) {
	if (content.some((block) => block.type !== "text")) unsupported(`${label} non-text content`);
	return extractTextContent(content, {
		separator: "\n\n",
		trim: true
	});
}
function systemReminder(text) {
	return {
		role: "user",
		content: `<system-reminder>\n${text.replaceAll("</system-reminder>", "<\\/system-reminder>")}\n</system-reminder>`
	};
}
function imageUrl(version) {
	return `data:${version.mediaType};base64,${Buffer.from(version.data).toString("base64")}`;
}
function imageVersion(versions, ref) {
	const version = versions.get(ref.attachmentId);
	if (version === void 0) throw new LlmError("Fireworks Nexus request image is missing", "INVALID_REQUEST");
	return version;
}
function userParts(blocks, versions, access) {
	const parts = [];
	for (const block of blocks) switch (block.type) {
		case "text":
			if (block.text.length > 0) parts.push({
				type: "text",
				text: block.text
			});
			break;
		case "image": {
			const version = imageVersion(versions, block.attachment);
			parts.push({
				type: "text",
				text: requestImageHandleText(block.attachment, version, access(block.attachment))
			});
			parts.push({
				type: "image_url",
				image_url: { url: imageUrl(version) }
			});
			break;
		}
		case "reasoning":
		case "tool-call": break;
		default: unsupported(`user content ${block.type}`);
	}
	return parts;
}
function toolResultContent(blocks, versions, access) {
	const texts = [];
	const images = [];
	for (const block of blocks) switch (block.type) {
		case "text":
			texts.push(block.text);
			break;
		case "image":
			images.push({
				block,
				version: imageVersion(versions, block.attachment)
			});
			break;
		case "reasoning":
		case "tool-call": break;
		default: unsupported(`tool result content ${block.type}`);
	}
	const text = texts.join("\n");
	return {
		content: text.trim().length > 0 ? text : images.length > 0 ? "(see attached image)" : "(no tool output)",
		images
	};
}
function assistantMessage(message) {
	const textParts = [];
	const reasoningParts = [];
	const toolCalls = [];
	const seenToolIds = /* @__PURE__ */ new Set();
	for (const block of message.content) switch (block.type) {
		case "text":
			if (block.text.length > 0) textParts.push(block.text);
			break;
		case "reasoning":
			if (block.text.length > 0) reasoningParts.push(block.text);
			break;
		case "tool-call":
			if (typeof block.id !== "string" || block.id.length === 0) throw new LlmError("Fireworks Nexus tool call id must be non-empty", "INVALID_REQUEST");
			if (typeof block.name !== "string" || block.name.length === 0) throw new LlmError("Fireworks Nexus tool call name must be non-empty", "INVALID_REQUEST");
			if (typeof block.arguments !== "string") throw new LlmError("Fireworks Nexus tool call arguments must be a raw JSON string", "INVALID_REQUEST");
			if (seenToolIds.has(block.id)) throw new LlmError(`Fireworks Nexus duplicate tool call id "${block.id}"`, "INVALID_REQUEST");
			seenToolIds.add(block.id);
			toolCalls.push({
				id: block.id,
				type: "function",
				function: {
					name: block.name,
					arguments: block.arguments
				}
			});
			break;
		default: unsupported(`assistant content ${block.type}`);
	}
	const text = textParts.join("");
	const reasoning = reasoningParts.join("\n");
	if (text.length === 0 && toolCalls.length === 0) return void 0;
	return {
		role: "assistant",
		content: text,
		...toolCalls.length === 0 ? {} : { tool_calls: toolCalls },
		...reasoning.length === 0 ? {} : { reasoning_content: reasoning }
	};
}
function toolsOf(tools) {
	if (tools === void 0) return void 0;
	if (!Array.isArray(tools)) throw new LlmError("Fireworks Nexus tools must be an array", "INVALID_REQUEST");
	if (tools.length === 0) return void 0;
	return tools.map((tool) => {
		if (typeof tool.name !== "string" || tool.name.length === 0) throw new LlmError("Fireworks Nexus tool name must be non-empty", "INVALID_REQUEST");
		return {
			type: "function",
			function: {
				name: tool.name,
				description: tool.description,
				parameters: tool.parameters
			}
		};
	});
}
function reasoningEffortWire(options, snapshot) {
	const configured = snapshot.models.find((entry) => entry.id === options.model);
	if (configured?.reasoningEfforts === void 0 || configured.reasoningEfforts === false) {
		if (options.reasoningEffort !== void 0) throw new LlmError(`Fireworks Nexus model "${options.model}" does not support reasoning effort "${String(options.reasoningEffort)}"`, "UNSUPPORTED_REASONING_EFFORT");
		return;
	}
	const efforts = configured.reasoningEfforts;
	if (options.reasoningEffort !== void 0) {
		const wire = Object.hasOwn(efforts, options.reasoningEffort) ? efforts[options.reasoningEffort] : void 0;
		if (wire === void 0) throw new LlmError(`Fireworks Nexus model "${options.model}" does not support reasoning effort "${String(options.reasoningEffort)}"`, "UNSUPPORTED_REASONING_EFFORT");
		return wire;
	}
	const candidate = configured?.defaultReasoningEffort ?? snapshot.reasoningEffort;
	return candidate !== void 0 && Object.hasOwn(efforts, candidate) ? efforts[candidate] : void 0;
}
function maxTokensOf(options, snapshot, model) {
	const maxTokens = options.maxTokens ?? model.defaultMaxTokens ?? snapshot.defaultMaxTokens;
	if (typeof maxTokens !== "number" || !Number.isSafeInteger(maxTokens) || maxTokens <= 0) throw new LlmError("Fireworks Nexus maxTokens must be a positive integer", "INVALID_REQUEST");
	return maxTokens;
}
/** Serialize one request using already prepared image versions. */
function serialize(options, snapshot, model, history, versions, access) {
	const messages = [];
	const systemParts = [];
	if (typeof options.system === "string" && options.system.length > 0) systemParts.push(options.system);
	let index = 0;
	while (index < history.length) {
		const message = history[index];
		if (message === void 0 || message.role !== "system") break;
		const text = systemText(message.content, "Fireworks Nexus system message");
		if (text.length > 0) systemParts.push(text);
		index += 1;
	}
	const system = systemParts.join("\n\n");
	if (system.trim().length > 0) messages.push({
		role: "system",
		content: system
	});
	while (index < history.length) {
		const message = history[index];
		if (message === void 0) break;
		if (message.role === "system") {
			const text = systemText(message.content, "Fireworks Nexus system message");
			if (text.length > 0) messages.push(systemReminder(text));
			index += 1;
			continue;
		}
		if (message.role === "developer") {
			const text = systemText(message.content, "Fireworks Nexus developer message");
			if (text.length > 0) messages.push(systemReminder(text));
			index += 1;
			continue;
		}
		if (message.role === "assistant") {
			const wire = assistantMessage(message);
			if (wire !== void 0) messages.push(wire);
			index += 1;
			continue;
		}
		if (message.role === "tool") {
			const toolImages = [];
			while (index < history.length && history[index]?.role === "tool") {
				const toolMessage = history[index];
				const { content, images } = toolResultContent(toolMessage.content, versions, access);
				messages.push({
					role: "tool",
					tool_call_id: toolMessage.toolCallId,
					content
				});
				toolImages.push(...images);
				index += 1;
			}
			if (toolImages.length > 0) {
				const parts = [{
					type: "text",
					text: "Attached image(s) from tool result:"
				}];
				for (const { block, version } of toolImages) {
					parts.push({
						type: "text",
						text: requestImageHandleText(block.attachment, version, access(block.attachment))
					});
					parts.push({
						type: "image_url",
						image_url: { url: imageUrl(version) }
					});
				}
				messages.push({
					role: "user",
					content: parts
				});
			}
			continue;
		}
		if (message.role === "user") {
			const parts = userParts(message.content, versions, access);
			if (parts.length > 0) messages.push({
				role: "user",
				content: parts
			});
			index += 1;
			continue;
		}
		unsupported(`message role ${String(message.role)}`);
	}
	const tools = toolsOf(options.tools);
	const reasoningEffort = reasoningEffortWire(options, snapshot);
	const maxTokens = maxTokensOf(options, snapshot, model);
	return {
		model: options.model,
		messages,
		stream: true,
		stream_options: { include_usage: true },
		max_tokens: maxTokens,
		...options.temperature === void 0 ? {} : { temperature: options.temperature },
		...options.stop === void 0 || options.stop.length === 0 ? {} : { stop: [...options.stop] },
		...tools === void 0 ? {} : { tools },
		...reasoningEffort === void 0 ? {} : { reasoning_effort: reasoningEffort },
		...snapshot.serviceTier === void 0 ? {} : { service_tier: snapshot.serviceTier }
	};
}

// src/sse.ts
/** Decode complete SSE frames, ignoring comments and keepalives. */
async function* parseSse(body) {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	let dataLines = [];
	let firstChunk = true;
	const dispatch = () => {
		if (dataLines.length === 0) return void 0;
		const data = dataLines.join("\n");
		dataLines = [];
		const trimmed = data.trim();
		if (trimmed === "") return void 0;
		if (trimmed === "[DONE]") return { kind: "done" };
		let value;
		try {
			value = JSON.parse(trimmed);
		} catch (error) {
			throw new LlmError("Fireworks Nexus SSE contains invalid JSON", "MALFORMED_RESPONSE", { cause: error });
		}
		if (typeof value !== "object" || value === null || Array.isArray(value)) throw new LlmError("Fireworks Nexus SSE event is not a JSON object", "MALFORMED_RESPONSE");
		return {
			kind: "json",
			value
		};
	};
	const processLine = (line) => {
		if (line === "") return dispatch();
		if (line.startsWith(":")) return void 0;
		const colon = line.indexOf(":");
		const field = colon === -1 ? line : line.slice(0, colon);
		let value = colon === -1 ? "" : line.slice(colon + 1);
		if (value.startsWith(" ")) value = value.slice(1);
		if (field === "data") dataLines.push(value);
	};
	const append = (chunk) => {
		buffer += chunk;
		const hold = buffer.endsWith("\r");
		buffer = (hold ? buffer.slice(0, -1) : buffer).replaceAll("\r\n", "\n").replaceAll("\r", "\n") + (hold ? "\r" : "");
	};
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			let text = decoder.decode(value, { stream: true });
			if (firstChunk) {
				firstChunk = false;
				if (text.startsWith("﻿")) text = text.slice(1);
			}
			append(text);
			const lines = buffer.split("\n");
			buffer = lines.pop() ?? "";
			for (const line of lines) {
				const event = processLine(line);
				if (event !== void 0) {
					yield event;
					if (event.kind === "done") return;
				}
			}
		}
		const tail = decoder.decode();
		if (tail.length > 0) append(tail);
		if (buffer.endsWith("\r")) buffer = buffer.slice(0, -1);
		if (buffer.length > 0) {
			const line = buffer;
			buffer = "";
			const event = processLine(line);
			if (event !== void 0) {
				yield event;
				if (event.kind === "done") return;
			}
		}
		const finalEvent = dispatch();
		if (finalEvent !== void 0) yield finalEvent;
	} finally {
		await reader.cancel().catch(() => {});
	}
}

// src/transport.ts
/**
* Merge configured provider headers beneath the headers the adapter owns:
* attribution, content type, accept, and authorization always win.
*/
function mergeProviderHeaders(base, configured) {
	const reserved = new Set(Object.keys(base).map((name) => name.toLowerCase()));
	const headers = { ...base };
	for (const [name, value] of Object.entries(configured)) if (!reserved.has(name.toLowerCase())) headers[name] = value;
	return headers;
}
const REQUEST_ID_HEADERS = ["request-id", "x-request-id"];
const TRACE_ID_HEADER = "x-firerouter-trace-id";
function responseIdentity(headers) {
	const requestId = REQUEST_ID_HEADERS.map((name) => headers?.get(name)).find((value) => typeof value === "string" && value.length > 0);
	const traceId = headers?.get(TRACE_ID_HEADER);
	return {
		...requestId === void 0 ? {} : { requestId: ProviderRequestId(requestId) },
		...typeof traceId === "string" && traceId.length > 0 ? { traceId } : {}
	};
}
/** Provider-requested wait in milliseconds, from retry-after-ms then retry-after. */
function retryAfterMs(headers) {
	const milliseconds = headers?.get("retry-after-ms");
	if (typeof milliseconds === "string" && milliseconds.length > 0) {
		const parsed = Number.parseFloat(milliseconds);
		if (Number.isFinite(parsed) && parsed > 0) return parsed;
	}
	const retryAfter = headers?.get("retry-after");
	if (typeof retryAfter !== "string" || retryAfter.length === 0) return void 0;
	const seconds = Number.parseFloat(retryAfter);
	const delay = Number.isNaN(seconds) ? Date.parse(retryAfter) - Date.now() : seconds * 1e3;
	return Number.isFinite(delay) && delay > 0 ? delay : void 0;
}
function record$1(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value) ? value : void 0;
}
/** Read at most maxBytes of a response body, failing with code when it is larger. */
async function readBoundedText(response, maxBytes, url, code) {
	const oversized = () => new LlmError(`${url} answered with more than ${maxBytes} bytes`, code);
	const declared = Number(response.headers.get("content-length") ?? NaN);
	if (Number.isFinite(declared) && declared > maxBytes) {
		await response.body?.cancel();
		throw oversized();
	}
	if (response.body === null) return "";
	const reader = response.body.getReader();
	const chunks = [];
	let total = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			total += value.byteLength;
			if (total > maxBytes) throw oversized();
			chunks.push(value);
		}
	} finally {
		await reader.cancel().catch(() => {});
	}
	const bytes = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return new TextDecoder().decode(bytes);
}
function providerErrorDetail(raw) {
	const envelope = record$1(raw);
	if (envelope === void 0) return "";
	const error = record$1(envelope.error) ?? (envelope.error === void 0 ? envelope : void 0);
	if (error === void 0) return typeof envelope.error === "string" ? envelope.error : "";
	return [
		error.code,
		error.type,
		error.message
	].filter((value) => typeof value === "string" && value.length > 0).join(" ");
}
function providerError(raw, status, headers, cause) {
	const envelope = record$1(raw);
	const error = record$1(envelope?.error) ?? (envelope?.error === void 0 ? envelope : void 0);
	const stringError = typeof envelope?.error === "string" && envelope.error.length > 0 ? envelope.error : void 0;
	const message = typeof error?.message === "string" && error.message.length > 0 ? error.message : stringError ?? `Fireworks Nexus request failed (${status ?? "stream error"})`;
	const type = typeof error?.type === "string" ? error.type : "";
	const codeValue = typeof error?.code === "string" ? error.code : typeof error?.code === "number" ? String(error.code) : "";
	const detail = `${type} ${codeValue} ${message}`;
	const modelNotFound = /model_not_found/i.test(codeValue) || /\bmodel\b[^.]{0,40}\bnot\s+found\b/i.test(detail);
	let code;
	if (status === 401 || status === 403 || [
		"authentication_error",
		"permission_error",
		"auth_error"
	].includes(type)) code = "AUTH";
	else if (isQuotaExceededError(detail) || status === 402) code = "QUOTA";
	else if (status === 429 || type === "rate_limit_error") code = "RATE_LIMIT";
	else if (isContextWindowExceededError(detail)) code = "CONTEXT_WINDOW_EXCEEDED";
	else if (status === 404) code = modelNotFound || /model/i.test(detail) ? "UNKNOWN_MODEL" : "INVALID_REQUEST";
	else if (status === 400 && modelNotFound) code = "UNKNOWN_MODEL";
	else if (status === 400 || status === 413 || type === "invalid_request_error") code = "INVALID_REQUEST";
	else if (status !== void 0 && status >= 500 || [
		"api_error",
		"server_error",
		"overloaded_error"
	].includes(type)) code = "SERVER";
	else if (status === void 0) code = "SERVER";
	else code = `HTTP_${status}`;
	const delay = retryAfterMs(headers);
	const identity = responseIdentity(headers);
	return new LlmError(message, code, {
		...cause === void 0 ? {} : { cause },
		...status === void 0 ? {} : { status },
		...identity,
		...delay === void 0 ? {} : { providerRetryAfterMs: delay }
	});
}

// src/translate.ts
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function malformed(detail) {
	throw new LlmError(`Fireworks Nexus stream: ${detail}`, "MALFORMED_RESPONSE");
}
function firstNonEmptyString(...values) {
	for (const value of values) if (typeof value === "string" && value.length > 0) return value;
}
function optionalCount(value, name) {
	if (value === void 0 || value === null) return void 0;
	if (typeof value !== "number" || !Number.isInteger(value) || value < 0) malformed(`invalid ${name}`);
	return value;
}
/** Map OpenAI/Fireworks usage counts onto disjoint harness usage counts. */
function parseUsage(raw) {
	if (!isRecord(raw)) malformed("usage is not an object");
	const prompt = optionalCount(raw.prompt_tokens, "prompt_tokens");
	const completion = optionalCount(raw.completion_tokens, "completion_tokens");
	const total = optionalCount(raw.total_tokens, "total_tokens");
	const promptDetails = isRecord(raw.prompt_tokens_details) ? raw.prompt_tokens_details : void 0;
	const completionDetails = isRecord(raw.completion_tokens_details) ? raw.completion_tokens_details : void 0;
	const cached = optionalCount(promptDetails?.cached_tokens, "prompt_tokens_details.cached_tokens") ?? optionalCount(raw.cached_tokens, "cached_tokens");
	const reasoning = optionalCount(completionDetails?.reasoning_tokens, "completion_tokens_details.reasoning_tokens") ?? optionalCount(raw.reasoning_tokens, "reasoning_tokens");
	if (prompt === void 0 && completion === void 0 && total === void 0) return void 0;
	const promptTokens = prompt ?? 0;
	const completionTokens = completion ?? 0;
	const cacheReadTokens = Math.min(cached ?? 0, promptTokens);
	return {
		inputTokens: promptTokens - cacheReadTokens,
		outputTokens: completionTokens,
		totalTokens: total !== void 0 && total >= promptTokens + completionTokens ? total : promptTokens + completionTokens,
		...cacheReadTokens > 0 ? { cacheReadTokens } : {},
		...reasoning !== void 0 && reasoning > 0 && reasoning <= completionTokens ? { reasoningTokens: reasoning } : {}
	};
}
function finishReason(raw, identity) {
	switch (raw) {
		case "stop":
		case "end": return { kind: "stop" };
		case "tool_calls":
		case "function_call": return { kind: "tool-calls" };
		case "length": return { kind: "max-tokens" };
		case "content_filter": return {
			kind: "error",
			failure: {
				message: "Fireworks Nexus refused the request (content_filter)",
				code: "CONTENT_REFUSED",
				...identity
			}
		};
		case "network_error": return {
			kind: "error",
			failure: {
				message: "Fireworks Nexus reported a network_error finish reason",
				code: "SERVER",
				...identity
			}
		};
		default: return { kind: "stop" };
	}
}
function fallbackToolId(responseId, blockIndex) {
	const base = responseId !== void 0 && responseId.length > 0 ? responseId.replace(/[^A-Za-z0-9_-]/g, "_") : "fireworks";
	return ToolCallId(`call_${base}_${blockIndex}`);
}
function checkToolArguments(name, args) {
	let problem = "Tool arguments must be a JSON object";
	try {
		const parsed = JSON.parse(args);
		if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) return;
	} catch (error) {
		problem = error instanceof Error ? error.message : "Invalid JSON";
	}
	throw new LlmError(`Tool call "${name}": ${problem}`, "INVALID_TOOL_ARGUMENTS");
}
/** Translate decoded SSE events into harness chunks, ending with one finish. */
async function* translate(events, model, identity = {}) {
	const blocks = [];
	let nextIndex = 0;
	let textBlock;
	let reasoningBlock;
	const toolBlocks = /* @__PURE__ */ new Map();
	let responseId;
	let rawFinishReason;
	let usage;
	const createBlock = (type) => {
		const block = {
			index: nextIndex++,
			type,
			text: "",
			arguments: ""
		};
		blocks.push(block);
		return block;
	};
	for await (const event of events) {
		if (event.kind === "done") {
			for (const block of blocks) if (block.type === "text") yield {
				type: "block-end",
				index: block.index,
				block: {
					type: "text",
					text: block.text
				}
			};
			else if (block.type === "reasoning") yield {
				type: "block-end",
				index: block.index,
				block: {
					type: "reasoning",
					text: block.text
				}
			};
			else {
				if (block.toolName === void 0 || block.toolName.length === 0) malformed("tool call is missing a function name");
				yield {
					type: "block-end",
					index: block.index,
					block: {
						type: "tool-call",
						id: block.toolId ?? fallbackToolId(responseId, block.index),
						name: block.toolName,
						arguments: block.arguments
					}
				};
			}
			let reason = finishReason(rawFinishReason, identity);
			if (reason.kind === "stop" && blocks.length === 0) reason = {
				kind: "error",
				failure: {
					message: `model "${model}" returned a completed response with no content`,
					code: EMPTY_RESPONSE_CODE,
					...identity
				}
			};
			if (reason.kind === "stop" || reason.kind === "tool-calls") for (const block of blocks) {
				if (block.type !== "tool-call") continue;
				try {
					checkToolArguments(block.toolName ?? "", block.arguments);
				} catch (error) {
					if (usage !== void 0) yield {
						type: "usage",
						usage
					};
					if (error instanceof LlmError) throw new LlmError(error.message, "INVALID_TOOL_ARGUMENTS", {
						...identity,
						cause: error
					});
					throw error;
				}
			}
			if (usage !== void 0) yield {
				type: "usage",
				usage
			};
			yield {
				type: "finish",
				reason,
				...reason.kind === "error" || reason.kind === "aborted" ? {} : identity
			};
			return;
		}
		const chunk = event.value;
		if (chunk.error !== void 0 && chunk.error !== null && (chunk.choices === void 0 || chunk.choices === null || Array.isArray(chunk.choices) && chunk.choices.length === 0)) {
			const errorUsage = chunk.usage !== void 0 && chunk.usage !== null ? chunk.usage : isRecord(chunk.error) && chunk.error.usage !== void 0 && chunk.error.usage !== null ? chunk.error.usage : void 0;
			if (errorUsage !== void 0) {
				const parsed = parseUsage(errorUsage);
				if (parsed !== void 0) usage = parsed;
			}
			if (usage !== void 0) yield {
				type: "usage",
				usage
			};
			throw providerError(chunk, void 0, void 0);
		}
		if (responseId === void 0) {
			const id = chunk.id;
			if (typeof id === "string" && id.length > 0) responseId = id;
		}
		if (chunk.usage !== void 0 && chunk.usage !== null) {
			const parsed = parseUsage(chunk.usage);
			if (parsed !== void 0) usage = parsed;
		}
		const choices = chunk.choices;
		if (choices === void 0 || choices === null) continue;
		if (!Array.isArray(choices)) malformed("choices is not an array");
		if (choices.length === 0) continue;
		const choice = choices[0];
		if (!isRecord(choice)) malformed("choice is not an object");
		if (choice.usage !== void 0 && (chunk.usage === void 0 || chunk.usage === null)) {
			const parsed = parseUsage(choice.usage);
			if (parsed !== void 0) usage = parsed;
		}
		const delta = isRecord(choice.delta) ? choice.delta : {};
		const message = isRecord(choice.message) ? choice.message : void 0;
		if (typeof choice.finish_reason === "string" && choice.finish_reason.length > 0) rawFinishReason = choice.finish_reason;
		else if (choice.finish_reason !== void 0 && choice.finish_reason !== null && typeof choice.finish_reason !== "string") malformed("finish_reason is not a string");
		const reasoningText = firstNonEmptyString(delta.reasoning_content, delta.reasoning_text, delta.reasoning, message?.reasoning_content, message?.reasoning_text, choice.reasoning_content, choice.reasoning_text, chunk.reasoning_content, chunk.reasoning_text, chunk.reasoning);
		if (reasoningText !== void 0) {
			if (reasoningBlock === void 0) {
				reasoningBlock = createBlock("reasoning");
				yield {
					type: "block-start",
					index: reasoningBlock.index,
					blockType: "reasoning"
				};
			}
			reasoningBlock.text += reasoningText;
			yield {
				type: "reasoning-delta",
				index: reasoningBlock.index,
				text: reasoningText
			};
		}
		const content = delta.content ?? message?.content ?? choice.content ?? chunk.content;
		if (content !== void 0 && content !== null) {
			if (typeof content !== "string") malformed("content is not a string");
			if (content.length > 0) {
				if (textBlock === void 0) {
					textBlock = createBlock("text");
					yield {
						type: "block-start",
						index: textBlock.index,
						blockType: "text"
					};
				}
				textBlock.text += content;
				yield {
					type: "text-delta",
					index: textBlock.index,
					text: content
				};
			}
		}
		const toolCalls = delta.tool_calls ?? message?.tool_calls ?? choice.tool_calls;
		if (toolCalls !== void 0 && toolCalls !== null) {
			if (!Array.isArray(toolCalls)) malformed("tool_calls is not an array");
			for (const rawTool of toolCalls) {
				if (!isRecord(rawTool)) malformed("tool call is not an object");
				let providerIndex = 0;
				if (typeof rawTool.index === "number" && Number.isInteger(rawTool.index) && rawTool.index >= 0) providerIndex = rawTool.index;
				else if (toolCalls.length === 1) providerIndex = 0;
				else malformed("tool call index is missing");
				const fn = isRecord(rawTool.function) ? rawTool.function : {};
				const id = typeof rawTool.id === "string" && rawTool.id.length > 0 ? rawTool.id : void 0;
				const name = typeof fn.name === "string" && fn.name.length > 0 ? fn.name : void 0;
				const argsRaw = fn.arguments;
				if (argsRaw !== void 0 && argsRaw !== null && typeof argsRaw !== "string") malformed("tool call arguments is not a string");
				const args = typeof argsRaw === "string" ? argsRaw : "";
				let block = toolBlocks.get(providerIndex);
				if (block === void 0) {
					block = createBlock("tool-call");
					toolBlocks.set(providerIndex, block);
					yield {
						type: "block-start",
						index: block.index,
						blockType: "tool-call"
					};
				}
				if (id !== void 0 && block.toolId === void 0) block.toolId = ToolCallId(id);
				if (name !== void 0 && block.toolName === void 0) block.toolName = name;
				block.arguments += args;
				const effectiveId = block.toolId ?? fallbackToolId(responseId, block.index);
				yield {
					type: "tool-call-delta",
					index: block.index,
					id: effectiveId,
					...block.toolName === void 0 ? {} : { name: block.toolName },
					argumentsDelta: args
				};
			}
		}
	}
	if (usage !== void 0) yield {
		type: "usage",
		usage
	};
	throw new LlmError("Fireworks Nexus stream ended before [DONE]", "STREAM_CLOSED");
}

// src/adapter.ts
const MAX_ERROR_BODY_BYTES = 65536;
function isTimeoutError(error) {
	if (error instanceof Error) {
		if (error.name === "TimeoutError") return true;
		if (error.cause instanceof Error && error.cause.name === "TimeoutError") return true;
	}
	return false;
}
function isHeaderSafeSessionId(value) {
	return value.trim().length > 0 && /^[\x20-\x7e]+$/.test(value);
}
function parseJsonOrUndefined(text) {
	if (text.length === 0) return void 0;
	try {
		return JSON.parse(text);
	} catch {
		return;
	}
}
async function readErrorBody(response, url, signal, identity) {
	try {
		return await readBoundedText(response, MAX_ERROR_BODY_BYTES, url, "TRANSPORT");
	} catch (error) {
		if (signal?.aborted) throw new LlmError("Fireworks Nexus request aborted", "ABORTED", {
			cause: error,
			...identity
		});
		return "";
	}
}
var FireworksNexusAdapter = class extends LlmAdapter {
	dependencies;
	constructor(dependencies) {
		super();
		this.dependencies = dependencies;
	}
	providerInfo(provider) {
		return {
			id: provider,
			name: this.dependencies.providerName ?? this.dependencies.config().displayName
		};
	}
	providerRetryPolicy(_provider) {
		return this.dependencies.config().retryPolicy;
	}
	listModels(provider) {
		const snapshot = this.dependencies.config();
		return Promise.resolve(snapshot.models.map((model) => catalogModelInfo(provider, model, snapshot)));
	}
	resolveModel(provider, model, signal) {
		if (signal?.aborted) return Promise.reject(new LlmError("Fireworks Nexus model resolution aborted", "ABORTED"));
		return Promise.resolve(modelInfo(this.dependencies.config(), provider, model));
	}
	imageRequestTarget(_provider, _model, image) {
		return imageRequestTargetFor(this.dependencies.config(), image);
	}
	prepareCall(provider, model, signal) {
		if (signal?.aborted) return Promise.reject(new LlmError("Fireworks Nexus model resolution aborted", "ABORTED"));
		const snapshot = this.dependencies.config();
		return Promise.resolve({
			model: modelInfo(snapshot, provider, model),
			stream: (options) => this.streamWithConfig(options, snapshot)
		});
	}
	stream(options) {
		return this.streamWithConfig(options, this.dependencies.config());
	}
	async *streamWithConfig(options, snapshot) {
		const model = modelInfo(snapshot, options.provider, options.model);
		const apiKey = await this.dependencies.resolveApiKey(snapshot);
		const attachments = this.dependencies.resolveAttachments?.();
		const resolveImageAccess = this.dependencies.resolveImageAccess;
		const imageAccess = (store, ref) => resolveImageAccess?.(store, ref);
		const { messages, versions } = await prepareImages(options.messages, snapshot, model, attachments, imageAccess, options.signal);
		const access = (ref) => attachments === void 0 ? void 0 : imageAccess(attachments, ref);
		const body = serialize(options, snapshot, model, messages, versions, access);
		const headers = mergeProviderHeaders({
			...attributionHeaders(),
			"content-type": "application/json",
			accept: "text/event-stream",
			authorization: `Bearer ${apiKey}`
		}, snapshot.headers);
		if (options.sessionId !== void 0) {
			const sessionId = String(options.sessionId);
			if (isHeaderSafeSessionId(sessionId)) {
				headers["x-session-affinity"] = sessionId;
				headers["x-client-request-id"] = sessionId;
			}
		}
		if (options.signal?.aborted) throw new LlmError("Fireworks Nexus request aborted", "ABORTED");
		const url = `${snapshot.baseURL}/chat/completions`;
		let response;
		try {
			response = await fetch(url, {
				method: "POST",
				headers,
				body: JSON.stringify(body),
				signal: options.signal,
				redirect: "error"
			});
		} catch (error) {
			throw this.transportFailure(error, options.signal);
		}
		const identity = responseIdentity(response.headers);
		try {
			if (!response.ok) {
				const text = await readErrorBody(response, url, options.signal, identity);
				const raw = parseJsonOrUndefined(text);
				throw providerError(raw, response.status, response.headers, text.length > 0 ? new Error(text) : void 0);
			}
			if (response.body === null) throw new LlmError("Fireworks Nexus returned no response body", "EMPTY_RESPONSE", identity);
			yield* translate(parseSse(response.body), options.model, identity);
		} catch (error) {
			throw this.streamFailure(error, options.signal, identity);
		}
	}
	transportFailure(error, signal) {
		if (signal?.aborted) return new LlmError("Fireworks Nexus request aborted", "ABORTED", { cause: error });
		if (error instanceof LlmError) return error;
		if (isTimeoutError(error)) return new LlmError("Fireworks Nexus request timed out", "TIMEOUT", { cause: error });
		return new LlmError("Fireworks Nexus transport failed", "TRANSPORT", { cause: error });
	}
	streamFailure(error, signal, identity) {
		if (signal?.aborted) return new LlmError("Fireworks Nexus request aborted", "ABORTED", {
			cause: error,
			...identity
		});
		if (error instanceof LlmError) {
			const failure = {
				...identity,
				...error.failure
			};
			if (failure.requestId === error.failure.requestId && failure.traceId === error.failure.traceId) return error;
			return LlmError.fromFailure(failure, { cause: error });
		}
		if (isTimeoutError(error)) return new LlmError("Fireworks Nexus request timed out", "TIMEOUT", {
			cause: error,
			...identity
		});
		return new LlmError("Fireworks Nexus transport failed", "TRANSPORT", {
			cause: error,
			...identity
		});
	}
};

// src/models.ts
const ROUTE = "fireworks-nexus";
const DISPLAY_NAME = "Fireworks Nexus";
const DEFAULT_BASE_URL = "https://api.fireworks.ai/inference/v1";
const DEFAULT_API_KEY_ENV = "FIREWORKS_NEXUS_API_KEY";
const FALLBACK_API_KEY_ENV = "FIREWORKS_API_KEY";
const DEFAULT_CONTEXT_WINDOW = 1e6;
const DEFAULT_MAX_TOKENS = 131072;
const DEFAULT_INPUT_MODALITIES = ["text", "image"];
const DEFAULT_MAX_REQUEST_IMAGES = 120;
const DEFAULT_MAX_REQUEST_IMAGE_BYTES = 1e7;
const DEFAULT_REQUEST_IMAGE_MAX_DIMENSION = 2e3;
const DEFAULT_REQUEST_IMAGE_MAX_BYTES = 4718592;
const DEFAULT_REQUEST_IMAGE_BUDGET_COUNT = 10;
const DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET = 4194304;
const DEFAULT_IMAGE_OFFLOAD_COUNT_QUANTUM = 10;
const SERVICE_TIERS = [
	"auto",
	"default",
	"flex",
	"priority",
	"spot"
];
const REASONING_LEVELS = [
	"off",
	"low",
	"medium",
	"high",
	"xhigh",
	"max"
];
const DEFAULT_REASONING_EFFORTS = {
	off: "none",
	low: "low",
	medium: "medium",
	high: "high",
	xhigh: "xhigh",
	max: "max"
};
const DEFAULT_MODELS = [
	{
		id: "auto",
		name: "Nexus Auto",
		contextWindow: 0xfffff,
		maxTokens: 131072,
		inputModalities: ["text", "image"],
		reasoningEfforts: { ...DEFAULT_REASONING_EFFORTS }
	},
	{
		id: "accounts/fireworks/models/deepseek-v4p1-flash-1214",
		name: "DeepSeek V4.1 Flash 1214",
		contextWindow: 1048576,
		maxTokens: 384e3,
		inputModalities: ["text", "image"],
		reasoningEfforts: { ...DEFAULT_REASONING_EFFORTS },
		defaultReasoningEffort: "high"
	},
	{
		id: "accounts/fireworks/routers/deepseek-v4p1-flash-1214-ultrafast",
		name: "DeepSeek V4.1 Flash 1214 Ultra-fast",
		contextWindow: 1048576,
		maxTokens: 384e3,
		inputModalities: ["text", "image"],
		reasoningEfforts: { ...DEFAULT_REASONING_EFFORTS },
		defaultReasoningEffort: "high"
	}
];
const DEFAULT_MODEL_PROFILES = DEFAULT_MODELS.map(({ inputModalities, reasoningEfforts, ...model }) => ({
	...model,
	...inputModalities === void 0 ? {} : { input: [...inputModalities] },
	...reasoningEfforts === void 0 ? {} : { reasoningEfforts: reasoningEfforts === false ? false : { ...reasoningEfforts } }
}));

// src/config.ts
const reasoningEffortsValueSchema = z.union([z.string(), z.const(null)]);
const reasoningEffortsSchema = z.union([
	z.const(false),
	z.dict(reasoningEffortsValueSchema, z.union([...REASONING_LEVELS])),
	z.dict(reasoningEffortsValueSchema)
]);
const modelSchema = z.object({
	id: z.string().required(),
	name: z.string(),
	description: z.string(),
	contextWindow: z.number().step(1).min(1),
	maxTokens: z.number().step(1).min(1),
	input: z.array(z.union(["text", "image"])),
	reasoningEfforts: reasoningEffortsSchema,
	defaultReasoningEffort: z.string(),
	compat: z.any()
}).default(void 0);
const Config = z.object({
	apiKeyEnv: z.string().role("credential-ref").volatile(),
	displayName: z.string().default(DISPLAY_NAME).volatile(),
	api: z.union(["openai-completions"]).default("openai-completions").volatile(),
	baseURL: z.string().default(DEFAULT_BASE_URL).volatile(),
	models: z.array(modelSchema).min(1).default(DEFAULT_MODEL_PROFILES).volatile(),
	modelOverrides: z.dict(z.any()).default({}).volatile(),
	compat: z.any().volatile(),
	defaultContextWindow: z.number().step(1).min(1).default(DEFAULT_CONTEXT_WINDOW).volatile(),
	defaultMaxTokens: z.number().step(1).min(1).default(DEFAULT_MAX_TOKENS).volatile(),
	defaultInput: z.array(z.union(["text", "image"])).min(1).default([...DEFAULT_INPUT_MODALITIES]).volatile(),
	headers: z.dict(z.string()).default({}).volatile(),
	reasoning: z.union([...REASONING_LEVELS]).volatile(),
	thinkingBudgets: z.any().volatile(),
	cacheRetention: z.union([
		"none",
		"short",
		"long"
	]).volatile(),
	transport: z.union([
		"sse",
		"websocket",
		"websocket-cached",
		"auto"
	]).volatile(),
	timeoutMs: z.natural().volatile(),
	websocketConnectTimeoutMs: z.natural().volatile(),
	streamIdleTimeoutMs: z.number().min(Number.MIN_VALUE).default(3e5).volatile(),
	maxRequestImageBytes: z.number().step(1).min(1).default(DEFAULT_MAX_REQUEST_IMAGE_BYTES).volatile(),
	maxRequestImages: z.number().step(1).min(1).default(120).volatile(),
	imageOffloadCountQuantum: z.number().step(1).min(1).default(10).volatile(),
	requestImageBudgetCount: z.number().step(1).min(1).default(10).volatile(),
	requestImagePixelBudget: z.number().step(1).min(1).default(DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET).volatile(),
	requestImageMaxDimension: z.number().step(1).min(1).default(DEFAULT_REQUEST_IMAGE_MAX_DIMENSION).volatile(),
	requestImageMaxBytes: z.number().step(1).min(1).default(DEFAULT_REQUEST_IMAGE_MAX_BYTES).volatile(),
	retryPolicy: RetryPolicySchema.volatile()
});
function readValue(value) {
	if (value === void 0) return void 0;
	if (typeof value === "object" && value !== null && typeof value.get === "function") return value.get();
	return value;
}
/** Read every volatile reference once into plain options. */
function plainOptions(config) {
	return {
		apiKeyEnv: readValue(config.apiKeyEnv),
		displayName: readValue(config.displayName),
		api: readValue(config.api),
		baseURL: readValue(config.baseURL),
		models: readValue(config.models),
		modelOverrides: readValue(config.modelOverrides),
		compat: readValue(config.compat),
		defaultContextWindow: readValue(config.defaultContextWindow),
		defaultMaxTokens: readValue(config.defaultMaxTokens),
		defaultInput: readValue(config.defaultInput),
		headers: readValue(config.headers),
		reasoning: readValue(config.reasoning),
		thinkingBudgets: readValue(config.thinkingBudgets),
		cacheRetention: readValue(config.cacheRetention),
		transport: readValue(config.transport),
		timeoutMs: readValue(config.timeoutMs),
		websocketConnectTimeoutMs: readValue(config.websocketConnectTimeoutMs),
		streamIdleTimeoutMs: readValue(config.streamIdleTimeoutMs),
		maxRequestImageBytes: readValue(config.maxRequestImageBytes),
		maxRequestImages: readValue(config.maxRequestImages),
		imageOffloadCountQuantum: readValue(config.imageOffloadCountQuantum),
		requestImageBudgetCount: readValue(config.requestImageBudgetCount),
		requestImagePixelBudget: readValue(config.requestImagePixelBudget),
		requestImageMaxDimension: readValue(config.requestImageMaxDimension),
		requestImageMaxBytes: readValue(config.requestImageMaxBytes),
		retryPolicy: readValue(config.retryPolicy),
		serviceTier: readValue(config.serviceTier)
	};
}
function normalizeBaseURL(raw, code = "INVALID_CONFIG") {
	const trimmed = raw.trim().replace(/\/+$/, "");
	let parsed;
	try {
		parsed = new URL(trimmed);
	} catch (error) {
		throw new LlmError("fireworks-nexus: baseURL must be a valid HTTP(S) URL", code, { cause: error });
	}
	if (!["http:", "https:"].includes(parsed.protocol) || parsed.username !== "" || parsed.password !== "" || parsed.search !== "" || parsed.hash !== "") throw new LlmError("fireworks-nexus: baseURL must be an HTTP(S) root without credentials, query, or fragment", code);
	return trimmed;
}
function positiveInt(value, name) {
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) throw new LlmError(`fireworks-nexus: ${name} must be a positive integer`, "INVALID_CONFIG");
	return value;
}
function validateModalities(value, name) {
	if (!Array.isArray(value) || value.length === 0) throw new LlmError(`fireworks-nexus: ${name} must be a non-empty array of "text" and "image"`, "INVALID_CONFIG");
	const result = [];
	for (const item of value) {
		if (item !== "text" && item !== "image") throw new LlmError(`fireworks-nexus: ${name} must contain only "text" and "image"`, "INVALID_CONFIG");
		if (result.includes(item)) throw new LlmError(`fireworks-nexus: ${name} must not contain duplicates`, "INVALID_CONFIG");
		result.push(item);
	}
	return result;
}
function resolveHeaders(raw) {
	if (raw === void 0) return {};
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new LlmError("fireworks-nexus: headers must be an object of string values", "INVALID_CONFIG");
	const headers = {};
	for (const [name, value] of Object.entries(raw)) {
		if (typeof value !== "string") throw new LlmError(`fireworks-nexus: header "${name}" must be a string`, "INVALID_CONFIG");
		try {
			new Headers([[name, value]]);
		} catch (error) {
			throw new LlmError(`fireworks-nexus: header "${name}" is not valid for Fetch; use a valid HTTP field name and a single-line value`, "INVALID_CONFIG", { cause: error });
		}
		headers[name] = value;
	}
	return headers;
}
function resolveModels(rawModels, defaultContextWindow, defaultMaxTokens, defaultInputModalities) {
	const models = rawModels ?? DEFAULT_MODEL_PROFILES;
	if (!Array.isArray(models)) throw new LlmError("fireworks-nexus: models must be an array", "INVALID_CONFIG");
	if (models.length === 0) throw new LlmError("fireworks-nexus: models must contain at least one model", "INVALID_CONFIG");
	const seen = /* @__PURE__ */ new Set();
	return models.map((model) => {
		if (typeof model !== "object" || model === null) throw new LlmError("fireworks-nexus: each model entry must be an object", "INVALID_CONFIG");
		if (typeof model.id !== "string" || model.id.trim() === "") throw new LlmError("fireworks-nexus: model ids must be non-empty strings", "INVALID_CONFIG");
		if (seen.has(model.id)) throw new LlmError(`fireworks-nexus: duplicate model id "${model.id}"`, "INVALID_CONFIG");
		seen.add(model.id);
		if (model.name !== void 0 && (typeof model.name !== "string" || model.name.length === 0)) throw new LlmError(`fireworks-nexus: model "${model.id}" has an empty name`, "INVALID_CONFIG");
		if (model.description !== void 0 && typeof model.description !== "string") throw new LlmError(`fireworks-nexus: model "${model.id}" description must be a string`, "INVALID_CONFIG");
		const contextWindow = model.contextWindow === void 0 ? defaultContextWindow : positiveInt(model.contextWindow, `model "${model.id}" contextWindow`);
		const maxTokens = model.maxTokens === void 0 ? defaultMaxTokens : positiveInt(model.maxTokens, `model "${model.id}" maxTokens`);
		const inputModalities = model.input === void 0 || Array.isArray(model.input) && model.input.length === 0 ? [...defaultInputModalities] : validateModalities(model.input, `model "${model.id}" input`);
		let reasoningEfforts;
		if (model.reasoningEfforts === false) reasoningEfforts = false;
		else if (model.reasoningEfforts === void 0) reasoningEfforts = void 0;
		else if (typeof model.reasoningEfforts !== "object" || model.reasoningEfforts === null || Array.isArray(model.reasoningEfforts)) throw new LlmError(`fireworks-nexus: model "${model.id}" reasoningEfforts must be an object or false`, "INVALID_CONFIG");
		else {
			const entries = Object.entries(model.reasoningEfforts);
			if (entries.length === 0) throw new LlmError(`fireworks-nexus: model "${model.id}" reasoningEfforts must not be empty; use false to disable reasoning`, "INVALID_CONFIG");
			const normalized = {};
			for (const [id, wire] of entries) {
				if (id.length === 0) throw new LlmError(`fireworks-nexus: model "${model.id}" reasoningEfforts ids must be non-empty`, "INVALID_CONFIG");
				if (wire === null) {
					if (id !== "off") throw new LlmError(`fireworks-nexus: model "${model.id}" reasoningEfforts.${id} needs the wire value dispatch should send; only "off" may be empty`, "INVALID_CONFIG");
					normalized[id] = DEFAULT_REASONING_EFFORTS["off"] ?? "none";
					continue;
				}
				if (typeof wire !== "string" || wire.length === 0) throw new LlmError(`fireworks-nexus: model "${model.id}" reasoningEfforts must map non-empty ids to non-empty wire values`, "INVALID_CONFIG");
				normalized[id] = wire;
			}
			if (!entries.some(([id]) => id !== "off")) throw new LlmError(`fireworks-nexus: model "${model.id}" reasoningEfforts must offer at least one level beyond "off"; use false to disable reasoning`, "INVALID_CONFIG");
			reasoningEfforts = normalized;
		}
		let defaultReasoningEffort;
		if (model.defaultReasoningEffort !== void 0) {
			if (typeof model.defaultReasoningEffort !== "string" || model.defaultReasoningEffort.length === 0) throw new LlmError(`fireworks-nexus: model "${model.id}" defaultReasoningEffort must be a non-empty string`, "INVALID_CONFIG");
			defaultReasoningEffort = model.defaultReasoningEffort;
		}
		return {
			id: model.id,
			...model.name === void 0 ? {} : { name: model.name },
			...model.description === void 0 ? {} : { description: model.description },
			contextWindow,
			maxTokens,
			inputModalities,
			...reasoningEfforts === void 0 ? {} : { reasoningEfforts },
			...defaultReasoningEffort === void 0 ? {} : { defaultReasoningEffort }
		};
	});
}
function resolveConfig(options) {
	const apiKeyEnv = options.apiKeyEnv ?? "FIREWORKS_NEXUS_API_KEY";
	if (typeof apiKeyEnv !== "string" || !isCredentialRefName(apiKeyEnv)) throw new LlmError("fireworks-nexus: apiKeyEnv must be a credential reference name such as FIREWORKS_NEXUS_API_KEY", "INVALID_CONFIG");
	const displayName = options.displayName ?? "Fireworks Nexus";
	if (typeof displayName !== "string" || displayName.trim().length === 0) throw new LlmError("fireworks-nexus: displayName must be a non-empty string when present", "INVALID_CONFIG");
	if ((options.api ?? "openai-completions") !== "openai-completions") throw new LlmError("fireworks-nexus: api must be \"openai-completions\"", "INVALID_CONFIG");
	const baseURL = normalizeBaseURL(options.baseURL ?? "https://api.fireworks.ai/inference/v1");
	const defaultContextWindow = positiveInt(options.defaultContextWindow ?? 1e6, "defaultContextWindow");
	const defaultMaxTokens = positiveInt(options.defaultMaxTokens ?? 131072, "defaultMaxTokens");
	const defaultInputModalities = validateModalities(options.defaultInput ?? DEFAULT_INPUT_MODALITIES, "defaultInput");
	const models = resolveModels(options.models, defaultContextWindow, defaultMaxTokens, defaultInputModalities);
	const reasoningEffort = options.reasoning;
	if (reasoningEffort !== void 0 && (typeof reasoningEffort !== "string" || !REASONING_LEVELS.includes(reasoningEffort))) throw new LlmError(`fireworks-nexus: reasoning must be one of ${REASONING_LEVELS.join(", ")}`, "INVALID_CONFIG");
	const headers = resolveHeaders(options.headers);
	const serviceTier = options.serviceTier;
	if (serviceTier !== void 0 && (typeof serviceTier !== "string" || !SERVICE_TIERS.includes(serviceTier))) throw new LlmError(`fireworks-nexus: serviceTier must be one of ${SERVICE_TIERS.join(", ")}`, "INVALID_CONFIG");
	const maxRequestImages = positiveInt(options.maxRequestImages ?? 120, "maxRequestImages");
	const maxRequestImageBytes = positiveInt(options.maxRequestImageBytes ?? 1e7, "maxRequestImageBytes");
	const requestImageMaxDimension = positiveInt(options.requestImageMaxDimension ?? 2e3, "requestImageMaxDimension");
	const requestImageMaxBytes = positiveInt(options.requestImageMaxBytes ?? 4718592, "requestImageMaxBytes");
	const requestImageBudgetCount = positiveInt(options.requestImageBudgetCount ?? 10, "requestImageBudgetCount");
	const requestImagePixelBudget = positiveInt(options.requestImagePixelBudget ?? 4194304, "requestImagePixelBudget");
	const imageOffloadCountQuantum = positiveInt(options.imageOffloadCountQuantum ?? 10, "imageOffloadCountQuantum");
	const requestImageLimitBytes = Math.min(3 * Math.floor(maxRequestImageBytes / (4 * requestImageBudgetCount)), requestImageMaxBytes);
	if (!Number.isSafeInteger(requestImageLimitBytes) || requestImageLimitBytes <= 0) throw new LlmError("fireworks-nexus: effective per-image byte target is not positive; increase maxRequestImageBytes or lower requestImageBudgetCount or requestImageMaxBytes", "INVALID_CONFIG");
	let retryPolicy;
	try {
		retryPolicy = resolveRetryPolicy(options.retryPolicy, "fireworks-nexus: retryPolicy");
	} catch (error) {
		throw new LlmError(error instanceof Error ? error.message : "fireworks-nexus: invalid retryPolicy", "INVALID_CONFIG", { cause: error });
	}
	return {
		apiKeyEnv,
		displayName,
		baseURL,
		models,
		...reasoningEffort === void 0 ? {} : { reasoningEffort },
		...serviceTier === void 0 ? {} : { serviceTier },
		defaultContextWindow,
		defaultMaxTokens,
		defaultInputModalities,
		headers,
		maxRequestImages,
		maxRequestImageBytes,
		requestImageMaxDimension,
		requestImageMaxBytes,
		requestImageBudgetCount,
		requestImagePixelBudget,
		imageOffloadCountQuantum,
		requestImageLimitBytes,
		retryPolicy
	};
}

// src/credentials.ts
/** Resolve and validate the route API key without ever echoing its value. */
async function resolveFireworksApiKey(ctx, apiKeyEnv) {
	let ref;
	try {
		ref = credentialRef(apiKeyEnv);
	} catch (error) {
		throw new LlmError("Fireworks Nexus: apiKeyEnv must be a credential reference name", "INVALID_CONFIG", { cause: error });
	}
	let raw = await resolveCredentialRef(ctx, ref);
	if (raw === void 0 && apiKeyEnv === "FIREWORKS_NEXUS_API_KEY") raw = await resolveCredentialRef(ctx, credentialRef(FALLBACK_API_KEY_ENV));
	if (raw === void 0) {
		const names = apiKeyEnv === "FIREWORKS_NEXUS_API_KEY" ? `${DEFAULT_API_KEY_ENV} or ${FALLBACK_API_KEY_ENV}` : apiKeyEnv;
		throw new LlmError(`Fireworks Nexus: no API key for provider route "${ROUTE}"; set ${names} through the credentials service or the launching environment`, "MISSING_CREDENTIAL");
	}
	const checked = normalizeApiKey(raw);
	if (!checked.ok) throw new LlmError(checked.reason === "empty" ? `Fireworks Nexus: the API key resolved from ${apiKeyEnv} is blank` : `Fireworks Nexus: the API key resolved from ${apiKeyEnv} contains characters no HTTP header can carry`, checked.reason === "empty" ? "MISSING_CREDENTIAL" : "INVALID_CREDENTIAL");
	return checked.value;
}

// src/discovery.ts
const MAX_DISCOVERY_BYTES = 4194304;
function record(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value) ? value : void 0;
}
function label(...candidates) {
	for (const candidate of candidates) if (typeof candidate === "string" && candidate.length > 0) return candidate;
}
function positiveInteger(...candidates) {
	for (const candidate of candidates) if (typeof candidate === "number" && Number.isInteger(candidate) && candidate > 0) return candidate;
}
function parseModalities(value) {
	if (!Array.isArray(value)) return void 0;
	const result = [];
	for (const item of value) if (item === "text" || item === "image") {
		if (!result.includes(item)) result.push(item);
	}
	return result.length === 0 ? void 0 : result;
}
function readListing(body, snapshot) {
	const data = record(body)?.data;
	if (!Array.isArray(data)) throw new LlmError("the endpoint's model listing has no \"data\" array; enter this provider's models by hand", "DISCOVERY_FAILED");
	const known = new Map(snapshot.models.map((model) => [model.id, model]));
	const seen = /* @__PURE__ */ new Set();
	const models = [];
	for (const raw of data) {
		const entry = record(raw);
		if (entry === void 0) continue;
		const id = label(entry.id);
		if (id === void 0 || seen.has(id)) continue;
		seen.add(id);
		const catalog = known.get(id);
		const name = label(entry.name, entry.display_name, entry.displayName) ?? catalog?.name ?? id;
		const contextWindow = positiveInteger(entry.context_length, entry.context_window, entry.contextWindow, entry.max_input_tokens, record(entry.limit)?.context) ?? catalog?.contextWindow;
		const maxTokens = positiveInteger(entry.max_completion_tokens, entry.max_output_tokens, entry.maxTokens, entry.max_tokens, record(entry.limit)?.output, record(entry.top_provider)?.max_completion_tokens) ?? catalog?.maxTokens;
		const inputModalities = catalog?.inputModalities ?? parseModalities(entry.input_modalities);
		models.push({
			id,
			name,
			...contextWindow === void 0 ? {} : { contextWindow },
			...maxTokens === void 0 ? {} : { maxTokens },
			...inputModalities === void 0 ? {} : { inputModalities: [...inputModalities] }
		});
	}
	return models;
}
async function discoverModels(request, signal, options) {
	if (request.provider === "fireworks-nexus") return options.snapshot.models.map((model) => ({
		id: model.id,
		name: model.name ?? model.id,
		...model.contextWindow === void 0 ? {} : { contextWindow: model.contextWindow },
		...model.maxTokens === void 0 ? {} : { maxTokens: model.maxTokens },
		...model.inputModalities === void 0 ? {} : { inputModalities: [...model.inputModalities] }
	}));
	const baseURL = normalizeBaseURL(request.baseURL !== void 0 && request.baseURL.length > 0 ? request.baseURL : options.snapshot.baseURL, "DISCOVERY_FAILED");
	let apiKey;
	if (request.apiKey !== void 0) {
		const checked = normalizeApiKey(request.apiKey);
		if (!checked.ok) throw new LlmError(checked.reason === "empty" ? "Fireworks Nexus discovery API key is blank; enter a key or clear it" : "Fireworks Nexus discovery API key contains characters no HTTP header can carry; paste the raw key only", "INVALID_CREDENTIAL");
		apiKey = checked.value;
	} else {
		apiKey = await options.resolveStoredApiKey();
		if (apiKey === void 0) return [];
	}
	const url = `${baseURL}/models`;
	const headers = mergeProviderHeaders({
		...attributionHeaders(),
		accept: "application/json",
		...apiKey === void 0 ? {} : { authorization: `Bearer ${apiKey}` }
	}, options.snapshot.headers);
	let response;
	try {
		response = await fetch(url, {
			method: "GET",
			headers,
			signal,
			redirect: "error"
		});
	} catch (error) {
		if (signal?.aborted) throw new LlmError("Fireworks Nexus model discovery aborted", "ABORTED", { cause: error });
		throw new LlmError(`could not reach ${url}`, "DISCOVERY_FAILED", { cause: error });
	}
	const identity = responseIdentity(response.headers);
	if (!response.ok) {
		let text = "";
		try {
			text = await readBoundedText(response, MAX_DISCOVERY_BYTES, url, "DISCOVERY_FAILED");
		} catch (error) {
			if (signal?.aborted) throw new LlmError("Fireworks Nexus model discovery aborted", "ABORTED", { cause: error });
			throw new LlmError(`${url} answered ${response.status} and its error body could not be read`, "DISCOVERY_FAILED", {
				cause: error,
				status: response.status,
				...identity
			});
		}
		let raw;
		try {
			raw = text.length > 0 ? JSON.parse(text) : void 0;
		} catch (_nonJsonError) {
			raw = void 0;
		}
		const detail = providerErrorDetail(raw);
		throw new LlmError(`${url} answered ${response.status}${detail.length > 0 ? `: ${detail}` : ""}${response.status === 401 || response.status === 403 ? "; check the API key" : ""}`, "DISCOVERY_FAILED", {
			status: response.status,
			...identity
		});
	}
	let text;
	try {
		text = await readBoundedText(response, MAX_DISCOVERY_BYTES, url, "DISCOVERY_FAILED");
	} catch (error) {
		if (signal?.aborted) throw new LlmError("Fireworks Nexus model discovery aborted", "ABORTED", { cause: error });
		if (error instanceof LlmError) throw error;
		throw new LlmError(`${url} could not be read`, "DISCOVERY_FAILED", { cause: error });
	}
	let body;
	try {
		body = JSON.parse(text);
	} catch (error) {
		throw new LlmError(`${url} did not answer with JSON`, "DISCOVERY_FAILED", { cause: error });
	}
	return readListing(body, options.snapshot);
}

// src/fireworks-nexus.ts
const name = "fireworks-nexus";
const inject = ["llm"];
function modelsFingerprint(snapshot) {
	return JSON.stringify({
		models: snapshot.models,
		defaultContextWindow: snapshot.defaultContextWindow,
		defaultMaxTokens: snapshot.defaultMaxTokens,
		defaultInputModalities: snapshot.defaultInputModalities,
		reasoningEffort: snapshot.reasoningEffort ?? null
	});
}
function adapterFacts(snapshot) {
	return JSON.stringify({
		displayName: snapshot.displayName,
		retryPolicy: snapshot.retryPolicy
	});
}
function directoryEntry(snapshot, settingsNs) {
	return {
		provider: ROUTE,
		displayName: snapshot.displayName,
		settingsNs,
		settingsPath: [],
		declared: true,
		defaultBaseURL: DEFAULT_BASE_URL,
		nativeAuth: {
			env: [DEFAULT_API_KEY_ENV, FALLBACK_API_KEY_ENV],
			oauth: false
		}
	};
}
function nonEmptyRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value) && Object.keys(value).length > 0;
}
function declaresProviderRoute(config) {
	if (typeof config !== "object" || config === null || Array.isArray(config)) return false;
	if (config.provider === "fireworks-nexus") return true;
	const providers = config.providers;
	if (typeof providers !== "object" || providers === null || Array.isArray(providers)) return false;
	return Object.hasOwn(providers, "fireworks-nexus") && providers["fireworks-nexus"] !== void 0;
}
function piAiOwnsRoute(ctx, settingsNs) {
	const pluginName = "@ojii3/dsh-plugin-llm-providers/fireworks-nexus";
	const configEditor = ctx.get("configEditor");
	if (typeof configEditor?.configuration === "function") try {
		for (const row of configEditor.configuration()) {
			if (row?.entry?.disabled === true) continue;
			const id = row?.entry?.options?.id;
			const name = row?.entry?.options?.name;
			if (id === settingsNs || name === pluginName) continue;
			if (declaresProviderRoute(nonEmptyRecord(row.override) ? row.override : row.inherited)) return true;
		}
		return false;
	} catch (error) {
		ctx.logger?.warn?.(error);
	}
	const settings = ctx.get("settings");
	if (typeof settings?.describe === "function") try {
		for (const descriptor of settings.describe()) {
			if (descriptor?.ns === settingsNs) continue;
			if (declaresProviderRoute(descriptor?.value)) return true;
		}
	} catch (error) {
		ctx.logger?.warn?.(error);
	}
	return false;
}
function retriggerPiAi(ctx) {
	const configEditor = ctx.get("configEditor");
	if (typeof configEditor?.entries !== "function") return;
	let entries;
	try {
		entries = configEditor.entries();
	} catch (error) {
		ctx.logger?.warn?.(error);
		return;
	}
	for (const entry of entries) {
		if (entry?.disabled === true) continue;
		const id = entry?.options?.id;
		const name = entry?.options?.name;
		if (id !== "llm-pi-ai" && name !== "@deepseek-ai/dsh-llm-pi-ai" && name !== "@deepseek-ai/dsh-llm-pi-ai/provider") continue;
		const entryCtx = entry.fiber?.ctx;
		const emit = entryCtx?.emit;
		if (typeof emit !== "function") continue;
		queueMicrotask(() => {
			try {
				emit.call(entryCtx, "loader/volatile-update", []);
			} catch (error) {
				ctx.logger?.warn?.(error);
			}
		});
	}
}
function validateMountedConfig(config) {
	resolveConfig(plainOptions(config));
}
function apply(ctx, config) {
	const settingsNs = ctx.fiber?.entry?.options?.id ?? "fireworks-nexus";
	const read = () => resolveConfig(plainOptions(config));
	validateMountedConfig(config);
	const adapter = new FireworksNexusAdapter({
		config: read,
		resolveApiKey: (snapshot) => resolveFireworksApiKey(ctx, snapshot.apiKeyEnv),
		resolveAttachments: () => ctx.get("attachments"),
		resolveImageAccess: (attachments, ref) => resolveImageAttachmentAccess(attachments, (hostPath) => {
			const fs = ctx.get("fs");
			return typeof fs?.processPathFromHostPath === "function" ? fs.processPathFromHostPath(hostPath) : void 0;
		}, ref)
	});
	let registration;
	let directory;
	let registeredAdapterFacts;
	let registeredDirectoryFacts;
	let registeredModels;
	let deferredForPiAi = false;
	let skippedDirectoryForOther = false;
	let evaluating = false;
	const releaseRegistration = () => {
		const handle = registration;
		if (handle === void 0) return false;
		registration = void 0;
		registeredAdapterFacts = void 0;
		registeredModels = void 0;
		try {
			handle();
		} catch (error) {
			ctx.logger?.warn?.(error);
		}
		return true;
	};
	const releaseDirectory = () => {
		const handle = directory;
		if (handle === void 0) return false;
		directory = void 0;
		registeredDirectoryFacts = void 0;
		try {
			handle();
		} catch (error) {
			ctx.logger?.warn?.(error);
		}
		return true;
	};
	const ensureRegistration = (snapshot, initialCall) => {
		const facts = adapterFacts(snapshot);
		if (registration === void 0) try {
			registration = ctx.llm.registerAdapter([ROUTE], adapter);
			registeredAdapterFacts = facts;
		} catch (error) {
			if (error instanceof LlmError && error.code === "DUPLICATE_ADAPTER") {
				const wrapped = new LlmError(`fireworks-nexus: another adapter already owns provider route "${ROUTE}" (for example the llm-pi-ai providers.fireworks-nexus profile). Remove or disable that pi-ai profile before enabling this plugin.`, "DUPLICATE_ADAPTER", { cause: error });
				if (initialCall) throw wrapped;
				ctx.logger?.warn?.(wrapped);
				return;
			}
			if (initialCall) throw error;
			ctx.logger?.warn?.(error);
			return;
		}
		else if (facts !== registeredAdapterFacts) try {
			registration.replace([ROUTE]);
			registeredAdapterFacts = facts;
		} catch (error) {
			if (initialCall) throw error;
			ctx.logger?.warn?.(error);
		}
		const fingerprint = modelsFingerprint(snapshot);
		if (registeredModels === void 0) registeredModels = fingerprint;
		else if (fingerprint !== registeredModels) {
			registeredModels = fingerprint;
			ctx.emit("llm/models-updated", ROUTE);
		}
	};
	const ensureDirectory = (snapshot, initialCall) => {
		const entry = directoryEntry(snapshot, settingsNs);
		const facts = JSON.stringify(entry);
		if (directory === void 0) {
			if ((typeof ctx.llm.listConfigurableProviders === "function" ? ctx.llm.listConfigurableProviders() : []).some((existing) => existing.provider === "fireworks-nexus")) {
				if (!skippedDirectoryForOther) {
					skippedDirectoryForOther = true;
					ctx.logger?.warn?.(`fireworks-nexus: provider route "${ROUTE}" is already declared in the configurable-provider directory by another plugin (for example llm-pi-ai); skipping this plugin's directory entry. The adapter route is still registered.`);
				}
				return;
			}
			skippedDirectoryForOther = false;
			try {
				directory = ctx.llm.registerConfigurableProviders([entry]);
				registeredDirectoryFacts = facts;
			} catch (error) {
				if (initialCall) throw error;
				ctx.logger?.warn?.(error);
			}
		} else if (facts !== registeredDirectoryFacts) try {
			directory.replace([entry]);
			registeredDirectoryFacts = facts;
		} catch (error) {
			if (initialCall) throw error;
			ctx.logger?.warn?.(error);
		}
	};
	const evaluate = (initialCall = false) => {
		if (evaluating) return;
		evaluating = true;
		try {
			let snapshot;
			try {
				snapshot = read();
			} catch (error) {
				ctx.logger?.warn?.(error);
				return;
			}
			if (piAiOwnsRoute(ctx, settingsNs)) {
				if (!deferredForPiAi) {
					deferredForPiAi = true;
					ctx.logger?.warn?.(`fireworks-nexus: llm-pi-ai already configures provider route "${ROUTE}"; deferring this plugin's adapter and directory registration until that profile is removed.`);
				}
				let released = false;
				if (releaseRegistration()) released = true;
				if (releaseDirectory()) released = true;
				if (released) retriggerPiAi(ctx);
				return;
			}
			if (deferredForPiAi) {
				deferredForPiAi = false;
				ctx.logger?.warn?.(`fireworks-nexus: llm-pi-ai no longer configures provider route "${ROUTE}"; registering this plugin's adapter and directory entry.`);
			}
			ensureRegistration(snapshot, initialCall);
			ensureDirectory(snapshot, initialCall);
		} finally {
			evaluating = false;
		}
	};
	const discoverWithStoredKey = (request, signal) => {
		const snapshot = read();
		return discoverModels(request, signal, {
			snapshot,
			resolveStoredApiKey: async () => {
				try {
					return await resolveFireworksApiKey(ctx, snapshot.apiKeyEnv);
				} catch (error) {
					if (error instanceof LlmError && error.code === "MISSING_CREDENTIAL") return void 0;
					throw error;
				}
			}
		});
	};
	const discoveryRuntime = ctx.llm;
	let previousPiAiDiscovery;
	let piAiDiscoveryBridge;
	const installPiAiDiscoveryBridge = () => {
		const discoveries = discoveryRuntime.discoveries;
		if (!(discoveries instanceof Map)) return;
		const current = discoveries.get("llm-pi-ai");
		if (current === void 0 || current === piAiDiscoveryBridge) return;
		previousPiAiDiscovery = current;
		const bridge = (request, signal) => request.provider === "fireworks-nexus" ? discoverWithStoredKey({
			...request,
			provider: void 0
		}, signal) : current(request, signal);
		piAiDiscoveryBridge = bridge;
		discoveries.set("llm-pi-ai", bridge);
	};
	const removePiAiDiscoveryBridge = () => {
		const discoveries = discoveryRuntime.discoveries;
		if (discoveries !== void 0 && piAiDiscoveryBridge !== void 0 && discoveries.get("llm-pi-ai") === piAiDiscoveryBridge) {
			if (previousPiAiDiscovery === void 0) discoveries.delete("llm-pi-ai");
			else discoveries.set("llm-pi-ai", previousPiAiDiscovery);
		}
		piAiDiscoveryBridge = void 0;
		previousPiAiDiscovery = void 0;
	};
	ctx.on("loader/volatile-update", () => {
		evaluate();
		installPiAiDiscoveryBridge();
	}, { global: true });
	ctx.on("llm/adapters-updated", () => {
		evaluate();
		installPiAiDiscoveryBridge();
	});
	const inject = ctx.inject;
	if (typeof inject === "function") inject.call(ctx, ["configEditor"], () => {
		evaluate();
	});
	evaluate(true);
	installPiAiDiscoveryBridge();
	queueMicrotask(installPiAiDiscoveryBridge);
	const effect = ctx.effect;
	if (typeof effect === "function") effect.call(ctx, () => {
		installPiAiDiscoveryBridge();
		return removePiAiDiscoveryBridge;
	}, "fireworks-nexus: pi-ai discovery bridge");
	ctx.llm.registerModelDiscovery(settingsNs, discoverWithStoredKey);
}

export { Config, DEFAULT_API_KEY_ENV, DEFAULT_BASE_URL, DEFAULT_CONTEXT_WINDOW, DEFAULT_IMAGE_OFFLOAD_COUNT_QUANTUM, DEFAULT_INPUT_MODALITIES, DEFAULT_MAX_REQUEST_IMAGES, DEFAULT_MAX_REQUEST_IMAGE_BYTES, DEFAULT_MAX_TOKENS, DEFAULT_MODELS, DEFAULT_MODEL_PROFILES, DEFAULT_REASONING_EFFORTS, DEFAULT_REQUEST_IMAGE_BUDGET_COUNT, DEFAULT_REQUEST_IMAGE_MAX_BYTES, DEFAULT_REQUEST_IMAGE_MAX_DIMENSION, DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET, DISPLAY_NAME, FALLBACK_API_KEY_ENV, FireworksNexusAdapter, REASONING_LEVELS, ROUTE, SERVICE_TIERS, apply, catalogModelInfo, discoverModels, effortDisplayName, imageRequestTargetFor, inject, modelInfo, name, parseSse, parseUsage, plainOptions, prepareImages, providerError, providerErrorDetail, reasoningInfo, resolveConfig, resolveFireworksApiKey, responseIdentity, retryAfterMs, serialize, translate };