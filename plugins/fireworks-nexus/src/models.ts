/** Fireworks Nexus defaults and the advisory model catalog. */

import type { ModelModality } from '@deepseek-ai/dsh-llm'

export const ROUTE = 'fireworks-nexus'
export const DISPLAY_NAME = 'Fireworks Nexus'
export const DEFAULT_BASE_URL = 'https://api.fireworks.ai/inference/v1'
export const DEFAULT_API_KEY_ENV = 'FIREWORKS_NEXUS_API_KEY'
export const FALLBACK_API_KEY_ENV = 'FIREWORKS_API_KEY'
export const DEFAULT_CONTEXT_WINDOW = 1_000_000
export const DEFAULT_MAX_TOKENS = 131_072
export const DEFAULT_INPUT_MODALITIES: readonly ModelModality[] = ['text', 'image']
export const DEFAULT_MAX_REQUEST_IMAGES = 120
export const DEFAULT_MAX_REQUEST_IMAGE_BYTES = 10_000_000
export const DEFAULT_REQUEST_IMAGE_MAX_DIMENSION = 2000
export const DEFAULT_REQUEST_IMAGE_MAX_BYTES = 4_718_592
export const DEFAULT_REQUEST_IMAGE_BUDGET_COUNT = 10
export const DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET = 4_194_304
export const DEFAULT_IMAGE_OFFLOAD_COUNT_QUANTUM = 10

export const SERVICE_TIERS = ['auto', 'default', 'flex', 'priority', 'spot'] as const
export type ServiceTier = (typeof SERVICE_TIERS)[number]

export const REASONING_LEVELS = ['off', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type ReasoningLevel = (typeof REASONING_LEVELS)[number]

export const DEFAULT_REASONING_EFFORTS: Readonly<Record<string, string>> = {
  off: 'none',
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  max: 'max',
}

export interface FireworksNexusModel {
  id: string
  name?: string
  description?: string
  contextWindow?: number
  maxTokens?: number
  inputModalities?: readonly ModelModality[]
  reasoningEfforts?: Readonly<Record<string, string>> | false
  defaultReasoningEffort?: string
}

export interface FireworksNexusModelProfile {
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

export const DEFAULT_MODELS: FireworksNexusModel[] = [
  {
    id: 'auto',
    name: 'Nexus Auto',
    contextWindow: 1_048_575,
    maxTokens: 131_072,
    inputModalities: ['text', 'image'],
    reasoningEfforts: { ...DEFAULT_REASONING_EFFORTS },
  },
  {
    id: 'accounts/fireworks/models/deepseek-v4p1-flash-1214',
    name: 'DeepSeek V4.1 Flash 1214',
    contextWindow: 1_048_576,
    maxTokens: 384_000,
    inputModalities: ['text', 'image'],
    reasoningEfforts: { ...DEFAULT_REASONING_EFFORTS },
    defaultReasoningEffort: 'high',
  },
  {
    id: 'accounts/fireworks/routers/deepseek-v4p1-flash-1214-ultrafast',
    name: 'DeepSeek V4.1 Flash 1214 Ultra-fast',
    contextWindow: 1_048_576,
    maxTokens: 384_000,
    inputModalities: ['text', 'image'],
    reasoningEfforts: { ...DEFAULT_REASONING_EFFORTS },
    defaultReasoningEffort: 'high',
  },
]

/** The built-in catalog in the pi-ai profile shape the Models page edits. */
export const DEFAULT_MODEL_PROFILES: FireworksNexusModelProfile[] = DEFAULT_MODELS.map(({ inputModalities, reasoningEfforts, ...model }): FireworksNexusModelProfile => ({
  ...model,
  ...inputModalities === undefined ? {} : { input: [...inputModalities] },
  ...reasoningEfforts === undefined ? {} : {
    reasoningEfforts: reasoningEfforts === false ? false : { ...reasoningEfforts },
  },
}))
