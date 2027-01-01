import { afterEach, describe, expect, test } from 'bun:test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { LlmError } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmModelDiscoveryRequest, RequestMessage, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { AttachmentStore, ImageAttachmentRef, RequestImageAttachment } from '@deepseek-ai/dsh-attachment'
import {
  Config, DEFAULT_BASE_URL, DEFAULT_MODEL_PROFILES, DEFAULT_MODELS, DEFAULT_REASONING_EFFORTS, DISPLAY_NAME, ROUTE,
  FireworksNexusAdapter, discoverModels, imageRequestTargetFor, modelInfo, parseSse, parseUsage,
  plainOptions, prepareImages, providerError, resolveConfig, resolveFireworksApiKey, responseIdentity, retryAfterMs,
  serialize, translate,
} from './src/fireworks-nexus.ts'

const pluginDirectory = import.meta.dir

interface PatchRow {
  id?: string
  name?: string
  config?: {
    provider?: string
    displayName?: string
    models?: { id?: string; name?: string; contextWindow?: number; maxTokens?: number; input?: string[] }[]
  }
}

interface LocaleFile {
  meta?: { title?: string; description?: string }
}

async function readJson<T>(relativePath: string): Promise<T> {
  return JSON.parse(await readFile(join(pluginDirectory, relativePath), 'utf8')) as T
}

describe('LLM providers bundle', () => {
  test('manifest declares the bundle patch, locales, icons, and DSH range', async () => {
    const manifest = await readJson<{
      name?: string
      version?: string
      description?: string
      icon?: string
      dsh?: { bundle?: { patch?: string } }
      engines?: { dsh?: string }
      exports?: Record<string, string>
      files?: string[]
      dependencies?: Record<string, string>
      peerDependencies?: unknown
    }>('package.json')
    expect(manifest.name).toBe('@ojii3/dsh-plugin-llm-providers')
    expect(manifest.version).toBe('0.1.0')
    expect(manifest.description).toContain('ChatGPT')
    expect(manifest.description).toContain('Fireworks Nexus')
    expect(manifest.dsh?.bundle?.patch).toBe('./cordis.patch.yml')
    expect(manifest.engines?.dsh).toBe('^0.4.1-alpha.1')
    expect(manifest.icon).toBe('./icon.svg')
    expect(manifest.exports?.['./chatgpt']).toBe('./lib/chatgpt.js')
    expect(manifest.exports?.['./fireworks-nexus']).toBe('./lib/fireworks-nexus.js')
    expect(manifest.exports?.['./cordis.patch.yml']).toBe('./cordis.patch.yml')
    expect(manifest.exports?.['./locale/*.json']).toBe('./locale/*.json')
    expect(manifest.exports?.['./icon']).toBe('./icon.svg')
    expect(manifest.exports?.['./chatgpt/locale/*.json']).toBe('./locale/chatgpt/*.json')
    expect(manifest.exports?.['./chatgpt/icon']).toBe('./chatgpt-icon.svg')
    expect(manifest.exports?.['./fireworks-nexus/locale/*.json']).toBe('./locale/fireworks-nexus/*.json')
    expect(manifest.exports?.['./fireworks-nexus/icon']).toBe('./fireworks-nexus-icon.svg')
    expect(manifest.exports?.['./package.json']).toBe('./package.json')
    expect(manifest.files).toContain('lib')
    expect(manifest.files).toContain('cordis.patch.yml')
    expect(manifest.files).toContain('README.md')
    expect(manifest.files).toContain('locale/*.json')
    expect(manifest.files).toContain('locale/chatgpt/*.json')
    expect(manifest.files).toContain('locale/fireworks-nexus/*.json')
    expect(manifest.files).toContain('icon.svg')
    expect(manifest.files).toContain('chatgpt-icon.svg')
    expect(manifest.files).toContain('fireworks-nexus-icon.svg')
    expect(manifest.dependencies?.['@deepseek-ai/schemastery']).toBe('~3.21.0')
    expect(manifest.peerDependencies).toBeUndefined()
  })

  test('patch inserts the ChatGPT and Fireworks Nexus component rows', async () => {
    const text = await readFile(join(pluginDirectory, 'cordis.patch.yml'), 'utf8')
    const parsed = Bun.YAML.parse(text) as { insert?: PatchRow[] }[]
    expect(parsed).toHaveLength(1)
    const rows = parsed[0]?.insert ?? []
    expect(rows).toHaveLength(2)
    const chatgpt = rows.find(row => row?.id === 'chatgpt')
    expect(chatgpt?.name).toBe('@ojii3/dsh-plugin-llm-providers/chatgpt')
    expect(chatgpt?.config?.provider).toBe('openai')
    expect(chatgpt?.config?.displayName).toBe('ChatGPT')
    const models = chatgpt?.config?.models ?? []
    expect(models.map(model => model.id)).toEqual([
      'chat-latest',
      'gpt-6-luna',
      'gpt-6.1-terra',
      'gpt-6.3-astra',
    ])
    for (const model of models) {
      expect(typeof model.name).toBe('string')
      expect(model.contextWindow).toBeGreaterThan(0)
      expect(model.maxTokens).toBeGreaterThan(0)
      expect(model.input).toEqual(['text', 'image'])
    }
    const fireworks = rows.find(row => row?.id === 'fireworks-nexus')
    expect(fireworks?.name).toBe('@ojii3/dsh-plugin-llm-providers/fireworks-nexus')
    expect(fireworks?.config).toBeUndefined()
  })

  test('locales provide titles and descriptions for the bundle and each component', async () => {
    for (const language of ['en', 'ja', 'zh']) {
      for (const relativePath of [
        `locale/${language}.json`,
        `locale/chatgpt/${language}.json`,
        `locale/fireworks-nexus/${language}.json`,
      ]) {
        const locale = await readJson<LocaleFile>(relativePath)
        expect(locale.meta?.title?.trim().length).toBeGreaterThan(0)
        expect(locale.meta?.description?.trim().length).toBeGreaterThan(0)
        expect(locale.meta?.title).not.toMatch(/<|https?:\/\//)
        expect(locale.meta?.description).not.toMatch(/<|https?:\/\//)
      }
    }
  })

  test('icon is a small 36x36 SVG', async () => {
    const icon = await readFile(join(pluginDirectory, 'icon.svg'))
    expect(icon.byteLength).toBeLessThanOrEqual(32 * 1024)
    const text = icon.toString('utf8')
    expect(text).toContain('width="36"')
    expect(text).toContain('height="36"')
    expect(text).toContain('viewBox="0 0 36 36"')
    expect(text.startsWith('<svg')).toBe(true)
    expect(text).not.toMatch(/<(script|style|text|image|foreignObject)\b/i)
  })

  test('component icons are distinct 36x36 SVGs', async () => {
    const root = await readFile(join(pluginDirectory, 'icon.svg'), 'utf8')
    const icons = await Promise.all(
      ['chatgpt-icon.svg', 'fireworks-nexus-icon.svg'].map(async name => {
        const icon = await readFile(join(pluginDirectory, name))
        expect(icon.byteLength).toBeLessThanOrEqual(32 * 1024)
        const text = icon.toString('utf8')
        expect(text).toContain('width="36"')
        expect(text).toContain('height="36"')
        expect(text).toContain('viewBox="0 0 36 36"')
        expect(text.startsWith('<svg')).toBe(true)
        expect(text).not.toMatch(/<(script|style|text|image|foreignObject)\b/i)
        return text
      }),
    )
    expect(icons[0]).not.toBe(root)
    expect(icons[1]).not.toBe(root)
    expect(icons[0]).not.toBe(icons[1])
  })

  test('README documents both providers, routes, sign-in, install, and limits', async () => {
    const readme = await readFile(join(pluginDirectory, 'README.md'), 'utf8')
    expect(readme).toContain('Sign in with ChatGPT')
    expect(readme).toContain('openai')
    expect(readme).toContain('llm-pi-ai/openai')
    expect(readme).toContain('fireworks-nexus')
    expect(readme).toContain('ChatGPT')
    expect(readme).toContain('Fireworks Nexus')
    expect(readme).toContain('## Install')
    expect(readme).toContain('Plugins → Add plugin')
  })

  test('ChatGPT component wraps the shipped provider plugin with the pi-ai profile form', async () => {
    const chatgpt = (await import('./lib/chatgpt.js')) as {
      apply?: unknown
      inject?: unknown
      Config?: unknown
      name?: unknown
    }
    expect(typeof chatgpt.apply).toBe('function')
    expect(chatgpt.inject).toEqual(['piAiProviders'])
    expect(chatgpt.Config).toBeDefined()
    expect(chatgpt.name).toBe('chatgpt-provider')
    const piAi = (await import('@deepseek-ai/dsh-llm-pi-ai')) as any
    const profileKeys = Object.keys(piAi.Config.dict.providers.inner.dict).sort()
    const rowKeys = Object.keys((chatgpt.Config as any).dict).sort()
    expect(rowKeys).toEqual(profileKeys)
    expect(rowKeys).not.toContain('provider')
  })
})

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

const text = (value: string) => ({ type: 'text' as const, text: value })
const imageRef = (overrides: Partial<ImageAttachmentRef> = {}): ImageAttachmentRef => ({
  attachmentId: `sha256:${'a'.repeat(64)}`,
  mediaType: 'image/png',
  bytes: 4,
  width: 10,
  height: 10,
  name: 'pic.png',
  ...overrides,
} as unknown as ImageAttachmentRef)
const imageBlock = (overrides: Partial<ImageAttachmentRef> = {}) => ({ type: 'image' as const, attachment: imageRef(overrides) })
const requestVersion = (ref: ImageAttachmentRef, data = new Uint8Array([1, 2, 3, 4])): RequestImageAttachment => ({
  variantId: 'v' as any,
  attachment: ref,
  data,
  mediaType: ref.mediaType,
  bytes: data.byteLength,
  width: ref.width,
  height: ref.height,
  depth: 'uchar',
  space: 'srgb',
  hasAlpha: false,
} as unknown as RequestImageAttachment)
const msg = (role: string, content: any[], extra: Record<string, unknown> = {}) => ({ role, content, ...extra }) as unknown as RequestMessage
const options = (overrides: Record<string, unknown>): GenerateOptions<string> => ({
  provider: ROUTE,
  model: 'auto',
  messages: [],
  ...overrides,
} as unknown as GenerateOptions<string>)

async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const result: T[] = []
  for await (const item of iterable) result.push(item)
  return result
}

async function errorOf(run: () => Promise<unknown>): Promise<any> {
  try {
    await run()
  } catch (error) {
    return error
  }
  throw new Error('expected rejection')
}

async function collectUntilError<T>(iterable: AsyncIterable<T>): Promise<{ chunks: T[]; error: any }> {
  const chunks: T[] = []
  try {
    for await (const item of iterable) chunks.push(item)
  } catch (error) {
    return { chunks, error }
  }
  throw new Error('expected rejection')
}

function sseResponse(chunks: string[], headers: Record<string, string> = {}): Response {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream', ...headers } })
}

function jsonResponse(body: unknown, status: number, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
}

function adapterFor(
  config: ReturnType<typeof resolveConfig>,
  extra: { key?: string; attachments?: any; imageAccess?: any } = {},
): FireworksNexusAdapter {
  return new FireworksNexusAdapter({
    config: () => config,
    resolveApiKey: async () => extra.key ?? 'fw_test',
    resolveAttachments: () => extra.attachments,
    resolveImageAccess: extra.imageAccess,
  })
}

function stubContext(options: {
  credentials?: Record<string, string>
  settingsId?: string
  attachments?: any
  fs?: any
  existingDirectory?: any[]
  duplicateAdapter?: boolean
  configEditor?: { configuration: () => any[]; entries?: () => any[] }
  settings?: { describe: () => any[] }
  discoveries?: Map<string, any>
} = {}) {
  const credentials = {
    async resolve(ref: string) {
      const value = options.credentials?.[ref]
      return value === undefined ? undefined : { value, source: 'test' }
    },
  }
  const listeners = new Map<string, Array<(...args: any[]) => any>>()
  const calls = {
    registerAdapter: [] as any[], directory: [] as any[], discovery: [] as any[],
    adapterDisposed: 0, directoryDisposed: 0,
  }
  const replaceCalls: string[][] = []
  const directoryReplaceCalls: any[][] = []
  const warnings: string[] = []
  const emitted: Array<{ event: string; args: any[] }> = []
  const onCalls: Array<{ event: string; options?: any }> = []
  const ctx: any = {
    fiber: options.settingsId === undefined ? {} : { entry: { options: { id: options.settingsId } } },
    logger: {
      warn: (...args: any[]) => { warnings.push(args.map(String).join(' ')) },
      error: () => {},
      debug: () => {},
    },
    emit(event: string, ...args: any[]) {
      emitted.push({ event, args })
    },
    get(name: string) {
      if (name === 'credentials') return credentials
      if (name === 'attachments') return options.attachments
      if (name === 'fs') return options.fs
      if (name === 'configEditor') return options.configEditor
      if (name === 'settings') return options.settings
      return undefined
    },
    on(event: string, listener: (...args: any[]) => any, options?: any) {
      onCalls.push({ event, options })
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
      return () => {}
    },
    llm: {
      discoveries: options.discoveries,
      listConfigurableProviders() {
        return options.existingDirectory ?? []
      },
      registerAdapter(routes: string[], adapter: any) {
        if (options.duplicateAdapter === true) {
          throw new LlmError('an adapter for provider "fireworks-nexus" is already registered', 'DUPLICATE_ADAPTER')
        }
        calls.registerAdapter.push({ routes, adapter })
        return Object.assign(() => { calls.adapterDisposed += 1 }, {
          replace(next: string[]) { replaceCalls.push([...next]) },
        })
      },
      registerConfigurableProviders(entries: any[]) {
        calls.directory.push(entries)
        return Object.assign(() => { calls.directoryDisposed += 1 }, {
          replace(next: any[]) { directoryReplaceCalls.push(next) },
        })
      },
      registerModelDiscovery(settingsNs: string, discover: any) {
        calls.discovery.push({ settingsNs, discover })
        return () => {}
      },
    },
  }
  return {
    ctx,
    credentials,
    calls,
    replaceCalls,
    directoryReplaceCalls,
    warnings,
    emitted,
    onCalls,
    emit(event: string, ...args: any[]) {
      for (const listener of [...(listeners.get(event) ?? [])]) listener(...args)
    },
  }
}

function piAiEntry() {
  const emitted: Array<{ event: string; args: any[] }> = []
  const entry = {
    options: { id: 'llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai' },
    fiber: { ctx: { emit(event: string, ...args: any[]) { emitted.push({ event, args }) } } },
  }
  return { entry, emitted }
}

describe('configuration', () => {
  test('applies defaults', () => {
    const resolved = resolveConfig({})
    expect(resolved.apiKeyEnv).toBe('FIREWORKS_NEXUS_API_KEY')
    expect(resolved.displayName).toBe(DISPLAY_NAME)
    expect(resolved.baseURL).toBe(DEFAULT_BASE_URL)
    expect(resolved.models.map(model => model.id)).toEqual(DEFAULT_MODELS.map(model => model.id))
    expect(resolved.defaultContextWindow).toBe(1_000_000)
    expect(resolved.defaultMaxTokens).toBe(131_072)
    expect(resolved.defaultInputModalities).toEqual(['text', 'image'])
    expect(resolved.headers).toEqual({})
    expect(resolved.reasoningEffort).toBeUndefined()
    expect(resolved.serviceTier).toBeUndefined()
    expect(resolved.maxRequestImages).toBe(120)
    expect(resolved.maxRequestImageBytes).toBe(10_000_000)
    expect(resolved.requestImageMaxDimension).toBe(2000)
    expect(resolved.requestImageMaxBytes).toBe(4_718_592)
    expect(resolved.requestImageBudgetCount).toBe(10)
    expect(resolved.requestImagePixelBudget).toBe(4_194_304)
    expect(resolved.imageOffloadCountQuantum).toBe(10)
    expect(resolved.requestImageLimitBytes).toBe(750_000)
    expect(resolved.retryPolicy.mode).toBe('normal')
  })

  test('fills model entry defaults from route defaults', () => {
    const resolved = resolveConfig({
      defaultContextWindow: 5000,
      defaultMaxTokens: 1000,
      defaultInput: ['text'],
      models: [{ id: 'custom' }],
    })
    expect(resolved.models).toEqual([{
      id: 'custom',
      contextWindow: 5000,
      maxTokens: 1000,
      inputModalities: ['text'],
    }])
  })

  test('maps pi-ai profile fields into the internal snapshot', () => {
    const resolved = resolveConfig({
      displayName: 'Custom Nexus',
      api: 'openai-completions',
      defaultInput: ['text'],
      reasoning: 'high',
      headers: { 'x-custom': 'yes' },
      serviceTier: 'priority',
      models: [
        { id: 'explicit', input: ['image'] },
        { id: 'empty', input: [] },
        { id: 'omitted' },
        { id: 'normalized', reasoningEfforts: { off: null, low: 'low', high: 'high' }, defaultReasoningEffort: 'high' },
      ],
    })
    expect(resolved.displayName).toBe('Custom Nexus')
    expect(resolved.defaultInputModalities).toEqual(['text'])
    expect(resolved.reasoningEffort).toBe('high')
    expect(resolved.headers).toEqual({ 'x-custom': 'yes' })
    expect(resolved.serviceTier).toBe('priority')
    expect(resolved.models.find(model => model.id === 'explicit')?.inputModalities).toEqual(['image'])
    expect(resolved.models.find(model => model.id === 'empty')?.inputModalities).toEqual(['text'])
    expect(resolved.models.find(model => model.id === 'omitted')?.inputModalities).toEqual(['text'])
    const normalized = resolved.models.find(model => model.id === 'normalized')
    expect(normalized?.reasoningEfforts).toEqual({ off: 'none', low: 'low', high: 'high' })
    expect(normalized?.defaultReasoningEffort).toBe('high')
  })

  test('rejects invalid configuration', () => {
    expect(() => resolveConfig({ baseURL: 'ftp://example.test' })).toThrow(LlmError)
    expect(() => resolveConfig({ baseURL: 'https://user:pass@example.test' })).toThrow('baseURL')
    expect(() => resolveConfig({ apiKeyEnv: 'bad-name' })).toThrow('apiKeyEnv')
    expect(() => resolveConfig({ displayName: '  ' })).toThrow('displayName')
    expect(() => resolveConfig({ api: 'anthropic-messages' as any })).toThrow('api')
    expect(() => resolveConfig({ reasoning: 'minimal' as any })).toThrow('reasoning')
    expect(() => resolveConfig({ headers: { 'bad header': 'x' } })).toThrow('header')
    expect(() => resolveConfig({ headers: { 'x-test': 1 as any } })).toThrow('header')
    expect(() => resolveConfig({ models: [{ id: 'a' }, { id: 'a' }] })).toThrow('duplicate model')
    expect(() => resolveConfig({ models: [] })).toThrow('at least one model')
    expect(() => resolveConfig({ models: [{ id: 'a', reasoningEfforts: {} }] })).toThrow('reasoningEfforts')
    expect(() => resolveConfig({ models: [{ id: 'a', reasoningEfforts: { high: null } }] })).toThrow('only "off" may be empty')
    expect(() => resolveConfig({ models: [{ id: 'a', reasoningEfforts: { high: '' } }] })).toThrow('reasoningEfforts')
    expect(() => resolveConfig({ models: [{ id: 'a', reasoningEfforts: { off: null } }] })).toThrow('beyond "off"')
    expect(() => resolveConfig({ models: [{ id: 'a', reasoningEfforts: { off: 'none' } }] })).toThrow('beyond "off"')
    expect(() => resolveConfig({ models: [{ id: 'a', reasoningEfforts: null as any }] })).toThrow('reasoningEfforts')
    expect(() => resolveConfig({ models: [{ id: 'a', input: ['bogus' as any] }] })).toThrow('input')
    expect(() => resolveConfig({ defaultInput: [] })).toThrow('defaultInput')
    expect(() => resolveConfig({ defaultInput: ['text', 'text'] })).toThrow('defaultInput')
    expect(() => resolveConfig({ maxRequestImageBytes: 4, requestImageBudgetCount: 10 })).toThrow('per-image')
    expect(() => resolveConfig({ serviceTier: 'bogus' as any })).toThrow('serviceTier')
    expect(() => resolveConfig({ retryPolicy: { mode: 'normal', maxRetries: -1 } })).toThrow(LlmError)
  })

  test('schemastery config exposes volatile defaults', () => {
    const parsed = Config({ baseURL: 'https://example.test/v1' }) as any
    expect(typeof parsed.baseURL.get).toBe('function')
    expect(parsed.baseURL.get()).toBe('https://example.test/v1')
    expect(parsed.displayName.get()).toBe(DISPLAY_NAME)
    expect(parsed.api.get()).toBe('openai-completions')
    expect(parsed.defaultInput.get()).toEqual(['text', 'image'])
    expect(parsed.headers.get()).toEqual({})
    expect(parsed.modelOverrides.get()).toEqual({})
    expect(parsed.streamIdleTimeoutMs.get()).toBe(300_000)
    expect(parsed.models.get().map((model: any) => model.id)).toEqual(DEFAULT_MODELS.map(model => model.id))
    expect(parsed.models.get()[0].input).toEqual(['text', 'image'])
    expect(parsed.models.get()).toEqual(DEFAULT_MODEL_PROFILES)
    expect(parsed.apiKeyEnv?.get()).toBeUndefined()
    expect(plainOptions(parsed).apiKeyEnv).toBeUndefined()
    const tiered = Config({ serviceTier: 'priority' }) as any
    expect(tiered.serviceTier).toBe('priority')
  })

  test('rejects an empty models list while keeping model defaults and custom reasoning keys', () => {
    expect(() => Config({ models: [] })).toThrow()
    const parsed = Config({ models: [{ id: 'a' }] }) as any
    expect(parsed.models.get()).toEqual([{ id: 'a', input: [] }])
    const resolved = resolveConfig(plainOptions(parsed))
    expect(resolved.models).toEqual([{
      id: 'a',
      contextWindow: 1_000_000,
      maxTokens: 131_072,
      inputModalities: ['text', 'image'],
    }])
    const custom = Config({ models: [{ id: 'a', reasoningEfforts: { fast: 'low' } }] }) as any
    expect(custom.models.get()[0].reasoningEfforts).toEqual({ fast: 'low' })
    expect(resolveConfig(plainOptions(custom)).models[0]?.reasoningEfforts).toEqual({ fast: 'low' })
  })

  test('exposes exactly the pi-ai profile fields as volatile so the Models page recognizes the row', () => {
    const expected = [
      'apiKeyEnv', 'displayName', 'api', 'baseURL', 'models', 'modelOverrides', 'compat',
      'defaultContextWindow', 'defaultMaxTokens', 'defaultInput', 'headers', 'reasoning',
      'thinkingBudgets', 'cacheRetention', 'transport', 'timeoutMs', 'websocketConnectTimeoutMs',
      'streamIdleTimeoutMs', 'maxRequestImageBytes', 'maxRequestImages', 'imageOffloadCountQuantum',
      'requestImageBudgetCount', 'requestImagePixelBudget', 'requestImageMaxDimension',
      'requestImageMaxBytes', 'retryPolicy',
    ]
    const dict = (Config as any).dict as Record<string, any>
    const volatile = Object.entries(dict)
      .filter(([, field]) => field.meta?.volatile === true)
      .map(([name]) => name)
    expect(volatile.toSorted()).toEqual(expected.toSorted())
    expect(volatile).toHaveLength(26)
    expect(Object.keys(dict).toSorted()).toEqual(expected.toSorted())
    expect((Config({ serviceTier: 'auto' } as any) as any).serviceTier).toBe('auto')
    expect(DEFAULT_MODEL_PROFILES.map(model => model.id)).toEqual(DEFAULT_MODELS.map(model => model.id))
  })

  test('exposes the protocol and reasoning level choices the Models page reads', () => {
    const dict = (Config as any).dict as Record<string, any>
    const api = dict['api']
    expect(api.type).toBe('union')
    expect(api.list.map((entry: any) => entry.value)).toEqual(['openai-completions'])
    const efforts = dict['models'].inner.dict['reasoningEfforts']
    const dictBranches = efforts.list.filter((branch: any) => branch.type === 'dict')
    expect(dictBranches).toHaveLength(2)
    expect(dictBranches[0].sKey.list.map((entry: any) => entry.value)).toEqual(['off', 'low', 'medium', 'high', 'xhigh', 'max'])
    expect(dictBranches[1].sKey.list).toBeUndefined()
    expect(efforts.list.some((branch: any) => branch.type === 'const' && branch.value === false)).toBe(true)
  })
})

describe('models', () => {
  test('lists configured models and resolves built-in metadata', async () => {
    const adapter = adapterFor(resolveConfig({}))
    expect(adapter.providerInfo(ROUTE)).toEqual({ id: ROUTE, name: 'Fireworks Nexus' })
    const models = await adapter.listModels(ROUTE)
    expect(models.map(model => model.id)).toEqual(DEFAULT_MODELS.map(model => model.id))
    expect(models[0]).toMatchObject({ provider: ROUTE, id: 'auto', name: 'Nexus Auto', inputModalities: ['text', 'image'] })

    const auto = await adapter.resolveModel(ROUTE, 'auto')
    expect(auto.context?.contextWindow).toBe(1_048_575)
    expect(auto.defaultMaxTokens).toBe(131_072)
    expect(auto.reasoning?.efforts.map(effort => effort.id as string)).toEqual(['off', 'low', 'medium', 'high', 'xhigh', 'max'])
    expect(auto.reasoning?.efforts.find(effort => effort.id === 'xhigh')?.name).toBe('Extra high')
    expect(auto.reasoning?.defaultEffort).toBeUndefined()

    const flash = await adapter.resolveModel(ROUTE, 'accounts/fireworks/models/deepseek-v4p1-flash-1214')
    expect(flash.name).toBe('DeepSeek V4.1 Flash 1214')
    expect(flash.context?.contextWindow).toBe(1_048_576)
    expect(flash.defaultMaxTokens).toBe(384_000)
    expect(flash.reasoning?.defaultEffort as string).toBe('high')
  })

  test('supports custom efforts, route fallback, disabled reasoning, and unlisted models', async () => {
    const adapter = adapterFor(resolveConfig({
      reasoning: 'low',
      models: [
        { id: 'm1', name: 'M1', contextWindow: 1000, maxTokens: 100, reasoningEfforts: { fast: 'low', deep: 'high' }, defaultReasoningEffort: 'deep' },
        { id: 'm2', reasoningEfforts: false },
        { id: 'm3', reasoningEfforts: { fast: 'low' }, defaultReasoningEffort: 'missing' },
        { id: 'm4' },
        { id: 'm5', reasoningEfforts: { low: 'low', high: 'high' } },
      ],
    }))
    const m1 = await adapter.resolveModel(ROUTE, 'm1')
    expect(m1.reasoning?.efforts.map(effort => ({ id: effort.id as string, name: effort.name }))).toEqual([
      { id: 'fast', name: 'Fast' },
      { id: 'deep', name: 'Deep' },
    ])
    expect(m1.reasoning?.defaultEffort as string).toBe('deep')
    expect(m1.context?.contextWindow).toBe(1000)
    expect(m1.defaultMaxTokens).toBe(100)

    const m2 = await adapter.resolveModel(ROUTE, 'm2')
    expect(m2.reasoning).toBeUndefined()

    const m3 = await adapter.resolveModel(ROUTE, 'm3')
    expect(m3.reasoning?.defaultEffort as string | undefined).toBeUndefined()

    const m4 = await adapter.resolveModel(ROUTE, 'm4')
    expect(m4.reasoning).toBeUndefined()

    const m5 = await adapter.resolveModel(ROUTE, 'm5')
    expect(m5.reasoning?.defaultEffort as string).toBe('low')

    const unlisted = await adapter.resolveModel(ROUTE, 'unlisted')
    expect(unlisted.name).toBe('unlisted')
    expect(unlisted.context?.contextWindow).toBe(1_000_000)
    expect(unlisted.defaultMaxTokens).toBe(131_072)
    expect(unlisted.inputModalities).toEqual(['text', 'image'])
    expect(unlisted.reasoning).toBeUndefined()
  })

  test('normalizes an empty off wire value and drops reasoning for omitted maps', async () => {
    const adapter = adapterFor(resolveConfig({
      models: [
        { id: 'off-null', reasoningEfforts: { off: null, high: 'high' }, defaultReasoningEffort: 'off' },
        { id: 'omitted' },
      ],
    }))
    const normalized = await adapter.resolveModel(ROUTE, 'off-null')
    expect(normalized.reasoning?.efforts.map(effort => effort.id as string)).toEqual(['off', 'high'])
    expect(normalized.reasoning?.defaultEffort as string).toBe('off')
    const omitted = await adapter.resolveModel(ROUTE, 'omitted')
    expect(omitted.reasoning).toBeUndefined()
  })
})

describe('serialization', () => {
  const snapshot = resolveConfig({})
  const autoModel = modelInfo(snapshot, ROUTE, 'auto')
  const noAccess = () => undefined

  test('joins leading system text and converts later system updates to reminders', () => {
    const opts = options({
      system: 'root system',
      messages: [
        msg('system', [text('leading one')]),
        msg('system', [text('leading two')]),
        msg('user', [text('hello')]),
        msg('system', [text('later </system-reminder> update')]),
        msg('developer', [text('developer note')]),
      ],
    })
    const body = serialize(opts, snapshot, autoModel, opts.messages, new Map(), noAccess)
    expect(body.messages).toEqual([
      { role: 'system', content: 'root system\n\nleading one\n\nleading two' },
      { role: 'user', content: [{ type: 'text', text: 'hello' }] },
      { role: 'user', content: '<system-reminder>\nlater <\\/system-reminder> update\n</system-reminder>' },
      { role: 'user', content: '<system-reminder>\ndeveloper note\n</system-reminder>' },
    ])
  })

  test('replays assistant reasoning and tool calls with raw arguments', () => {
    const opts = options({
      messages: [
        msg('user', [text('run')]),
        msg('assistant', [
          { type: 'reasoning', text: 'think 1' },
          { type: 'reasoning', text: 'think 2' },
          text('calling'),
          { type: 'tool-call', id: 'call_1', name: 'lookup', arguments: '{"q":"x"}' },
        ]),
        msg('tool', [text('result')], { toolCallId: 'call_1' }),
      ],
    })
    const body = serialize(opts, snapshot, autoModel, opts.messages, new Map(), noAccess)
    expect(body.messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'run' }] },
      {
        role: 'assistant',
        content: 'calling',
        reasoning_content: 'think 1\nthink 2',
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{"q":"x"}' } }],
      },
      { role: 'tool', tool_call_id: 'call_1', content: 'result' },
    ])
  })

  test('serializes user images with handle text and data URIs', () => {
    const ref = imageRef()
    const version = requestVersion(ref)
    const opts = options({ messages: [msg('user', [text('look'), imageBlock()])] })
    const body = serialize(opts, snapshot, autoModel, opts.messages, new Map([[ref.attachmentId, version]]), noAccess)
    expect(body.messages).toEqual([{
      role: 'user',
      content: [
        { type: 'text', text: 'look' },
        { type: 'text', text: expect.stringContaining('Image "pic.png" (sha256:aaaaaaa') },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AQIDBA==' } },
      ],
    }])
  })

  test('sends tool result images in a trailing user message', () => {
    const ref = imageRef()
    const version = requestVersion(ref)
    const opts = options({
      messages: [
        msg('tool', [imageBlock()], { toolCallId: 'call_1' }),
        msg('tool', [text('text result')], { toolCallId: 'call_2' }),
      ],
    })
    const body = serialize(opts, snapshot, autoModel, opts.messages, new Map([[ref.attachmentId, version]]), noAccess)
    expect(body.messages[0]).toEqual({ role: 'tool', tool_call_id: 'call_1', content: '(see attached image)' })
    expect(body.messages[1]).toEqual({ role: 'tool', tool_call_id: 'call_2', content: 'text result' })
    expect(body.messages[2]).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: 'Attached image(s) from tool result:' },
        { type: 'text', text: expect.stringContaining('Image "pic.png"') },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AQIDBA==' } },
      ],
    })
  })

  test('builds tools and body options without store or thinking', () => {
    const custom = resolveConfig({
      serviceTier: 'priority',
      models: [{ id: 'm', maxTokens: 123, reasoningEfforts: { off: 'none', high: 'high' }, defaultReasoningEffort: 'off' }],
    })
    const opts = options({
      model: 'm',
      messages: [msg('user', [text('hi')])],
      tools: [{ name: 't', description: 'd', parameters: { type: 'object' } }],
      temperature: 0.2,
      stop: ['END'],
      maxTokens: 50,
      reasoningEffort: 'high',
    })
    const body = serialize(opts, custom, modelInfo(custom, ROUTE, 'm'), opts.messages, new Map(), noAccess)
    expect(body).toEqual({
      model: 'm',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: 50,
      temperature: 0.2,
      stop: ['END'],
      tools: [{ type: 'function', function: { name: 't', description: 'd', parameters: { type: 'object' } } }],
      reasoning_effort: 'high',
      service_tier: 'priority',
    })
    expect('store' in body).toBe(false)
    expect('thinking' in body).toBe(false)

    const mapped = serialize(options({ model: 'm', messages: [msg('user', [text('hi')])], reasoningEffort: 'off' }), custom, modelInfo(custom, ROUTE, 'm'), [msg('user', [text('hi')])], new Map(), noAccess)
    expect(mapped.reasoning_effort).toBe('none')
    expect(mapped.max_tokens).toBe(123)
  })

  test('omits reasoning for disabled models and rejects unsupported efforts', () => {
    const custom = resolveConfig({ models: [{ id: 'm', reasoningEfforts: false }] })
    const history = [msg('user', [text('hi')])]
    const body = serialize(options({ model: 'm', messages: history }), custom, modelInfo(custom, ROUTE, 'm'), history, new Map(), noAccess)
    expect(body.reasoning_effort).toBeUndefined()
    expect(() => serialize(options({ model: 'm', messages: history, reasoningEffort: 'high' }), custom, modelInfo(custom, ROUTE, 'm'), history, new Map(), noAccess)).toThrow('does not support reasoning effort')

    const omitted = resolveConfig({ models: [{ id: 'm' }] })
    const omittedBody = serialize(options({ model: 'm', messages: history }), omitted, modelInfo(omitted, ROUTE, 'm'), history, new Map(), noAccess)
    expect(omittedBody.reasoning_effort).toBeUndefined()
    expect(() => serialize(options({ model: 'm', messages: history, reasoningEffort: 'high' }), omitted, modelInfo(omitted, ROUTE, 'm'), history, new Map(), noAccess)).toThrow('does not support reasoning effort')
  })

  test('rejects unsupported content', () => {
    const history = [msg('system', [imageBlock()])]
    expect(() => serialize(options({ messages: history }), snapshot, autoModel, history, new Map(), noAccess)).toThrow('cannot represent')
    const dev = [msg('developer', [imageBlock()])]
    expect(() => serialize(options({ messages: dev }), snapshot, autoModel, dev, new Map(), noAccess)).toThrow('cannot represent')
    const toolChange = [msg('developer', [{ type: 'tool-addition', toolName: 't' }])]
    expect(() => serialize(options({ messages: toolChange }), snapshot, autoModel, toolChange, new Map(), noAccess)).toThrow('cannot represent')
    const file = [msg('user', [{ type: 'file', attachment: { attachmentId: 'sha256:abc', name: 'f', bytes: 1 } }])]
    expect(() => serialize(options({ messages: file }), snapshot, autoModel, file, new Map(), noAccess)).toThrow('cannot represent')
    const assistantImage = [msg('assistant', [imageBlock()])]
    expect(() => serialize(options({ messages: assistantImage }), snapshot, autoModel, assistantImage, new Map(), noAccess)).toThrow('cannot represent')
  })
})

describe('images', () => {
  test('computes image request targets from pixel and dimension limits', () => {
    const snapshot = resolveConfig({})
    expect(imageRequestTargetFor(snapshot, imageRef({ width: 100, height: 100 }))).toEqual({
      width: 100, height: 100, maxImageBytes: 4_718_592, imageTargetBytes: 750_000,
    })
    expect(imageRequestTargetFor(snapshot, imageRef({ width: 4000, height: 3000 }))).toEqual({
      width: 2000, height: 1500, maxImageBytes: 4_718_592, imageTargetBytes: 750_000,
    })
  })

  test('projects offloaded images to placeholder text without reading them', async () => {
    let reads = 0
    const attachments = {
      async readImageRequest() {
        reads += 1
        throw new Error('should not read')
      },
    } as unknown as AttachmentStore
    const history = [msg('user', [{ type: 'image', attachment: imageRef(), offloaded: true }])]
    const snapshot = resolveConfig({})
    const model = modelInfo(snapshot, ROUTE, 'auto')
    const result = await prepareImages(history, snapshot, model, attachments, () => ({ readonlyPath: '/tmp/pic.png' }), undefined)
    expect(reads).toBe(0)
    expect(result.versions.size).toBe(0)
    expect(result.messages[0]?.content[0]).toMatchObject({ type: 'text' })
    expect((result.messages[0]?.content[0] as any).text).toContain('image omitted to fit request image limits')
    expect((result.messages[0]?.content[0] as any).text).toContain('/tmp/pic.png')
  })

  test('prepares retained images and enforces the request image budget', async () => {
    const ref = imageRef()
    const seenTargets: any[] = []
    const attachments = {
      async readImageRequest(_ref: ImageAttachmentRef, target: any) {
        seenTargets.push(target)
        return requestVersion(ref)
      },
    } as unknown as AttachmentStore
    const snapshot = resolveConfig({})
    const model = modelInfo(snapshot, ROUTE, 'auto')
    const history = [msg('user', [imageBlock()])]
    const result = await prepareImages(history, snapshot, model, attachments, () => undefined, undefined)
    expect(result.versions.get(ref.attachmentId)).toBeDefined()
    expect(seenTargets[0]).toEqual({ width: 10, height: 10, maxImageBytes: 4_718_592, imageTargetBytes: 750_000 })

    const tight = resolveConfig({ maxRequestImages: 1, imageOffloadCountQuantum: 1 })
    const twoImages = [msg('user', [imageBlock(), imageBlock({ attachmentId: `sha256:${'b'.repeat(64)}` as any })])]
    const tightAttachments = {
      async readImageRequest(ref: ImageAttachmentRef) { return requestVersion(ref) },
    } as unknown as AttachmentStore
    const error = await errorOf(() => prepareImages(twoImages, tight, modelInfo(tight, ROUTE, 'auto'), tightAttachments, () => undefined, undefined))
    expect(error).toBeInstanceOf(LlmError)
    expect(error.code).toBe('IMAGE_OFFLOAD_REQUIRED')
    expect(error.failure.offloadImages).toBeGreaterThan(0)
  })

  test('rejects images for text-only models, missing attachment service, and non-user roles', async () => {
    const snapshot = resolveConfig({ models: [{ id: 'text', input: ['text'] }] })
    const textModel = modelInfo(snapshot, ROUTE, 'text')
    const history = [msg('user', [imageBlock()])]
    const attachments = { async readImageRequest() { return requestVersion(imageRef()) } } as unknown as AttachmentStore
    expect((await errorOf(() => prepareImages(history, snapshot, textModel, attachments, () => undefined, undefined))).code).toBe('UNSUPPORTED_CONTENT')
    expect((await errorOf(() => prepareImages(history, resolveConfig({}), modelInfo(resolveConfig({}), ROUTE, 'auto'), undefined, () => undefined, undefined))).code).toBe('UNSUPPORTED_CONTENT')
    const systemHistory = [msg('system', [imageBlock()])]
    expect((await errorOf(() => prepareImages(systemHistory, resolveConfig({}), modelInfo(resolveConfig({}), ROUTE, 'auto'), attachments, () => undefined, undefined))).code).toBe('UNSUPPORTED_CONTENT')
  })
})

function eventStream(events: any[]): AsyncIterable<any> {
  return (async function* () {
    for (const event of events) yield event
  })()
}

function sseEvent(value: Record<string, unknown>) {
  return { kind: 'json' as const, value }
}

describe('sse and translation', () => {
  test('parses CRLF, multiline events, comments, keepalives, and [DONE]', async () => {
    const body = sseResponse([
      ': keepalive\r\n\r\n',
      'data: {"choices":[{"delta":{"content":"he',
      'llo"}}]}\r\n\r\n',
      'data: {"a":\n',
      'data: 1}\r\n\r\n',
      'data: [DONE]\r\n\r\n',
    ]).body!
    const events = await collect(parseSse(body))
    expect(events).toEqual([
      { kind: 'json', value: { choices: [{ delta: { content: 'hello' } }] } },
      { kind: 'json', value: { a: 1 } },
      { kind: 'done' },
    ])
  })

  test('processes leftover buffer as a final line at EOF', async () => {
    const doneBody = sseResponse(['data: [DONE]']).body!
    expect(await collect(parseSse(doneBody))).toEqual([{ kind: 'done' }])
    const jsonBody = sseResponse(['data: {"choices":[{"delta":{"content":"tail"}}]}']).body!
    expect(await collect(parseSse(jsonBody))).toEqual([{
      kind: 'json',
      value: { choices: [{ delta: { content: 'tail' } }] },
    }])
    const newlineBody = sseResponse(['data: [DONE]\n']).body!
    expect(await collect(parseSse(newlineBody))).toEqual([{ kind: 'done' }])
  })

  test('rejects invalid SSE JSON and non-object events', async () => {
    const invalid = sseResponse(['data: {oops\n\n']).body!
    expect((await errorOf(() => collect(parseSse(invalid)))).code).toBe('MALFORMED_RESPONSE')
    const nonObject = sseResponse(['data: [1,2]\n\n']).body!
    expect((await errorOf(() => collect(parseSse(nonObject)))).code).toBe('MALFORMED_RESPONSE')
  })

  test('translates reasoning, text, tool calls, usage, and finish', async () => {
    const identity = { requestId: 'req-1' as any, traceId: 'trace-1' as any }
    const chunks = await collect(translate(eventStream([
      sseEvent({ id: 'chatcmpl-1', choices: [{ delta: { reasoning_content: 'think ' } }] }),
      sseEvent({ choices: [{ delta: { reasoning_content: 'more' } }] }),
      sseEvent({ choices: [{ delta: { content: 'Hello' } }] }),
      sseEvent({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_abc', type: 'function', function: { name: 'lookup', arguments: '{"q":' } }] } }] }),
      sseEvent({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"x"}' } }] } }] }),
      sseEvent({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
      sseEvent({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, prompt_tokens_details: { cached_tokens: 40 }, completion_tokens_details: { reasoning_tokens: 5 } } }),
      { kind: 'done' },
    ]), 'auto', identity))
    expect(chunks as any).toEqual([
      { type: 'block-start', index: 0, blockType: 'reasoning' },
      { type: 'reasoning-delta', index: 0, text: 'think ' },
      { type: 'reasoning-delta', index: 0, text: 'more' },
      { type: 'block-start', index: 1, blockType: 'text' },
      { type: 'text-delta', index: 1, text: 'Hello' },
      { type: 'block-start', index: 2, blockType: 'tool-call' },
      { type: 'tool-call-delta', index: 2, id: 'call_abc', name: 'lookup', argumentsDelta: '{"q":' },
      { type: 'tool-call-delta', index: 2, id: 'call_abc', name: 'lookup', argumentsDelta: '"x"}' },
      { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'think more' } },
      { type: 'block-end', index: 1, block: { type: 'text', text: 'Hello' } },
      { type: 'block-end', index: 2, block: { type: 'tool-call', id: 'call_abc', name: 'lookup', arguments: '{"q":"x"}' } },
      { type: 'usage', usage: { inputTokens: 60, outputTokens: 20, totalTokens: 120, cacheReadTokens: 40, reasoningTokens: 5 } },
      { type: 'finish', reason: { kind: 'tool-calls' }, requestId: 'req-1', traceId: 'trace-1' },
    ])
  })

  test('maps usage counts and finish reasons', async () => {
    expect(parseUsage({ prompt_tokens: 10, completion_tokens: 5 })).toEqual({ inputTokens: 10, outputTokens: 5, totalTokens: 15 })
    expect(parseUsage({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, prompt_tokens_details: { cached_tokens: 4 } })).toEqual({
      inputTokens: 6, outputTokens: 5, totalTokens: 15, cacheReadTokens: 4,
    })
    expect(parseUsage({ prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 })).toEqual({ inputTokens: 0, outputTokens: 0, totalTokens: 0 })

    const finishOf = async (reason: string | null | undefined) => {
      const chunks = await collect(translate(eventStream([
        sseEvent({ choices: [{ delta: { content: 'ok' }, finish_reason: reason }] }),
        { kind: 'done' },
      ]), 'auto'))
      return chunks.at(-1)
    }
    expect((await finishOf('stop'))?.type).toBe('finish')
    expect(((await finishOf('stop')) as any).reason).toEqual({ kind: 'stop' })
    expect(((await finishOf('length')) as any).reason).toEqual({ kind: 'max-tokens' })
    expect(((await finishOf('content_filter')) as any).reason).toMatchObject({ kind: 'error', failure: { code: 'CONTENT_REFUSED' } })
    expect(((await finishOf('something_else')) as any).reason).toEqual({ kind: 'stop' })
    expect(((await finishOf(null)) as any).reason).toEqual({ kind: 'stop' })
    expect(((await finishOf(undefined)) as any).reason).toEqual({ kind: 'stop' })
  })

  test('reports empty completions as EMPTY_RESPONSE', async () => {
    const chunks = await collect(translate(eventStream([
      sseEvent({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
      sseEvent({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 0, total_tokens: 5 } }),
      { kind: 'done' },
    ]), 'auto'))
    expect(chunks).toEqual([
      { type: 'usage', usage: { inputTokens: 5, outputTokens: 0, totalTokens: 5 } },
      { type: 'finish', reason: { kind: 'error', failure: { message: 'model "auto" returned a completed response with no content', code: 'EMPTY_RESPONSE' } } },
    ])
  })

  test('supports top-level reasoning_content and multiple interleaved tool calls', async () => {
    const chunks = await collect(translate(eventStream([
      sseEvent({ id: 'chatcmpl-2', reasoning_content: 'top level', choices: [{ delta: {} }] }),
      sseEvent({ choices: [{ delta: { tool_calls: [
        { index: 0, id: 'call_a', function: { name: 'a', arguments: '{}' } },
        { index: 1, id: 'call_b', function: { name: 'b', arguments: '{}' } },
      ] } }] }),
      sseEvent({ choices: [{ delta: { tool_calls: [{ index: 1, function: { arguments: '' } }] } }] }),
      sseEvent({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
      { kind: 'done' },
    ]), 'auto'))
    expect(chunks.filter(chunk => chunk.type === 'block-start')).toEqual([
      { type: 'block-start', index: 0, blockType: 'reasoning' },
      { type: 'block-start', index: 1, blockType: 'tool-call' },
      { type: 'block-start', index: 2, blockType: 'tool-call' },
    ])
    expect(chunks.filter(chunk => chunk.type === 'block-end') as any).toEqual([
      { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'top level' } },
      { type: 'block-end', index: 1, block: { type: 'tool-call', id: 'call_a', name: 'a', arguments: '{}' } },
      { type: 'block-end', index: 2, block: { type: 'tool-call', id: 'call_b', name: 'b', arguments: '{}' } },
    ])
  })

  test('reads the reasoning_text alias', async () => {
    const chunks = await collect(translate(eventStream([
      sseEvent({ choices: [{ delta: { reasoning_text: 'alias thinking' } }] }),
      sseEvent({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }),
      { kind: 'done' },
    ]), 'auto'))
    expect(chunks[0]).toEqual({ type: 'block-start', index: 0, blockType: 'reasoning' })
    expect(chunks[1]).toEqual({ type: 'reasoning-delta', index: 0, text: 'alias thinking' })
    expect(chunks.find(chunk => chunk.type === 'block-end' && chunk.index === 0)).toEqual({
      type: 'block-end', index: 0, block: { type: 'reasoning', text: 'alias thinking' },
    })
  })

  test('generates deterministic fallback tool call ids and validates tool names and arguments', async () => {
    const fallback = await collect(translate(eventStream([
      sseEvent({ id: 'chatcmpl-1', choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'lookup', arguments: '{}' } }] } }] }),
      sseEvent({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
      { kind: 'done' },
    ]), 'auto'))
    expect(fallback.at(-2) as any).toEqual({ type: 'block-end', index: 0, block: { type: 'tool-call', id: 'call_chatcmpl-1_0', name: 'lookup', arguments: '{}' } })

    const missingName = await errorOf(() => collect(translate(eventStream([
      sseEvent({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_x', function: { arguments: '{}' } }] } }] }),
      { kind: 'done' },
    ]), 'auto')))
    expect(missingName.code).toBe('MALFORMED_RESPONSE')

    const badArgs = await errorOf(() => collect(translate(eventStream([
      sseEvent({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_x', function: { name: 'lookup', arguments: '{' } }] } }] }),
      sseEvent({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
      { kind: 'done' },
    ]), 'auto')))
    expect(badArgs.code).toBe('INVALID_TOOL_ARGUMENTS')
  })

  test('classifies in-band error events and truncated streams', async () => {
    const inBand = await errorOf(() => collect(translate(eventStream([
      sseEvent({ error: { message: 'upstream failed', type: 'api_error' } }),
    ]), 'auto')))
    expect(inBand.code).toBe('SERVER')
    const closed = await errorOf(() => collect(translate(eventStream([
      sseEvent({ choices: [{ delta: { content: 'partial' } }] }),
    ]), 'auto')))
    expect(closed.code).toBe('STREAM_CLOSED')
  })

  test('emits usage before in-band errors and truncated streams', async () => {
    const inBand = await collectUntilError(translate(eventStream([
      sseEvent({ error: { message: 'upstream failed' }, usage: { prompt_tokens: 7, completion_tokens: 1, total_tokens: 8 } }),
    ]), 'auto'))
    expect(inBand.chunks).toEqual([{ type: 'usage', usage: { inputTokens: 7, outputTokens: 1, totalTokens: 8 } }])
    expect(inBand.error.code).toBe('SERVER')

    const nested = await collectUntilError(translate(eventStream([
      sseEvent({ error: { message: 'nested', usage: { prompt_tokens: 2, completion_tokens: 0, total_tokens: 2 } } }),
    ]), 'auto'))
    expect(nested.chunks).toEqual([{ type: 'usage', usage: { inputTokens: 2, outputTokens: 0, totalTokens: 2 } }])
    expect(nested.error.code).toBe('SERVER')

    const closed = await collectUntilError(translate(eventStream([
      sseEvent({ choices: [{ delta: { content: 'partial' } }], usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 } }),
    ]), 'auto'))
    expect(closed.chunks.at(-1)).toEqual({ type: 'usage', usage: { inputTokens: 4, outputTokens: 1, totalTokens: 5 } })
    expect(closed.error.code).toBe('STREAM_CLOSED')
  })
})

describe('transport errors', () => {
  test('classifies HTTP statuses and preserves provider facts', () => {
    const headers = new Headers({
      'request-id': 'req-1',
      'x-firerouter-trace-id': 'trace-1',
      'retry-after-ms': '1500',
    })
    expect(responseIdentity(headers) as any).toEqual({ requestId: 'req-1', traceId: 'trace-1' })
    expect(retryAfterMs(headers)).toBe(1500)
    expect(retryAfterMs(new Headers({ 'retry-after': '2' }))).toBe(2000)
    expect(retryAfterMs(new Headers({ 'retry-after': 'not-a-date' }))).toBeUndefined()

    const auth = providerError({ error: { message: 'bad key' } }, 401, headers)
    expect(auth.code).toBe('AUTH')
    expect(auth.failure.status).toBe(401)
    expect(auth.failure.requestId as any).toBe('req-1')
    expect(auth.failure.traceId as any).toBe('trace-1')
    expect(auth.failure.providerRetryAfterMs).toBe(1500)

    expect(providerError({ error: { message: 'Insufficient quota' } }, 429).code).toBe('QUOTA')
    expect(providerError({ error: { message: 'slow down' } }, 429).code).toBe('RATE_LIMIT')
    expect(providerError({ error: { message: 'maximum context length exceeded' } }, 400).code).toBe('CONTEXT_WINDOW_EXCEEDED')
    expect(providerError({ error: { message: 'bad field' } }, 400).code).toBe('INVALID_REQUEST')
    expect(providerError({ error: { message: 'Model id not found: x' } }, 404).code).toBe('UNKNOWN_MODEL')
    expect(providerError({ error: { message: 'no route' } }, 404).code).toBe('INVALID_REQUEST')
    expect(providerError({ error: { message: 'boom' } }, 500).code).toBe('SERVER')
    expect(providerError({ error: { message: 'teapot' } }, 418).code).toBe('HTTP_418')
    expect(providerError({ error: { message: 'Model id not found: x', type: 'invalid_request_error', code: 'model_not_found' } }, 400).code).toBe('UNKNOWN_MODEL')
    expect(providerError({ error: { message: 'model not found' } }, 400).code).toBe('UNKNOWN_MODEL')
    expect(providerError({ error: { message: 'unknown' } }, undefined).code).toBe('SERVER')
    const cause = new Error('raw body')
    expect(providerError(undefined, 500, undefined, cause).cause).toBe(cause)
  })
})

describe('credentials', () => {
  test('resolves primary and fallback environment references', async () => {
    const primary = stubContext({ credentials: { FIREWORKS_NEXUS_API_KEY: '  fw_primary  ' } })
    expect(await resolveFireworksApiKey(primary.ctx, 'FIREWORKS_NEXUS_API_KEY')).toBe('fw_primary')
    const fallback = stubContext({ credentials: { FIREWORKS_API_KEY: 'fw_fallback' } })
    expect(await resolveFireworksApiKey(fallback.ctx, 'FIREWORKS_NEXUS_API_KEY')).toBe('fw_fallback')
    const missing = stubContext()
    expect((await errorOf(() => resolveFireworksApiKey(missing.ctx, 'FIREWORKS_NEXUS_API_KEY'))).code).toBe('MISSING_CREDENTIAL')
    const custom = stubContext({ credentials: { FIREWORKS_API_KEY: 'fw_fallback' } })
    expect((await errorOf(() => resolveFireworksApiKey(custom.ctx, 'CUSTOM_KEY'))).code).toBe('MISSING_CREDENTIAL')
  })

  test('rejects blank and illegal keys', async () => {
    const blank = stubContext({ credentials: { FIREWORKS_NEXUS_API_KEY: '   ' } })
    expect((await errorOf(() => resolveFireworksApiKey(blank.ctx, 'FIREWORKS_NEXUS_API_KEY'))).code).toBe('MISSING_CREDENTIAL')
    const illegal = stubContext({ credentials: { FIREWORKS_NEXUS_API_KEY: 'fw_bad\nkey' } })
    const error = await errorOf(() => resolveFireworksApiKey(illegal.ctx, 'FIREWORKS_NEXUS_API_KEY'))
    expect(error.code).toBe('INVALID_CREDENTIAL')
    expect(error.message).not.toContain('fw_bad')
  })
})

describe('discovery', () => {
  test('lists and enriches endpoint models with auth and attribution headers', async () => {
    let request: any
    globalThis.fetch = (async (url: any, init: any) => {
      request = { url: String(url), init }
      return jsonResponse({ data: [
        { id: 'accounts/fireworks/models/deepseek-v4p1-flash-1214', context_length: 999, name: 'Endpoint Name' },
        { id: 'other-model', max_tokens: 500, input_modalities: ['text'] },
        { id: 'other-model' },
        { name: 'missing id' },
      ] }, 200)
    }) as unknown as typeof fetch
    const snapshot = resolveConfig({})
    const models = await discoverModels({ baseURL: 'https://example.test/v1/' }, undefined, {
      snapshot,
      resolveStoredApiKey: async () => 'fw_test',
    })
    expect(request.url).toBe('https://example.test/v1/models')
    expect(request.init.method).toBe('GET')
    expect(request.init.redirect).toBe('error')
    expect(request.init.headers.authorization).toBe('Bearer fw_test')
    expect(request.init.headers['user-agent']).toContain('deepseek-harness/')
    expect(models).toEqual([
      {
        id: 'accounts/fireworks/models/deepseek-v4p1-flash-1214',
        name: 'Endpoint Name',
        contextWindow: 999,
        maxTokens: 384_000,
        inputModalities: ['text', 'image'],
      },
      { id: 'other-model', name: 'other-model', maxTokens: 500, inputModalities: ['text'] },
    ])
  })

  test('returns no models without a configured credential and validates draft keys', async () => {
    let called = false
    globalThis.fetch = (async () => {
      called = true
      return jsonResponse({ data: [] }, 200)
    }) as unknown as typeof fetch
    const snapshot = resolveConfig({})
    expect(await discoverModels({}, undefined, { snapshot, resolveStoredApiKey: async () => undefined })).toEqual([])
    expect(called).toBe(false)
    expect((await errorOf(() => discoverModels({ apiKey: '  ' }, undefined, { snapshot, resolveStoredApiKey: async () => 'x' }))).code).toBe('INVALID_CREDENTIAL')
  })

  test('reports non-JSON and HTTP failures as DISCOVERY_FAILED', async () => {
    globalThis.fetch = (async () => new Response('<html>nope</html>', { status: 200 })) as unknown as typeof fetch
    const snapshot = resolveConfig({})
    expect((await errorOf(() => discoverModels({ apiKey: 'fw_test' }, undefined, { snapshot, resolveStoredApiKey: async () => 'x' }))).code).toBe('DISCOVERY_FAILED')
    globalThis.fetch = (async () => jsonResponse({ error: { message: 'bad key' } }, 401, { 'request-id': 'req-9' })) as unknown as typeof fetch
    const error = await errorOf(() => discoverModels({ apiKey: 'fw_test' }, undefined, { snapshot, resolveStoredApiKey: async () => 'x' }))
    expect(error.code).toBe('DISCOVERY_FAILED')
    expect(error.failure.status).toBe(401)
    expect(error.failure.requestId).toBe('req-9')
    expect(error.message).toContain('check the API key')
  })

  test('answers the route catalog without network or credential lookup', async () => {
    let called = false
    let keyResolved = false
    globalThis.fetch = (async () => {
      called = true
      return jsonResponse({ data: [] }, 200)
    }) as unknown as typeof fetch
    const snapshot = resolveConfig({})
    const models = await discoverModels({ provider: ROUTE }, undefined, {
      snapshot,
      resolveStoredApiKey: async () => {
        keyResolved = true
        return 'fw_test'
      },
    })
    expect(called).toBe(false)
    expect(keyResolved).toBe(false)
    expect(models).toHaveLength(DEFAULT_MODELS.length)
    expect(models[0]).toEqual({
      id: 'auto',
      name: 'Nexus Auto',
      contextWindow: 1_048_575,
      maxTokens: 131_072,
      inputModalities: ['text', 'image'],
    })
    expect(models.map(model => model.id)).toEqual(DEFAULT_MODELS.map(model => model.id))
  })

  test('bounds non-OK bodies and classifies body read failures and aborts', async () => {
    const snapshot = resolveConfig({})
    const broken = new ReadableStream<Uint8Array>({
      start(controller) { controller.error(new Error('body failed')) },
    })
    globalThis.fetch = (async () => new Response(broken, {
      status: 500,
      headers: { 'request-id': 'req-5' },
    })) as unknown as typeof fetch
    const readFailure = await errorOf(() => discoverModels({ apiKey: 'fw_test' }, undefined, {
      snapshot,
      resolveStoredApiKey: async () => 'x',
    }))
    expect(readFailure.code).toBe('DISCOVERY_FAILED')
    expect(readFailure.failure.status).toBe(500)
    expect(readFailure.failure.requestId).toBe('req-5')
    expect(readFailure.cause).toBeInstanceOf(Error)

    const huge = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('x'))
        controller.close()
      },
    })
    globalThis.fetch = (async () => new Response(huge, {
      status: 502,
      headers: { 'content-length': String(5 * 1024 * 1024) },
    })) as unknown as typeof fetch
    const oversized = await errorOf(() => discoverModels({ apiKey: 'fw_test' }, undefined, {
      snapshot,
      resolveStoredApiKey: async () => 'x',
    }))
    expect(oversized.code).toBe('DISCOVERY_FAILED')
    expect(oversized.failure.status).toBe(502)

    const controller = new AbortController()
    controller.abort()
    const abortedBody = new ReadableStream<Uint8Array>({
      start(c) { c.error(new Error('aborted')) },
    })
    globalThis.fetch = (async () => new Response(abortedBody, { status: 500 })) as unknown as typeof fetch
    const aborted = await errorOf(() => discoverModels({ apiKey: 'fw_test' }, controller.signal, {
      snapshot,
      resolveStoredApiKey: async () => 'x',
    }))
    expect(aborted.code).toBe('ABORTED')
  })
})

describe('adapter streaming', () => {
  test('sends the expected request and streams text, usage, and finish identity', async () => {
    let request: any
    globalThis.fetch = (async (url: any, init: any) => {
      request = { url: String(url), init }
      return sseResponse([
        'data: {"id":"chatcmpl-1","choices":[{"delta":{"content":"Hello"}}]}\n\n',
        'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
        'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":12}}\n\n',
        'data: [DONE]\n\n',
      ], { 'request-id': 'req-1', 'x-firerouter-trace-id': 'trace-1' })
    }) as unknown as typeof fetch
    const adapter = adapterFor(resolveConfig({}), { key: 'fw_test' })
    const chunks = await collect(adapter.stream(options({
      messages: [msg('user', [text('hi')])],
      sessionId: 'session-123' as any,
    })))
    expect(request.url).toBe('https://api.fireworks.ai/inference/v1/chat/completions')
    expect(request.init.method).toBe('POST')
    expect(request.init.redirect).toBe('error')
    expect(request.init.headers.authorization).toBe('Bearer fw_test')
    expect(request.init.headers['user-agent']).toContain('deepseek-harness/')
    expect(request.init.headers['x-session-affinity']).toBe('session-123')
    expect(request.init.headers['x-client-request-id']).toBe('session-123')
    const body = JSON.parse(request.init.body)
    expect(body.model).toBe('auto')
    expect(body.stream).toBe(true)
    expect(body.stream_options).toEqual({ include_usage: true })
    expect(body.max_tokens).toBe(131_072)
    expect(body.messages).toEqual([{ role: 'user', content: [{ type: 'text', text: 'hi' }] }])
    expect('store' in body).toBe(false)
    expect(chunks.at(-1) as any).toEqual({ type: 'finish', reason: { kind: 'stop' }, requestId: 'req-1', traceId: 'trace-1' })
    expect(chunks.at(-2)).toEqual({ type: 'usage', usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 } })
  })

  test('fails with MISSING_CREDENTIAL before fetching', async () => {
    let called = false
    globalThis.fetch = (async () => {
      called = true
      return sseResponse(['data: [DONE]\n\n'])
    }) as unknown as typeof fetch
    const context = stubContext()
    const adapter = new FireworksNexusAdapter({
      providerName: DISPLAY_NAME,
      config: () => resolveConfig({}),
      resolveApiKey: async () => resolveFireworksApiKey(context.ctx, 'FIREWORKS_NEXUS_API_KEY'),
    })
    const missing = await errorOf(() => collect(adapter.stream(options({ messages: [msg('user', [text('hi')])] }))))
    expect(missing.code).toBe('MISSING_CREDENTIAL')
    expect(called).toBe(false)
  })

  test('classifies HTTP errors with provider facts and never leaks the key', async () => {
    globalThis.fetch = (async () => jsonResponse(
      { error: { message: 'Model id not found: foo', type: 'invalid_request_error', code: 'model_not_found' } },
      404,
      { 'request-id': 'req-404', 'x-firerouter-trace-id': 'trace-404', 'retry-after-ms': '1500' },
    )) as unknown as typeof fetch
    const adapter = adapterFor(resolveConfig({}), { key: 'fw_secret' })
    const error = await errorOf(() => collect(adapter.stream(options({ model: 'foo', messages: [msg('user', [text('hi')])] }))))
    expect(error.code).toBe('UNKNOWN_MODEL')
    expect(error.failure).toMatchObject({ status: 404, requestId: 'req-404', traceId: 'trace-404', providerRetryAfterMs: 1500 })
    expect(error.cause).toBeInstanceOf(Error)
    expect(error.message).not.toContain('fw_secret')
    expect(error.failure.message).not.toContain('fw_secret')
  })

  test('classifies network and abort failures', async () => {
    globalThis.fetch = (async () => { throw new TypeError('fetch failed') }) as unknown as typeof fetch
    const adapter = adapterFor(resolveConfig({}))
    const transport = await errorOf(() => collect(adapter.stream(options({ messages: [msg('user', [text('hi')])] }))))
    expect(transport.code).toBe('TRANSPORT')
    expect(transport.cause).toBeInstanceOf(TypeError)

    const controller = new AbortController()
    controller.abort()
    const aborted = await errorOf(() => collect(adapter.stream(options({ messages: [msg('user', [text('hi')])], signal: controller.signal }))))
    expect(aborted.code).toBe('ABORTED')
  })

  test('omits empty or unsafe session affinity headers', async () => {
    const headersSeen: any[] = []
    globalThis.fetch = (async (_url: any, init: any) => {
      headersSeen.push(init.headers)
      return sseResponse(['data: [DONE]\n\n'])
    }) as unknown as typeof fetch
    const adapter = adapterFor(resolveConfig({}))
    for (const sessionId of ['', '   ', 'bad\nvalue', 'bad\u0100']) {
      await collect(adapter.stream(options({ messages: [msg('user', [text('hi')])], sessionId: sessionId as any })))
    }
    expect(headersSeen).toHaveLength(4)
    for (const headers of headersSeen) {
      expect(headers['x-session-affinity']).toBeUndefined()
      expect(headers['x-client-request-id']).toBeUndefined()
    }
  })

  test('bounds non-OK chat error bodies and classifies by status', async () => {
    const broken = new ReadableStream<Uint8Array>({
      start(controller) { controller.error(new Error('body failed')) },
    })
    globalThis.fetch = (async () => new Response(broken, {
      status: 429,
      headers: { 'retry-after': '2' },
    })) as unknown as typeof fetch
    const adapter = adapterFor(resolveConfig({}))
    const readFailure = await errorOf(() => collect(adapter.stream(options({ messages: [msg('user', [text('hi')])] }))))
    expect(readFailure.code).toBe('RATE_LIMIT')
    expect(readFailure.failure.status).toBe(429)
    expect(readFailure.failure.providerRetryAfterMs).toBe(2000)

    const huge = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('x'))
        controller.close()
      },
    })
    globalThis.fetch = (async () => new Response(huge, {
      status: 500,
      headers: { 'content-length': String(1024 * 1024) },
    })) as unknown as typeof fetch
    const oversized = await errorOf(() => collect(adapter.stream(options({ messages: [msg('user', [text('hi')])] }))))
    expect(oversized.code).toBe('SERVER')
    expect(oversized.failure.status).toBe(500)
  })

  test('binds prepared calls to the configuration snapshot captured at preparation', async () => {
    let baseURL = 'https://first.example.test/v1'
    let snapshot = resolveConfig({ baseURL })
    const adapter = new FireworksNexusAdapter({
      providerName: DISPLAY_NAME,
      config: () => snapshot,
      resolveApiKey: async () => 'fw_test',
    })
    const prepared = await adapter.prepareCall(ROUTE, 'auto')
    baseURL = 'https://second.example.test/v1'
    snapshot = resolveConfig({ baseURL })
    const urls: string[] = []
    globalThis.fetch = (async (url: any) => {
      urls.push(String(url))
      return sseResponse([
        'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n',
        'data: [DONE]\n\n',
      ])
    }) as unknown as typeof fetch
    await collect(prepared.stream(options({ messages: [msg('user', [text('hi')])] }) as any))
    expect(urls).toEqual(['https://first.example.test/v1/chat/completions'])
  })
})

const plugin = (await import('./lib/fireworks-nexus.js')) as {
  apply: (ctx: any, config: any) => void
  inject: string[]
  name: string
}

describe('plugin apply', () => {

  test('registers the adapter, configurable provider directory entry, and discovery', () => {
    const harness = stubContext({ settingsId: 'fireworks-nexus-row', credentials: { FIREWORKS_NEXUS_API_KEY: 'fw_test' } })
    plugin.apply(harness.ctx, Config({}))
    expect(plugin.name).toBe('fireworks-nexus')
    expect(plugin.inject).toEqual(['llm'])
    expect(harness.calls.registerAdapter).toHaveLength(1)
    expect(harness.calls.registerAdapter[0].routes).toEqual([ROUTE])
    expect(harness.calls.registerAdapter[0].adapter.providerInfo(ROUTE)).toEqual({ id: ROUTE, name: DISPLAY_NAME })
    expect(harness.calls.registerAdapter[0].adapter.providerRetryPolicy(ROUTE)?.mode).toBe('normal')
    expect(harness.calls.directory).toEqual([[{
      provider: ROUTE,
      displayName: DISPLAY_NAME,
      settingsNs: 'fireworks-nexus-row',
      settingsPath: [],
      declared: true,
      defaultBaseURL: DEFAULT_BASE_URL,
      nativeAuth: { env: ['FIREWORKS_NEXUS_API_KEY', 'FIREWORKS_API_KEY'], oauth: false },
    }]])
    expect(harness.calls.discovery).toHaveLength(1)
    expect(harness.calls.discovery[0].settingsNs).toBe('fireworks-nexus-row')
  })

  test('falls back to the plugin name for the settings namespace', () => {
    const harness = stubContext()
    plugin.apply(harness.ctx, Config({}))
    expect(harness.calls.directory[0][0].settingsNs).toBe('fireworks-nexus')
  })

  test('bridges pi-ai discovery for the route so the Models card uses the stored credential', async () => {
    const requests: Array<{ url: string; headers: any }> = []
    globalThis.fetch = (async (url: any, init: any) => {
      requests.push({ url: String(url), headers: init.headers })
      return jsonResponse({ data: [{ id: 'accounts/fireworks/models/x', name: 'X' }] }, 200)
    }) as unknown as typeof fetch
    const fallbackCalls: any[] = []
    const discoveries = new Map<string, any>()
    discoveries.set('llm-pi-ai', async (request: any) => {
      fallbackCalls.push(request)
      return [{ id: 'other' }]
    })
    const harness = stubContext({ discoveries, credentials: { FIREWORKS_API_KEY: 'fw_fallback' } })
    plugin.apply(harness.ctx, Config({}))
    const bridged = discoveries.get('llm-pi-ai')
    const models = await bridged({ provider: ROUTE, baseURL: DEFAULT_BASE_URL })
    expect(models.map((model: any) => model.id)).toEqual(['accounts/fireworks/models/x'])
    expect(requests).toHaveLength(1)
    expect(requests[0]?.url).toBe(`${DEFAULT_BASE_URL}/models`)
    expect(requests[0]?.headers.authorization).toBe('Bearer fw_fallback')
    expect(fallbackCalls).toHaveLength(0)
    const other = await bridged({ provider: 'openai', baseURL: 'https://api.openai.com/v1' })
    expect(other).toEqual([{ id: 'other' }])
    expect(fallbackCalls).toHaveLength(1)
  })

  test('skips its directory entry when another plugin already declares the route', () => {
    const harness = stubContext({
      existingDirectory: [{
        provider: ROUTE,
        displayName: DISPLAY_NAME,
        settingsNs: 'llm-pi-ai',
        settingsPath: ['providers', ROUTE],
      }],
    })
    plugin.apply(harness.ctx, Config({}))
    expect(harness.calls.registerAdapter).toHaveLength(1)
    expect(harness.calls.directory).toHaveLength(0)
    expect(harness.warnings.join('\n')).toContain('already declared')
    expect(harness.warnings.join('\n')).toContain(ROUTE)
  })

  test('explains duplicate adapter ownership clearly', () => {
    const harness = stubContext({ duplicateAdapter: true })
    let thrown: unknown
    try {
      plugin.apply(harness.ctx, Config({}))
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(LlmError)
    expect((thrown as LlmError).code).toBe('DUPLICATE_ADAPTER')
    expect((thrown as LlmError).message).toContain('llm-pi-ai')
    expect((thrown as LlmError).message).toContain('providers.fireworks-nexus')
    expect((thrown as LlmError).cause).toBeInstanceOf(LlmError)
  })

  test('emits llm/models-updated when model metadata changes and still re-registers on policy change', () => {
    const state = {
      models: [{ id: 'm1', name: 'M1', contextWindow: 1000, maxTokens: 100 }],
      retryPolicy: { mode: 'normal' as const, maxRetries: 1 },
    }
    const config: any = {
      models: { get: () => state.models },
      retryPolicy: { get: () => state.retryPolicy },
    }
    const harness = stubContext()
    plugin.apply(harness.ctx, config)
    state.retryPolicy = { mode: 'normal' as const, maxRetries: 2 }
    harness.emit('loader/volatile-update', [])
    expect(harness.replaceCalls).toEqual([[ROUTE]])
    expect(harness.emitted).toEqual([])

    state.models = [{ id: 'm2', name: 'M2', contextWindow: 2000, maxTokens: 200 }]
    harness.emit('loader/volatile-update', [])
    expect(harness.emitted).toEqual([{ event: 'llm/models-updated', args: [ROUTE] }])
    expect(harness.replaceCalls).toHaveLength(1)

    state.retryPolicy = { mode: 'normal' as const, maxRetries: 3 }
    state.models = [{ id: 'm3', name: 'M3', contextWindow: 3000, maxTokens: 300 }]
    harness.emit('loader/volatile-update', [])
    expect(harness.replaceCalls).toHaveLength(2)
    expect(harness.emitted).toHaveLength(2)
  })

  test('re-registers the route when the volatile retry policy changes', () => {
    const state = { retryPolicy: { mode: 'normal' as const, maxRetries: 1 } }
    const config: any = { retryPolicy: { get: () => state.retryPolicy } }
    const harness = stubContext()
    plugin.apply(harness.ctx, config)
    const adapter = harness.calls.registerAdapter[0].adapter
    expect(adapter.providerRetryPolicy(ROUTE)?.maxRetries).toBe(1)
    state.retryPolicy = { mode: 'normal' as const, maxRetries: 2 }
    harness.emit('loader/volatile-update', [])
    expect(harness.replaceCalls).toEqual([[ROUTE]])
    expect(adapter.providerRetryPolicy(ROUTE)?.maxRetries).toBe(2)
    harness.emit('loader/volatile-update', [])
    expect(harness.replaceCalls).toHaveLength(1)
  })

  test('uses the configured displayName for providerInfo and updates the directory entry when it changes', () => {
    const state = { displayName: 'Custom Nexus' }
    const config: any = { displayName: { get: () => state.displayName } }
    const harness = stubContext()
    plugin.apply(harness.ctx, config)
    expect(harness.calls.registerAdapter[0].adapter.providerInfo(ROUTE)).toEqual({ id: ROUTE, name: 'Custom Nexus' })
    expect(harness.calls.directory[0][0].displayName).toBe('Custom Nexus')
    state.displayName = 'Renamed Nexus'
    harness.emit('loader/volatile-update', [])
    expect(harness.replaceCalls).toEqual([[ROUTE]])
    expect(harness.directoryReplaceCalls).toHaveLength(1)
    expect(harness.directoryReplaceCalls[0]?.[0]?.displayName).toBe('Renamed Nexus')
    expect(harness.calls.registerAdapter[0].adapter.providerInfo(ROUTE)).toEqual({ id: ROUTE, name: 'Renamed Nexus' })
  })

  test('defers registration while llm-pi-ai configures the route and registers after it is removed', async () => {
    const rows: any[] = [{
      entry: { options: { id: 'llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai' } },
      inherited: {},
      override: { providers: { [ROUTE]: { apiKeyEnv: 'FIREWORKS_NEXUS_API_KEY' } } },
    }]
    const { entry, emitted } = piAiEntry()
    const harness = stubContext({ configEditor: { configuration: () => rows, entries: () => [entry] } })
    plugin.apply(harness.ctx, Config({}))
    expect(harness.calls.registerAdapter).toHaveLength(0)
    expect(harness.calls.directory).toHaveLength(0)
    expect(harness.warnings.join('\n')).toContain('llm-pi-ai')
    expect(harness.warnings.join('\n')).toContain(ROUTE)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(emitted).toEqual([])

    rows.length = 0
    harness.emit('loader/volatile-update', [])
    expect(harness.calls.registerAdapter).toHaveLength(1)
    expect(harness.calls.directory).toHaveLength(1)
    expect(harness.calls.directory[0][0].declared).toBe(true)
  })

  test('listens to other entries volatile updates globally', () => {
    const harness = stubContext()
    plugin.apply(harness.ctx, Config({}))
    expect(harness.onCalls).toContainEqual({ event: 'loader/volatile-update', options: { global: true } })
  })

  test('detects the conflicting pi-ai profile through settings.describe without configEditor', () => {
    let value: any = { providers: { [ROUTE]: {} } }
    const harness = stubContext({ settings: { describe: () => [{ ns: 'llm-pi-ai', value }] } })
    plugin.apply(harness.ctx, Config({}))
    expect(harness.calls.registerAdapter).toHaveLength(0)
    expect(harness.calls.directory).toHaveLength(0)
    value = { providers: {} }
    harness.emit('llm/adapters-updated')
    expect(harness.calls.registerAdapter).toHaveLength(1)
    expect(harness.calls.directory).toHaveLength(1)
  })

  test('uses the non-empty override layer when detecting the pi-ai profile', () => {
    const inheritedConflict = [{
      entry: { options: { id: 'llm-pi-ai' } },
      inherited: { providers: { [ROUTE]: {} } },
      override: { providers: {} },
    }]
    const inheritedHarness = stubContext({ configEditor: { configuration: () => inheritedConflict } })
    plugin.apply(inheritedHarness.ctx, Config({}))
    expect(inheritedHarness.calls.registerAdapter).toHaveLength(1)

    const inheritedOnly = [{
      entry: { options: { id: 'llm-pi-ai' } },
      inherited: { providers: { [ROUTE]: {} } },
      override: {},
    }]
    const conflictHarness = stubContext({ configEditor: { configuration: () => inheritedOnly } })
    plugin.apply(conflictHarness.ctx, Config({}))
    expect(conflictHarness.calls.registerAdapter).toHaveLength(0)
  })

  test('withdraws its adapter and directory when llm-pi-ai starts configuring the route', () => {
    let rows: any[] = []
    const harness = stubContext({ configEditor: { configuration: () => rows } })
    plugin.apply(harness.ctx, Config({}))
    expect(harness.calls.registerAdapter).toHaveLength(1)
    expect(harness.calls.directory).toHaveLength(1)
    rows = [{
      entry: { options: { id: 'llm-pi-ai' } },
      inherited: {},
      override: { providers: { [ROUTE]: {} } },
    }]
    harness.emit('llm/adapters-updated')
    expect(harness.calls.adapterDisposed).toBe(1)
    expect(harness.calls.directoryDisposed).toBe(1)
  })

  test('releases and retriggers llm-pi-ai when a running profile starts owning the route', async () => {
    const rows: any[] = []
    const { entry, emitted } = piAiEntry()
    const harness = stubContext({ configEditor: { configuration: () => rows, entries: () => [entry] } })
    plugin.apply(harness.ctx, Config({}))
    expect(harness.calls.registerAdapter).toHaveLength(1)
    rows.push({
      entry: { options: { id: 'llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai' } },
      inherited: {},
      override: { providers: { [ROUTE]: {} } },
    })
    harness.emit('loader/volatile-update', [])
    expect(harness.calls.adapterDisposed).toBe(1)
    expect(harness.calls.directoryDisposed).toBe(1)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(emitted).toEqual([{ event: 'loader/volatile-update', args: [[]] }])

    harness.emit('loader/volatile-update', [])
    harness.emit('llm/adapters-updated')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(emitted).toHaveLength(1)
  })

  test('ignores a disabled llm-pi-ai row when detecting the conflicting profile', () => {
    const rows = [{
      entry: { disabled: true, options: { id: 'llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai' } },
      inherited: {},
      override: { providers: { [ROUTE]: {} } },
    }]
    const harness = stubContext({ configEditor: { configuration: () => rows } })
    plugin.apply(harness.ctx, Config({}))
    expect(harness.calls.registerAdapter).toHaveLength(1)
    expect(harness.calls.directory).toHaveLength(1)
  })

  test('defers for a standalone llm-pi-ai provider row targeting the route', () => {
    const rows = [{
      entry: { options: { id: 'nexus-provider', name: '@deepseek-ai/dsh-llm-pi-ai/provider' } },
      inherited: {},
      override: { provider: ROUTE, apiKeyEnv: 'FIREWORKS_NEXUS_API_KEY' },
    }]
    const harness = stubContext({ configEditor: { configuration: () => rows } })
    plugin.apply(harness.ctx, Config({}))
    expect(harness.calls.registerAdapter).toHaveLength(0)
    expect(harness.calls.directory).toHaveLength(0)
  })

  test('does not fall back to settings.describe when configEditor finds no active conflict', () => {
    const rows = [{
      entry: { options: { id: 'llm-pi-ai' } },
      inherited: {},
      override: { providers: {} },
    }]
    const harness = stubContext({
      configEditor: { configuration: () => rows },
      settings: { describe: () => [{ ns: 'llm-pi-ai', value: { providers: { [ROUTE]: {} } } }] },
    })
    plugin.apply(harness.ctx, Config({}))
    expect(harness.calls.registerAdapter).toHaveLength(1)
    expect(harness.calls.directory).toHaveLength(1)
  })

  test('falls back to settings.describe when configEditor.configuration throws', () => {
    const harness = stubContext({
      configEditor: { configuration: () => { throw new Error('configuration unavailable') } },
      settings: { describe: () => [{ ns: 'llm-pi-ai', value: { providers: { [ROUTE]: {} } } }] },
    })
    plugin.apply(harness.ctx, Config({}))
    expect(harness.calls.registerAdapter).toHaveLength(0)
    expect(harness.calls.directory).toHaveLength(0)
  })

  test('merges configured headers beneath the required request headers', async () => {
    const harness = stubContext({ credentials: { FIREWORKS_NEXUS_API_KEY: 'fw_plugin' } })
    plugin.apply(harness.ctx, Config({
      headers: { 'x-custom': 'yes', authorization: 'Bearer wrong', 'content-type': 'text/plain', accept: 'text/plain' },
    }))
    const adapter = harness.calls.registerAdapter[0].adapter
    const requests: any[] = []
    globalThis.fetch = (async (url: any, init: any) => {
      requests.push({ url: String(url), init })
      return sseResponse([
        'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n',
        'data: [DONE]\n\n',
      ])
    }) as unknown as typeof fetch
    await collect(adapter.stream(options({ messages: [msg('user', [text('hi')])] })))
    expect(requests[0].init.headers['x-custom']).toBe('yes')
    expect(requests[0].init.headers.authorization).toBe('Bearer fw_plugin')
    expect(requests[0].init.headers['content-type']).toBe('application/json')
    expect(requests[0].init.headers.accept).toBe('text/event-stream')
  })

  test('streams through the registered adapter and discovery callback with mocked fetch', async () => {
    const harness = stubContext({ credentials: { FIREWORKS_NEXUS_API_KEY: 'fw_plugin' } })
    plugin.apply(harness.ctx, Config({}))
    const adapter = harness.calls.registerAdapter[0].adapter
    const requests: any[] = []
    globalThis.fetch = (async (url: any, init: any) => {
      requests.push({ url: String(url), init })
      if (String(url).endsWith('/models')) {
        return jsonResponse({ data: [{ id: 'auto', name: 'Nexus Auto' }] }, 200)
      }
      return sseResponse([
        'data: {"choices":[{"delta":{"content":"plugin ok"},"finish_reason":"stop"}]}\n\n',
        'data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":1,"total_tokens":4}}\n\n',
        'data: [DONE]\n\n',
      ])
    }) as unknown as typeof fetch
    const chunks = await collect(adapter.stream(options({ messages: [msg('user', [text('hi')])] })))
    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
    expect(chunks.at(-2)).toEqual({ type: 'usage', usage: { inputTokens: 3, outputTokens: 1, totalTokens: 4 } })
    const discovered = await harness.calls.discovery[0].discover({} as LlmModelDiscoveryRequest, undefined)
    expect(discovered).toEqual([{
      id: 'auto', name: 'Nexus Auto', contextWindow: 1_048_575, maxTokens: 131_072, inputModalities: ['text', 'image'],
    }])
    expect(requests[0].url).toBe('https://api.fireworks.ai/inference/v1/chat/completions')
    expect(requests[0].init.headers.authorization).toBe('Bearer fw_plugin')
    expect(requests[1].url).toBe('https://api.fireworks.ai/inference/v1/models')
    expect(requests[1].init.headers.authorization).toBe('Bearer fw_plugin')
    const catalog = await harness.calls.discovery[0].discover({ provider: ROUTE } as LlmModelDiscoveryRequest, undefined)
    expect(catalog.map((model: any) => model.id)).toEqual(DEFAULT_MODELS.map(model => model.id))
    expect(requests).toHaveLength(2)
  })
})
