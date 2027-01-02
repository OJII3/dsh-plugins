import { describe, expect, test } from 'bun:test'
import { existsSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

interface SkillCandidate {
  name: string
  description: string
  provider: string
  source: string
  path: string
  rank: number
  locator: URL
  resourceBase: { kind: string; path: string }
}

interface SkillContent {
  name: string
  description: string
  provider: string
  source: string
  path: string
  content: string
  resourceBase: { kind: string; path: string }
}

interface SkillProvider {
  name: string
  list(): Promise<SkillCandidate[]>
  get(): Promise<SkillContent | undefined>
}

interface PluginEntry {
  name: string
  inject: string[]
  apply(ctx: { skills: { registerProvider(factory: () => SkillProvider): void } }): void
}

interface PatchRow {
  id?: string
  name?: string
}

interface LocaleFile {
  meta?: { title?: string; description?: string }
}

const pluginDirectory = import.meta.dir
const assetsDir = resolve(pluginDirectory, 'assets/prune-comments-and-docs')
const assetPath = resolve(assetsDir, 'SKILL.md')

async function readJson<T>(relativePath: string): Promise<T> {
  return JSON.parse(await readFile(join(pluginDirectory, relativePath), 'utf8')) as T
}

async function loadProvider(): Promise<SkillProvider> {
  const plugin = (await import('./lib/prune-comments-and-docs.js')) as unknown as PluginEntry
  expect(plugin.name).toBe('prune-comments-and-docs')
  expect(plugin.inject).toEqual(['skills'])
  const factories: Array<() => SkillProvider> = []
  plugin.apply({
    skills: {
      registerProvider(factory) {
        factories.push(factory)
      },
    },
  })
  expect(factories).toHaveLength(1)
  return factories[0]!()
}

describe('Coding utilities bundle', () => {
  test('manifest declares the bundle patch, locales, icons, and DSH range', async () => {
    const manifest = await readJson<{
      name?: string
      version?: string
      description?: string
      keywords?: string[]
      icon?: string
      dsh?: { bundle?: { patch?: string } }
      engines?: { dsh?: string }
      exports?: Record<string, string>
      files?: string[]
      peerDependencies?: unknown
    }>('package.json')
    expect(manifest.name).toBe('@ojii3/dsh-plugin-coding-utilities')
    expect(manifest.version).toBe('0.1.0')
    expect(manifest.description).toContain('coding utilities')
    expect(manifest.description).toContain('prune-comments-and-docs')
    expect(manifest.keywords).toContain('coding')
    expect(manifest.keywords).toContain('utilities')
    expect(manifest.keywords).toContain('prune-comments-and-docs')
    expect(manifest.dsh?.bundle?.patch).toBe('./cordis.patch.yml')
    expect(manifest.engines?.dsh).toBe('^0.4.1-alpha.1')
    expect(manifest.icon).toBe('./icon.svg')
    expect(manifest.exports?.['./prune-comments-and-docs']).toBe('./lib/prune-comments-and-docs.js')
    expect(manifest.exports?.['./cordis.patch.yml']).toBe('./cordis.patch.yml')
    expect(manifest.exports?.['./locale/*.json']).toBe('./locale/*.json')
    expect(manifest.exports?.['./icon']).toBe('./icon.svg')
    expect(manifest.exports?.['./prune-comments-and-docs/locale/*.json']).toBe(
      './locale/prune-comments-and-docs/*.json',
    )
    expect(manifest.exports?.['./prune-comments-and-docs/icon']).toBe('./prune-comments-and-docs-icon.svg')
    expect(manifest.exports?.['./package.json']).toBe('./package.json')
    expect(manifest.files).toContain('lib')
    expect(manifest.files).toContain('cordis.patch.yml')
    expect(manifest.files).toContain('assets')
    expect(manifest.files).toContain('README.md')
    expect(manifest.files).toContain('locale/*.json')
    expect(manifest.files).toContain('locale/prune-comments-and-docs/*.json')
    expect(manifest.files).toContain('icon.svg')
    expect(manifest.files).toContain('prune-comments-and-docs-icon.svg')
    expect(manifest.peerDependencies).toBeUndefined()
  })

  test('patch inserts the prune-comments-and-docs component row', async () => {
    const text = await readFile(join(pluginDirectory, 'cordis.patch.yml'), 'utf8')
    const parsed = Bun.YAML.parse(text) as { insert?: PatchRow[] }[]
    expect(parsed).toHaveLength(1)
    const rows = parsed[0]?.insert ?? []
    expect(rows).toHaveLength(1)
    const row = rows.find(row => row?.id === 'prune-comments-and-docs')
    expect(row?.name).toBe('@ojii3/dsh-plugin-coding-utilities/prune-comments-and-docs')
  })

  test('locales provide English titles and descriptions for the bundle and component', async () => {
    for (const language of ['en', 'ja']) {
      for (const relativePath of [
        `locale/${language}.json`,
        `locale/prune-comments-and-docs/${language}.json`,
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
    const bundleLocale = await readJson<LocaleFile>('locale/en.json')
    expect(bundleLocale.meta?.title).toContain('Coding utilities')
    expect(bundleLocale.meta?.description).toContain('prune-comments-and-docs')
    expect(existsSync(join(pluginDirectory, 'locale/zh.json'))).toBe(false)
    expect(existsSync(join(pluginDirectory, 'locale/prune-comments-and-docs/zh.json'))).toBe(false)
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
    const icon = await readFile(join(pluginDirectory, 'prune-comments-and-docs-icon.svg'))
    expect(icon.byteLength).toBeLessThanOrEqual(32 * 1024)
    const text = icon.toString('utf8')
    expect(text).toContain('width="36"')
    expect(text).toContain('height="36"')
    expect(text).toContain('viewBox="0 0 36 36"')
    expect(text.startsWith('<svg')).toBe(true)
    expect(text).not.toMatch(/<(script|style|text|image|foreignObject)\b/i)
    expect(text).not.toBe(root)
  })

  test('README documents the bundle, migration, and install', async () => {
    const readme = await readFile(join(pluginDirectory, 'README.md'), 'utf8')
    expect(readme).toContain('Coding utilities')
    expect(readme).toContain('prune-comments-and-docs')
    expect(readme).toContain('same `prune-comments-and-docs` skill provider')
    expect(readme).toContain('@ojii3/dsh-plugin-prune-comments-and-docs')
    expect(readme).toContain('Disable and remove the old plugin')
    expect(readme).toContain('Plugins → Add plugin')
    expect(readme).toContain('https://raw.githubusercontent.com/OJII3/dsh-plugins/main/index.json')
  })
})

test('lists the bundled skill from assets/prune-comments-and-docs/SKILL.md', async () => {
  const provider = await loadProvider()
  expect(provider.name).toBe('prune-comments-and-docs')
  const candidates = await provider.list()
  expect(candidates).toHaveLength(1)
  const candidate = candidates[0]!
  const source = await readFile(assetPath, 'utf8')
  expect(candidate.name).toBe('prune-comments-and-docs')
  expect(source).toContain(`name: ${candidate.name}`)
  expect(candidate.description).not.toBe('')
  expect(source).toContain(`description: ${candidate.description}`)
  expect(candidate.path).toBe(assetPath)
  expect(existsSync(candidate.path)).toBe(true)
  expect(statSync(candidate.path).isFile()).toBe(true)
  expect(resolve(candidate.resourceBase.path)).toBe(assetsDir)
  expect(existsSync(candidate.resourceBase.path)).toBe(true)
  expect(statSync(candidate.resourceBase.path).isDirectory()).toBe(true)
})

test('returns skill content without frontmatter', async () => {
  const provider = await loadProvider()
  const content = await provider.get()
  if (content === undefined) throw new Error('skill content is missing')
  const source = await readFile(assetPath, 'utf8')
  const body = source.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, '').trim()
  expect(content.content).toBe(body)
  expect(content.content.startsWith('---')).toBe(false)
  expect(content.name).toBe('prune-comments-and-docs')
  expect(content.path).toBe(assetPath)
  expect(resolve(content.resourceBase.path)).toBe(assetsDir)
})
