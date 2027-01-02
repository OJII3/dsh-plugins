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

interface Component {
  name: string
  libFile: string
  iconFile: string
}

const pluginDirectory = import.meta.dir

const components: Component[] = [
  {
    name: 'prune-comments-and-docs',
    libFile: 'lib/prune-comments-and-docs.js',
    iconFile: 'prune-comments-and-docs-icon.svg',
  },
  {
    name: 'github-actions',
    libFile: 'lib/github-actions.js',
    iconFile: 'github-actions-icon.svg',
  },
  {
    name: 'completion-report',
    libFile: 'lib/completion-report.js',
    iconFile: 'completion-report-icon.svg',
  },
]

async function readJson<T>(relativePath: string): Promise<T> {
  return JSON.parse(await readFile(join(pluginDirectory, relativePath), 'utf8')) as T
}

async function loadProvider(component: Component): Promise<SkillProvider> {
  const plugin = (await import(`./${component.libFile}`)) as unknown as PluginEntry
  expect(plugin.name).toBe(component.name)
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
    expect(manifest.description).toContain('github-actions')
    expect(manifest.description).toContain('completion-report')
    expect(manifest.keywords).toContain('coding')
    expect(manifest.keywords).toContain('utilities')
    expect(manifest.keywords).toContain('prune-comments-and-docs')
    expect(manifest.keywords).toContain('github-actions')
    expect(manifest.keywords).toContain('completion-report')
    expect(manifest.keywords).toContain('github')
    expect(manifest.keywords).toContain('actions')
    expect(manifest.keywords).toContain('ci')
    expect(manifest.keywords).toContain('report')
    expect(manifest.keywords).toContain('completion')
    expect(manifest.dsh?.bundle?.patch).toBe('./cordis.patch.yml')
    expect(manifest.engines?.dsh).toBe('^0.4.1-alpha.1')
    expect(manifest.icon).toBe('./icon.svg')
    expect(manifest.exports?.['./cordis.patch.yml']).toBe('./cordis.patch.yml')
    expect(manifest.exports?.['./locale/*.json']).toBe('./locale/*.json')
    expect(manifest.exports?.['./icon']).toBe('./icon.svg')
    expect(manifest.exports?.['./package.json']).toBe('./package.json')
    expect(manifest.files).toContain('lib')
    expect(manifest.files).toContain('cordis.patch.yml')
    expect(manifest.files).toContain('assets')
    expect(manifest.files).toContain('README.md')
    expect(manifest.files).toContain('locale/*.json')
    expect(manifest.files).toContain('icon.svg')
    for (const component of components) {
      expect(manifest.exports?.[`./${component.name}`]).toBe(`./${component.libFile}`)
      expect(manifest.exports?.[`./${component.name}/locale/*.json`]).toBe(
        `./locale/${component.name}/*.json`,
      )
      expect(manifest.exports?.[`./${component.name}/icon`]).toBe(`./${component.iconFile}`)
      expect(manifest.files).toContain(`locale/${component.name}/*.json`)
      expect(manifest.files).toContain(component.iconFile)
    }
    expect(manifest.peerDependencies).toBeUndefined()
  })

  test('patch inserts all component rows', async () => {
    const text = await readFile(join(pluginDirectory, 'cordis.patch.yml'), 'utf8')
    const parsed = Bun.YAML.parse(text) as { insert?: PatchRow[] }[]
    expect(parsed).toHaveLength(1)
    const rows = parsed[0]?.insert ?? []
    expect(rows).toHaveLength(components.length)
    for (const component of components) {
      const row = rows.find(row => row?.id === component.name)
      expect(row?.name).toBe(`@ojii3/dsh-plugin-coding-utilities/${component.name}`)
    }
  })

  test('locales provide English titles and descriptions for the bundle and components', async () => {
    for (const language of ['en', 'ja']) {
      const relativePaths = [
        `locale/${language}.json`,
        ...components.map(component => `locale/${component.name}/${language}.json`),
      ]
      for (const relativePath of relativePaths) {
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
    expect(bundleLocale.meta?.description).toContain('github-actions')
    expect(bundleLocale.meta?.description).toContain('completion-report')
    expect(existsSync(join(pluginDirectory, 'locale/zh.json'))).toBe(false)
    for (const component of components) {
      expect(existsSync(join(pluginDirectory, `locale/${component.name}/zh.json`))).toBe(false)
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
    const seen = new Set<string>([root])
    for (const component of components) {
      const icon = await readFile(join(pluginDirectory, component.iconFile))
      expect(icon.byteLength).toBeLessThanOrEqual(32 * 1024)
      const text = icon.toString('utf8')
      expect(text).toContain('width="36"')
      expect(text).toContain('height="36"')
      expect(text).toContain('viewBox="0 0 36 36"')
      expect(text.startsWith('<svg')).toBe(true)
      expect(text).not.toMatch(/<(script|style|text|image|foreignObject)\b/i)
      expect(seen.has(text)).toBe(false)
      seen.add(text)
    }
  })

  test('README documents the bundle, migration, install, and components', async () => {
    const readme = await readFile(join(pluginDirectory, 'README.md'), 'utf8')
    expect(readme).toContain('Coding utilities')
    expect(readme).toContain('prune-comments-and-docs')
    expect(readme).toContain('github-actions')
    expect(readme).toContain('completion-report')
    expect(readme).toContain('same `prune-comments-and-docs` skill provider')
    expect(readme).toContain('@ojii3/dsh-plugin-prune-comments-and-docs')
    expect(readme).toContain('Disable and remove the old plugin')
    expect(readme).toContain('Plugins → Add plugin')
    expect(readme).toContain('https://raw.githubusercontent.com/OJII3/dsh-plugins/main/index.json')
    for (const component of components) {
      expect(readme).toContain(`/${component.name}`)
      expect(readme).toContain(`@ojii3/dsh-plugin-coding-utilities/${component.name}`)
    }
  })
})

for (const component of components) {
  const assetsDir = resolve(pluginDirectory, `assets/${component.name}`)
  const assetPath = resolve(assetsDir, 'SKILL.md')

  test(`${component.name} lists the bundled skill from assets/${component.name}/SKILL.md`, async () => {
    const provider = await loadProvider(component)
    expect(provider.name).toBe(component.name)
    const candidates = await provider.list()
    expect(candidates).toHaveLength(1)
    const candidate = candidates[0]!
    const source = await readFile(assetPath, 'utf8')
    expect(candidate.name).toBe(component.name)
    expect(source).toContain(`name: ${candidate.name}`)
    expect(candidate.description).not.toBe('')
    expect(source).toContain(`description: ${candidate.description}`)
    expect(candidate.provider).toBe(component.name)
    expect(candidate.source).toBe('bundled')
    expect(candidate.rank).toBe(600)
    expect(candidate.path).toBe(assetPath)
    expect(existsSync(candidate.path)).toBe(true)
    expect(statSync(candidate.path).isFile()).toBe(true)
    expect(resolve(candidate.resourceBase.path)).toBe(assetsDir)
    expect(existsSync(candidate.resourceBase.path)).toBe(true)
    expect(statSync(candidate.resourceBase.path).isDirectory()).toBe(true)
  })

  test(`${component.name} returns skill content without frontmatter`, async () => {
    const provider = await loadProvider(component)
    const content = await provider.get()
    if (content === undefined) throw new Error('skill content is missing')
    const source = await readFile(assetPath, 'utf8')
    const body = source.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, '').trim()
    expect(content.content).toBe(body)
    expect(content.content.startsWith('---')).toBe(false)
    expect(content.name).toBe(component.name)
    expect(content.provider).toBe(component.name)
    expect(content.source).toBe('bundled')
    expect(content.path).toBe(assetPath)
    expect(resolve(content.resourceBase.path)).toBe(assetsDir)
  })
}
