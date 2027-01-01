/** Model discovery against an OpenAI-compatible GET /models endpoint. */

import { attributionHeaders, LlmError } from '@deepseek-ai/dsh-llm'
import type { LlmDiscoveredModel, LlmModelDiscoveryRequest, ModelModality } from '@deepseek-ai/dsh-llm'
import { normalizeApiKey } from '@deepseek-ai/dsh-credentials'
import type { ResolvedConfig } from './config.ts'
import { normalizeBaseURL } from './config.ts'
import { ROUTE } from './models.ts'
import { mergeProviderHeaders, providerErrorDetail, readBoundedText, responseIdentity } from './transport.ts'

const MAX_DISCOVERY_BYTES = 4 * 1024 * 1024

export interface DiscoveryOptions {
  snapshot: ResolvedConfig
  /** Resolve the configured credential; return undefined when it is missing. */
  resolveStoredApiKey: () => Promise<string | undefined>
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function label(...candidates: readonly unknown[]): string | undefined {
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.length > 0) return candidate
  }
  return undefined
}

function positiveInteger(...candidates: readonly unknown[]): number | undefined {
  for (const candidate of candidates) {
    if (typeof candidate === 'number' && Number.isInteger(candidate) && candidate > 0) return candidate
  }
  return undefined
}

function parseModalities(value: unknown): ModelModality[] | undefined {
  if (!Array.isArray(value)) return undefined
  const result: ModelModality[] = []
  for (const item of value) {
    if (item === 'text' || item === 'image') {
      if (!result.includes(item)) result.push(item)
    }
  }
  return result.length === 0 ? undefined : result
}

function readListing(body: unknown, snapshot: ResolvedConfig): LlmDiscoveredModel[] {
  const envelope = record(body)
  const data = envelope?.data
  if (!Array.isArray(data)) {
    throw new LlmError(
      'the endpoint\'s model listing has no "data" array; enter this provider\'s models by hand',
      'DISCOVERY_FAILED',
    )
  }
  const known = new Map(snapshot.models.map(model => [model.id, model]))
  const seen = new Set<string>()
  const models: LlmDiscoveredModel[] = []
  for (const raw of data) {
    const entry = record(raw)
    if (entry === undefined) continue
    const id = label(entry.id)
    if (id === undefined || seen.has(id)) continue
    seen.add(id)
    const catalog = known.get(id)
    const name = label(entry.name, entry.display_name, entry.displayName) ?? catalog?.name ?? id
    const contextWindow = positiveInteger(
      entry.context_length, entry.context_window, entry.contextWindow, entry.max_input_tokens,
      record(entry.limit)?.context,
    ) ?? catalog?.contextWindow
    const maxTokens = positiveInteger(
      entry.max_completion_tokens, entry.max_output_tokens, entry.maxTokens, entry.max_tokens,
      record(entry.limit)?.output, record(entry.top_provider)?.max_completion_tokens,
    ) ?? catalog?.maxTokens
    const inputModalities = catalog?.inputModalities ?? parseModalities(entry.input_modalities)
    models.push({
      id,
      name,
      ...contextWindow === undefined ? {} : { contextWindow },
      ...maxTokens === undefined ? {} : { maxTokens },
      ...inputModalities === undefined ? {} : { inputModalities: [...inputModalities] },
    })
  }
  return models
}

/** Interrogate one Fireworks-compatible endpoint for its advertised models. */
export async function discoverModels(
  request: LlmModelDiscoveryRequest,
  signal: AbortSignal | undefined,
  options: DiscoveryOptions,
): Promise<readonly LlmDiscoveredModel[]> {
  if (request.provider === ROUTE) {
    return options.snapshot.models.map(model => ({
      id: model.id,
      name: model.name ?? model.id,
      ...model.contextWindow === undefined ? {} : { contextWindow: model.contextWindow },
      ...model.maxTokens === undefined ? {} : { maxTokens: model.maxTokens },
      ...model.inputModalities === undefined ? {} : { inputModalities: [...model.inputModalities] },
    }))
  }
  const baseURL = normalizeBaseURL(
    request.baseURL !== undefined && request.baseURL.length > 0 ? request.baseURL : options.snapshot.baseURL,
    'DISCOVERY_FAILED',
  )
  let apiKey: string | undefined
  if (request.apiKey !== undefined) {
    const checked = normalizeApiKey(request.apiKey)
    if (!checked.ok) {
      throw new LlmError(
        checked.reason === 'empty'
          ? 'Fireworks Nexus discovery API key is blank; enter a key or clear it'
          : 'Fireworks Nexus discovery API key contains characters no HTTP header can carry; paste the raw key only',
        'INVALID_CREDENTIAL',
      )
    }
    apiKey = checked.value
  } else {
    apiKey = await options.resolveStoredApiKey()
    if (apiKey === undefined) return []
  }
  const url = `${baseURL}/models`
  const headers = mergeProviderHeaders({
    ...attributionHeaders(),
    accept: 'application/json',
    ...apiKey === undefined ? {} : { authorization: `Bearer ${apiKey}` },
  }, options.snapshot.headers)
  let response: Response
  try {
    response = await fetch(url, { method: 'GET', headers, signal, redirect: 'error' })
  } catch (error) {
    if (signal?.aborted) throw new LlmError('Fireworks Nexus model discovery aborted', 'ABORTED', { cause: error })
    throw new LlmError(`could not reach ${url}`, 'DISCOVERY_FAILED', { cause: error })
  }
  const identity = responseIdentity(response.headers)
  if (!response.ok) {
    let text = ''
    try {
      text = await readBoundedText(response, MAX_DISCOVERY_BYTES, url, 'DISCOVERY_FAILED')
    } catch (error) {
      if (signal?.aborted) throw new LlmError('Fireworks Nexus model discovery aborted', 'ABORTED', { cause: error })
      throw new LlmError(
        `${url} answered ${response.status} and its error body could not be read`,
        'DISCOVERY_FAILED',
        { cause: error, status: response.status, ...identity },
      )
    }
    let raw: unknown
    try { raw = text.length > 0 ? JSON.parse(text) : undefined } catch (_nonJsonError) { raw = undefined }
    const detail = providerErrorDetail(raw)
    throw new LlmError(
      `${url} answered ${response.status}${detail.length > 0 ? `: ${detail}` : ''}${response.status === 401 || response.status === 403 ? '; check the API key' : ''}`,
      'DISCOVERY_FAILED',
      { status: response.status, ...identity },
    )
  }
  let text: string
  try {
    text = await readBoundedText(response, MAX_DISCOVERY_BYTES, url, 'DISCOVERY_FAILED')
  } catch (error) {
    if (signal?.aborted) throw new LlmError('Fireworks Nexus model discovery aborted', 'ABORTED', { cause: error })
    if (error instanceof LlmError) throw error
    throw new LlmError(`${url} could not be read`, 'DISCOVERY_FAILED', { cause: error })
  }
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch (error) {
    throw new LlmError(`${url} did not answer with JSON`, 'DISCOVERY_FAILED', { cause: error })
  }
  return readListing(body, options.snapshot)
}
