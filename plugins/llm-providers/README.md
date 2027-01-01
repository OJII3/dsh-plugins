# LLM providers

Adds two LLM provider components to DeepSeek Harness in a single bundle:

- **ChatGPT** — a provider card for **Settings → Models** preconfigured with ChatGPT models and the built-in **Sign in with ChatGPT** flow.
- **Fireworks Nexus** — a self-contained OpenAI-compatible Chat Completions adapter for the `fireworks-nexus` route.

The bundle inserts two rows (`chatgpt` and `fireworks-nexus`) and ships each component at its own subpath export (`@ojii3/dsh-plugin-llm-providers/chatgpt` and `@ojii3/dsh-plugin-llm-providers/fireworks-nexus`).

## Install

Install from the [custom plugin index](https://raw.githubusercontent.com/OJii3/dsh-plugins/main/index.json) or with **Plugins → Add plugin** using the absolute path to this directory, then enable the inserted `chatgpt` and/or `fireworks-nexus` rows.

## ChatGPT provider

The ChatGPT component wraps the shipped `@deepseek-ai/dsh-llm-pi-ai/provider` plugin and supplies the `openai` route itself, so the row's schema is the pi-ai profile form the Models page recognizes. The bundle inserts its provider row with the preconfigured ChatGPT profile. No configuration is required; the inserted `chatgpt` row is enabled when the bundle is enabled.

### What it adds

- Provider route: `openai`
- Display name: `ChatGPT`
- Models: `chat-latest`, `gpt-6-luna`, `gpt-6.1-terra`, `gpt-6.3-astra`, with text and image input
- Sign-in: the built-in `Continue with ChatGPT` / **Sign in with ChatGPT** flow, the **Signed in with ChatGPT** row mark, sign-out, and the **Manage usage** link. The sign-in controls appear when the card is opened with **Edit**; the collapsed row shows only the **Signed in with ChatGPT** mark.

Enabling this component replaces any existing `llm-pi-ai.providers.openai` profile; disabling or removing the row restores it.

### Sign in with ChatGPT

The sign-in uses DSH's shipped `llm-pi-ai` flow and stores the grant at the `llm-pi-ai/openai` credential record. Eligibility, plan limits, and the [Sign in with ChatGPT Terms](https://openai.com/policies/sign-in-with-chatgpt-terms/) belong to OpenAI. Signing out deletes the stored record.

Requests go to `https://api.openai.com/v1`. The ChatGPT plan's usage settings are at `https://chatgpt.com/settings/usage`.

The inserted row makes the `openai` route active before anyone signs in, so the Models page treats the provider as usable on a fresh profile and the first-run DeepSeek setup card may not appear. Sign in from **Settings → Models → ChatGPT → Edit → Continue with ChatGPT**.

### ChatGPT limits

- Requires DSH `^0.4.1-alpha.1` and depends on the shipped `@deepseek-ai/dsh-llm-pi-ai/provider` export and its profile fields, so a DSH minor update may break it.
- This component does not configure the `openai-codex` route; use the built-in `openai-codex` provider card for that route.

## Fireworks Nexus provider

The Fireworks Nexus component registers route `fireworks-nexus` on `ctx.llm`, declares the configurable provider `Fireworks Nexus` when no other plugin already declared it, and offers endpoint model discovery. Its configuration uses the same field set as a pi-ai provider profile, so **Settings → Models** opens the route with the built-in pi-ai card. The component still serves requests with its own adapter: it does not import pi-ai, does not use pi-ai provider rows, and does not modify the DSH installation.

Only one adapter may own a route. If the composed configuration configures `llm-pi-ai.providers.fireworks-nexus` (a pi-ai profile for this route) or a standalone pi-ai provider row whose `provider` is `fireworks-nexus`, this component defers to pi-ai with a warning, leaving pi-ai in control. To switch to this component, remove the `providers.fireworks-nexus` profile from the `llm-pi-ai` section or disable that provider row. Once the pi-ai profile is removed, this component registers its own adapter and directory entry, and the Models page card edits this component's configuration; switching works without a reload. If `llm-pi-ai` only declares the `fireworks-nexus` directory entry without configuring a profile, this component skips its own directory entry and still registers its adapter route.

### Provider

- Route: `fireworks-nexus`
- Display name: `Fireworks Nexus`
- Endpoint: `https://api.fireworks.ai/inference/v1` (OpenAI-compatible; `POST ${baseURL}/chat/completions`)
- US residency can be selected by setting `baseURL` to `https://us.api.fireworks.ai/inference/v1`.
- Requests include the harness `User-Agent` attribution headers.
- No `store` field is sent. `max_tokens` is always sent (Fireworks defaults to 2048 when omitted), never `max_completion_tokens`.

### Credentials

`apiKeyEnv` resolves to `FIREWORKS_NEXUS_API_KEY` when omitted. When that default reference is unset, the adapter falls back to `FIREWORKS_API_KEY`. Keys are resolved through the DSH credentials service (or the launching environment when no credentials service is mounted), trimmed with `normalizeApiKey`, and never included in errors or logs. A missing key fails with `MISSING_CREDENTIAL`; a blank key fails with `MISSING_CREDENTIAL`; characters that cannot travel in an HTTP header fail with `INVALID_CREDENTIAL`.

### Configuration

The Config schema's field set matches a pi-ai provider profile. Those fields are volatile; Models page edits reach the next request without restarting the plugin.

Older field names (`reasoningEffort`, `defaultInputModalities`, and `models[].inputModalities`) are no longer read; use `reasoning`, `defaultInput`, and `models[].input`. Omitting `models[].reasoningEfforts` also changed meaning: it previously fell back to the default effort map and now means the model does not reason (the same as `false`).

| Field | Default | Meaning |
| --- | --- | --- |
| `apiKeyEnv` | unset (resolves to `FIREWORKS_NEXUS_API_KEY`) | Credential reference name; the Models page derives `FIREWORKS_NEXUS_API_KEY` when unset, and the `FIREWORKS_API_KEY` fallback applies only when no reference is set. |
| `displayName` | `Fireworks Nexus` | Provider name shown in Models and provider selectors; also used as the adapter's provider name. |
| `api` | `openai-completions` | Wire protocol. Only `openai-completions` is accepted, and the Models page offers this single choice. |
| `baseURL` | `https://api.fireworks.ai/inference/v1` | HTTP(S) API root without credentials, query, or fragment. |
| `models` | 3 built-in models | Advisory catalog; must contain at least one model. |
| `modelOverrides` | `{}` | Accepted for pi-ai profile compatibility and ignored by this adapter. |
| `compat` | unset | Accepted for pi-ai profile compatibility and ignored by this adapter. |
| `defaultContextWindow` | `1000000` | Context capacity for catalog models without `contextWindow` and for unlisted models. |
| `defaultMaxTokens` | `131072` | Output cap for catalog models without `maxTokens` and for unlisted models. |
| `defaultInput` | `['text','image']` | Modalities for unlisted models and model entries without `input` (or with an empty `input`). |
| `headers` | `{}` | Extra provider headers merged into chat and discovery requests; required headers (`content-type`, `accept`, `authorization`) and harness attribution headers win. |
| `reasoning` | unset | Route-level default effort id (`off`, `low`, `medium`, `high`, `xhigh`, `max`) when a model declares no `defaultReasoningEffort`; advertised and sent only when that model's `reasoningEfforts` contains the key. |
| `thinkingBudgets` | unset | Accepted for pi-ai profile compatibility and ignored by this adapter. |
| `cacheRetention` | unset | Accepted for pi-ai profile compatibility and ignored by this adapter. |
| `transport` | unset | Accepted for pi-ai profile compatibility and ignored by this adapter. |
| `timeoutMs` | unset | Accepted for pi-ai profile compatibility and ignored by this adapter. |
| `websocketConnectTimeoutMs` | unset | Accepted for pi-ai profile compatibility and ignored by this adapter. |
| `streamIdleTimeoutMs` | `300000` | Accepted for pi-ai profile compatibility and ignored by this adapter. |
| `maxRequestImages` | `120` | Maximum retained image occurrences per request. |
| `maxRequestImageBytes` | `10000000` | Maximum aggregate base64 image payload. |
| `requestImageMaxDimension` | `2000` | Maximum request image long edge. |
| `requestImageMaxBytes` | `4718592` | Hard raw-byte cap per request image. |
| `requestImageBudgetCount` | `10` | Image count assumed by the soft per-image target formula. |
| `requestImagePixelBudget` | `4194304` | Total-pixel budget used to downscale request images. |
| `imageOffloadCountQuantum` | `10` | Oldest occurrences named together when the image count overflows. |
| `retryPolicy` | normal defaults | Provider-owned retry policy resolved with `resolveRetryPolicy`. |
| `serviceTier` | unset | Non-volatile; edit only in `cordis.patch.yml`. `auto`, `default`, `flex`, `priority`, or `spot`; sent as `service_tier`. `spot` is documented but not listed in the API reference enum (uncertain). Requires a restart. |

Each `models` entry supports:

```ts
{
  id: string,
  name?: string,
  description?: string,
  contextWindow?: number,
  maxTokens?: number,
  input?: ('text' | 'image')[],
  reasoningEfforts?: false | Record<string, string | null>,
  defaultReasoningEffort?: string,
  compat?: unknown,
}
```

`description` and `defaultReasoningEffort` are plugin extensions beyond the pi-ai model fields; the Models page preserves fields it does not edit.

#### Default models

| Id | Name | Context | Max tokens | Reasoning |
| --- | --- | --- | --- | --- |
| `auto` | Nexus Auto | 1,048,575 | 131,072 | `off`/`low`/`medium`/`high`/`xhigh`/`max`; no default (provider decides) |
| `accounts/fireworks/models/deepseek-v4p1-flash-1214` | DeepSeek V4.1 Flash 1214 | 1,048,576 | 384,000 | same efforts; default `high` |
| `accounts/fireworks/routers/deepseek-v4p1-flash-1214-ultrafast` | DeepSeek V4.1 Flash 1214 Ultra-fast | 1,048,576 | 384,000 | same efforts; default `high` |

Unlisted model ids resolve with `defaultContextWindow`, `defaultMaxTokens`, and `defaultInput`, and have no reasoning.

### Reasoning

Official Fireworks docs list the `reasoning_effort` enum as `none`, `low`, `medium`, `high`, `xhigh`, `max` (`POST /chat/completions` and the reasoning guide). DeepSeek V4.1 maps `medium`, `high`, and `xhigh` to `high` on the wire. This component keeps all six efforts:

```
off -> none, low -> low, medium -> medium, high -> high, xhigh -> xhigh, max -> max
```

Custom `reasoningEfforts` maps with arbitrary non-empty keys are allowed. The Models page offers the six levels `off`, `low`, `medium`, `high`, `xhigh`, and `max` (it does not offer `minimal`), while custom keys remain valid in configuration. Omitting `reasoningEfforts` means the model does not reason, the same as `reasoningEfforts: false`; the Models page removes the field when its reasoning switch is off. A `null` value is accepted only for the `off` key and is normalized to the wire value `none`; `null` on any other key, an empty string, an empty map, and a map that offers no level beyond `off` are rejected. The adapter sends `reasoning_effort` only, never `thinking` alongside it. Prior assistant reasoning blocks are replayed as `reasoning_content` on the assistant message; the stream reader also accepts the `reasoning_text` alias.

### Streaming and protocol

- Requests send `stream: true` and `stream_options: { include_usage: true }`.
- Session affinity: when `options.sessionId` is present and header-safe (non-empty printable ASCII), requests include `x-session-affinity` and `x-client-request-id`; empty or unsafe values are omitted. Prompt caching is enabled by default by Fireworks.
- Usage is mapped to disjoint counts: `inputTokens = prompt_tokens - cached_tokens`, `cacheReadTokens = cached_tokens`, `outputTokens = completion_tokens`, optional `reasoningTokens`, and `totalTokens`. Usage is emitted before the terminal `finish`, before in-band stream errors, and before `STREAM_CLOSED`.
- Finish reasons: `stop`/`end` -> `stop`, `tool_calls`/`function_call` -> `tool-calls`, `length` -> `max-tokens`, `content_filter` -> `CONTENT_REFUSED` error finish, `network_error` -> `SERVER` error finish; null/other -> `stop`. A completed stop with no content yields `EMPTY_RESPONSE`.
- `request-id`/`x-request-id` and `x-firerouter-trace-id` response headers become `requestId`/`traceId` on finish and failure facts. `retry-after-ms`/`retry-after` become `providerRetryAfterMs`.
- HTTP failures: 401/403 -> `AUTH`, quota wording or 402 -> `QUOTA`, 429 -> `RATE_LIMIT`, context overflow -> `CONTEXT_WINDOW_EXCEEDED`, 404 with model wording or 400 with `model_not_found`/model-not-found wording -> `UNKNOWN_MODEL`, other 404 and 400/413 -> `INVALID_REQUEST`, 5xx -> `SERVER`, other -> `HTTP_<status>`. Status-less in-band errors with no type default to retryable `SERVER`. Network failures -> `TRANSPORT`; aborts -> `ABORTED`; timeouts -> `TIMEOUT`.

### Images

- Images are sent as OpenAI `image_url` data URIs (`data:<mediaType>;base64,...`), preceded by the harness image handle text.
- `imageRequestTarget` returns `maxImageBytes = requestImageMaxBytes` (hard raw-byte cap) and `imageTargetBytes = min(3 * floor(maxRequestImageBytes / (4 * requestImageBudgetCount)), requestImageMaxBytes)` (soft per-image target share; 750,000 bytes with defaults). Configuration fails when the soft target is not positive.
- The route enforces `maxRequestImages` and the aggregate base64 payload `maxRequestImageBytes`; excess requests fail with `IMAGE_OFFLOAD_REQUIRED` naming how many oldest occurrences to offload. Offloaded images become deterministic placeholder text.
- Images are accepted in user messages and tool results. Images in system/developer/assistant messages fail with `UNSUPPORTED_CONTENT`.
- OpenAI tool message content is text-only, so images from tool results are sent in a trailing user message with their handle text and `image_url` parts; the tool message itself carries the text result (or a placeholder).
- No provider-side image pricing is declared; token metering falls back to its neutral estimate. Images are always inline (no Fireworks Files API).

### Model discovery

`registerModelDiscovery` serves the component's settings namespace. When `request.provider === 'fireworks-nexus'`, discovery answers from the current configured catalog mapped to `LlmDiscoveredModel` with no network call and no credential lookup. Drafts and other providers query `GET ${baseURL}/models` with the configured credential and the harness attribution headers; a missing configured credential (and no draft `apiKey` in the request) returns `[]` without a network call. Non-JSON replies, missing `data`, and HTTP failures fail with `DISCOVERY_FAILED`; response bodies are bounded at 4 MiB, body-read failures are wrapped as `DISCOVERY_FAILED` with cause, and caller aborts fail with `ABORTED`.

The Models card's **Fetch available models** button asks the `llm-pi-ai` namespace's discovery. The component bridges that namespace for the `fireworks-nexus` route, so the button queries the configured endpoint with the saved credential, configured headers, and configured base URL; other routes keep pi-ai's own discovery. The component's `registerModelDiscovery(settingsNs='fireworks-nexus')` remains registered for callers that address this namespace directly.

### Fireworks Nexus limitations

- No custom client UI; the built-in Models page card edits the profile-shaped fields.
- No provider-specific replay metadata; reasoning replay uses durable reasoning blocks.
- No streaming idle timeout beyond the caller's `AbortSignal`.
- Discovery lists what the endpoint advertises; for a draft/other provider it does not inject catalog-only ids such as `auto`. The `fireworks-nexus` route itself answers from the configured catalog.
