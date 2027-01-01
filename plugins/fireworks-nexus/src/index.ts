/** Fireworks Nexus LLM provider plugin. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import { LlmError, resolveImageAttachmentAccess } from '@deepseek-ai/dsh-llm'
import type { AdapterRegistrationHandle, LlmDiscoveredModel, LlmModelDiscoveryRequest } from '@deepseek-ai/dsh-llm'
import type { AttachmentStore } from '@deepseek-ai/dsh-attachment'
import { FireworksNexusAdapter } from './adapter.ts'
import { Config, plainOptions, resolveConfig } from './config.ts'
import type { ResolvedConfig } from './config.ts'
import { resolveFireworksApiKey } from './credentials.ts'
import { discoverModels } from './discovery.ts'
import {
  DEFAULT_API_KEY_ENV, DEFAULT_BASE_URL, DISPLAY_NAME, FALLBACK_API_KEY_ENV, ROUTE,
} from './models.ts'

export const name = 'fireworks-nexus'
export const inject = ['llm']

export { Config, plainOptions, resolveConfig } from './config.ts'
export type { Config as FireworksNexusConfig, Options, ResolvedConfig } from './config.ts'
export { FireworksNexusAdapter } from './adapter.ts'
export type { FireworksNexusAdapterOptions } from './adapter.ts'
export { resolveFireworksApiKey } from './credentials.ts'
export { discoverModels } from './discovery.ts'
export type { DiscoveryOptions } from './discovery.ts'
export { imageRequestTargetFor, prepareImages } from './images.ts'
export { catalogModelInfo, effortDisplayName, modelInfo, reasoningInfo } from './model-info.ts'
export {
  DEFAULT_API_KEY_ENV, DEFAULT_BASE_URL, DEFAULT_CONTEXT_WINDOW, DEFAULT_IMAGE_OFFLOAD_COUNT_QUANTUM,
  DEFAULT_INPUT_MODALITIES, DEFAULT_MAX_REQUEST_IMAGE_BYTES, DEFAULT_MAX_REQUEST_IMAGES,
  DEFAULT_MAX_TOKENS, DEFAULT_MODELS, DEFAULT_REASONING_EFFORTS,
  DEFAULT_REQUEST_IMAGE_BUDGET_COUNT, DEFAULT_REQUEST_IMAGE_MAX_BYTES, DEFAULT_REQUEST_IMAGE_MAX_DIMENSION,
  DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET, DISPLAY_NAME, FALLBACK_API_KEY_ENV, ROUTE, SERVICE_TIERS,
} from './models.ts'
export type { FireworksNexusModel, ServiceTier } from './models.ts'
export { serialize } from './serialize.ts'
export type { WireContentPart, WireImagePart, WireMessage, WireRequest, WireTextPart, WireTool, WireToolCall } from './serialize.ts'
export { parseSse } from './sse.ts'
export type { SseEvent } from './sse.ts'
export { parseUsage, translate } from './translate.ts'
export { providerError, providerErrorDetail, responseIdentity, retryAfterMs } from './transport.ts'
export type { ResponseIdentity } from './transport.ts'

function modelsFingerprint(snapshot: ResolvedConfig): string {
  return JSON.stringify({
    models: snapshot.models,
    defaultContextWindow: snapshot.defaultContextWindow,
    defaultMaxTokens: snapshot.defaultMaxTokens,
    defaultInputModalities: snapshot.defaultInputModalities,
    reasoningEffort: snapshot.reasoningEffort ?? null,
  })
}

export function apply(ctx: Context, config: Config): void {
  const settingsNs = ctx.fiber?.entry?.options?.id ?? name
  const read = (): ResolvedConfig => resolveConfig(plainOptions(config))
  // Fail loud at load when the mounted configuration cannot be used.
  const initial = read()
  const adapter = new FireworksNexusAdapter({
    providerName: DISPLAY_NAME,
    config: read,
    resolveApiKey: snapshot => resolveFireworksApiKey(ctx, snapshot.apiKeyEnv),
    resolveAttachments: () => ctx.get('attachments') as AttachmentStore | undefined,
    resolveImageAccess: (attachments, ref) => resolveImageAttachmentAccess(
      attachments,
      (hostPath) => {
        const fs = ctx.get('fs') as { processPathFromHostPath?: (hostPath: string) => string | undefined } | undefined
        return typeof fs?.processPathFromHostPath === 'function' ? fs.processPathFromHostPath(hostPath) : undefined
      },
      ref,
    ),
  })
  let registration: AdapterRegistrationHandle
  try {
    registration = ctx.llm.registerAdapter([ROUTE], adapter)
  } catch (error) {
    if (error instanceof LlmError && error.code === 'DUPLICATE_ADAPTER') {
      throw new LlmError(
        `fireworks-nexus: another adapter already owns provider route "${ROUTE}" (for example the llm-pi-ai providers.fireworks-nexus profile). Remove or disable that pi-ai profile before enabling this plugin.`,
        'DUPLICATE_ADAPTER',
        { cause: error },
      )
    }
    throw error
  }
  const existingDirectory = typeof ctx.llm.listConfigurableProviders === 'function'
    ? ctx.llm.listConfigurableProviders()
    : []
  if (existingDirectory.some(entry => entry.provider === ROUTE)) {
    ctx.logger?.warn?.(
      `fireworks-nexus: provider route "${ROUTE}" is already declared in the configurable-provider directory by another plugin (for example llm-pi-ai); skipping this plugin's directory entry. The adapter route is still registered.`,
    )
  } else {
    ctx.llm.registerConfigurableProviders([{
      provider: ROUTE,
      displayName: DISPLAY_NAME,
      settingsNs,
      settingsPath: [],
      defaultBaseURL: DEFAULT_BASE_URL,
      nativeAuth: { env: [DEFAULT_API_KEY_ENV, FALLBACK_API_KEY_ENV], oauth: false },
    }])
  }
  ctx.llm.registerModelDiscovery(settingsNs, async (
    request: LlmModelDiscoveryRequest,
    signal?: AbortSignal,
  ): Promise<readonly LlmDiscoveredModel[]> => {
    const snapshot = read()
    return discoverModels(request, signal, {
      snapshot,
      resolveStoredApiKey: async () => {
        try {
          return await resolveFireworksApiKey(ctx, snapshot.apiKeyEnv)
        } catch (error) {
          if (error instanceof LlmError && error.code === 'MISSING_CREDENTIAL') return undefined
          throw error
        }
      },
    })
  })
  let registeredPolicy = initial.retryPolicy
  let registeredModels = modelsFingerprint(initial)
  ctx.on('loader/volatile-update', () => {
    let snapshot: ResolvedConfig
    try {
      snapshot = read()
    } catch (error) {
      ctx.logger?.warn?.(error)
      return
    }
    if (JSON.stringify(snapshot.retryPolicy) !== JSON.stringify(registeredPolicy)) {
      try {
        registration.replace([ROUTE])
        registeredPolicy = snapshot.retryPolicy
      } catch (error) {
        ctx.logger?.warn?.(error)
      }
    }
    const fingerprint = modelsFingerprint(snapshot)
    if (fingerprint !== registeredModels) {
      registeredModels = fingerprint
      ctx.emit('llm/models-updated', ROUTE)
    }
  })
}
