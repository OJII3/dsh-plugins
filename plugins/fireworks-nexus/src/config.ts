/** Plugin configuration schema, volatile value reading, and validation. */

import z from '@deepseek-ai/schemastery'
import { LlmError, resolveRetryPolicy, RetryPolicySchema } from '@deepseek-ai/dsh-llm'
import type { BuiltinLlmFailureCode, ModelModality, ResolvedRetryPolicy, RetryPolicyConfig } from '@deepseek-ai/dsh-llm'
import { isCredentialRefName } from '@deepseek-ai/dsh-credentials'
import {
  DEFAULT_API_KEY_ENV, DEFAULT_BASE_URL, DEFAULT_CONTEXT_WINDOW, DEFAULT_IMAGE_OFFLOAD_COUNT_QUANTUM,
  DEFAULT_INPUT_MODALITIES, DEFAULT_MAX_REQUEST_IMAGE_BYTES, DEFAULT_MAX_REQUEST_IMAGES,
  DEFAULT_MAX_TOKENS, DEFAULT_MODELS,
  DEFAULT_REQUEST_IMAGE_BUDGET_COUNT, DEFAULT_REQUEST_IMAGE_MAX_BYTES, DEFAULT_REQUEST_IMAGE_MAX_DIMENSION,
  DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET, SERVICE_TIERS,
} from './models.ts'
import type { FireworksNexusModel, ServiceTier } from './models.ts'

/** A readable config reference or a plain value, accepted in both shapes. */
export interface Readable<T> { get(): T }
export type ConfigValue<T> = Readable<T> | T

export interface Config {
  apiKeyEnv: ConfigValue<string>
  baseURL: ConfigValue<string>
  models: ConfigValue<FireworksNexusModel[]>
  reasoningEffort: ConfigValue<string | undefined>
  serviceTier: ConfigValue<ServiceTier | undefined>
  defaultContextWindow: ConfigValue<number>
  defaultMaxTokens: ConfigValue<number>
  defaultInputModalities: ConfigValue<ModelModality[]>
  maxRequestImages: ConfigValue<number>
  maxRequestImageBytes: ConfigValue<number>
  requestImageMaxDimension: ConfigValue<number>
  requestImageMaxBytes: ConfigValue<number>
  requestImageBudgetCount: ConfigValue<number>
  requestImagePixelBudget: ConfigValue<number>
  imageOffloadCountQuantum: ConfigValue<number>
  retryPolicy: ConfigValue<RetryPolicyConfig | undefined>
}

const modelSchema = z.object({
  id: z.string().required(),
  name: z.string(),
  description: z.string(),
  contextWindow: z.number().step(1).min(1),
  maxTokens: z.number().step(1).min(1),
  inputModalities: z.array(z.union(['text', 'image'] as const)).min(1).default([...DEFAULT_INPUT_MODALITIES]),
  reasoningEfforts: z.union([z.dict(z.string()), z.const(false)]),
  defaultReasoningEffort: z.string(),
})

export const Config = z.object({
  apiKeyEnv: z.string().role('credential-ref').default(DEFAULT_API_KEY_ENV).volatile(),
  baseURL: z.string().default(DEFAULT_BASE_URL).volatile(),
  models: z.array(modelSchema).min(1).default(DEFAULT_MODELS as any).volatile(),
  reasoningEffort: z.string().volatile(),
  serviceTier: z.union([...SERVICE_TIERS]).volatile(),
  defaultContextWindow: z.number().step(1).min(1).default(DEFAULT_CONTEXT_WINDOW).volatile(),
  defaultMaxTokens: z.number().step(1).min(1).default(DEFAULT_MAX_TOKENS).volatile(),
  defaultInputModalities: z.array(z.union(['text', 'image'] as const)).min(1).default([...DEFAULT_INPUT_MODALITIES]).volatile(),
  maxRequestImages: z.number().step(1).min(1).default(DEFAULT_MAX_REQUEST_IMAGES).volatile(),
  maxRequestImageBytes: z.number().step(1).min(1).default(DEFAULT_MAX_REQUEST_IMAGE_BYTES).volatile(),
  requestImageMaxDimension: z.number().step(1).min(1).default(DEFAULT_REQUEST_IMAGE_MAX_DIMENSION).volatile(),
  requestImageMaxBytes: z.number().step(1).min(1).default(DEFAULT_REQUEST_IMAGE_MAX_BYTES).volatile(),
  requestImageBudgetCount: z.number().step(1).min(1).default(DEFAULT_REQUEST_IMAGE_BUDGET_COUNT).volatile(),
  requestImagePixelBudget: z.number().step(1).min(1).default(DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET).volatile(),
  imageOffloadCountQuantum: z.number().step(1).min(1).default(DEFAULT_IMAGE_OFFLOAD_COUNT_QUANTUM).volatile(),
  retryPolicy: RetryPolicySchema.volatile(),
})

export interface Options {
  apiKeyEnv?: string
  baseURL?: string
  models?: readonly FireworksNexusModel[]
  reasoningEffort?: string
  serviceTier?: ServiceTier
  defaultContextWindow?: number
  defaultMaxTokens?: number
  defaultInputModalities?: readonly ModelModality[]
  maxRequestImages?: number
  maxRequestImageBytes?: number
  requestImageMaxDimension?: number
  requestImageMaxBytes?: number
  requestImageBudgetCount?: number
  requestImagePixelBudget?: number
  imageOffloadCountQuantum?: number
  retryPolicy?: RetryPolicyConfig
}

export interface ResolvedConfig {
  apiKeyEnv: string
  baseURL: string
  models: FireworksNexusModel[]
  reasoningEffort?: string
  serviceTier?: ServiceTier
  defaultContextWindow: number
  defaultMaxTokens: number
  defaultInputModalities: ModelModality[]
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

function readValue<T>(value: ConfigValue<T>): T {
  if (typeof value === 'object' && value !== null && typeof (value as { get?: unknown }).get === 'function') {
    return (value as Readable<T>).get()
  }
  return value as T
}

/** Read every volatile reference once into plain options. */
export function plainOptions(config: Config): Options {
  return {
    apiKeyEnv: readValue(config.apiKeyEnv),
    baseURL: readValue(config.baseURL),
    models: readValue(config.models),
    reasoningEffort: readValue(config.reasoningEffort),
    serviceTier: readValue(config.serviceTier),
    defaultContextWindow: readValue(config.defaultContextWindow),
    defaultMaxTokens: readValue(config.defaultMaxTokens),
    defaultInputModalities: readValue(config.defaultInputModalities),
    maxRequestImages: readValue(config.maxRequestImages),
    maxRequestImageBytes: readValue(config.maxRequestImageBytes),
    requestImageMaxDimension: readValue(config.requestImageMaxDimension),
    requestImageMaxBytes: readValue(config.requestImageMaxBytes),
    requestImageBudgetCount: readValue(config.requestImageBudgetCount),
    requestImagePixelBudget: readValue(config.requestImagePixelBudget),
    imageOffloadCountQuantum: readValue(config.imageOffloadCountQuantum),
    retryPolicy: readValue(config.retryPolicy),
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

function resolveModels(
  rawModels: readonly FireworksNexusModel[] | undefined,
  defaultContextWindow: number,
  defaultMaxTokens: number,
  defaultInputModalities: readonly ModelModality[],
): FireworksNexusModel[] {
  const models = rawModels ?? DEFAULT_MODELS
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
    const inputModalities = validateModalities(model.inputModalities ?? defaultInputModalities, `model "${model.id}" inputModalities`)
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
        if (id.length === 0 || typeof wire !== 'string' || wire.length === 0) {
          throw new LlmError(`fireworks-nexus: model "${model.id}" reasoningEfforts must map non-empty ids to non-empty wire values`, 'INVALID_CONFIG')
        }
        normalized[id] = wire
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
  const baseURL = normalizeBaseURL(options.baseURL ?? DEFAULT_BASE_URL)
  const defaultContextWindow = positiveInt(options.defaultContextWindow ?? DEFAULT_CONTEXT_WINDOW, 'defaultContextWindow')
  const defaultMaxTokens = positiveInt(options.defaultMaxTokens ?? DEFAULT_MAX_TOKENS, 'defaultMaxTokens')
  const defaultInputModalities = validateModalities(options.defaultInputModalities ?? DEFAULT_INPUT_MODALITIES, 'defaultInputModalities')
  const models = resolveModels(options.models, defaultContextWindow, defaultMaxTokens, defaultInputModalities)
  const reasoningEffort = options.reasoningEffort
  if (reasoningEffort !== undefined && (typeof reasoningEffort !== 'string' || reasoningEffort.length === 0)) {
    throw new LlmError('fireworks-nexus: reasoningEffort must be a non-empty string when present', 'INVALID_CONFIG')
  }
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
    baseURL,
    models,
    ...reasoningEffort === undefined ? {} : { reasoningEffort },
    ...serviceTier === undefined ? {} : { serviceTier },
    defaultContextWindow,
    defaultMaxTokens,
    defaultInputModalities,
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
