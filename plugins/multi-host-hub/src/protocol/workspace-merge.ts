export const WORKSPACE_HOST_COUNT_FIELD = 'multiHostHubHostCount'

export function workspaceHostCount(view: unknown): number {
  if (view === null || typeof view !== 'object') return 1
  const value = (view as Record<string, unknown>)[WORKSPACE_HOST_COUNT_FIELD]
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 1) return 1
  return Math.floor(value)
}

export const WORKSPACE_MEMBER_IDS_FIELD = 'multiHostHubWorkspaceIds'

export function workspaceMemberIds(view: unknown): string[] {
  if (view === null || typeof view !== 'object') return []
  const value = (view as Record<string, unknown>)[WORKSPACE_MEMBER_IDS_FIELD]
  if (!Array.isArray(value)) return []
  const ids: string[] = []
  for (const id of value) {
    if (typeof id !== 'string' || id === '') continue
    if (ids.includes(id)) continue
    ids.push(id)
  }
  return ids
}
