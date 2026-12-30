import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import { virtualSessionId } from '../virtual-session.js'
import { postSessionAction } from './api.js'
import { HubIcon } from './icons.js'
import { PANEL_ID, NS, REMOTE_PANEL_ID, en, ja, zh } from './locale.js'
import { HubPage } from './management.js'
import { RemoteSessionPanel } from './fallback/session.js'
import { WorkspaceSidebar } from './fallback/sidebar.js'
import { createHubStore } from './store.js'
import { probeTransport, transportAvailable } from './transport.js'
import { isObject, markReadAttemptKey, readService } from './util.js'

export { applyTranscriptEvent, applyTranscriptFrame, panelErrorMessage } from './fallback/session.js'

export const inject = ['slots', 'locale', 'layout', 'uiWorkspace', 'workspaces', 'uiSession', 'uiSession:sessionStatus', 'sessions']

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, ja, zh }), 'multi-host-hub: dictionaries')
  const t = ctx.locale.bind(NS)
  const hubStore = createHubStore()
  const uiWorkspace = readService(ctx, 'uiWorkspace')
  const workspaces = readService(ctx, 'workspaces')
  const sessions = readService(ctx, 'sessions')
  const refreshSessions = () => {
    if (sessions === undefined || sessions === null || typeof sessions.refresh !== 'function') return undefined
    try {
      return sessions.refresh()
    } catch {
      return undefined
    }
  }
  const markReadAttempts = new Map<string, string>()
  const markReadInFlight = new Map<string, Promise<void>>()
  const refreshHubQuietly = (): void => {
    if (!hubStore || typeof hubStore.refresh !== 'function') return
    try {
      const pending = hubStore.refresh(true)
      if (pending !== null && pending !== undefined && typeof pending.catch === 'function') pending.catch(() => {})
    } catch {
      // Aggregate refresh is best effort.
    }
  }
  const markRemoteRead = (hostId: string, sessionId: string, refresh = false, attemptKey?: string): void => {
    if (typeof hostId !== 'string' || hostId === '' || typeof sessionId !== 'string' || sessionId === '') return
    const sessionKey = `${hostId}:${sessionId}`
    const existing = markReadInFlight.get(sessionKey)
    if (attemptKey !== undefined && markReadAttempts.get(sessionKey) === attemptKey) {
      if (refresh === true) {
        if (existing !== undefined) void existing.then(refreshHubQuietly)
        else refreshHubQuietly()
      }
      return
    }
    if (existing !== undefined) {
      if (refresh === true) void existing.then(refreshHubQuietly)
      return
    }
    if (attemptKey !== undefined) markReadAttempts.set(sessionKey, attemptKey)
    let task: Promise<void> | null = null
    task = (async () => {
      try {
        const result = await postSessionAction(hostId, sessionId, 'markRead')
        if (result.ok && isObject(result.data) && result.data.ok === true && refresh === true) {
          refreshHubQuietly()
        }
      } catch {
        // Read-state updates are best effort.
      } finally {
        if (task !== null && markReadInFlight.get(sessionKey) === task) markReadInFlight.delete(sessionKey)
      }
    })()
    markReadInFlight.set(sessionKey, task)
  }
  const directoryFlowAvailable = {
    getSnapshot: () => (ctx.slots as any).entries('sidebar.workspaces.directoryFlow').length > 0,
    subscribe: (listener: () => void) => (ctx.slots as any).subscribe('sidebar.workspaces.directoryFlow', listener),
  }
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    locale: NS,
    inject: () => ({ closePanel: () => { ctx.layout.selectPanel(null) }, hubStore }),
  }, HubPage))
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: REMOTE_PANEL_ID,
    locale: NS,
    inject: () => ({ closePanel: () => { ctx.layout.selectPanel(null) }, hubStore }),
  }, RemoteSessionPanel))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    order: 5,
    label: () => t('panel'),
    locale: NS,
  }, HubIcon))
  const transportInstalled = transportAvailable
  if (!transportInstalled()) {
    ctx.slots.inject('sidebar.workspaces', () => ctx.slots.register({
      name: 'sidebar.workspaces',
      priority: -1,
      locale: NS,
      inject: () => ({
        hubStore,
        uiWorkspace,
        workspaces,
        refreshSessions,
        markRemoteRead,
        openHosts: () => {
          try {
            ctx.layout.selectPanel(PANEL_ID as any)
          } catch {
            // The layout service may already be disposed during page teardown.
          }
        },
        openRemoteSession: async (hostId: string, sessionId: string) => {
          const virtualId = virtualSessionId(hostId, sessionId)
          if (virtualId !== '' && transportInstalled() && uiWorkspace && typeof uiWorkspace.openSession === 'function') {
            try {
              const list = sessions !== undefined && sessions !== null
                && sessions.list !== undefined && sessions.list !== null
                && typeof sessions.list.getSnapshot === 'function'
                ? sessions.list.getSnapshot()
                : null
              const alreadyListed = list !== null && (
                (Array.isArray(list.ids) && list.ids.includes(virtualId))
                || (isObject(list.byId) && Object.prototype.hasOwnProperty.call(list.byId, virtualId))
              )
              if (!alreadyListed) {
                const pending = refreshSessions()
                if (pending !== null && pending !== undefined && typeof pending.then === 'function') {
                  try {
                    await pending
                  } catch {
                    // A catalog refresh failure still allows the open attempt.
                  }
                }
              }
              uiWorkspace.openSession(virtualId)
              const snapshot = typeof hubStore.getSnapshot === 'function' ? hubStore.getSnapshot() : null
              const fetchedAt = snapshot !== null && snapshot !== undefined && snapshot.aggregate !== null
                ? snapshot.aggregate.fetchedAt
                : null
              markRemoteRead(hostId, sessionId, true, markReadAttemptKey(hostId, sessionId, fetchedAt))
              return
            } catch {
              // Fall back to the custom session panel.
            }
          }
          hubStore.openRemoteSession(hostId, sessionId)
          try {
            ctx.layout.selectPanel(REMOTE_PANEL_ID as any)
          } catch {
            // The layout service may already be disposed during page teardown.
          }
        },
        hooks: { directoryFlowAvailable },
      }),
    }, WorkspaceSidebar))
  } else {
    void probeTransport(hubStore)
  }
  ctx.effect(() => () => {
    try {
      const panel = ctx.layout.panelInfo.getSnapshot()
      if (panel !== null && panel !== undefined && (panel.activePanelId === PANEL_ID || panel.activePanelId === REMOTE_PANEL_ID)) {
        ctx.layout.selectPanel(null)
      }
    } catch {
      // The layout service may already be disposed during page teardown.
    }
    hubStore.closeRemoteSession()
  }, 'multi-host-hub: leave panel')
}
