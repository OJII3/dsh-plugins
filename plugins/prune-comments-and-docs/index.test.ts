import { expect, test } from 'bun:test'
import { existsSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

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

const assetsDir = resolve(import.meta.dir, 'assets')
const assetPath = resolve(assetsDir, 'SKILL.md')

async function loadProvider(): Promise<SkillProvider> {
  const plugin = (await import('./lib/index.js')) as unknown as PluginEntry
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

test('lists the bundled skill from assets/SKILL.md', async () => {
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
