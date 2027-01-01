export const WORKSPACE_HOST_COUNT_FIELD = 'multiHostHubHostCount'

export function workspaceHostCount(view: unknown): number {
  if (view === null || typeof view !== 'object') return 1
  const value = (view as Record<string, unknown>)[WORKSPACE_HOST_COUNT_FIELD]
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 1) return 1
  return Math.floor(value)
}
