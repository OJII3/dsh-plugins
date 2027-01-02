import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import { ROUTE_PATHS } from '../protocol/routes.js'
import { parseVirtualSessionId, virtualSessionId } from '../protocol/ids.js'
import { postSessionAction, requestJson } from './api.js'
import { HostPicker } from './host-picker.js'
import { HubIcon } from './icons.js'
import { PANEL_ID, NS, REMOTE_PANEL_ID, en, ja } from './locale.js'
import { HubPage } from './hub-page.js'
import { installMergedWorkspaceBadges } from './merged-badge.js'
import { RemoteSessionPanel } from './fallback/remote-session.js'
import { WorkspaceSidebar } from './fallback/workspace-sidebar.js'
import { createHubStore } from './store.js'
import { probeTransport, transportAvailable } from './transport-probe.js'
import { isObject, markReadAttemptKey, readService } from './util.js'

export { applyTranscriptEvent, applyTranscriptFrame, panelErrorMessage } from './fallback/remote-session.js'
export { escapeCssAttributeValue, installMergedWorkspaceBadges, mergedWorkspaceBadgeCss, mergedWorkspaceBadgeEntries } from './merged-badge.js'

export const inject = ['slots', 'locale', 'layout', 'uiWorkspace', 'workspaces', 'uiSession', 'uiSession:sessionStatus', 'sessions']

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    /** A new-session host switch keeping the source draft alive until the target main view takes over. */
    multiHostHubTransfer: unknown
  }
}

export function apply(ctx: Context): void {
  ctx.effect(() => {
    const disposeEn = ctx.locale.register(NS, 'en', en)
    const disposeJa = ctx.locale.register(NS, 'ja', ja)
    return () => {
      disposeJa()
      disposeEn()
    }
  }, 'multi-host-hub: dictionaries')
  const t = ctx.locale.bind(NS)
  const hubStore = createHubStore()
  const uiWorkspace = readService(ctx, 'uiWorkspace')
  const workspaces = readService(ctx, 'workspaces')
  const sessions = readService(ctx, 'sessions')
  ctx.effect(() => installMergedWorkspaceBadges(workspaces), 'multi-host-hub: merged workspace badges')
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
    } catch {}
  }
  const waitForWorkspace = (workspaceId: string, timeoutMs = 5000): Promise<boolean> => {
    const list = workspaces !== undefined && workspaces !== null ? workspaces.list : undefined
    const has = (): boolean => {
      try {
        const snapshot = list !== undefined && list !== null && typeof list.getSnapshot === 'function'
          ? list.getSnapshot()
          : null
        return snapshot !== null
          && snapshot !== undefined
          && Array.isArray(snapshot.items)
          && snapshot.items.some((item: any) => item !== null && item !== undefined && item.workspaceId === workspaceId)
      } catch {
        return false
      }
    }
    if (has()) return Promise.resolve(true)
    if (list === undefined || list === null || typeof list.subscribe !== 'function') return Promise.resolve(false)
    return new Promise((resolve) => {
      let settled = false
      let timer: any = null
      let unsubscribe: any = null
      const finish = (value: boolean) => {
        if (settled) return
        settled = true
        if (timer !== null) clearTimeout(timer)
        if (typeof unsubscribe === 'function') {
          try {
            unsubscribe()
          } catch {}
        }
        resolve(value)
      }
      try {
        unsubscribe = list.subscribe(() => { if (has()) finish(true) })
      } catch {
        finish(false)
        return
      }
      if (has()) {
        finish(true)
        return
      }
      timer = setTimeout(() => { finish(has()) }, timeoutMs)
    })
  }
  const initializeHostWorkspace = async (hostId: string | null): Promise<string | null> => {
    if (hostId === null) {
      if (workspaces === undefined || workspaces === null || typeof workspaces.initializeDefault !== 'function') return null
      const workspace = await workspaces.initializeDefault()
      return workspace !== undefined && workspace !== null && typeof workspace.workspaceId === 'string'
        ? workspace.workspaceId
        : null
    }
    const result = await requestJson(ROUTE_PATHS.workspace, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ hostId }),
    })
    if (!result.ok || !isObject(result.data) || result.data.ok !== true) return null
    const workspace = isObject(result.data.workspace) ? result.data.workspace : null
    const rawId = workspace !== null && typeof workspace.workspaceId === 'string' ? workspace.workspaceId : ''
    if (rawId === '') return null
    const virtualId = virtualSessionId(hostId, rawId)
    if (virtualId === '') return null
    return (await waitForWorkspace(virtualId)) ? virtualId : null
  }
  const moveDraft = (fromSessionId: string | undefined, toSessionId: string): void => {
    if (fromSessionId === undefined || fromSessionId === toSessionId) return
    if (sessions === undefined || sessions === null || typeof sessions.scope !== 'function') return
    const conversation = readService(ctx, 'conversation')
    if (conversation === undefined || conversation === null) return
    const input = conversation.input
    if (input === undefined || input === null || typeof input.for !== 'function') return
    let fromScope: any
    let toScope: any
    try {
      fromScope = sessions.scope(fromSessionId)
      toScope = sessions.scope(toSessionId)
    } catch {
      return
    }
    if (fromScope === undefined || fromScope === null || toScope === undefined || toScope === null) return
    let from: any
    let to: any
    try {
      from = input.for(fromScope)
      to = input.for(toScope)
    } catch {
      return
    }
    if (from === undefined || from === null || to === undefined || to === null) return
    let state: any
    try {
      state = from.state !== undefined && from.state !== null && typeof from.state.getSnapshot === 'function'
        ? from.state.getSnapshot()
        : null
    } catch {
      state = null
    }
    if (state === null || state === undefined) return
    if (state.phase !== 'plain' && state.phase !== 'claimed') return
    const attachmentIds = Array.isArray(state.attachmentIds) ? state.attachmentIds : []
    if (attachmentIds.length > 0) {
      let accepted = false
      try {
        accepted = typeof to.addAttachments === 'function' && to.addAttachments(attachmentIds) === true
      } catch {
        accepted = false
      }
      if (!accepted) return
    }
    if (attachmentIds.length > 0) {
      try {
        const binding = typeof sessions.binding === 'function' ? sessions.binding(toSessionId) : undefined
        let ordinary = true
        if (binding !== undefined && binding !== null
          && binding.session !== undefined && binding.session !== null
          && typeof binding.session.getSnapshot === 'function') {
          try {
            ordinary = binding.session.getSnapshot().subagent === null
          } catch {
            ordinary = true
          }
        }
        if (typeof conversation.rebindDraftFiles === 'function') {
          conversation.rebindDraftFiles(toSessionId, attachmentIds, ordinary)
        }
      } catch {}
    }
    let draftInput: any = null
    try {
      const snapshot = from.draftSnapshot
      if (snapshot !== null && snapshot !== undefined && typeof snapshot === 'object' && typeof snapshot.text === 'string') {
        draftInput = snapshot
      }
    } catch {
      draftInput = null
    }
    if (draftInput === null) {
      draftInput = typeof state.draft === 'string' ? state.draft : ''
    }
    const draftText = typeof draftInput === 'string' ? draftInput : draftInput.text
    if (draftText !== '') {
      try {
        to.setDraft(draftInput)
        from.setDraft('')
      } catch {
        if (typeof draftInput !== 'string') {
          try {
            to.setDraft(draftText)
            from.setDraft('')
          } catch {}
        }
      }
    }
    if (attachmentIds.length > 0 && typeof from.removeAttachment === 'function') {
      try {
        for (const id of attachmentIds) from.removeAttachment(id)
      } catch {}
    }
  }
  const workspaceSnapshot = (): any => {
    if (workspaces === undefined || workspaces === null) return null
    const list = workspaces.list
    if (list === undefined || list === null || typeof list.getSnapshot !== 'function') return null
    try {
      return list.getSnapshot()
    } catch {
      return null
    }
  }
  const workspaceIsListed = (workspaceId: string): boolean => {
    const snapshot = workspaceSnapshot()
    return snapshot !== null && snapshot !== undefined && Array.isArray(snapshot.items)
      && snapshot.items.some((item: any) => item !== null && item !== undefined && item.workspaceId === workspaceId)
  }
  const archivedSessionIds = (): Set<string> => {
    const snapshot = workspaceSnapshot()
    return new Set<string>(snapshot !== null && snapshot !== undefined && Array.isArray(snapshot.archivedSessionIds)
      ? snapshot.archivedSessionIds.filter((id: any) => typeof id === 'string')
      : [])
  }
  const reusableBlankSession = (hostId: string, path: string | undefined, archived: Set<string>): string | undefined => {
    if (path === undefined || path === '') return undefined
    if (sessions === undefined || sessions === null || sessions.list === undefined || sessions.list === null) return undefined
    if (typeof sessions.list.getSnapshot !== 'function') return undefined
    let snapshot: any = null
    try {
      snapshot = sessions.list.getSnapshot()
    } catch {
      return undefined
    }
    if (!isObject(snapshot) || !isObject(snapshot.byId)) return undefined
    const ids = Array.isArray(snapshot.ids) ? snapshot.ids : Object.keys(snapshot.byId)
    for (const id of ids) {
      if (typeof id !== 'string' || id === '' || archived.has(id)) continue
      const summary = snapshot.byId[id]
      if (!isObject(summary) || summary.blank !== true) continue
      if (typeof summary.cwd !== 'string' || summary.cwd !== path) continue
      const parsed = parseVirtualSessionId(id)
      if ((parsed === null ? null : parsed.hostId) !== hostId) continue
      return id
    }
    return undefined
  }
  const beginNavigation = (): AbortSignal | undefined => {
    const layout: any = (ctx as any).layout
    if (layout === undefined || layout === null || typeof layout.beginNavigation !== 'function') return undefined
    try {
      const signal = layout.beginNavigation()
      return signal !== undefined && signal !== null && typeof signal.aborted === 'boolean' ? signal : undefined
    } catch {
      return undefined
    }
  }
  const retainSourceSession = (fromSessionId: string | undefined): { release(): void } | undefined => {
    if (fromSessionId === undefined || fromSessionId === '') return undefined
    if (sessions === undefined || sessions === null || typeof sessions.retain !== 'function') return undefined
    try {
      const reference = sessions.retain(fromSessionId, { source: 'multiHostHubTransfer', connection: false })
      return reference !== undefined && reference !== null && typeof reference.release === 'function' ? reference : undefined
    } catch {
      return undefined
    }
  }
  const releaseReference = (reference: { release(): void } | undefined): void => {
    if (reference === undefined) return
    try {
      reference.release()
    } catch {}
  }
  const openMemberWorkspace = async (
    workspaceId: string,
    hostId: string,
    path: string | undefined,
    fromSessionId: string | undefined,
    moveDraftTo: (toSessionId: string) => void,
  ): Promise<boolean> => {
    if (sessions === undefined || sessions === null || typeof sessions.create !== 'function') return false
    if (uiWorkspace === undefined || uiWorkspace === null || typeof uiWorkspace.openSession !== 'function') return false
    const navigation = beginNavigation()
    const source = retainSourceSession(fromSessionId)
    try {
      const reuse = reusableBlankSession(hostId, path, archivedSessionIds())
      const created = await sessions.create(reuse === undefined ? { workspaceId } : { workspaceId, sessionId: reuse })
      const toSessionId = typeof created === 'string' ? created : ''
      if (toSessionId === '') return false
      if (navigation !== undefined && navigation.aborted === true) return true
      uiWorkspace.openSession(toSessionId)
      moveDraftTo(toSessionId)
      return true
    } finally {
      releaseReference(source)
    }
  }
  const openWorkspaceOnHost = async (workspaceId: string, fromSessionId?: string, path?: string): Promise<void> => {
    if (uiWorkspace === undefined || uiWorkspace === null || typeof uiWorkspace.openWorkspace !== 'function') {
      throw new Error('uiWorkspace is unavailable')
    }
    const moveDraftTo = (toSessionId: string) => { moveDraft(fromSessionId, toSessionId) }
    const parsed = parseVirtualSessionId(workspaceId)
    if (parsed !== null && !workspaceIsListed(workspaceId)) {
      try {
        if (await openMemberWorkspace(workspaceId, parsed.hostId, path, fromSessionId, moveDraftTo)) return
      } catch (error) {
        try { console.warn('multi-host-hub: could not open the host workspace session:', error) } catch {}
        throw error
      }
      throw new Error(`multi-host-hub: could not open the merged member workspace ${workspaceId}`)
    }
    await uiWorkspace.openWorkspace(workspaceId, moveDraftTo)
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
      } catch {} finally {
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
          } catch {}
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
                  } catch {}
                }
              }
              uiWorkspace.openSession(virtualId)
              const snapshot = typeof hubStore.getSnapshot === 'function' ? hubStore.getSnapshot() : null
              const fetchedAt = snapshot !== null && snapshot !== undefined && snapshot.aggregate !== null
                ? snapshot.aggregate.fetchedAt
                : null
              markRemoteRead(hostId, sessionId, true, markReadAttemptKey(hostId, sessionId, fetchedAt))
              return
            } catch {}
          }
          hubStore.openRemoteSession(hostId, sessionId)
          try {
            ctx.layout.selectPanel(REMOTE_PANEL_ID as any)
          } catch {}
        },
        hooks: { directoryFlowAvailable },
      }),
    }, WorkspaceSidebar))
  } else {
    void probeTransport(hubStore)
    const slots = ctx.slots as any
    slots.inject('conversation.hero.options', () => slots.register({
      name: 'conversation.hero.options',
      id: 'multi-host-hub.host',
      order: 100,
      locale: NS,
      inject: () => ({ hubStore, openWorkspaceOnHost, initializeHostWorkspace }),
    }, HostPicker))
  }
  ctx.effect(() => () => {
    try {
      const panel = ctx.layout.panelInfo.getSnapshot()
      if (panel !== null && panel !== undefined && (panel.activePanelId === PANEL_ID || panel.activePanelId === REMOTE_PANEL_ID)) {
        ctx.layout.selectPanel(null)
      }
    } catch {}
    hubStore.closeRemoteSession()
  }, 'multi-host-hub: leave panel')
}
