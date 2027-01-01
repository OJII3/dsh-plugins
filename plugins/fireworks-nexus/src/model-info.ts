/** Model metadata and reasoning effort presentation. */

import { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type {
  LlmModelInfo, LlmModelReasoningInfo, LlmReasoningEffortInfo, LlmResolvedModelInfo, ModelModality,
} from '@deepseek-ai/dsh-llm'
import type { ResolvedConfig } from './config.ts'
import type { FireworksNexusModel } from './models.ts'

export function effortDisplayName(id: string): string {
  switch (id) {
    case 'off': return 'Off'
    case 'low': return 'Low'
    case 'medium': return 'Medium'
    case 'high': return 'High'
    case 'xhigh': return 'Extra high'
    case 'max': return 'Max'
    default: return `${id.charAt(0).toUpperCase()}${id.slice(1)}`
  }
}

export function reasoningInfo(
  snapshot: ResolvedConfig,
  configured: FireworksNexusModel | undefined,
): LlmModelReasoningInfo | undefined {
  // An omitted map is a model that does not reason: the Models page removes
  // `reasoningEfforts` when its reasoning switch is off, matching `false`.
  if (configured?.reasoningEfforts === undefined || configured.reasoningEfforts === false) return undefined
  const effortsMap = configured.reasoningEfforts
  const efforts: LlmReasoningEffortInfo[] = Object.keys(effortsMap).map(id => ({
    id: ReasoningEffortId(id),
    name: effortDisplayName(id),
  }))
  const candidate = configured?.defaultReasoningEffort ?? snapshot.reasoningEffort
  const defaultEffort = candidate !== undefined && efforts.some(effort => effort.id === candidate)
    ? ReasoningEffortId(candidate)
    : undefined
  return {
    efforts,
    ...defaultEffort === undefined ? {} : { defaultEffort },
  }
}

export function catalogModelInfo(
  provider: string,
  model: FireworksNexusModel,
  snapshot: ResolvedConfig,
): LlmModelInfo {
  return {
    provider,
    id: model.id,
    name: model.name ?? model.id,
    ...model.description === undefined ? {} : { description: model.description },
    inputModalities: [...(model.inputModalities ?? snapshot.defaultInputModalities)],
  }
}

export function modelInfo(snapshot: ResolvedConfig, provider: string, model: string): LlmResolvedModelInfo {
  const configured = snapshot.models.find(entry => entry.id === model)
  const inputModalities: ModelModality[] = [...(configured?.inputModalities ?? snapshot.defaultInputModalities)]
  const contextWindow = configured?.contextWindow ?? snapshot.defaultContextWindow
  const maxTokens = configured?.maxTokens ?? snapshot.defaultMaxTokens
  const reasoning = reasoningInfo(snapshot, configured)
  return {
    provider,
    id: model,
    name: configured?.name ?? model,
    ...configured?.description === undefined ? {} : { description: configured.description },
    inputModalities,
    context: { contextWindow },
    defaultMaxTokens: maxTokens,
    ...reasoning === undefined ? {} : { reasoning },
  }
}
