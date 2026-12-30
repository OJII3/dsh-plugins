import type { Translate } from './locale.js'
import type { RemoteGroup, Session } from './store.js'

export function isObject(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null
}

export function projectLabel(cwd: unknown, t: Translate): string {
  if (typeof cwd !== 'string' || cwd === '') return t('project.noProject')
  const parts = cwd.split(/[\\/]+/).filter(Boolean)
  const last = parts[parts.length - 1]
  return last !== undefined ? last : cwd
}

export function pathBasename(path: unknown): string {
  if (typeof path !== 'string' || path === '') return ''
  const parts = path.split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] ?? ''
}

export function displayTitle(title: unknown, t: Translate): string {
  return typeof title === 'string' && title.trim() !== '' ? title : t('session.untitled')
}

export function errorMessage(error: unknown, t: Translate): string {
  const codes = ['access-required', 'auth-failed', 'timeout', 'unreachable', 'forbidden', 'http', 'protocol', 'remote-error'] as const
  const code = isObject(error) && typeof error.code === 'string' && (codes as readonly string[]).includes(error.code)
    ? error.code as typeof codes[number]
    : 'unreachable'
  const base = t(`error.${code}`)
  const detail = isObject(error) && typeof error.detail === 'string' ? error.detail.trim() : ''
  return detail === '' ? base : `${base} (${detail})`
}

export function workspaceLabel(workspace: any, t: Translate): string {
  const title = workspace && typeof workspace.title === 'string' ? workspace.title.trim() : ''
  if (title === 'default-workspace') return t('workspaces.defaultName')
  if (title !== '') return title
  const base = pathBasename(workspace ? workspace.path : undefined)
  if (base === 'default-workspace') return t('workspaces.defaultName')
  return base !== '' ? base : t('project.noProject')
}

export function compactTime(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return ''
  const date = new Date(value)
  const now = new Date()
  const sameDay = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate()
  try {
    const lang = typeof document !== 'undefined' && document.documentElement && document.documentElement.lang
      ? document.documentElement.lang
      : undefined
    if (sameDay) return new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit', hour12: false }).format(date)
    return new Intl.DateTimeFormat(lang, { month: 'numeric', day: 'numeric' }).format(date)
  } catch {
    const pad = (part: number) => String(part).padStart(2, '0')
    return sameDay ? `${pad(date.getHours())}:${pad(date.getMinutes())}` : `${date.getMonth() + 1}/${date.getDate()}`
  }
}

export function mapValue<T>(map: any, key: string): T | undefined {
  if (map === null || map === undefined) return undefined
  if (typeof map.get === 'function') return map.get(key)
  if (typeof map === 'object') return map[key]
  return undefined
}

export function hostDisplay(hostById: Map<string, any>, item: { hostId: string; hostName?: string; hostUrl?: string }): { name: string; url: string } {
  const host = hostById.get(item.hostId)
  if (host !== undefined && typeof host.name === 'string' && typeof host.url === 'string') {
    return { name: host.name, url: host.url }
  }
  return {
    name: typeof item.hostName === 'string' ? item.hostName : item.hostId,
    url: typeof item.hostUrl === 'string' ? item.hostUrl : '',
  }
}

export function groupRemoteSessions(sessions: Session[], t: Translate): RemoteGroup[] {
  const groups = new Map<string, RemoteGroup>()
  for (const session of sessions) {
    if (!isObject(session) || typeof session.sessionId !== 'string' || typeof session.hostId !== 'string') continue
    const cwd = typeof session.cwd === 'string' && session.cwd !== '' ? session.cwd : null
    const label = projectLabel(cwd, t)
    const key = cwd !== null ? `cwd:${cwd}` : 'no-project'
    let group = groups.get(key)
    if (group === undefined) {
      group = {
        key,
        label,
        cwd,
        sessions: [],
        latest: 0,
      }
      groups.set(key, group)
    }
    group.sessions.push(session)
    const time = typeof session.updatedAt === 'number' && Number.isFinite(session.updatedAt) ? session.updatedAt : 0
    if (time > group.latest) group.latest = time
  }
  const list = [...groups.values()]
  for (const group of list) {
    group.sessions.sort((left, right) => (right.updatedAt || 0) - (left.updatedAt || 0))
  }
  list.sort((left, right) => right.latest - left.latest)
  return list
}

export function readService(ctx: any, name: string): any {
  try {
    if (typeof ctx.get === 'function') {
      const value = ctx.get(name)
      if (value !== undefined && value !== null) return value
    }
  } catch {
    // Fall back to a direct property read.
  }
  return ctx[name]
}

export function documentIsVisible(): boolean {
  if (typeof document === 'undefined') return true
  if (document.visibilityState !== 'visible') return false
  return typeof document.hasFocus === 'function' ? document.hasFocus() : true
}

export function markReadAttemptKey(hostId: string, sessionId: string, fetchedAt: number | null): string {
  return `${hostId}:${sessionId}:${fetchedAt === null ? 'null' : String(fetchedAt)}`
}
