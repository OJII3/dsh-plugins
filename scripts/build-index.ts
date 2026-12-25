import { execFileSync } from 'node:child_process'
import type { Dirent } from 'node:fs'
import { readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { extname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

interface IndexVersion {
  version: string
  publishTimestamp: number
  source: {
    type: 'git'
    url: string
    commit: string
    path: string
  }
  engines?: { dsh: string }
}

interface IndexPlugin {
  name: string
  title?: Record<string, string>
  description: Record<string, string>
  icon?: string
  author: string
  homepage: string
  repository: { url: string; directory: string }
  metadata?: { keywords: string[] }
  versions: IndexVersion[]
}

interface Index {
  format: 1
  title: Record<string, string>
  plugins: IndexPlugin[]
}

interface LocaleData {
  titles: Map<string, string>
  descriptions: Map<string, string>
}

interface PluginRevision {
  commit: string
  timestamp: number
}

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const PLUGINS_DIR = join(ROOT, 'plugins')
const AUTHOR = 'OJII3'
const HOMEPAGE_BRANCH = 'main'
const MAX_INLINE_ICON_BYTES = 32 * 1024
const LANGUAGE_ID = /^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/u
const ICON_MIME_TYPES: Record<string, string> = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    if ('stderr' in error) {
      const stderr = String((error as { stderr?: unknown }).stderr ?? '').trim()
      if (stderr !== '') return stderr
    }
    return error.message
  }
  return String(error)
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  )
}

function git(args: string[]): string {
  try {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim()
  } catch (error) {
    throw new Error(`git ${args.join(' ')} failed: ${errorMessage(error)}`)
  }
}

function gitHasPathAtRevision(revision: string, path: string): boolean {
  try {
    execFileSync('git', ['cat-file', '-e', `${revision}:${path}`], { cwd: ROOT, stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

function normalizeRepositoryUrl(raw: string): string {
  const value = raw.trim()
  let url: string
  if (value.startsWith('git@')) {
    const match = /^git@([^:/]+):(.+)$/.exec(value)
    if (match === null || match[1] === undefined || match[2] === undefined) {
      throw new Error(`Unsupported git remote URL: ${raw}`)
    }
    url = `https://${match[1]}/${match[2].replace(/^\/+/, '')}`
  } else if (value.startsWith('ssh://')) {
    let parsed: URL
    try {
      parsed = new URL(value)
    } catch {
      throw new Error(`Invalid git remote URL: ${raw}`)
    }
    if (parsed.protocol !== 'ssh:' || parsed.hostname === '') {
      throw new Error(`Unsupported git remote URL: ${raw}`)
    }
    url = `https://${parsed.hostname}${parsed.pathname}`
  } else if (value.startsWith('git+https://')) {
    url = `https://${value.slice('git+https://'.length)}`
  } else if (value.startsWith('https://')) {
    url = value
  } else if (value.startsWith('http://')) {
    url = `https://${value.slice('http://'.length)}`
  } else {
    throw new Error(`Unsupported git remote URL scheme: ${raw}`)
  }
  const normalized = url.replace(/\.git\/*$/, '').replace(/\/+$/, '')
  let finalUrl: URL
  try {
    finalUrl = new URL(normalized)
  } catch {
    throw new Error(`Invalid git remote URL: ${raw}`)
  }
  if (finalUrl.protocol !== 'https:' && finalUrl.protocol !== 'http:') {
    throw new Error(`Git remote URL must resolve to https or http: ${raw}`)
  }
  if (finalUrl.username !== '' || finalUrl.password !== '') {
    throw new Error(`Git remote URL must not contain credentials: ${raw}`)
  }
  if (finalUrl.search !== '' || finalUrl.hash !== '') {
    throw new Error(`Git remote URL must not contain a query or fragment: ${raw}`)
  }
  return finalUrl.href.replace(/\/+$/, '')
}

async function readJsonObject(path: string, label: string): Promise<Record<string, unknown>> {
  let parsed: unknown
  try {
    parsed = JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    throw new Error(`${label} is not valid JSON: ${errorMessage(error)}`)
  }
  if (!isRecord(parsed)) throw new Error(`${label} must contain a JSON object`)
  return parsed
}

function requireString(record: Record<string, unknown>, key: string, pluginPath: string): string {
  const value = record[key]
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`Plugin ${pluginPath} is missing ${key}`)
  }
  return value.trim()
}

function readOptionalString(record: Record<string, unknown>, key: string, pluginPath: string): string | undefined {
  const value = record[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new Error(`Plugin ${pluginPath} has an invalid ${key} field`)
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

function readKeywords(value: unknown, pluginPath: string): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error(`Plugin ${pluginPath} keywords must be an array of strings`)
  const keywords: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') throw new Error(`Plugin ${pluginPath} keywords must be an array of strings`)
    const keyword = item.trim()
    if (keyword !== '') keywords.push(keyword)
  }
  return keywords
}

function readEnginesDsh(value: unknown, pluginPath: string): string | undefined {
  if (value === undefined) return undefined
  if (!isRecord(value)) throw new Error(`Plugin ${pluginPath} has an invalid engines field`)
  const dsh = value.dsh
  if (dsh === undefined) return undefined
  if (typeof dsh !== 'string' || dsh.trim() === '') {
    throw new Error(`Plugin ${pluginPath} has an invalid engines.dsh range`)
  }
  return dsh.trim()
}

function resolveInside(directory: string, target: string, label: string): string {
  const root = resolve(directory)
  const resolved = resolve(root, target)
  const relativePath = relative(root, resolved)
  if (relativePath === '' || relativePath.startsWith('..') || isAbsolute(relativePath)) {
    throw new Error(`${label} must stay inside ${directory}: ${target}`)
  }
  return resolved
}

function localizedText(values: Map<string, string>): Record<string, string> | undefined {
  if (values.size === 0) return undefined
  const entries = [...values.entries()].sort(([left], [right]) => {
    if (left === 'en') return -1
    if (right === 'en') return 1
    return left.localeCompare(right)
  })
  const result: Record<string, string> = {}
  for (const [language, value] of entries) {
    if (value.trim() !== '') result[language] = value.trim()
  }
  if (result.en === undefined) return undefined
  return result
}

async function readLocales(directory: string, pluginPath: string): Promise<LocaleData> {
  const titles = new Map<string, string>()
  const descriptions = new Map<string, string>()
  const localeDirectory = join(directory, 'locale')
  let entries: Dirent[]
  try {
    entries = await readdir(localeDirectory, { withFileTypes: true })
  } catch (error) {
    if (isNotFound(error)) return { titles, descriptions }
    throw error
  }
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => entry.name)
    .sort()
  for (const file of files) {
    const language = file.slice(0, -'.json'.length)
    if (!LANGUAGE_ID.test(language)) {
      throw new Error(`Plugin ${pluginPath} has an invalid locale language id in locale/${file}`)
    }
    const parsed = await readJsonObject(join(localeDirectory, file), `Plugin ${pluginPath} locale/${file}`)
    const meta = parsed.meta
    if (meta === undefined) continue
    if (!isRecord(meta)) throw new Error(`Plugin ${pluginPath} locale/${file} meta must be an object`)
    const title = meta.title
    if (title !== undefined) {
      if (typeof title !== 'string') {
        throw new Error(`Plugin ${pluginPath} locale/${file} meta.title must be a string`)
      }
      if (title.trim() !== '') titles.set(language, title.trim())
    }
    const description = meta.description
    if (description !== undefined) {
      if (typeof description !== 'string') {
        throw new Error(`Plugin ${pluginPath} locale/${file} meta.description must be a string`)
      }
      if (description.trim() !== '') descriptions.set(language, description.trim())
    }
  }
  return { titles, descriptions }
}

function readDeclaredIconPath(
  manifest: Record<string, unknown>,
  pluginPath: string,
): { path: string; declared: boolean } {
  const icon = manifest.icon
  if (icon !== undefined) {
    if (typeof icon !== 'string' || icon.trim() === '') {
      throw new Error(`Plugin ${pluginPath} has an invalid package.json icon path`)
    }
    return { path: icon, declared: true }
  }
  const exportsField = manifest.exports
  if (isRecord(exportsField)) {
    const iconExport = exportsField['./icon']
    if (iconExport !== undefined) {
      if (typeof iconExport === 'string' && iconExport.trim() !== '') {
        return { path: iconExport, declared: true }
      }
      if (isRecord(iconExport) && typeof iconExport.default === 'string' && iconExport.default.trim() !== '') {
        return { path: iconExport.default, declared: true }
      }
      throw new Error(`Plugin ${pluginPath} has an invalid exports["./icon"] path`)
    }
  }
  return { path: 'icon.svg', declared: false }
}

async function readIcon(
  manifest: Record<string, unknown>,
  directory: string,
  pluginPath: string,
): Promise<string | undefined> {
  const { path: iconPath, declared } = readDeclaredIconPath(manifest, pluginPath)
  const resolvedPath = resolveInside(directory, iconPath, `Plugin ${pluginPath} icon path`)
  let bytes: Buffer
  try {
    bytes = await readFile(resolvedPath)
  } catch (error) {
    if (isNotFound(error)) {
      if (declared) throw new Error(`Plugin ${pluginPath} declares icon ${iconPath} but the file is missing`)
      return undefined
    }
    throw new Error(`Plugin ${pluginPath} could not read icon ${iconPath}: ${errorMessage(error)}`)
  }
  const extension = extname(resolvedPath).toLowerCase()
  const mimeType = ICON_MIME_TYPES[extension]
  if (mimeType === undefined) {
    throw new Error(`Plugin ${pluginPath} has an unsupported icon type: ${iconPath}`)
  }
  if (bytes.length > MAX_INLINE_ICON_BYTES) {
    throw new Error(`Plugin ${pluginPath} icon ${iconPath} exceeds 32 KiB`)
  }
  return `data:${mimeType};base64,${bytes.toString('base64')}`
}

function readPatchPath(bundle: Record<string, unknown>, pluginPath: string): string {
  const patch = bundle.patch
  if (typeof patch !== 'string' || patch.trim() === '') {
    throw new Error(`Plugin ${pluginPath} has an invalid dsh.bundle.patch path`)
  }
  return patch
}

async function checkPatchFile(directory: string, patch: string, pluginPath: string): Promise<void> {
  const patchPath = resolveInside(directory, patch, `Plugin ${pluginPath} dsh.bundle.patch`)
  try {
    const stats = await stat(patchPath)
    if (!stats.isFile()) throw new Error(`Plugin ${pluginPath} dsh.bundle.patch is not a file: ${patch}`)
  } catch (error) {
    if (isNotFound(error)) {
      throw new Error(`Plugin ${pluginPath} is missing its dsh.bundle.patch file: ${patch}`)
    }
    throw error
  }
}

function readPluginRevision(pluginPath: string): PluginRevision {
  const raw = git(['log', '-1', '--format=%H%n%ct', '--', pluginPath])
  if (raw === '') throw new Error(`Plugin directory ${pluginPath} has no commit`)
  const [commit, timestampRaw] = raw.split('\n')
  if (commit === undefined || !/^[0-9a-f]{40}$/.test(commit)) {
    throw new Error(`Plugin directory ${pluginPath} has an invalid commit: ${commit ?? ''}`)
  }
  if (timestampRaw === undefined || !/^\d+$/.test(timestampRaw)) {
    throw new Error(`Plugin directory ${pluginPath} has no commit timestamp`)
  }
  const timestamp = Number.parseInt(timestampRaw, 10)
  if (!Number.isSafeInteger(timestamp) || timestamp < 0) {
    throw new Error(`Plugin directory ${pluginPath} has an invalid commit timestamp: ${timestampRaw}`)
  }
  return { commit, timestamp }
}

function checkPluginAtHead(pluginPath: string): void {
  const status = git(['status', '--porcelain', '--', pluginPath])
  if (status !== '') {
    throw new Error(`Plugin directory ${pluginPath} has uncommitted or untracked changes:\n${status}`)
  }
  if (!gitHasPathAtRevision('HEAD', `${pluginPath}/package.json`)) {
    throw new Error(`Plugin directory ${pluginPath} is not present at HEAD; commit it before generating the index`)
  }
}

async function buildPlugin(
  directoryName: string,
  repositoryUrl: string,
): Promise<IndexPlugin | undefined> {
  const pluginPath = `plugins/${directoryName}`
  const directory = join(PLUGINS_DIR, directoryName)
  const manifest = await readJsonObject(join(directory, 'package.json'), `Plugin ${pluginPath} package.json`)
  if (manifest.private !== undefined && typeof manifest.private !== 'boolean') {
    throw new Error(`Plugin ${pluginPath} has an invalid private field`)
  }
  if (manifest.private === true) return undefined
  const dsh = manifest.dsh
  if (dsh === undefined) return undefined
  if (!isRecord(dsh)) throw new Error(`Plugin ${pluginPath} has an invalid dsh field`)
  const bundle = dsh.bundle
  if (bundle === undefined) return undefined
  if (!isRecord(bundle)) throw new Error(`Plugin ${pluginPath} has an invalid dsh.bundle field`)
  if (bundle.patch === undefined) return undefined
  const patch = readPatchPath(bundle, pluginPath)

  checkPluginAtHead(pluginPath)
  const revision = readPluginRevision(pluginPath)
  if (!gitHasPathAtRevision(revision.commit, `${pluginPath}/package.json`)) {
    throw new Error(`Plugin directory ${pluginPath} is not present at commit ${revision.commit}`)
  }
  await checkPatchFile(directory, patch, pluginPath)

  const name = requireString(manifest, 'name', pluginPath)
  const version = requireString(manifest, 'version', pluginPath)
  const description = readOptionalString(manifest, 'description', pluginPath)
  const keywords = readKeywords(manifest.keywords, pluginPath)
  const enginesDsh = readEnginesDsh(manifest.engines, pluginPath)
  const icon = await readIcon(manifest, directory, pluginPath)
  const { titles, descriptions } = await readLocales(directory, pluginPath)

  const enDescription = descriptions.get('en') ?? description
  if (enDescription === undefined || enDescription.trim() === '') {
    throw new Error(`Plugin ${pluginPath} has no English description`)
  }
  descriptions.set('en', enDescription.trim())
  const localizedDescriptions = localizedText(descriptions)
  if (localizedDescriptions === undefined) {
    throw new Error(`Plugin ${pluginPath} has no English description`)
  }
  const localizedTitles = localizedText(titles)

  const versionEntry: IndexVersion = {
    version,
    publishTimestamp: revision.timestamp,
    source: {
      type: 'git',
      url: repositoryUrl,
      commit: revision.commit,
      path: pluginPath,
    },
  }
  if (enginesDsh !== undefined) versionEntry.engines = { dsh: enginesDsh }

  return {
    name,
    ...(localizedTitles === undefined ? {} : { title: localizedTitles }),
    description: localizedDescriptions,
    ...(icon === undefined ? {} : { icon }),
    author: AUTHOR,
    homepage: `${repositoryUrl}/tree/${HOMEPAGE_BRANCH}/${pluginPath}#readme`,
    repository: { url: repositoryUrl, directory: pluginPath },
    ...(keywords.length === 0 ? {} : { metadata: { keywords } }),
    versions: [versionEntry],
  }
}

async function main(): Promise<void> {
  const repositoryUrl = normalizeRepositoryUrl(git(['remote', 'get-url', 'origin']))
  const entries = await readdir(PLUGINS_DIR, { withFileTypes: true })
  const directoryNames = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
  const plugins: IndexPlugin[] = []
  const names = new Map<string, string>()
  for (const directoryName of directoryNames) {
    const plugin = await buildPlugin(directoryName, repositoryUrl)
    if (plugin === undefined) continue
    const existing = names.get(plugin.name)
    if (existing !== undefined) {
      throw new Error(`Duplicate plugin name ${plugin.name} in plugins/${existing} and plugins/${directoryName}`)
    }
    names.set(plugin.name, directoryName)
    plugins.push(plugin)
  }
  const index: Index = {
    format: 1,
    title: { en: 'OJII3 DSH plugins', ja: 'OJII3 の DSH プラグイン' },
    plugins,
  }
  await writeFile(join(ROOT, 'index.json'), `${JSON.stringify(index, null, 2)}\n`, 'utf8')
}

await main()
