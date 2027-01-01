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

describe('ChatGPT provider bundle', () => {
  test('manifest declares the bundle patch, locales, icon, and DSH range', async () => {
    const manifest = await readJson<{
      name?: string
      version?: string
      description?: string
      icon?: string
      dsh?: { bundle?: { patch?: string } }
      engines?: { dsh?: string }
      exports?: Record<string, string>
      files?: string[]
    }>('package.json')
    expect(manifest.name).toBe('@ojii3/dsh-plugin-chatgpt')
    expect(manifest.version).toBe('0.1.0')
    expect(manifest.description).toContain('ChatGPT')
    expect(manifest.dsh?.bundle?.patch).toBe('./cordis.patch.yml')
    expect(manifest.engines?.dsh).toBe('^0.4.1-alpha.1')
    expect(manifest.icon).toBe('./icon.svg')
    expect(manifest.exports?.['./cordis.patch.yml']).toBe('./cordis.patch.yml')
    expect(manifest.exports?.['./locale/*.json']).toBe('./locale/*.json')
    expect(manifest.exports?.['./icon']).toBe('./icon.svg')
    expect(manifest.files).toContain('cordis.patch.yml')
    expect(manifest.files).toContain('README.md')
    expect(manifest.files).toContain('locale/*.json')
    expect(manifest.files).toContain('icon.svg')
    expect((manifest as { dependencies?: unknown }).dependencies).toBeUndefined()
    expect((manifest as { peerDependencies?: unknown }).peerDependencies).toBeUndefined()
  })

  test('patch inserts one ChatGPT provider row for the shipped provider-row plugin', async () => {
    const text = await readFile(join(pluginDirectory, 'cordis.patch.yml'), 'utf8')
    const parsed = Bun.YAML.parse(text) as { insert?: PatchRow[] }[]
    expect(parsed).toHaveLength(1)
    const rows = parsed[0]?.insert ?? []
    expect(rows).toHaveLength(1)
    const row = rows[0]
    expect(row?.id).toBe('chatgpt')
    expect(row?.name).toBe('@deepseek-ai/dsh-llm-pi-ai/provider')
    expect(row?.config?.provider).toBe('openai')
    expect(row?.config?.displayName).toBe('ChatGPT')
    const models = row?.config?.models ?? []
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

  test('locales provide titles and descriptions', async () => {
    for (const language of ['en', 'ja', 'zh']) {
      const locale = await readJson<LocaleFile>(`locale/${language}.json`)
      expect(locale.meta?.title?.trim().length).toBeGreaterThan(0)
      expect(locale.meta?.description?.trim().length).toBeGreaterThan(0)
      expect(locale.meta?.title).not.toMatch(/<|https?:\/\//)
      expect(locale.meta?.description).not.toMatch(/<|https?:\/\//)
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

  test('README documents the provider route, sign-in, and limits', async () => {
    const readme = await readFile(join(pluginDirectory, 'README.md'), 'utf8')
    expect(readme).toContain('Sign in with ChatGPT')
    expect(readme).toContain('openai')
    expect(readme).toContain('llm-pi-ai/openai')
    expect(readme).toContain('## Install')
  })
})
