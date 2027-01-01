/** Plugin configuration schema, volatile value reading, and validation. */

import z from '@deepseek-ai/schemastery'
import { LlmError, resolveRetryPolicy, RetryPolicySchema } from '@deepseek-ai/dsh-llm'
import type { BuiltinLlmFailureCode, ModelModality, ResolvedRetryPolicy, RetryPolicyConfig } from '@deepseek-ai/dsh-llm'
import { isCredentialRefName } from '@deepseek-ai/dsh-credentials'
import {
  DEFAULT_API_KEY_ENV, DEFAULT_BASE_URL, DEFAULT_CONTEXT_WINDOW, DEFAULT_IMAGE_OFFLOAD_COUNT_QUANTUM,
  DEFAULT_INPUT_MODALITIES, DEFAULT_MAX_REQUEST_IMAGE_BYTES, DEFAULT_MAX_REQUEST_IMAGES,
  DEFAULT_MAX_TOKENS, DEFAULT_MODEL_PROFILES, DEFAULT_REASONING_EFFORTS, DISPLAY_NAME,
  DEFAULT_REQUEST_IMAGE_BUDGET_COUNT, DEFAULT_REQUEST_IMAGE_MAX_BYTES, DEFAULT_REQUEST_IMAGE_MAX_DIMENSION,
  DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET, REASONING_LEVELS, SERVICE_TIERS,
} from './models.ts'
import type { FireworksNexusModel, ReasoningLevel, ServiceTier } from './models.ts'

/** A readable config reference or a plain value, accepted in both shapes. */
export interface Readable<T> { get(): T }
export type ConfigValue<T> = Readable<T> | T

export interface ConfigModel {
  id: string
  name?: string
  description?: string
  contextWindow?: number
  maxTokens?: number
  input?: readonly ModelModality[]
  reasoningEfforts?: false | Readonly<Record<string, string | null>>
  defaultReasoningEffort?: string
  compat?: unknown
}

export interface Config {
  apiKeyEnv?: ConfigValue<string>
  displayName: ConfigValue<string>
  api: ConfigValue<string>
  baseURL: ConfigValue<string>
  models: ConfigValue<ConfigModel[]>
  modelOverrides: ConfigValue<Record<string, unknown>>
  compat: ConfigValue<unknown>
  defaultContextWindow: ConfigValue<number>
  defaultMaxTokens: ConfigValue<number>
  defaultInput: ConfigValue<ModelModality[]>
  headers: ConfigValue<Record<string, string>>
  reasoning: ConfigValue<ReasoningLevel | undefined>
  thinkingBudgets: ConfigValue<unknown>
  cacheRetention: ConfigValue<string | undefined>
  transport: ConfigValue<string | undefined>
  timeoutMs: ConfigValue<number | undefined>
  websocketConnectTimeoutMs: ConfigValue<number | undefined>
  streamIdleTimeoutMs: ConfigValue<number>
  maxRequestImageBytes: ConfigValue<number>
  maxRequestImages: ConfigValue<number>
  imageOffloadCountQuantum: ConfigValue<number>
  requestImageBudgetCount: ConfigValue<number>
  requestImagePixelBudget: ConfigValue<number>
  requestImageMaxDimension: ConfigValue<number>
  requestImageMaxBytes: ConfigValue<number>
  retryPolicy: ConfigValue<RetryPolicyConfig | undefined>
  serviceTier: ConfigValue<ServiceTier | undefined>
}

const reasoningEffortsValueSchema = z.union([z.string(), z.const(null)])
const reasoningEffortsSchema = z.union([
  z.const(false),
  z.dict(reasoningEffortsValueSchema, z.union([...REASONING_LEVELS])),
  z.dict(reasoningEffortsValueSchema),
])

const modelSchema = z.object({
  id: z.string().required(),
  name: z.string(),
  description: z.string(),
  contextWindow: z.number().step(1).min(1),
  maxTokens: z.number().step(1).min(1),
  input: z.array(z.union(['text', 'image'] as const)),
  reasoningEfforts: reasoningEffortsSchema,
  defaultReasoningEffort: z.string(),
  compat: z.any(),
}).default(undefined as any)

export const Config = z.object({
  apiKeyEnv: z.string().role('credential-ref').volatile(),
  displayName: z.string().default(DISPLAY_NAME).volatile(),
  api: z.union(['openai-completions']).default('openai-completions').volatile(),
  baseURL: z.string().default(DEFAULT_BASE_URL).volatile(),
  models: z.array(modelSchema).min(1).default(DEFAULT_MODEL_PROFILES as any).volatile(),
  modelOverrides: z.dict(z.any()).default({}).volatile(),
  compat: z.any().volatile(),
  defaultContextWindow: z.number().step(1).min(1).default(DEFAULT_CONTEXT_WINDOW).volatile(),
  defaultMaxTokens: z.number().step(1).min(1).default(DEFAULT_MAX_TOKENS).volatile(),
  defaultInput: z.array(z.union(['text', 'image'] as const)).min(1).default([...DEFAULT_INPUT_MODALITIES]).volatile(),
  headers: z.dict(z.string()).default({}).volatile(),
  reasoning: z.union([...REASONING_LEVELS]).volatile(),
  thinkingBudgets: z.any().volatile(),
  cacheRetention: z.union(['none', 'short', 'long']).volatile(),
  transport: z.union(['sse', 'websocket', 'websocket-cached', 'auto']).volatile(),
  timeoutMs: z.natural().volatile(),
  websocketConnectTimeoutMs: z.natural().volatile(),
  streamIdleTimeoutMs: z.number().min(Number.MIN_VALUE).default(300000).volatile(),
  maxRequestImageBytes: z.number().step(1).min(1).default(DEFAULT_MAX_REQUEST_IMAGE_BYTES).volatile(),
  maxRequestImages: z.number().step(1).min(1).default(DEFAULT_MAX_REQUEST_IMAGES).volatile(),
  imageOffloadCountQuantum: z.number().step(1).min(1).default(DEFAULT_IMAGE_OFFLOAD_COUNT_QUANTUM).volatile(),
  requestImageBudgetCount: z.number().step(1).min(1).default(DEFAULT_REQUEST_IMAGE_BUDGET_COUNT).volatile(),
  requestImagePixelBudget: z.number().step(1).min(1).default(DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET).volatile(),
  requestImageMaxDimension: z.number().step(1).min(1).default(DEFAULT_REQUEST_IMAGE_MAX_DIMENSION).volatile(),
  requestImageMaxBytes: z.number().step(1).min(1).default(DEFAULT_REQUEST_IMAGE_MAX_BYTES).volatile(),
  retryPolicy: RetryPolicySchema.volatile(),
  serviceTier: z.union([...SERVICE_TIERS]),
})

export interface Options {
  apiKeyEnv?: string
  displayName?: string
  api?: string
  baseURL?: string
  models?: readonly ConfigModel[]
  modelOverrides?: Readonly<Record<string, unknown>>
  compat?: unknown
  defaultContextWindow?: number
  defaultMaxTokens?: number
  defaultInput?: readonly ModelModality[]
  headers?: Readonly<Record<string, string>>
  reasoning?: ReasoningLevel
  thinkingBudgets?: unknown
  cacheRetention?: string
  transport?: string
  timeoutMs?: number
  websocketConnectTimeoutMs?: number
  streamIdleTimeoutMs?: number
  maxRequestImageBytes?: number
  maxRequestImages?: number
  imageOffloadCountQuantum?: number
  requestImageBudgetCount?: number
  requestImagePixelBudget?: number
  requestImageMaxDimension?: number
  requestImageMaxBytes?: number
  retryPolicy?: RetryPolicyConfig
  serviceTier?: ServiceTier
}

export interface ResolvedConfig {
  apiKeyEnv: string
  displayName: string
  baseURL: string
  models: FireworksNexusModel[]
  reasoningEffort?: string
  serviceTier?: ServiceTier
  defaultContextWindow: number
  defaultMaxTokens: number
  defaultInputModalities: ModelModality[]
  headers: Record<string, string>
  maxRequestImages: number
  maxRequestImageBytes: number
  requestImageMaxDimension: number
  requestImageMaxBytes: number
  requestImageBudgetCount: number
  requestImagePixelBudget: number
  imageOffloadCountQuantum: number
  requestImageLimitBytes: number
  retryPolicy: ResolvedRetryPolicy
}

function readValue<T>(value: ConfigValue<T> | undefined): T | undefined {
  if (value === undefined) return undefined
  if (typeof value === 'object' && value !== null && typeof (value as { get?: unknown }).get === 'function') {
    return (value as Readable<T>).get()
  }
  return value as T
}

/** Read every volatile reference once into plain options. */
export function plainOptions(config: Config): Options {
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
    serviceTier: readValue(config.serviceTier),
  }
}

/** Validate and normalize the configured endpoint base URL. */
export function normalizeBaseURL(raw: string, code: BuiltinLlmFailureCode = 'INVALID_CONFIG'): string {
  const trimmed = raw.trim().replace(/\/+$/, '')
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch (error) {
    throw new LlmError('fireworks-nexus: baseURL must be a valid HTTP(S) URL', code, { cause: error })
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username !== '' || parsed.password !== ''
    || parsed.search !== '' || parsed.hash !== '') {
    throw new LlmError('fireworks-nexus: baseURL must be an HTTP(S) root without credentials, query, or fragment', code)
  }
  return trimmed
}

function positiveInt(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new LlmError(`fireworks-nexus: ${name} must be a positive integer`, 'INVALID_CONFIG')
  }
  return value
}

function validateModalities(value: unknown, name: string): ModelModality[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new LlmError(`fireworks-nexus: ${name} must be a non-empty array of "text" and "image"`, 'INVALID_CONFIG')
  }
  const result: ModelModality[] = []
  for (const item of value) {
    if (item !== 'text' && item !== 'image') {
      throw new LlmError(`fireworks-nexus: ${name} must contain only "text" and "image"`, 'INVALID_CONFIG')
    }
    if (result.includes(item)) {
      throw new LlmError(`fireworks-nexus: ${name} must not contain duplicates`, 'INVALID_CONFIG')
    }
    result.push(item)
  }
  return result
}

function resolveHeaders(raw: unknown): Record<string, string> {
  if (raw === undefined) return {}
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new LlmError('fireworks-nexus: headers must be an object of string values', 'INVALID_CONFIG')
  }
  const headers: Record<string, string> = {}
  for (const [name, value] of Object.entries(raw)) {
    if (typeof value !== 'string') {
      throw new LlmError(`fireworks-nexus: header "${name}" must be a string`, 'INVALID_CONFIG')
    }
    try {
      new Headers([[name, value]])
    } catch (error) {
      throw new LlmError(
        `fireworks-nexus: header "${name}" is not valid for Fetch; use a valid HTTP field name and a single-line value`,
        'INVALID_CONFIG',
        { cause: error },
      )
    }
    headers[name] = value
  }
  return headers
}

function resolveModels(
  rawModels: readonly ConfigModel[] | undefined,
  defaultContextWindow: number,
  defaultMaxTokens: number,
  defaultInputModalities: readonly ModelModality[],
): FireworksNexusModel[] {
  const models: readonly ConfigModel[] = rawModels ?? DEFAULT_MODEL_PROFILES
  if (!Array.isArray(models)) throw new LlmError('fireworks-nexus: models must be an array', 'INVALID_CONFIG')
  if (models.length === 0) throw new LlmError('fireworks-nexus: models must contain at least one model', 'INVALID_CONFIG')
  const seen = new Set<string>()
  return models.map((model) => {
    if (typeof model !== 'object' || model === null) {
      throw new LlmError('fireworks-nexus: each model entry must be an object', 'INVALID_CONFIG')
    }
    if (typeof model.id !== 'string' || model.id.trim() === '') {
      throw new LlmError('fireworks-nexus: model ids must be non-empty strings', 'INVALID_CONFIG')
    }
    if (seen.has(model.id)) throw new LlmError(`fireworks-nexus: duplicate model id "${model.id}"`, 'INVALID_CONFIG')
    seen.add(model.id)
    if (model.name !== undefined && (typeof model.name !== 'string' || model.name.length === 0)) {
      throw new LlmError(`fireworks-nexus: model "${model.id}" has an empty name`, 'INVALID_CONFIG')
    }
    if (model.description !== undefined && typeof model.description !== 'string') {
      throw new LlmError(`fireworks-nexus: model "${model.id}" description must be a string`, 'INVALID_CONFIG')
    }
    const contextWindow = model.contextWindow === undefined
      ? defaultContextWindow
      : positiveInt(model.contextWindow, `model "${model.id}" contextWindow`)
    const maxTokens = model.maxTokens === undefined
      ? defaultMaxTokens
      : positiveInt(model.maxTokens, `model "${model.id}" maxTokens`)
    // Schemastery materializes an absent `input` array as `[]`; empty states no
    // answer, so the route's `defaultInput` applies, matching pi-ai's profiles.
    const inputModalities = model.input === undefined || (Array.isArray(model.input) && model.input.length === 0)
      ? [...defaultInputModalities]
      : validateModalities(model.input, `model "${model.id}" input`)
    let reasoningEfforts: Record<string, string> | false | undefined
    if (model.reasoningEfforts === false) {
      reasoningEfforts = false
    } else if (model.reasoningEfforts === undefined) {
      reasoningEfforts = undefined
    } else if (typeof model.reasoningEfforts !== 'object' || model.reasoningEfforts === null || Array.isArray(model.reasoningEfforts)) {
      throw new LlmError(`fireworks-nexus: model "${model.id}" reasoningEfforts must be an object or false`, 'INVALID_CONFIG')
    } else {
      const entries = Object.entries(model.reasoningEfforts)
      if (entries.length === 0) {
        throw new LlmError(`fireworks-nexus: model "${model.id}" reasoningEfforts must not be empty; use false to disable reasoning`, 'INVALID_CONFIG')
      }
      const normalized: Record<string, string> = {}
      for (const [id, wire] of entries) {
        if (id.length === 0) {
          throw new LlmError(`fireworks-nexus: model "${model.id}" reasoningEfforts ids must be non-empty`, 'INVALID_CONFIG')
        }
        if (wire === null) {
          if (id !== 'off') {
            throw new LlmError(
              `fireworks-nexus: model "${model.id}" reasoningEfforts.${id} needs the wire value dispatch should send; only "off" may be empty`,
              'INVALID_CONFIG',
            )
          }
          normalized[id] = DEFAULT_REASONING_EFFORTS['off'] ?? 'none'
          continue
        }
        if (typeof wire !== 'string' || wire.length === 0) {
          throw new LlmError(`fireworks-nexus: model "${model.id}" reasoningEfforts must map non-empty ids to non-empty wire values`, 'INVALID_CONFIG')
        }
        normalized[id] = wire
      }
      if (!entries.some(([id]) => id !== 'off')) {
        throw new LlmError(
          `fireworks-nexus: model "${model.id}" reasoningEfforts must offer at least one level beyond "off"; use false to disable reasoning`,
          'INVALID_CONFIG',
        )
      }
      reasoningEfforts = normalized
    }
    let defaultReasoningEffort: string | undefined
    if (model.defaultReasoningEffort !== undefined) {
      if (typeof model.defaultReasoningEffort !== 'string' || model.defaultReasoningEffort.length === 0) {
        throw new LlmError(`fireworks-nexus: model "${model.id}" defaultReasoningEffort must be a non-empty string`, 'INVALID_CONFIG')
      }
      defaultReasoningEffort = model.defaultReasoningEffort
    }
    return {
      id: model.id,
      ...model.name === undefined ? {} : { name: model.name },
      ...model.description === undefined ? {} : { description: model.description },
      contextWindow,
      maxTokens,
      inputModalities,
      ...reasoningEfforts === undefined ? {} : { reasoningEfforts },
      ...defaultReasoningEffort === undefined ? {} : { defaultReasoningEffort },
    }
  })
}

/** Resolve and validate one complete configuration snapshot. */
export function resolveConfig(options: Options): ResolvedConfig {
  const apiKeyEnv = options.apiKeyEnv ?? DEFAULT_API_KEY_ENV
  if (typeof apiKeyEnv !== 'string' || !isCredentialRefName(apiKeyEnv)) {
    throw new LlmError('fireworks-nexus: apiKeyEnv must be a credential reference name such as FIREWORKS_NEXUS_API_KEY', 'INVALID_CONFIG')
  }
  const displayName = options.displayName ?? DISPLAY_NAME
  if (typeof displayName !== 'string' || displayName.trim().length === 0) {
    throw new LlmError('fireworks-nexus: displayName must be a non-empty string when present', 'INVALID_CONFIG')
  }
  const api = options.api ?? 'openai-completions'
  if (api !== 'openai-completions') {
    throw new LlmError('fireworks-nexus: api must be "openai-completions"', 'INVALID_CONFIG')
  }
  const baseURL = normalizeBaseURL(options.baseURL ?? DEFAULT_BASE_URL)
  const defaultContextWindow = positiveInt(options.defaultContextWindow ?? DEFAULT_CONTEXT_WINDOW, 'defaultContextWindow')
  const defaultMaxTokens = positiveInt(options.defaultMaxTokens ?? DEFAULT_MAX_TOKENS, 'defaultMaxTokens')
  const defaultInputModalities = validateModalities(options.defaultInput ?? DEFAULT_INPUT_MODALITIES, 'defaultInput')
  const models = resolveModels(options.models, defaultContextWindow, defaultMaxTokens, defaultInputModalities)
  const reasoningEffort = options.reasoning
  if (reasoningEffort !== undefined && (typeof reasoningEffort !== 'string' || !(REASONING_LEVELS as readonly string[]).includes(reasoningEffort))) {
    throw new LlmError(`fireworks-nexus: reasoning must be one of ${REASONING_LEVELS.join(', ')}`, 'INVALID_CONFIG')
  }
  const headers = resolveHeaders(options.headers)
  const serviceTier = options.serviceTier
  if (serviceTier !== undefined && (typeof serviceTier !== 'string' || !(SERVICE_TIERS as readonly string[]).includes(serviceTier))) {
    throw new LlmError(`fireworks-nexus: serviceTier must be one of ${SERVICE_TIERS.join(', ')}`, 'INVALID_CONFIG')
  }
  const maxRequestImages = positiveInt(options.maxRequestImages ?? DEFAULT_MAX_REQUEST_IMAGES, 'maxRequestImages')
  const maxRequestImageBytes = positiveInt(options.maxRequestImageBytes ?? DEFAULT_MAX_REQUEST_IMAGE_BYTES, 'maxRequestImageBytes')
  const requestImageMaxDimension = positiveInt(options.requestImageMaxDimension ?? DEFAULT_REQUEST_IMAGE_MAX_DIMENSION, 'requestImageMaxDimension')
  const requestImageMaxBytes = positiveInt(options.requestImageMaxBytes ?? DEFAULT_REQUEST_IMAGE_MAX_BYTES, 'requestImageMaxBytes')
  const requestImageBudgetCount = positiveInt(options.requestImageBudgetCount ?? DEFAULT_REQUEST_IMAGE_BUDGET_COUNT, 'requestImageBudgetCount')
  const requestImagePixelBudget = positiveInt(options.requestImagePixelBudget ?? DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET, 'requestImagePixelBudget')
  const imageOffloadCountQuantum = positiveInt(options.imageOffloadCountQuantum ?? DEFAULT_IMAGE_OFFLOAD_COUNT_QUANTUM, 'imageOffloadCountQuantum')
  const requestImageLimitBytes = Math.min(
    3 * Math.floor(maxRequestImageBytes / (4 * requestImageBudgetCount)),
    requestImageMaxBytes,
  )
  if (!Number.isSafeInteger(requestImageLimitBytes) || requestImageLimitBytes <= 0) {
    throw new LlmError('fireworks-nexus: effective per-image byte target is not positive; increase maxRequestImageBytes or lower requestImageBudgetCount or requestImageMaxBytes', 'INVALID_CONFIG')
  }
  let retryPolicy: ResolvedRetryPolicy
  try {
    retryPolicy = resolveRetryPolicy(options.retryPolicy, 'fireworks-nexus: retryPolicy')
  } catch (error) {
    throw new LlmError(error instanceof Error ? error.message : 'fireworks-nexus: invalid retryPolicy', 'INVALID_CONFIG', { cause: error })
  }
  return {
    apiKeyEnv,
    displayName,
    baseURL,
    models,
    ...reasoningEffort === undefined ? {} : { reasoningEffort },
    ...serviceTier === undefined ? {} : { serviceTier },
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
    retryPolicy,
  }
}
