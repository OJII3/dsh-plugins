import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const PROVIDER_NAME = 'prune-comments-and-docs'
const FALLBACK_NAME = 'prune-comments-and-docs'
const FALLBACK_DESCRIPTION = 'Removes comments and documentation that only restate the code.'
const SKILL_URL = new URL('../assets/prune-comments-and-docs/SKILL.md', import.meta.url)
const SKILL_PATH = fileURLToPath(SKILL_URL)
const RESOURCE_BASE = {
  kind: 'directory',
  path: fileURLToPath(new URL('../assets/prune-comments-and-docs/', import.meta.url)),
}
const INVOCATION = { modelInvocable: true, userInvocable: true }

interface Frontmatter {
  data: Record<string, string>
  body: string
}

interface SkillFields {
  name: string
  description: string
}

interface SkillCandidate extends SkillFields {
  invocation: typeof INVOCATION
  provider: string
  source: string
  resourceBase: typeof RESOURCE_BASE
  path: string
  rank: number
  locator: URL
}

interface SkillContent extends SkillFields {
  invocation: typeof INVOCATION
  provider: string
  source: string
  resourceBase: typeof RESOURCE_BASE
  path: string
  content: string
}

function parseFrontmatter(source: string): Frontmatter {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(source)
  if (match === null) {
    return { data: {}, body: source.trim() }
  }
  const data: Record<string, string> = {}
  for (const line of (match[1] ?? '').split(/\r?\n/)) {
    const field = /^([A-Za-z0-9_-]+):[ \t]*(.*)$/.exec(line)
    if (field === null) continue
    const key = field[1]
    const raw = field[2]
    if (key === undefined || raw === undefined) continue
    let value = raw.trim()
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1)
    }
    if (value !== '') data[key] = value
  }
  return { data, body: source.slice(match[0].length).trim() }
}

function skillFields(data: Record<string, string>): SkillFields {
  return {
    name: data.name ?? FALLBACK_NAME,
    description: data.description ?? FALLBACK_DESCRIPTION,
  }
}

function createCandidate(name: string, description: string): SkillCandidate {
  return {
    name,
    description,
    invocation: INVOCATION,
    provider: PROVIDER_NAME,
    source: 'bundled',
    resourceBase: RESOURCE_BASE,
    path: SKILL_PATH,
    rank: 600,
    locator: SKILL_URL,
  }
}

const provider = {
  name: PROVIDER_NAME,
  async list(): Promise<SkillCandidate[]> {
    let data: Record<string, string> = {}
    try {
      const source = await readFile(SKILL_URL, 'utf8')
      data = parseFrontmatter(source).data
    } catch {
      data = {}
    }
    const { name, description } = skillFields(data)
    return [createCandidate(name, description)]
  },
  async get(): Promise<SkillContent | undefined> {
    let source: string
    try {
      source = await readFile(SKILL_URL, 'utf8')
    } catch (error) {
      if (error !== null && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
        return undefined
      }
      throw error
    }
    const { data, body } = parseFrontmatter(source)
    const { name, description } = skillFields(data)
    return {
      name,
      description,
      invocation: INVOCATION,
      provider: PROVIDER_NAME,
      source: 'bundled',
      resourceBase: RESOURCE_BASE,
      path: SKILL_PATH,
      content: body,
    }
  },
}

export const name = 'prune-comments-and-docs'
export const inject = ['skills']

interface SkillContext {
  skills: {
    registerProvider(factory: () => typeof provider): void
  }
}

export function apply(ctx: SkillContext): void {
  ctx.skills.registerProvider(() => provider)
}
