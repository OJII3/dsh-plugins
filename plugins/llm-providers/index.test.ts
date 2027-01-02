import { describe, expect, test } from 'bun:test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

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
    expect(manifest.dsh?.bundle?.patch).toBe('./cordis.patch.yml')
    expect(manifest.engines?.dsh).toBe('^0.4.1-alpha.1')
    expect(manifest.icon).toBe('./icon.svg')
    expect(manifest.exports?.['./chatgpt']).toBe('./lib/chatgpt.js')
    expect(manifest.exports?.['./cordis.patch.yml']).toBe('./cordis.patch.yml')
    expect(manifest.exports?.['./locale/*.json']).toBe('./locale/*.json')
    expect(manifest.exports?.['./icon']).toBe('./icon.svg')
    expect(manifest.exports?.['./chatgpt/locale/*.json']).toBe('./locale/chatgpt/*.json')
    expect(manifest.exports?.['./chatgpt/icon']).toBe('./chatgpt-icon.svg')
    expect(manifest.exports?.['./package.json']).toBe('./package.json')
    expect(manifest.files).toContain('lib')
    expect(manifest.files).toContain('cordis.patch.yml')
    expect(manifest.files).toContain('README.md')
    expect(manifest.files).toContain('locale/*.json')
    expect(manifest.files).toContain('locale/chatgpt/*.json')
    expect(manifest.files).toContain('icon.svg')
    expect(manifest.files).toContain('chatgpt-icon.svg')
    expect(manifest.dependencies?.['@deepseek-ai/schemastery']).toBe('~3.21.0')
    expect(manifest.peerDependencies).toBeUndefined()
  })

  test('patch inserts the ChatGPT component row', async () => {
    const text = await readFile(join(pluginDirectory, 'cordis.patch.yml'), 'utf8')
    const parsed = Bun.YAML.parse(text) as { insert?: PatchRow[] }[]
    expect(parsed).toHaveLength(1)
    const rows = parsed[0]?.insert ?? []
    expect(rows).toHaveLength(1)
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
  })

  test('locales provide English titles and descriptions for the bundle and each component', async () => {
    for (const language of ['en', 'ja']) {
      for (const relativePath of [
        `locale/${language}.json`,
        `locale/chatgpt/${language}.json`,
      ]) {
        const locale = await readJson<LocaleFile>(relativePath)
        expect(locale.meta?.description?.trim().length).toBeGreaterThan(0)
        expect(locale.meta?.description).not.toMatch(/<|https?:\/\//)
        if (language === 'en') {
          expect(locale.meta?.title?.trim().length).toBeGreaterThan(0)
          expect(locale.meta?.title).not.toMatch(/<|https?:\/\//)
        } else {
          expect(locale.meta?.title).toBeUndefined()
        }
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

  test('component icon is a distinct 36x36 SVG', async () => {
    const root = await readFile(join(pluginDirectory, 'icon.svg'), 'utf8')
    const icon = await readFile(join(pluginDirectory, 'chatgpt-icon.svg'))
    expect(icon.byteLength).toBeLessThanOrEqual(32 * 1024)
    const text = icon.toString('utf8')
    expect(text).toContain('width="36"')
    expect(text).toContain('height="36"')
    expect(text).toContain('viewBox="0 0 36 36"')
    expect(text.startsWith('<svg')).toBe(true)
    expect(text).not.toMatch(/<(script|style|text|image|foreignObject)\b/i)
    expect(text).not.toBe(root)
  })

  test('README documents ChatGPT, sign-in, install, and limits', async () => {
    const readme = await readFile(join(pluginDirectory, 'README.md'), 'utf8')
    expect(readme).toContain('Sign in with ChatGPT')
    expect(readme).toContain('openai')
    expect(readme).toContain('llm-pi-ai/openai')
    expect(readme).toContain('ChatGPT')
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
    expect(chatgpt.name).toBe('chatgpt')
    const piAi = (await import('@deepseek-ai/dsh-llm-pi-ai')) as any
    const profileKeys = Object.keys(piAi.Config.dict.providers.inner.dict).sort()
    const rowKeys = Object.keys((chatgpt.Config as any).dict).sort()
    expect(rowKeys).toEqual(profileKeys)
    expect(rowKeys).not.toContain('provider')
  })
})
