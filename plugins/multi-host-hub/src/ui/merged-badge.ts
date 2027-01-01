import { workspaceHostCount } from '../protocol/workspace-merge.js'

export const MERGED_BADGE_STYLE_ATTRIBUTE = 'data-dsh-multi-host-hub-merged-badge'

interface MergedBadgeEntry {
  workspaceId: string
  hostCount: number
}

interface WorkspaceListLike {
  getSnapshot?: () => unknown
  subscribe?: (listener: () => void) => unknown
}

function snapshotItems(snapshot: unknown): unknown[] {
  if (Array.isArray(snapshot)) return snapshot
  if (snapshot !== null && typeof snapshot === 'object') {
    const items = (snapshot as { items?: unknown }).items
    if (Array.isArray(items)) return items
  }
  return []
}

export function mergedWorkspaceBadgeEntries(snapshot: unknown): MergedBadgeEntry[] {
  const entries: MergedBadgeEntry[] = []
  for (const item of snapshotItems(snapshot)) {
    if (item === null || typeof item !== 'object') continue
    const view = item as Record<string, unknown>
    if (typeof view.workspaceId !== 'string' || view.workspaceId === '') continue
    const hostCount = workspaceHostCount(view)
    if (hostCount <= 1) continue
    entries.push({ workspaceId: view.workspaceId, hostCount })
  }
  return entries
}

export function escapeCssAttributeValue(value: string): string {
  let escaped = ''
  for (const char of value) {
    if (char === '\\') escaped += '\\\\'
    else if (char === '"') escaped += '\\"'
    else if (char === '\n') escaped += '\\a '
    else if (char === '\r') escaped += '\\d '
    else if (char === '\f') escaped += '\\c '
    else if (char === '\0') escaped += '\\fffd '
    else escaped += char
  }
  return escaped
}

export function mergedWorkspaceBadgeCss(snapshot: unknown): string {
  const entries = mergedWorkspaceBadgeEntries(snapshot)
  if (entries.length === 0) return ''
  const rules: string[] = []
  for (const { workspaceId, hostCount } of entries) {
    const row = `[data-row-key="workspace:${escapeCssAttributeValue(workspaceId)}"]`
    const projectText = `${row} > span:nth-child(3)`
    rules.push(`${projectText} {
  flex-direction: row;
  align-items: center;
  gap: 6px;
}`)
    rules.push(`${projectText}::after {
  content: "${hostCount}";
  flex: none;
  box-sizing: border-box;
  min-width: 16px;
  padding: 0 4px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-tertiary);
  font-size: 10px;
  line-height: 16px;
  font-variant-numeric: tabular-nums;
  text-align: center;
}`)
  }
  return rules.join('\n')
}

export function installMergedWorkspaceBadges(workspaces: unknown): () => void {
  if (typeof document === 'undefined') return () => {}
  const list = workspaces !== null && typeof workspaces === 'object'
    ? (workspaces as { list?: unknown }).list
    : undefined
  if (list === null || typeof list !== 'object') return () => {}
  const workspaceList = list as WorkspaceListLike
  if (typeof workspaceList.getSnapshot !== 'function') return () => {}
  const doc = document
  const parent = doc.head ?? doc.documentElement
  if (parent === null || parent === undefined || typeof doc.createElement !== 'function') return () => {}
  const style = doc.createElement('style')
  style.setAttribute(MERGED_BADGE_STYLE_ATTRIBUTE, '')
  parent.appendChild(style)
  const update = (): void => {
    let snapshot: unknown = null
    try {
      snapshot = workspaceList.getSnapshot?.()
    } catch {
      snapshot = null
    }
    style.textContent = mergedWorkspaceBadgeCss(snapshot)
  }
  let unsubscribe: unknown = null
  if (typeof workspaceList.subscribe === 'function') {
    try {
      unsubscribe = workspaceList.subscribe(update)
    } catch {
      unsubscribe = null
    }
  }
  update()
  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    if (typeof unsubscribe === 'function') {
      try {
        unsubscribe()
      } catch {}
    }
    style.remove()
  }
}
