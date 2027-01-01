import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import { LlmError, resolveImageAttachmentAccess } from '@deepseek-ai/dsh-llm'
import type {
  AdapterRegistrationHandle, DirectoryRegistrationHandle, LlmConfigurableProvider,
  LlmDiscoveredModel, LlmModelDiscoveryRequest,
} from '@deepseek-ai/dsh-llm'
import type { AttachmentStore } from '@deepseek-ai/dsh-attachment'
import { FireworksNexusAdapter } from './adapter.ts'
import { Config, plainOptions, resolveConfig } from './config.ts'
import type { ResolvedConfig } from './config.ts'
import { resolveFireworksApiKey } from './credentials.ts'
import { discoverModels } from './discovery.ts'
import {
  DEFAULT_API_KEY_ENV, DEFAULT_BASE_URL, FALLBACK_API_KEY_ENV, ROUTE,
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
  DEFAULT_MAX_TOKENS, DEFAULT_MODEL_PROFILES, DEFAULT_MODELS, DEFAULT_REASONING_EFFORTS,
  DEFAULT_REQUEST_IMAGE_BUDGET_COUNT, DEFAULT_REQUEST_IMAGE_MAX_BYTES, DEFAULT_REQUEST_IMAGE_MAX_DIMENSION,
  DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET, DISPLAY_NAME, FALLBACK_API_KEY_ENV, REASONING_LEVELS, ROUTE, SERVICE_TIERS,
} from './models.ts'
export type { FireworksNexusModel, ReasoningLevel, ServiceTier } from './models.ts'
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

function adapterFacts(snapshot: ResolvedConfig): string {
  return JSON.stringify({ displayName: snapshot.displayName, retryPolicy: snapshot.retryPolicy })
}

function directoryEntry(snapshot: ResolvedConfig, settingsNs: string): LlmConfigurableProvider {
  return {
    provider: ROUTE,
    displayName: snapshot.displayName,
    settingsNs,
    settingsPath: [],
    declared: true,
    defaultBaseURL: DEFAULT_BASE_URL,
    nativeAuth: { env: [DEFAULT_API_KEY_ENV, FALLBACK_API_KEY_ENV], oauth: false },
  }
}

interface ConfigEditorLike {
  configuration?: () => ReadonlyArray<{
    entry?: { disabled?: boolean; options?: { id?: unknown; name?: unknown } }
    inherited?: unknown
    override?: unknown
  }>
  entries?: () => ReadonlyArray<{
    disabled?: boolean
    options?: { id?: unknown; name?: unknown }
    fiber?: { ctx?: { emit?: (event: string, ...args: unknown[]) => unknown } }
  }>
}

interface SettingsLike {
  describe?: () => ReadonlyArray<{ ns?: unknown; value?: unknown }>
}

function nonEmptyRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && Object.keys(value).length > 0
}

function declaresProviderRoute(config: unknown): boolean {
  if (typeof config !== 'object' || config === null || Array.isArray(config)) return false
  if ((config as { provider?: unknown }).provider === ROUTE) return true
  const providers = (config as { providers?: unknown }).providers
  if (typeof providers !== 'object' || providers === null || Array.isArray(providers)) return false
  return Object.hasOwn(providers, ROUTE) && (providers as Record<string, unknown>)[ROUTE] !== undefined
}

function piAiOwnsRoute(ctx: Context, settingsNs: string): boolean {
  const pluginName = '@ojii3/dsh-plugin-llm-providers/fireworks-nexus'
  const configEditor = ctx.get('configEditor') as ConfigEditorLike | undefined
  if (typeof configEditor?.configuration === 'function') {
    try {
      for (const row of configEditor.configuration()) {
        if (row?.entry?.disabled === true) continue
        const id = row?.entry?.options?.id
        const name = row?.entry?.options?.name
        if (id === settingsNs || name === pluginName) continue
        const effective = nonEmptyRecord(row.override) ? row.override : row.inherited
        if (declaresProviderRoute(effective)) return true
      }
      return false
    } catch (error) {
      ctx.logger?.warn?.(error)
    }
  }
  const settings = ctx.get('settings') as SettingsLike | undefined
  if (typeof settings?.describe === 'function') {
    try {
      for (const descriptor of settings.describe()) {
        if (descriptor?.ns === settingsNs) continue
        if (declaresProviderRoute(descriptor?.value)) return true
      }
    } catch (error) {
      ctx.logger?.warn?.(error)
    }
  }
  return false
}

function retriggerPiAi(ctx: Context): void {
  const configEditor = ctx.get('configEditor') as ConfigEditorLike | undefined
  if (typeof configEditor?.entries !== 'function') return
  let entries: ReturnType<NonNullable<ConfigEditorLike['entries']>>
  try {
    entries = configEditor.entries()
  } catch (error) {
    ctx.logger?.warn?.(error)
    return
  }
  for (const entry of entries) {
    if (entry?.disabled === true) continue
    const id = entry?.options?.id
    const name = entry?.options?.name
    if (id !== 'llm-pi-ai' && name !== '@deepseek-ai/dsh-llm-pi-ai' && name !== '@deepseek-ai/dsh-llm-pi-ai/provider') continue
    const entryCtx = entry.fiber?.ctx
    const emit = entryCtx?.emit
    if (typeof emit !== 'function') continue
    queueMicrotask(() => {
      try {
        emit.call(entryCtx, 'loader/volatile-update', [])
      } catch (error) {
        ctx.logger?.warn?.(error)
      }
    })
  }
}

function validateMountedConfig(config: Config): void {
  resolveConfig(plainOptions(config))
}

export function apply(ctx: Context, config: Config): void {
  const settingsNs = ctx.fiber?.entry?.options?.id ?? name
  const read = (): ResolvedConfig => resolveConfig(plainOptions(config))
  validateMountedConfig(config)
  const adapter = new FireworksNexusAdapter({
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
  let registration: AdapterRegistrationHandle | undefined
  let directory: DirectoryRegistrationHandle | undefined
  let registeredAdapterFacts: string | undefined
  let registeredDirectoryFacts: string | undefined
  let registeredModels: string | undefined
  let deferredForPiAi = false
  let skippedDirectoryForOther = false
  let evaluating = false

  const releaseRegistration = (): boolean => {
    const handle = registration
    if (handle === undefined) return false
    registration = undefined
    registeredAdapterFacts = undefined
    registeredModels = undefined
    try {
      handle()
    } catch (error) {
      ctx.logger?.warn?.(error)
    }
    return true
  }

  const releaseDirectory = (): boolean => {
    const handle = directory
    if (handle === undefined) return false
    directory = undefined
    registeredDirectoryFacts = undefined
    try {
      handle()
    } catch (error) {
      ctx.logger?.warn?.(error)
    }
    return true
  }

  const ensureRegistration = (snapshot: ResolvedConfig, initialCall: boolean): void => {
    const facts = adapterFacts(snapshot)
    if (registration === undefined) {
      try {
        registration = ctx.llm.registerAdapter([ROUTE], adapter)
        registeredAdapterFacts = facts
      } catch (error) {
        if (error instanceof LlmError && error.code === 'DUPLICATE_ADAPTER') {
          const wrapped = new LlmError(
            `fireworks-nexus: another adapter already owns provider route "${ROUTE}" (for example the llm-pi-ai providers.fireworks-nexus profile). Remove or disable that pi-ai profile before enabling this plugin.`,
            'DUPLICATE_ADAPTER',
            { cause: error },
          )
          if (initialCall) throw wrapped
          ctx.logger?.warn?.(wrapped)
          return
        }
        if (initialCall) throw error
        ctx.logger?.warn?.(error)
        return
      }
    } else if (facts !== registeredAdapterFacts) {
      try {
        registration.replace([ROUTE])
        registeredAdapterFacts = facts
      } catch (error) {
        if (initialCall) throw error
        ctx.logger?.warn?.(error)
      }
    }
    const fingerprint = modelsFingerprint(snapshot)
    if (registeredModels === undefined) {
      registeredModels = fingerprint
    } else if (fingerprint !== registeredModels) {
      registeredModels = fingerprint
      ctx.emit('llm/models-updated', ROUTE)
    }
  }

  const ensureDirectory = (snapshot: ResolvedConfig, initialCall: boolean): void => {
    const entry = directoryEntry(snapshot, settingsNs)
    const facts = JSON.stringify(entry)
    if (directory === undefined) {
      const existingDirectory = typeof ctx.llm.listConfigurableProviders === 'function'
        ? ctx.llm.listConfigurableProviders()
        : []
      if (existingDirectory.some(existing => existing.provider === ROUTE)) {
        if (!skippedDirectoryForOther) {
          skippedDirectoryForOther = true
          ctx.logger?.warn?.(
            `fireworks-nexus: provider route "${ROUTE}" is already declared in the configurable-provider directory by another plugin (for example llm-pi-ai); skipping this plugin's directory entry. The adapter route is still registered.`,
          )
        }
        return
      }
      skippedDirectoryForOther = false
      try {
        directory = ctx.llm.registerConfigurableProviders([entry])
        registeredDirectoryFacts = facts
      } catch (error) {
        if (initialCall) throw error
        ctx.logger?.warn?.(error)
      }
    } else if (facts !== registeredDirectoryFacts) {
      try {
        directory.replace([entry])
        registeredDirectoryFacts = facts
      } catch (error) {
        if (initialCall) throw error
        ctx.logger?.warn?.(error)
      }
    }
  }

  const evaluate = (initialCall = false): void => {
    if (evaluating) return
    evaluating = true
    try {
      let snapshot: ResolvedConfig
      try {
        snapshot = read()
      } catch (error) {
        ctx.logger?.warn?.(error)
        return
      }
      if (piAiOwnsRoute(ctx, settingsNs)) {
        if (!deferredForPiAi) {
          deferredForPiAi = true
          ctx.logger?.warn?.(
            `fireworks-nexus: llm-pi-ai already configures provider route "${ROUTE}"; deferring this plugin's adapter and directory registration until that profile is removed.`,
          )
        }
        let released = false
        if (releaseRegistration()) released = true
        if (releaseDirectory()) released = true
        if (released) retriggerPiAi(ctx)
        return
      }
      if (deferredForPiAi) {
        deferredForPiAi = false
        ctx.logger?.warn?.(
          `fireworks-nexus: llm-pi-ai no longer configures provider route "${ROUTE}"; registering this plugin's adapter and directory entry.`,
        )
      }
      ensureRegistration(snapshot, initialCall)
      ensureDirectory(snapshot, initialCall)
    } finally {
      evaluating = false
    }
  }

  const discoverWithStoredKey = (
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
  }

  type DiscoveryHandler = (
    request: LlmModelDiscoveryRequest,
    signal?: AbortSignal,
  ) => Promise<readonly LlmDiscoveredModel[]>
  const discoveryRuntime = ctx.llm as unknown as { discoveries?: Map<string, DiscoveryHandler> }
  let previousPiAiDiscovery: DiscoveryHandler | undefined
  let piAiDiscoveryBridge: DiscoveryHandler | undefined
  const installPiAiDiscoveryBridge = (): void => {
    const discoveries = discoveryRuntime.discoveries
    if (!(discoveries instanceof Map)) return
    const current = discoveries.get('llm-pi-ai')
    if (current === undefined || current === piAiDiscoveryBridge) return
    previousPiAiDiscovery = current
    const bridge: DiscoveryHandler = (request, signal) => request.provider === ROUTE
      ? discoverWithStoredKey({ ...request, provider: undefined }, signal)
      : current(request, signal)
    piAiDiscoveryBridge = bridge
    discoveries.set('llm-pi-ai', bridge)
  }
  const removePiAiDiscoveryBridge = (): void => {
    const discoveries = discoveryRuntime.discoveries
    if (discoveries !== undefined && piAiDiscoveryBridge !== undefined
      && discoveries.get('llm-pi-ai') === piAiDiscoveryBridge) {
      if (previousPiAiDiscovery === undefined) discoveries.delete('llm-pi-ai')
      else discoveries.set('llm-pi-ai', previousPiAiDiscovery)
    }
    piAiDiscoveryBridge = undefined
    previousPiAiDiscovery = undefined
  }

  ctx.on('loader/volatile-update', () => { evaluate(); installPiAiDiscoveryBridge() }, { global: true })
  ctx.on('llm/adapters-updated', () => { evaluate(); installPiAiDiscoveryBridge() })
  const inject = (ctx as unknown as { inject?: (deps: string[], callback: () => void) => unknown }).inject
  if (typeof inject === 'function') {
    inject.call(ctx, ['configEditor'], () => { evaluate() })
  }
  evaluate(true)
  installPiAiDiscoveryBridge()
  queueMicrotask(installPiAiDiscoveryBridge)
  const effect = (ctx as unknown as { effect?: (callback: () => () => void, label?: string) => unknown }).effect
  if (typeof effect === 'function') {
    effect.call(ctx, () => { installPiAiDiscoveryBridge(); return removePiAiDiscoveryBridge }, 'fireworks-nexus: pi-ai discovery bridge')
  }
  ctx.llm.registerModelDiscovery(settingsNs, discoverWithStoredKey)
}
