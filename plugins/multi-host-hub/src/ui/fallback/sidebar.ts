import type { SessionStatus, SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/types'
import { VIRTUAL_SESSION_PREFIX, parseVirtualSessionId, virtualSessionId } from '../../virtual-session.js'
import { Fragment, h, useCallback, useEffect, useRef, useState } from '../react.js'
import { REMOTE_PANEL_ID } from '../locale.js'
import type { Translate } from '../locale.js'
import type { HubStore, RemoteGroup, Session } from '../store.js'
import { useHubData } from '../store.js'
import { SIDEBAR_CSS } from '../style.js'
import { ChevronIcon, DeleteIcon, EditIcon, FolderCloseIcon, FolderOpenIcon, NewSessionIcon, PlusIcon, RefreshIcon } from '../icons.js'
import { compactTime, displayTitle, documentIsVisible, errorMessage, groupRemoteSessions, hostDisplay, isObject, mapValue, markReadAttemptKey, workspaceLabel } from '../util.js'

function statusDot(kind: string, label: string) {
  return h('span', {
    key: kind,
    className: `mhs-dot mhs-dot-${kind}`,
    role: 'img',
    'aria-label': label,
    title: label,
  })
}

function rowKeyHandler(action: () => void) {
  return (event: any) => {
    if (event.target !== event.currentTarget) return
    if (event.key !== 'Enter' && event.key !== ' ') return
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    event.preventDefault()
    action()
  }
}

function actionButton(kind: string, label: string, name: string, onClick: () => void, Icon: any) {
  return h('button', {
    key: kind,
    type: 'button',
    className: `mhs-action mhs-action-${kind}`,
    'aria-label': `${label}: ${name}`,
    title: label,
    onClick: (event: any) => { event.stopPropagation(); onClick() },
    onKeyDown: (event: any) => { event.stopPropagation() },
  }, h(Icon, { size: 14 }))
}

function isLocalSessionVisible(summary: any, archived: Set<string>, currentSessionId: string | undefined): boolean {
  if (!isObject(summary)) return false
  if (typeof summary.id === 'string' && summary.id.startsWith(VIRTUAL_SESSION_PREFIX)) return false
  if (summary.origin === 'subagent' || summary.origin === 'side') return false
  if (summary.blank === true && summary.id !== currentSessionId) return false
  if (archived.has(summary.id)) return false
  return true
}

function visibleLocalSessions(ids: any, byId: any, archived: Set<string>, currentSessionId: string | undefined): any[] {
  if (!Array.isArray(ids)) return []
  const list: any[] = []
  for (const id of ids) {
    const summary = byId[id]
    if (!isLocalSessionVisible(summary, archived, currentSessionId)) continue
    list.push(summary)
  }
  list.sort((left, right) => (typeof right.updatedAt === 'number' ? right.updatedAt : 0) - (typeof left.updatedAt === 'number' ? left.updatedAt : 0))
  return list
}

function LocalWorkspaceRow(props: any) {
  const workspace = props.workspace
  const t: Translate = props.t
  const useWorkspaceAccess = props.useWorkspaceAccess
  const canCreate = useWorkspaceAccess(workspace.workspaceId, 'session/create') !== false
  const canRename = useWorkspaceAccess(workspace.workspaceId, 'workspace/rename') !== false
  const canDelete = useWorkspaceAccess(workspace.workspaceId, 'workspace/delete') !== false
  const label = workspaceLabel(workspace, t)
  const expanded = props.expanded === true
  const hasActions = canCreate || canRename || canDelete
  return h('div', {
    className: `mhs-row mhs-workspace-row${hasActions ? ' mhs-has-actions' : ''}`,
    role: 'treeitem',
    tabIndex: 0,
    'aria-expanded': expanded,
    onClick: props.onToggle,
    onKeyDown: rowKeyHandler(props.onToggle),
  },
  h('span', { className: 'mhs-row-chevron', 'aria-hidden': true }, h(ChevronIcon, { open: expanded })),
  h('span', { className: `mhs-row-folder${props.containsCurrent === true ? ' mhs-folder-active' : ''}`, 'aria-hidden': true },
    expanded ? h(FolderOpenIcon) : h(FolderCloseIcon)),
  h('span', { className: 'mhs-row-title', title: label }, label),
  typeof props.sessionCount === 'number' && props.sessionCount > 0
    ? h('span', { className: 'mhs-row-meta' }, String(props.sessionCount))
    : null,
  h('span', { className: 'mhs-row-actions', onClick: (event: any) => { event.stopPropagation() } },
    canCreate ? actionButton('newSession', t('workspaces.newSession'), label, () => props.onStartSession(workspace.workspaceId), NewSessionIcon) : null,
    canRename ? actionButton('edit', t('workspaces.edit'), label, () => props.onEdit(workspace.workspaceId), EditIcon) : null,
    canDelete ? actionButton('delete', t('workspaces.delete'), label, () => props.onDelete(workspace.workspaceId), DeleteIcon) : null,
  ))
}

function LocalSessionRow(props: any) {
  const t: Translate = props.t
  const session = props.session
  const status: SessionStatus | undefined | null = props.status
  const running = status !== undefined && status !== null && typeof status.running === 'boolean' ? status.running : session.running === true
  const pending = status !== undefined && status !== null && status.pendingInteraction !== undefined && status.pendingInteraction !== null
  const unread = status !== undefined && status !== null && status.completionUnread === true
  const failed = status !== undefined && status !== null && status.completionFailed === true
  const title = session.blank === true ? t('session.new') : displayTitle(session.title, t)
  const dots = []
  if (running) dots.push(statusDot('running', t('session.running')))
  if (pending) dots.push(statusDot('pending', t('session.pendingInteraction')))
  if (unread) dots.push(statusDot('unread', t('session.unread')))
  if (failed) dots.push(statusDot('failed', t('session.failed')))
  const selected = props.selected === true
  return h('div', {
    className: `mhs-row mhs-session-row${selected ? ' mhs-selected' : ''}`,
    role: 'treeitem',
    'aria-selected': selected,
    tabIndex: 0,
    onClick: () => props.onOpen(session.id),
    onKeyDown: rowKeyHandler(() => props.onOpen(session.id)),
  },
  h('span', { className: 'mhs-status' }, dots),
  h('span', { className: 'mhs-row-title', title }, title),
  h('span', { className: 'mhs-row-time' }, compactTime(session.updatedAt)))
}

function RemoteWorkspaceRow(props: any) {
  const group = props.group
  const expanded = props.expanded === true
  const title = group.cwd !== null && typeof group.cwd === 'string' && group.cwd !== '' ? group.cwd : group.label
  return h('div', {
    className: 'mhs-row mhs-workspace-row',
    role: 'treeitem',
    tabIndex: 0,
    'aria-expanded': expanded,
    onClick: props.onToggle,
    onKeyDown: rowKeyHandler(props.onToggle),
  },
  h('span', { className: 'mhs-row-chevron', 'aria-hidden': true }, h(ChevronIcon, { open: expanded })),
  h('span', { className: 'mhs-row-folder', 'aria-hidden': true }, expanded ? h(FolderOpenIcon) : h(FolderCloseIcon)),
  h('span', { className: 'mhs-row-title', title }, group.label))
}

function RemoteSessionRow(props: any) {
  const t: Translate = props.t
  const session = props.session
  const host = props.host
  const title = displayTitle(session.title, t)
  const selected = props.selected === true
  const dots = []
  if (session.running === true) dots.push(statusDot('running', t('session.running')))
  if (session.unread === true) dots.push(statusDot('unread', t('session.unread')))
  if (session.failed === true) dots.push(statusDot('failed', t('session.failed')))
  const hostName = host !== undefined && host !== null && typeof host.name === 'string' && host.name !== '' ? host.name : ''
  const label = hostName === '' ? title : `${title} (${hostName})`
  return h('div', {
    className: `mhs-row mhs-session-row mhs-remote-session${selected ? ' mhs-selected' : ''}`,
    role: 'treeitem',
    'aria-selected': selected,
    tabIndex: 0,
    'aria-label': label,
    title: label,
    onClick: () => { props.onOpen(session.hostId, session.sessionId) },
    onKeyDown: rowKeyHandler(() => { props.onOpen(session.hostId, session.sessionId) }),
  },
  h('span', { className: 'mhs-status' }, dots),
  h('span', { className: 'mhs-row-title' }, title),
  h('span', { className: 'mhs-row-time' }, compactTime(session.updatedAt)))
}

function PseudoGroupRow(props: any) {
  const expanded = props.expanded === true
  const label = props.label
  return h('div', {
    className: 'mhs-row mhs-workspace-row',
    role: 'treeitem',
    tabIndex: 0,
    'aria-expanded': expanded,
    onClick: props.onToggle,
    onKeyDown: rowKeyHandler(props.onToggle),
  },
  h('span', { className: 'mhs-row-chevron', 'aria-hidden': true }, h(ChevronIcon, { open: expanded })),
  h('span', { className: 'mhs-row-folder', 'aria-hidden': true }, expanded ? h(FolderOpenIcon) : h(FolderCloseIcon)),
  h('span', { className: 'mhs-row-title', title: label }, label))
}

export function WorkspaceSidebar(props: any) {
  const wide = props.wide !== false
  const t: Translate = props.t
  const hubStore: HubStore | undefined = props.hubStore
  const uiWorkspace = props.uiWorkspace
  const workspacesService = props.workspaces
  const openHosts = typeof props.openHosts === 'function' ? props.openHosts : () => {}
  const openRemoteSession = typeof props.openRemoteSession === 'function' ? props.openRemoteSession : () => {}
  const markRemoteRead = typeof props.markRemoteRead === 'function' ? props.markRemoteRead : () => {}
  const useSessions = props.useSessions
  const useWorkspaces = props.useWorkspaces
  const useSessionStatus = props.useSessionStatus
  const usePanelInfo = props.usePanelInfo
  const useSectionScroller = props.useSectionScroller
  const useDirectoryFlowAvailable = props.useDirectoryFlowAvailable
  const renderFactorySlot = props.renderFactorySlot

  const hubData = useHubData(hubStore)
  const sectionScroller = useSectionScroller()
  const bindScrollerRef = sectionScroller !== null && sectionScroller !== undefined && typeof sectionScroller.bindScrollerRef === 'function'
    ? sectionScroller.bindScrollerRef
    : undefined
  const sessionsSnapshot = useSessions((state: any) => state)
  const workspacesSnapshot = useWorkspaces((state: any) => state)
  const statuses = useSessionStatus((state: SessionStatusSnapshot) => state)
  const activePanelId = usePanelInfo((info: any) => (info !== null && info !== undefined && info.activePanelId !== undefined ? info.activePanelId : null))
  const panelActive = activePanelId !== null
  const remotePanelActive = activePanelId === REMOTE_PANEL_ID
  const remoteSession = hubData.remoteSession ?? null
  const activeRemoteHostId = remotePanelActive && remoteSession !== null ? remoteSession.hostId : null
  const activeRemoteSessionId = remotePanelActive && remoteSession !== null ? remoteSession.sessionId : null
  const directoryFlowAvailable = useDirectoryFlowAvailable((value: boolean) => value) !== false
  const canAddWorkspace = directoryFlowAvailable && typeof renderFactorySlot === 'function'

  const refreshSessionsRef = useRef(typeof props.refreshSessions === 'function' ? props.refreshSessions : null)
  refreshSessionsRef.current = typeof props.refreshSessions === 'function' ? props.refreshSessions : null
  const aggregateFetchedAt = hubData.aggregate !== null ? hubData.aggregate.fetchedAt : null
  useEffect(() => {
    if (aggregateFetchedAt === null) return
    const refresh = refreshSessionsRef.current
    if (refresh === null) return
    try {
      const pending = refresh()
      if (pending !== null && pending !== undefined && typeof pending.catch === 'function') pending.catch(() => {})
    } catch {
      // Catalog refresh is best effort.
    }
  }, [aggregateFetchedAt])

  const [expandedLocal, setExpandedLocal] = useState<Record<string, boolean>>({})
  const [expandedRemote, setExpandedRemote] = useState<Record<string, boolean>>({})
  const [ungroupedExpanded, setUngroupedExpanded] = useState<boolean>(true)
  const [addOpen, setAddOpen] = useState<boolean>(false)
  const [addBusy, setAddBusy] = useState<boolean>(false)
  const [addError, setAddError] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)
  const [deleteError, setDeleteError] = useState<{ workspaceId: string; message: string } | null>(null)

  const byId = isObject(sessionsSnapshot) && isObject(sessionsSnapshot.byId) ? sessionsSnapshot.byId : {}
  let currentSession: any = undefined
  for (const row of Object.values(byId)) {
    if (isObject(row) && (((row.retainedBy && row.retainedBy.mainView) ?? 0) > 0)) {
      currentSession = row
      break
    }
  }
  if (currentSession !== undefined) {
    const seen = new Set<string>()
    while (currentSession !== undefined
      && (currentSession.origin === 'subagent' || currentSession.origin === 'side')
      && typeof currentSession.parentId === 'string'
      && !seen.has(currentSession.id)) {
      seen.add(currentSession.id)
      const parent = byId[currentSession.parentId]
      if (parent === undefined) break
      currentSession = parent
    }
  }
  const currentRowId = currentSession !== undefined && typeof currentSession.id === 'string'
    ? currentSession.id
    : undefined
  let currentRemoteSession: any = undefined
  if (currentRowId !== undefined && hubData.aggregate !== null && Array.isArray(hubData.aggregate.sessions)) {
    for (const session of hubData.aggregate.sessions) {
      if (!isObject(session) || typeof session.hostId !== 'string' || typeof session.sessionId !== 'string') continue
      const virtual = virtualSessionId(session.hostId, session.sessionId)
      if (virtual !== '' && virtual === currentRowId) {
        currentRemoteSession = session
        break
      }
    }
  }
  const currentRemoteUnread = currentRemoteSession !== undefined
    && (currentRemoteSession.unread === true || currentRemoteSession.failed === true)
  const currentRemoteHostId = currentRemoteSession !== undefined ? currentRemoteSession.hostId as string : ''
  const currentRemoteSessionId = currentRemoteSession !== undefined ? currentRemoteSession.sessionId as string : ''
  const markRemoteReadRef = useRef(markRemoteRead)
  markRemoteReadRef.current = markRemoteRead
  useEffect(() => {
    if (panelActive) return undefined
    if (!currentRemoteUnread || currentRemoteHostId === '' || currentRemoteSessionId === '') return undefined
    if (currentRowId === undefined || parseVirtualSessionId(currentRowId) === null) return undefined
    const attemptKey = markReadAttemptKey(currentRemoteHostId, currentRemoteSessionId, aggregateFetchedAt)
    const attempt = (): void => {
      if (!documentIsVisible()) return
      const fn = markRemoteReadRef.current
      if (typeof fn === 'function') fn(currentRemoteHostId, currentRemoteSessionId, false, attemptKey)
    }
    attempt()
    const onVisibility = (): void => { attempt() }
    const onFocus = (): void => { attempt() }
    const hasDocumentListeners = typeof document !== 'undefined' && typeof document.addEventListener === 'function'
    const hasWindowListeners = typeof window !== 'undefined' && typeof window.addEventListener === 'function'
    if (hasDocumentListeners) document.addEventListener('visibilitychange', onVisibility)
    if (hasWindowListeners) window.addEventListener('focus', onFocus)
    return () => {
      if (hasDocumentListeners) document.removeEventListener('visibilitychange', onVisibility)
      if (hasWindowListeners) window.removeEventListener('focus', onFocus)
    }
  }, [panelActive, currentRemoteUnread, currentRemoteHostId, currentRemoteSessionId, currentRowId, aggregateFetchedAt])
  const isActiveRemote = (session: Session): boolean => {
    if (activeRemoteHostId !== null
      && activeRemoteSessionId !== null
      && session.hostId === activeRemoteHostId
      && session.sessionId === activeRemoteSessionId) return true
    if (currentRowId === undefined) return false
    const virtual = virtualSessionId(session.hostId, session.sessionId)
    return virtual !== '' && currentRowId === virtual
  }
  const selectedId = panelActive ? undefined : currentRowId
  const archived = new Set<string>(
    isObject(workspacesSnapshot) && Array.isArray(workspacesSnapshot.archivedSessionIds)
      ? workspacesSnapshot.archivedSessionIds.filter((id: any) => typeof id === 'string')
      : [],
  )
  const workspaceItems: WorkspaceView[] = isObject(workspacesSnapshot) && Array.isArray(workspacesSnapshot.items)
    ? workspacesSnapshot.items.filter((item: any): item is WorkspaceView => isObject(item) && typeof item.workspaceId === 'string')
    : []
  let currentWorkspaceId: string | null = null
  if (currentRowId !== undefined) {
    for (const workspace of workspaceItems) {
      if (Array.isArray(workspace.sessionIds) && workspace.sessionIds.includes(currentRowId)) {
        currentWorkspaceId = workspace.workspaceId
        break
      }
    }
  }

  const toggleLocal = useCallback((workspaceId: string, defaultExpanded: boolean) => {
    setExpandedLocal(previous => {
      const current = Object.prototype.hasOwnProperty.call(previous, workspaceId)
        ? previous[workspaceId] === true
        : defaultExpanded
      return { ...previous, [workspaceId]: !current }
    })
  }, [])
  const toggleRemote = useCallback((key: string, defaultExpanded: boolean) => {
    setExpandedRemote(previous => {
      const current = Object.prototype.hasOwnProperty.call(previous, key)
        ? previous[key] === true
        : defaultExpanded
      return { ...previous, [key]: !current }
    })
  }, [])
  const toggleUngrouped = useCallback(() => {
    setUngroupedExpanded(value => !value)
  }, [])
  const openSession = useCallback((sessionId: string) => {
    if (!uiWorkspace || typeof uiWorkspace.openSession !== 'function') return
    try { uiWorkspace.openSession(sessionId) } catch { /* navigation is best effort */ }
  }, [uiWorkspace])
  const startNewSession = useCallback((workspaceId: string) => {
    setExpandedLocal(previous => ({ ...previous, [workspaceId]: true }))
    if (!uiWorkspace || typeof uiWorkspace.startSession !== 'function') return
    try { uiWorkspace.startSession(workspaceId, { clearPreviousDraft: false }) } catch { /* navigation is best effort */ }
  }, [uiWorkspace])
  const editWorkspace = useCallback((workspaceId: string) => {
    if (!uiWorkspace || typeof uiWorkspace.editProject !== 'function') return
    try { uiWorkspace.editProject(workspaceId) } catch { /* the dialog is best effort */ }
  }, [uiWorkspace])
  const removeWorkspace = useCallback(async (workspaceId: string) => {
    if (!workspacesService || typeof workspacesService.delete !== 'function') {
      setDeleteError({ workspaceId, message: t('workspaces.deleteFailed') })
      return
    }
    setDeleting(workspaceId)
    setDeleteError(null)
    try {
      await workspacesService.delete(workspaceId)
      setConfirmDelete(null)
    } catch (error) {
      setDeleteError({
        workspaceId,
        message: error instanceof Error && error.message.trim() !== '' ? error.message : t('workspaces.deleteFailed'),
      })
    } finally {
      setDeleting(null)
    }
  }, [workspacesService, t])
  const addWorkspace = useCallback(async (path: string) => {
    if (!workspacesService || typeof workspacesService.create !== 'function') {
      setAddOpen(false)
      setAddBusy(false)
      setAddError(t('workspaces.addFailed'))
      return
    }
    setAddBusy(true)
    setAddError(null)
    try {
      const created = await workspacesService.create({ path })
      setAddOpen(false)
      setAddBusy(false)
      const workspaceId = isObject(created) && typeof created.workspaceId === 'string' ? created.workspaceId : null
      if (workspaceId !== null) {
        setExpandedLocal(previous => ({ ...previous, [workspaceId]: true }))
        if (uiWorkspace && typeof uiWorkspace.startSession === 'function') {
          try { uiWorkspace.startSession(workspaceId, { clearPreviousDraft: false }) } catch { /* navigation is best effort */ }
        }
      }
    } catch (error) {
      setAddOpen(false)
      setAddBusy(false)
      setAddError(error instanceof Error && error.message.trim() !== '' ? error.message : t('workspaces.addFailed'))
    }
  }, [workspacesService, uiWorkspace, t])
  const refreshHub = useCallback(() => {
    if (hubStore && typeof hubStore.refresh === 'function') void hubStore.refresh(false)
  }, [hubStore])
  const openAdd = useCallback(() => {
    setAddError(null)
    setAddBusy(false)
    setAddOpen(true)
  }, [])
  const cancelAdd = useCallback(() => {
    setAddOpen(false)
    setAddBusy(false)
    setAddError(null)
  }, [])
  const failAdd = useCallback((message: string) => {
    setAddOpen(false)
    setAddBusy(false)
    setAddError(typeof message === 'string' && message !== '' ? message : t('workspaces.addFailed'))
  }, [t])

  const isLocalExpanded = (workspaceId: string, defaultExpanded: boolean): boolean => {
    if (Object.prototype.hasOwnProperty.call(expandedLocal, workspaceId)) return expandedLocal[workspaceId] === true
    return defaultExpanded
  }
  const isRemoteExpanded = (key: string, defaultExpanded: boolean): boolean => {
    if (Object.prototype.hasOwnProperty.call(expandedRemote, key)) return expandedRemote[key] === true
    return defaultExpanded
  }

  const accounted = new Set<string>()
  for (const workspace of workspaceItems) {
    if (Array.isArray(workspace.sessionIds)) {
      for (const id of workspace.sessionIds) {
        if (typeof id === 'string') accounted.add(id)
      }
    }
  }
  const ungrouped: any[] = []
  if (isObject(sessionsSnapshot) && Array.isArray(sessionsSnapshot.ids)) {
    for (const id of sessionsSnapshot.ids) {
      if (typeof id !== 'string' || accounted.has(id)) continue
      const summary = byId[id]
      if (!isLocalSessionVisible(summary, archived, currentRowId)) continue
      ungrouped.push(summary)
    }
  }
  ungrouped.sort((left, right) => (typeof right.updatedAt === 'number' ? right.updatedAt : 0) - (typeof left.updatedAt === 'number' ? left.updatedAt : 0))

  const aggregate = hubData.aggregate
  const aggregateHosts = aggregate !== null && Array.isArray(aggregate.hosts) ? aggregate.hosts : []
  const hostById = new Map<string, any>()
  for (const host of hubData.hosts) {
    if (isObject(host) && typeof host.id === 'string' && typeof host.name === 'string' && typeof host.url === 'string') {
      hostById.set(host.id, host)
    }
  }
  for (const host of aggregateHosts) {
    if (isObject(host) && typeof host.id === 'string' && !hostById.has(host.id)) hostById.set(host.id, host)
  }
  const remoteGroups = groupRemoteSessions(
    aggregate !== null && Array.isArray(aggregate.sessions) ? aggregate.sessions : [],
    t,
  )
  const hostErrors: any[] = []
  const hostWarnings: any[] = []
  for (const host of aggregateHosts) {
    if (!isObject(host) || typeof host.id !== 'string') continue
    const hostName = typeof host.name === 'string' && host.name !== '' ? host.name : host.id
    if (host.status === 'error' && host.error !== null && host.error !== undefined) {
      hostErrors.push(h('li', { key: `error:${host.id}`, className: 'mhs-host-error' }, `${hostName}: ${errorMessage(host.error, t)}`))
    }
    if (host.notifications === 'error') {
      const notificationError = host.notificationsError
      const hasDetail = isObject(notificationError)
        && (typeof notificationError.code === 'string' || typeof notificationError.detail === 'string')
      const detail = hasDetail
        ? ` — ${errorMessage(notificationError, t)}`
        : ''
      hostWarnings.push(h('li', { key: `warning:${host.id}`, className: 'mhs-host-warning' }, `${hostName}: ${t('host.notificationsUnavailable')}${detail}`))
    }
  }
  const remoteLoading = hubData.loading && aggregate === null
  const localReady = isObject(sessionsSnapshot) && sessionsSnapshot.phase === 'ready'
  const workspacesReady = isObject(workspacesSnapshot) && workspacesSnapshot.phase !== 'pending' && workspacesSnapshot.state !== 'loading'
  const localEmpty = workspaceItems.length === 0 && ungrouped.length === 0 && localReady && workspacesReady
  const showNoHosts = hubData.hostsLoaded && hubData.hosts.length === 0 && hubData.loadError === null && localEmpty
  const hasNotices = hostErrors.length > 0
    || hostWarnings.length > 0
    || showNoHosts
    || remoteLoading
    || hubData.loadError !== null

  const remoteGroupTargets = new Map<string, string>()
  for (const group of remoteGroups) {
    if (group.cwd === null) continue
    const target = workspaceItems.find((workspace: any) => typeof workspace.path === 'string' && workspace.path === group.cwd)
    if (target !== undefined) remoteGroupTargets.set(group.key, target.workspaceId)
  }
  const localGroups = workspaceItems.map((workspace: any) => {
    const sessions = visibleLocalSessions(workspace.sessionIds, byId, archived, currentRowId)
    const containsCurrent = currentRowId !== undefined && Array.isArray(workspace.sessionIds) && workspace.sessionIds.includes(currentRowId)
    const matchedRemote = remoteGroups.filter(group => remoteGroupTargets.get(group.key) === workspace.workspaceId)
    const remoteSessions = matchedRemote
      .flatMap(group => group.sessions)
      .sort((left, right) => (typeof right.updatedAt === 'number' ? right.updatedAt : 0) - (typeof left.updatedAt === 'number' ? left.updatedAt : 0))
    const containsActiveRemote = remoteSessions.some(isActiveRemote)
    return { workspace, sessions, containsCurrent, remoteSessions, containsActiveRemote }
  })
  const unmatchedRemoteGroups = remoteGroups.filter(group => !remoteGroupTargets.has(group.key))

  const renderLocalSession = (session: any) => h(LocalSessionRow, {
    key: session.id,
    t,
    session,
    selected: session.id === selectedId,
    status: mapValue<SessionStatus>(statuses, session.id),
    onOpen: openSession,
  })
  const renderRemoteSession = (session: Session) => {
    const host = hostDisplay(hostById, session)
    return h(RemoteSessionRow, {
      key: `remote:${session.hostId}:${session.sessionId}`,
      t,
      session,
      host,
      selected: isActiveRemote(session),
      onOpen: openRemoteSession,
    })
  }

  const localBody = localEmpty && unmatchedRemoteGroups.length === 0
    ? h('div', { className: 'mhs-empty' },
      h('p', { className: 'mhs-empty-title' }, t('workspaces.empty')),
      h('p', { className: 'mhs-empty-text' }, t('workspaces.emptyHint')))
    : h(Fragment, null,
      localGroups.map((group: any) => {
        const workspace = group.workspace
        const defaultExpanded = workspace.workspaceId === currentWorkspaceId || group.containsActiveRemote
        const expanded = isLocalExpanded(workspace.workspaceId, defaultExpanded)
        const label = workspaceLabel(workspace, t)
        const isConfirming = confirmDelete === workspace.workspaceId
        const workspaceError = deleteError !== null && deleteError.workspaceId === workspace.workspaceId ? deleteError : null
        return h('div', { key: `local:${workspace.workspaceId}`, className: 'mhs-workspace', role: 'none' },
          h(LocalWorkspaceRow, {
            t,
            workspace,
            expanded,
            containsCurrent: group.containsCurrent,
            sessionCount: group.sessions.length + group.remoteSessions.length,
            useWorkspaceAccess: props.useWorkspaceAccess,
            onToggle: () => { toggleLocal(workspace.workspaceId, defaultExpanded) },
            onStartSession: startNewSession,
            onEdit: editWorkspace,
            onDelete: (id: string) => { setConfirmDelete(id); setDeleteError(null) },
          }),
          isConfirming
            ? h('div', { className: 'mhs-confirm', role: 'group' },
              h('span', { className: 'mhs-confirm-text' }, t('workspaces.deleteWarning', { name: label })),
              h('button', {
                type: 'button',
                className: 'mhs-link-button mhs-danger',
                disabled: deleting === workspace.workspaceId,
                onClick: () => { void removeWorkspace(workspace.workspaceId) },
              }, t('workspaces.confirmDelete')),
              h('button', {
                type: 'button',
                className: 'mhs-link-button',
                disabled: deleting === workspace.workspaceId,
                onClick: () => { setConfirmDelete(null); setDeleteError(null) },
              }, t('workspaces.cancel')))
            : null,
          workspaceError !== null
            ? h('p', { className: 'mhs-inline-error', role: 'alert' }, workspaceError.message)
            : null,
          expanded
            ? h('div', { className: 'mhs-session-group', role: 'group' },
              group.sessions.map(renderLocalSession),
              group.remoteSessions.map(renderRemoteSession))
            : null)
      }),
      ungrouped.length > 0
        ? h('div', { key: 'ungrouped', className: 'mhs-workspace', role: 'none' },
          h(PseudoGroupRow, { label: t('workspaces.ungrouped'), expanded: ungroupedExpanded, onToggle: toggleUngrouped }),
          ungroupedExpanded
            ? h('div', { className: 'mhs-session-group', role: 'group' }, ungrouped.map(renderLocalSession))
            : null)
        : null,
      unmatchedRemoteGroups.map((group: RemoteGroup) => {
        const containsActiveRemote = group.sessions.some(isActiveRemote)
        const expanded = isRemoteExpanded(group.key, containsActiveRemote)
        return h('div', { key: `remote:${group.key}`, className: 'mhs-workspace', role: 'none' },
          h(RemoteWorkspaceRow, {
            group,
            expanded,
            onToggle: () => { toggleRemote(group.key, containsActiveRemote) },
          }),
          expanded
            ? h('div', { className: 'mhs-session-group', role: 'group' },
              group.sessions.map(renderRemoteSession))
            : null)
      }))

  const notices = hasNotices
    ? h('div', { className: 'mhs-notices', role: 'none' },
      hostErrors.length > 0 ? h('ul', { className: 'mhs-host-errors' }, hostErrors) : null,
      hostWarnings.length > 0 ? h('ul', { className: 'mhs-host-warnings' }, hostWarnings) : null,
      hubData.loadError !== null
        ? h('div', { className: 'mhs-inline-error', role: 'alert' },
          h('span', { className: 'mhs-inline-error-text' }, t('loadError')),
          hubData.loadError !== '' ? h('span', { className: 'mhs-inline-error-detail' }, hubData.loadError) : null,
          h('button', { type: 'button', className: 'mhs-link-button', onClick: refreshHub }, t('retry')))
        : null,
      showNoHosts
        ? h('div', { className: 'mhs-empty' },
          h('p', { className: 'mhs-empty-title' }, t('noHosts.title')),
          h('p', { className: 'mhs-empty-text' }, t('noHosts.body')),
          h('button', { type: 'button', className: 'mhs-link-button', onClick: () => { openHosts() } }, t('openHosts')))
        : null,
      remoteLoading ? h('p', { className: 'mhs-loading', role: 'status' }, t('loading')) : null)
    : null

  return h('section', {
    className: `mhs-root${wide ? ' mhs-wide' : ''}`,
    'aria-label': t('workspaces.title'),
    'data-multi-host-sidebar': '',
  },
  h('style', null, SIDEBAR_CSS),
  h('div', { className: 'mhs-header', 'data-sidebar-workspace-header': '' },
    wide ? h('span', { className: 'mhs-header-label' }, t('workspaces.title')) : null,
    h('div', { className: 'mhs-header-actions' },
      canAddWorkspace
        ? h('button', {
          type: 'button',
          className: 'mhs-icon-button',
          'aria-label': t('workspaces.add'),
          title: t('workspaces.add'),
          disabled: addBusy,
          onClick: openAdd,
        }, h(PlusIcon, { size: wide ? 16 : 18 }))
        : null,
      h('button', {
        type: 'button',
        className: 'mhs-icon-button',
        'aria-label': t('workspaces.refresh'),
        title: t('workspaces.refresh'),
        disabled: hubData.refreshing,
        'aria-busy': hubData.refreshing,
        onClick: refreshHub,
      }, h(RefreshIcon, { size: wide ? 16 : 18 })))),
  addError !== null
    ? h('div', { className: 'mhs-inline-error', role: 'alert' },
      h('span', { className: 'mhs-inline-error-text' }, addError),
      h('button', { type: 'button', className: 'mhs-link-button', onClick: () => { setAddError(null) } }, t('workspaces.cancel')))
    : null,
  canAddWorkspace
    ? renderFactorySlot('directory.browser', {
      open: addOpen,
      busy: addBusy,
      onPicked: (path: string) => { void addWorkspace(path) },
      onCancel: cancelAdd,
      onError: failAdd,
    }, { fallback: null })
    : null,
  wide
    ? h('div', {
      ref: bindScrollerRef,
      className: 'mhs-list-area',
      'data-sidebar-list-area': '',
    },
    h('div', { className: 'mhs-list', role: 'tree', 'aria-label': t('workspaces.title') },
      notices,
      localBody))
    : null)
}
