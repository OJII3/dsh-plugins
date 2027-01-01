# Fireworks Nexus provider

Adds the **Fireworks Nexus** LLM provider to DeepSeek Harness as a self-contained OpenAI-compatible Chat Completions adapter. The plugin registers route `fireworks-nexus` on `ctx.llm`, declares the configurable provider `Fireworks Nexus` when no other plugin already declared it, and offers endpoint model discovery. It does not import pi-ai, does not use pi-ai provider rows, and does not modify the DSH installation.

Install from the [custom plugin index](https://raw.githubusercontent.com/OJii3/dsh-plugins/main/index.json) or with **Plugins > Add plugin** using the absolute path to this directory, then enable the inserted `fireworks-nexus` row.

Only one adapter may own a route. The installed DSH fork's `llm-pi-ai` catalog always declares `fireworks-nexus` in the configurable-provider directory. Disabling only a provider row is not enough: if you have a pi-ai `providers.fireworks-nexus` profile, remove or disable that profile, because it still registers an adapter for the route and this plugin then fails with `DUPLICATE_ADAPTER` (the error names the conflicting route and points at the pi-ai profile). Standard composition loads the base bundle before plugins. When `llm-pi-ai` has already declared the `fireworks-nexus` directory entry, this plugin skips its own directory entry and still registers its adapter route, so it serves the route whenever pi-ai does not configure an adapter for it.

## Provider

- Route: `fireworks-nexus`
- Display name: `Fireworks Nexus`
- Endpoint: `https://api.fireworks.ai/inference/v1` (OpenAI-compatible; `POST ${baseURL}/chat/completions`)
- US residency can be selected by setting `baseURL` to `https://us.api.fireworks.ai/inference/v1`.
- Requests include the harness `User-Agent` attribution headers.
- No `store` field is sent. `max_tokens` is always sent (Fireworks defaults to 2048 when omitted), never `max_completion_tokens`.

## Credentials

`apiKeyEnv` defaults to `FIREWORKS_NEXUS_API_KEY`. When that default reference is unset, the adapter falls back to `FIREWORKS_API_KEY`. Keys are resolved through the DSH credentials service (or the launching environment when no credentials service is mounted), trimmed with `normalizeApiKey`, and never included in errors or logs. A missing key fails with `MISSING_CREDENTIAL`; a blank key fails with `MISSING_CREDENTIAL`; characters that cannot travel in an HTTP header fail with `INVALID_CREDENTIAL`.

## Configuration

All fields are volatile; settings changes reach the next request without restarting the plugin. `retryPolicy` changes re-register the route atomically. Changes to model/metadata config (`models`, `defaultContextWindow`, `defaultMaxTokens`, `defaultInputModalities`, `reasoningEffort`) emit `llm/models-updated` for the route.

| Field | Default | Meaning |
| --- | --- | --- |
| `apiKeyEnv` | `FIREWORKS_NEXUS_API_KEY` | Credential reference name (`FIREWORKS_API_KEY` fallback applies only to the default). |
| `baseURL` | `https://api.fireworks.ai/inference/v1` | HTTP(S) API root without credentials, query, or fragment. |
| `models` | 3 built-in models | Advisory catalog; must contain at least one model. |
| `reasoningEffort` | unset | Route-level default effort id when a model declares no `defaultReasoningEffort`. |
| `serviceTier` | unset | `auto`, `default`, `flex`, `priority`, or `spot`; sent as `service_tier`. `spot` is documented but not listed in the API reference enum (uncertain). |
| `defaultContextWindow` | `1000000` | Context capacity for catalog models without `contextWindow` and for unlisted models. |
| `defaultMaxTokens` | `131072` | Output cap for catalog models without `maxTokens` and for unlisted models. |
| `defaultInputModalities` | `['text','image']` | Modalities for unlisted models and model entries without `inputModalities`. |
| `maxRequestImages` | `120` | Maximum retained image occurrences per request. |
| `maxRequestImageBytes` | `10000000` | Maximum aggregate base64 image payload. |
| `requestImageMaxDimension` | `2000` | Maximum request image long edge. |
| `requestImageMaxBytes` | `4718592` | Hard raw-byte cap per request image. |
| `requestImageBudgetCount` | `10` | Image count assumed by the soft per-image target formula. |
| `requestImagePixelBudget` | `4194304` | Total-pixel budget used to downscale request images. |
| `imageOffloadCountQuantum` | `10` | Oldest occurrences named together when the image count overflows. |
| `retryPolicy` | normal defaults | Provider-owned retry policy resolved with `resolveRetryPolicy`. |

Each `models` entry supports:

```ts
{
  id: string,
  name?: string,
  description?: string,
  contextWindow?: number,
  maxTokens?: number,
  inputModalities?: ('text' | 'image')[],
  reasoningEfforts?: Record<string, string> | false,
  defaultReasoningEffort?: string,
}
```

### Default models

| Id | Name | Context | Max tokens | Reasoning |
| --- | --- | --- | --- | --- |
| `auto` | Nexus Auto | 1,048,575 | 131,072 | `off`/`low`/`medium`/`high`/`xhigh`/`max`; no default (provider decides) |
| `accounts/fireworks/models/deepseek-v4p1-flash-1214` | DeepSeek V4.1 Flash 1214 | 1,048,576 | 384,000 | same efforts; default `high` |
| `accounts/fireworks/routers/deepseek-v4p1-flash-1214-ultrafast` | DeepSeek V4.1 Flash 1214 Ultra-fast | 1,048,576 | 384,000 | same efforts; default `high` |

Unlisted model ids resolve with `defaultContextWindow`, `defaultMaxTokens`, `defaultInputModalities`, and the default reasoning effort map.

## Reasoning

Official Fireworks docs list the `reasoning_effort` enum as `none`, `low`, `medium`, `high`, `xhigh`, `max` (`POST /chat/completions` and the reasoning guide). DeepSeek V4.1 maps `medium`, `high`, and `xhigh` to `high` on the wire. The fork's built-in low/high/max-only mapping is the insufficient support this plugin replaces; this plugin keeps all six efforts:

```
off -> none, low -> low, medium -> medium, high -> high, xhigh -> xhigh, max -> max
```

Custom `reasoningEfforts` maps are allowed; `false` disables reasoning for that model. `defaultReasoningEffort` (or the route-level `reasoningEffort`) is advertised only when it is one of the model's offered effort ids. The adapter sends `reasoning_effort` only, never `thinking` alongside it. Prior assistant reasoning blocks are replayed as `reasoning_content` on the assistant message; the stream reader also accepts the `reasoning_text` alias.

## Streaming and protocol

- Requests send `stream: true` and `stream_options: { include_usage: true }`.
- Session affinity: when `options.sessionId` is present and header-safe (non-empty printable ASCII), requests include `x-session-affinity` and `x-client-request-id`; empty or unsafe values are omitted. Prompt caching is enabled by default by Fireworks.
- Reasoning deltas are read from `delta.reasoning_content`, `delta.reasoning_text`, `delta.reasoning`, `choice.reasoning_content`, `choice.reasoning_text`, and top-level `reasoning_content`/`reasoning_text`.
- Text, reasoning, and each tool call get stable block indexes. Tool arguments stay raw JSON strings; completed tool arguments are validated as JSON objects (`INVALID_TOOL_ARGUMENTS`).
- Usage is mapped to disjoint counts: `inputTokens = prompt_tokens - cached_tokens`, `cacheReadTokens = cached_tokens`, `outputTokens = completion_tokens`, optional `reasoningTokens`, and `totalTokens`. Usage is emitted before the terminal `finish`, before in-band stream errors, and before `STREAM_CLOSED`.
- Finish reasons: `stop`/`end` -> `stop`, `tool_calls`/`function_call` -> `tool-calls`, `length` -> `max-tokens`, `content_filter` -> `CONTENT_REFUSED` error finish, `network_error` -> `SERVER` error finish; null/other -> `stop`. A completed stop with no content yields `EMPTY_RESPONSE`.
- `request-id`/`x-request-id` and `x-firerouter-trace-id` response headers become `requestId`/`traceId` on finish and failure facts. `retry-after-ms`/`retry-after` become `providerRetryAfterMs`.
- HTTP failures: 401/403 -> `AUTH`, quota wording or 402 -> `QUOTA`, 429 -> `RATE_LIMIT`, context overflow -> `CONTEXT_WINDOW_EXCEEDED`, 404 with model wording or 400 with `model_not_found`/model-not-found wording -> `UNKNOWN_MODEL`, other 404 and 400/413 -> `INVALID_REQUEST`, 5xx -> `SERVER`, other -> `HTTP_<status>`. Status-less in-band errors with no type default to retryable `SERVER`. Network failures -> `TRANSPORT`; aborts -> `ABORTED`; timeouts -> `TIMEOUT`.
- SSE parsing handles CRLF, multi-line `data:` events, comments/keepalives, `[DONE]`, and processes a leftover final line at EOF (for example `data: [DONE]` or a final JSON event without a trailing newline).
- Chat error response bodies are read up to 64 KiB; discovery bodies up to 4 MiB. Oversized or unreadable chat error bodies fall back to HTTP status classification.
- Runtime strips developer tool-change blocks (`tool-addition`/`tool-removal`) before adapter dispatch and sends the complete tool list; direct developer text becomes a `<system-reminder>` user message. Images in developer/system content are unreachable in normal dispatch and rejected with `UNSUPPORTED_CONTENT` if passed directly.

## Images

- Images are sent as OpenAI `image_url` data URIs (`data:<mediaType>;base64,...`), preceded by the harness image handle text.
- `imageRequestTarget` returns `maxImageBytes = requestImageMaxBytes` (hard raw-byte cap) and `imageTargetBytes = min(3 * floor(maxRequestImageBytes / (4 * requestImageBudgetCount)), requestImageMaxBytes)` (soft per-image target share; 750,000 bytes with defaults). Configuration fails when the soft target is not positive.
- Dimensions come from `requestImageDimensions(width, height, requestImagePixelBudget)` capped by `longEdgeDimensions(..., requestImageMaxDimension)`.
- The route enforces `maxRequestImages` and the aggregate base64 payload `maxRequestImageBytes`; excess requests fail with `IMAGE_OFFLOAD_REQUIRED` naming how many oldest occurrences to offload. Offloaded images become deterministic placeholder text.
- Images are accepted in user messages and tool results. Images in system/developer/assistant messages fail with `UNSUPPORTED_CONTENT`.
- OpenAI tool message content is text-only, so images from tool results are sent in a trailing user message with their handle text and `image_url` parts; the tool message itself carries the text result (or a placeholder).
- No provider-side image pricing is declared; token metering falls back to its neutral estimate. Images are always inline (no Fireworks Files API).

## Model discovery

`registerModelDiscovery` serves the plugin's settings namespace. When `request.provider === 'fireworks-nexus'`, discovery answers from the current configured catalog mapped to `LlmDiscoveredModel` (`id`, `name`, `contextWindow`, `maxTokens`, `inputModalities`) with no network call and no credential lookup. Drafts and other providers interrogate `GET ${baseURL}/models` with `Authorization: Bearer <key>` and the harness attribution headers, parse the OpenAI-style `data[].id` list, read optional name/context/output fields, and enrich ids present in the configured catalog with catalog capacities and modalities. A missing configured credential (and no draft `apiKey` in the request) returns `[]` without a network call. Non-JSON replies, missing `data`, and HTTP failures fail with `DISCOVERY_FAILED`; response bodies are bounded at 4 MiB, body-read failures are wrapped as `DISCOVERY_FAILED` with cause, and caller aborts fail with `ABORTED`.

## Limitations

- No custom client UI or settings presentation.
- No provider-specific replay metadata; reasoning replay uses durable reasoning blocks.
- No streaming idle timeout beyond the caller's `AbortSignal`.
- Discovery lists what the endpoint advertises; for a draft/other provider it does not inject catalog-only ids such as `auto`. The `fireworks-nexus` route itself answers from the configured catalog.
