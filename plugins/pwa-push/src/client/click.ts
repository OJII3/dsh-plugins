/** Notification clicks, launch hashes, and foreground-Session visibility queries. */

import { isRecord, virtualSessionId } from '../shared.ts'

interface SessionRow {
  id?: string
  retainedBy?: { mainView?: number }
}

interface SessionListSnapshot {
  readonly byId?: Readonly<Record<string, SessionRow>>
}

interface SessionsAccess {
  list: {
    getSnapshot(): SessionListSnapshot | undefined
    subscribe(listener: () => void): () => void
  }
  binding?(sessionId: string): { session: { getSnapshot(): { openState?: string } } } | undefined
}

export interface NotificationClickDeps {
  sessions: SessionsAccess
  openSession(sessionId: string): void
  getHostIds(): Promise<string[]>
}

const NOTIFICATION_OPEN_EVENT = 'dsh:session-notification'
const VISIBILITY_QUERY_EVENT = 'dsh:session-visibility-query'
const VISIBILITY_RESPONSE_EVENT = 'dsh:session-visibility'
const OPEN_TIMEOUT_MS = 20_000

function sessionIdFromMessage(data: unknown): string | undefined {
  if (!isRecord(data) || data.type !== NOTIFICATION_OPEN_EVENT) return undefined
  return typeof data.sessionId === 'string' && data.sessionId !== '' ? data.sessionId : undefined
}

function takeSessionFromHash(target: Window): string | undefined {
  try {
    const hash = target.location.hash.startsWith('#') ? target.location.hash.slice(1) : target.location.hash
    if (hash === '') return undefined
    const params = new URLSearchParams(hash)
    const raw = params.get('session')
    if (raw === null || raw === '') return undefined
    params.delete('session')
    const url = new URL(target.location.href)
    url.hash = params.toString() === '' ? '' : `#${params.toString()}`
    target.history.replaceState(target.history.state, '', url.href)
    return raw
  } catch {
    return undefined
  }
}

/**
 * Build the local and virtual Session ids a notification may refer to.
 * @param sessionId - Session id carried by the notification.
 * @param hostIds - remote host ids managed by the hub.
 * @returns candidate ids in opening order.
 */
export function notificationSessionCandidates(
  sessionId: string,
  hostIds: readonly string[],
): string[] {
  const candidates = [sessionId]
  for (const hostId of hostIds) {
    const virtual = virtualSessionId(hostId, sessionId)
    if (virtual !== '') candidates.push(virtual)
  }
  return candidates
}

/**
 * Open a notification's Session locally or through a hub virtual id.
 * @param target - browser window receiving Service Worker messages.
 * @param deps - session catalog, navigation, and remote host lookup.
 * @returns disposer removing listeners and pending waits.
 */
export function installNotificationClicks(target: Window, deps: NotificationClickDeps): () => void {
  let pendingToken = 0
  let releasePending: (() => void) | undefined

  const tryOpen = (sessionId: string, hostIds: readonly string[]): boolean => {
    let byId: Readonly<Record<string, SessionRow>> | undefined
    try {
      byId = deps.sessions.list.getSnapshot()?.byId
    } catch {
      byId = undefined
    }
    if (byId === undefined) return false
    for (const candidate of notificationSessionCandidates(sessionId, hostIds)) {
      if (!Object.prototype.hasOwnProperty.call(byId, candidate)) continue
      try {
        deps.openSession(candidate)
        return true
      } catch {
        // Try another candidate when this one cannot be opened.
      }
    }
    return false
  }

  const open = (sessionId: string): void => {
    const token = ++pendingToken
    releasePending?.()
    releasePending = undefined
    void (async () => {
      let hostIds = await deps.getHostIds()
      if (token !== pendingToken) return
      if (tryOpen(sessionId, hostIds)) return
      let hostRefresh: ReturnType<typeof setTimeout> | undefined
      let timeout: ReturnType<typeof setTimeout> | undefined
      let stop: (() => void) | undefined
      const finish = (): void => {
        if (token === pendingToken) releasePending = undefined
        if (hostRefresh !== undefined) clearTimeout(hostRefresh)
        if (timeout !== undefined) clearTimeout(timeout)
        stop?.()
        stop = undefined
      }
      releasePending = finish
      try {
        stop = deps.sessions.list.subscribe(() => {
          if (token !== pendingToken) return
          if (tryOpen(sessionId, hostIds)) finish()
        })
      } catch {
        stop = undefined
      }
      if (hostIds.length === 0) {
        hostRefresh = setTimeout(() => {
          if (token !== pendingToken) return
          void deps.getHostIds().then((next) => {
            if (token !== pendingToken) return
            hostIds = next
            if (tryOpen(sessionId, hostIds)) finish()
          }, () => {})
        }, 2_000)
      }
      timeout = setTimeout(finish, OPEN_TIMEOUT_MS)
    })()
  }

  const launched = takeSessionFromHash(target)
  if (launched !== undefined) open(launched)

  const container = (target.navigator as Navigator & { serviceWorker?: ServiceWorkerContainer }).serviceWorker
  const onMessage = (event: MessageEvent): void => {
    const sessionId = sessionIdFromMessage(event.data)
    if (sessionId !== undefined) open(sessionId)
  }
  container?.addEventListener('message', onMessage)
  return () => {
    pendingToken += 1
    releasePending?.()
    releasePending = undefined
    container?.removeEventListener('message', onMessage)
  }
}

/**
 * Answer the root Service Worker's foreground-Session query.
 * @param target - browser window receiving Service Worker messages.
 * @param sessions - Session catalog and bindings for the current main view.
 * @returns disposer removing the message listener.
 */
export function installVisibilityResponder(target: Window, sessions: SessionsAccess): () => void {
  const container = (target.navigator as Navigator & { serviceWorker?: ServiceWorkerContainer }).serviceWorker
  if (container === undefined) return () => {}
  const viewed = (sessionId: string): boolean => {
    if (target.document.visibilityState !== 'visible' || !target.document.hasFocus()) return false
    try {
      const byId = sessions.list.getSnapshot()?.byId ?? {}
      const main = Object.values(byId).find(row => (row?.retainedBy?.mainView ?? 0) > 0)
      if (main?.id !== sessionId) return false
      return sessions.binding?.(sessionId)?.session.getSnapshot().openState === 'open'
    } catch {
      return false
    }
  }
  const onMessage = (event: MessageEvent): void => {
    const data: unknown = event.data
    if (!isRecord(data) || data.type !== VISIBILITY_QUERY_EVENT) return
    if (typeof data.sessionId !== 'string' || data.sessionId === '') return
    const port = event.ports[0]
    if (port === undefined) return
    port.postMessage({
      type: VISIBILITY_RESPONSE_EVENT,
      sessionId: data.sessionId,
      visible: viewed(data.sessionId),
    })
  }
  container.addEventListener('message', onMessage)
  return () => { container.removeEventListener('message', onMessage) }
}
