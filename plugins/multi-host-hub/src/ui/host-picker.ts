import { parseVirtualSessionId } from '../protocol/ids.js'
import { workspaceHostCount, workspaceMemberIds } from '../protocol/workspace-merge.js'
import { Fragment, h, useEffect, useRef, useState } from './react.js'
import { fetchHostProjectWorkspaceIds } from './api.js'
import { ChevronIcon, HostIcon } from './icons.js'
import type { Translate } from './locale.js'
import { useHubData } from './store.js'
import type { HostListEntry, HubStore } from './store.js'
import { HOST_PICKER_CSS } from './style.js'
import { workspaceLabel } from './util.js'

const EMPTY_WORKSPACES: any[] = []
const EMPTY_MATCHES: Record<string, string[]> = {}

interface ProjectResolution {
  projectPath: string
  hostIdsKey: string
  matches: Record<string, string[]>
  pending: number
}

const EMPTY_RESOLUTION: ProjectResolution = { projectPath: '', hostIdsKey: '', matches: {}, pending: 0 }

export interface HostWorkspaceGroup {
  key: string
  hostId: string | null
  name: string
  workspaces: any[]
}

export function buildHostGroups(hosts: HostListEntry[], workspaces: any[], t: Translate): HostWorkspaceGroup[] {
  const local: HostWorkspaceGroup = { key: 'local', hostId: null, name: t('hostPicker.local'), workspaces: [] }
  const groups: HostWorkspaceGroup[] = [local]
  const byHost = new Map<string, HostWorkspaceGroup>()
  for (const host of hosts) {
    if (host === null || host === undefined || typeof host.id !== 'string' || host.id === '') continue
    if (byHost.has(host.id)) continue
    const group: HostWorkspaceGroup = {
      key: host.id,
      hostId: host.id,
      name: typeof host.name === 'string' && host.name !== '' ? host.name : host.id,
      workspaces: [],
    }
    groups.push(group)
    byHost.set(host.id, group)
  }
  for (const workspace of workspaces) {
    if (workspace === null || workspace === undefined || typeof workspace.workspaceId !== 'string') continue
    const parsed = parseVirtualSessionId(workspace.workspaceId)
    const group = parsed === null ? local : byHost.get(parsed.hostId)
    if (group !== undefined) group.workspaces.push(workspace)
  }
  return groups
}

function hostOfId(id: unknown): string | null {
  const parsed = parseVirtualSessionId(id)
  return parsed === null ? null : parsed.hostId
}

export interface HostPickerProps {
  t: Translate
  sessionId?: string
  useSessionRetainInfo?: (selector: (info: any) => any) => any
  useWorkspaces?: (selector: (state: any) => any) => any
  hubStore?: HubStore
  openWorkspaceOnHost?: (workspaceId: string, fromSessionId?: string, path?: string) => Promise<void>
  initializeHostWorkspace?: (hostId: string | null) => Promise<string | null>
}

export function HostPicker(props: HostPickerProps) {
  const { t, sessionId, hubStore, openWorkspaceOnHost, initializeHostWorkspace } = props
  const useSessionRetainInfo = props.useSessionRetainInfo
  const useWorkspaces = props.useWorkspaces
  const main = typeof useSessionRetainInfo === 'function'
    ? useSessionRetainInfo(info => sessionId === undefined || ((info?.retainedBy?.mainView ?? 0) > 0))
    : true
  const workspaceItems = typeof useWorkspaces === 'function'
    ? useWorkspaces(state => (state !== null && state !== undefined && Array.isArray(state.items) ? state.items : EMPTY_WORKSPACES))
    : EMPTY_WORKSPACES
  const workspacePhase = typeof useWorkspaces === 'function'
    ? useWorkspaces(state => (state !== null && state !== undefined && state.phase === 'pending' ? 'pending' : 'ready'))
    : 'ready'
  const hub = useHubData(hubStore)
  const hosts = Array.isArray(hub.hosts) ? hub.hosts : []
  const currentWorkspace = workspaceItems.find((workspace: any) => workspace !== null
    && workspace !== undefined
    && typeof workspace.workspaceId === 'string'
    && Array.isArray(workspace.sessionIds)
    && sessionId !== undefined
    && workspace.sessionIds.includes(sessionId))
  const projectPath = currentWorkspace !== undefined && typeof currentWorkspace.path === 'string' && currentWorkspace.path !== ''
    ? currentWorkspace.path
    : null
  const memberIds = workspaceMemberIds(currentWorkspace)
  const projectMode = projectPath !== null || memberIds.length > 0
  const needsMemberLookup = projectMode
    && projectPath !== null
    && memberIds.length === 0
    && workspaceHostCount(currentWorkspace) > 1
  const hostIdsKey = hosts
    .map((host: any) => (host !== null && host !== undefined && typeof host.id === 'string' && host.id !== '' ? host.id : ''))
    .filter((id: string) => id !== '')
    .join('\n')
  const [open, setOpen] = useState(false)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const rootRef = useRef<any>(null)
  const [resolution, setResolution] = useState<ProjectResolution>(EMPTY_RESOLUTION)
  const resolutionCurrent = needsMemberLookup
    && projectPath !== null
    && resolution.projectPath === projectPath
    && resolution.hostIdsKey === hostIdsKey
  const resolvedMatches = resolutionCurrent ? resolution.matches : EMPTY_MATCHES
  const resolving = needsMemberLookup && (!resolutionCurrent || resolution.pending > 0)

  useEffect(() => {
    if (!open) return undefined
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined
    const onPointerDown = (event: any) => {
      const root = rootRef.current
      if (root !== null && root !== undefined && typeof root.contains === 'function' && root.contains(event.target)) return
      setOpen(false)
      setExpanded(null)
    }
    const onKeyDown = (event: any) => {
      if (event.key === 'Escape') {
        setOpen(false)
        setExpanded(null)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  useEffect(() => {
    if (!needsMemberLookup || projectPath === null) {
      setResolution(previous => (
        previous.projectPath === '' && previous.hostIdsKey === '' && previous.pending === 0
          && Object.keys(previous.matches).length === 0
          ? previous
          : EMPTY_RESOLUTION
      ))
      return undefined
    }
    const lookupHostIds: string[] = []
    for (const id of hostIdsKey === '' ? [] : hostIdsKey.split('\n')) {
      if (id !== '' && !lookupHostIds.includes(id)) lookupHostIds.push(id)
    }
    if (lookupHostIds.length === 0) {
      setResolution({ projectPath, hostIdsKey, matches: {}, pending: 0 })
      return undefined
    }
    let cancelled = false
    let controller: AbortController | null = null
    try {
      if (typeof AbortController === 'function') controller = new AbortController()
    } catch {
      controller = null
    }
    const signal = controller === null ? undefined : controller.signal
    setResolution({ projectPath, hostIdsKey, matches: {}, pending: lookupHostIds.length })
    for (const hostId of lookupHostIds) {
      void (async () => {
        let ids: string[] = []
        try {
          const resolved = await fetchHostProjectWorkspaceIds(hostId, projectPath, signal)
          if (Array.isArray(resolved)) ids = resolved
        } catch {
          ids = []
        }
        if (cancelled) return
        setResolution(previous => {
          if (previous.projectPath !== projectPath || previous.hostIdsKey !== hostIdsKey) return previous
          return {
            projectPath,
            hostIdsKey,
            matches: { ...previous.matches, [hostId]: ids },
            pending: previous.pending > 0 ? previous.pending - 1 : 0,
          }
        })
      })()
    }
    return () => {
      cancelled = true
      if (controller !== null) {
        try { controller.abort() } catch {}
      }
    }
  }, [hostIdsKey, projectPath, needsMemberLookup])

  if (!main) return null
  if (hosts.length === 0) return null
  if (hub.transportStale === true) return null

  const groups = buildHostGroups(hosts, workspaceItems, t)
  const currentHostId = sessionId === undefined
    ? hostOfId(currentWorkspace?.workspaceId)
    : hostOfId(sessionId)
  const currentGroup = groups.find(group => group.hostId === currentHostId)
  const currentName = currentGroup !== undefined
    ? currentGroup.name
    : currentHostId !== null ? currentHostId : t('hostPicker.local')
  const workspaceById = new Map<string, any>()
  for (const workspace of workspaceItems) {
    if (workspace === null || workspace === undefined || typeof workspace.workspaceId !== 'string') continue
    workspaceById.set(workspace.workspaceId, workspace)
  }

  const close = () => {
    setOpen(false)
    setExpanded(null)
    setError(null)
  }

  const openTarget = async (workspaceId: string, path?: string) => {
    if (busy || typeof openWorkspaceOnHost !== 'function') return
    setBusy(true)
    setError(null)
    try {
      await openWorkspaceOnHost(workspaceId, sessionId, path)
      close()
    } catch (error) {
      try { console.warn('multi-host-hub: could not open host workspace:', error) } catch {}
      setError(t('hostPicker.error'))
    } finally {
      setBusy(false)
    }
  }

  const selectHost = (group: HostWorkspaceGroup) => {
    if (busy) return
    setError(null)
    if (group.workspaces.length === 1) {
      const only = group.workspaces[0]
      if (only !== undefined && typeof only.workspaceId === 'string') void openTarget(only.workspaceId)
      return
    }
    setExpanded(previous => (previous === group.key ? null : group.key))
  }

  const projectMatches = (group: HostWorkspaceGroup): string[] => {
    const ids: string[] = []
    if (memberIds.length > 0) {
      for (const id of memberIds) {
        if (hostOfId(id) === group.hostId && !ids.includes(id)) ids.push(id)
      }
      return ids
    }
    if (projectPath === null) return ids
    for (const workspace of group.workspaces) {
      if (workspace === null || workspace === undefined || typeof workspace.workspaceId !== 'string') continue
      if (typeof workspace.path !== 'string' || workspace.path !== projectPath) continue
      if (!ids.includes(workspace.workspaceId)) ids.push(workspace.workspaceId)
    }
    if (group.hostId !== null) {
      const resolved = resolvedMatches[group.hostId]
      if (Array.isArray(resolved)) {
        for (const id of resolved) {
          if (typeof id !== 'string' || id === '') continue
          if (!ids.includes(id)) ids.push(id)
        }
      }
    }
    return ids
  }

  const selectProjectHost = (group: HostWorkspaceGroup, matches: string[]) => {
    if (busy || matches.length === 0 || group.hostId === currentHostId) return
    setError(null)
    if (matches.length === 1) {
      const only = matches[0]
      if (only !== undefined) void openTarget(only, projectPath ?? undefined)
      return
    }
    setExpanded(previous => (previous === group.key ? null : group.key))
  }

  const createDefault = async (group: HostWorkspaceGroup) => {
    if (busy || typeof initializeHostWorkspace !== 'function') return
    setBusy(true)
    setError(null)
    try {
      const workspaceId = await initializeHostWorkspace(group.hostId)
      if (typeof workspaceId !== 'string' || workspaceId === '') {
        setError(t('hostPicker.defaultFailed'))
        return
      }
      if (typeof openWorkspaceOnHost === 'function') {
        await openWorkspaceOnHost(workspaceId, sessionId)
      }
      close()
    } catch (error) {
      try { console.warn('multi-host-hub: could not create host default workspace:', error) } catch {}
      setError(t('hostPicker.defaultFailed'))
    } finally {
      setBusy(false)
    }
  }

  const errorNode = error !== null
    ? h('p', { className: 'mhp-error', role: 'alert' }, error)
    : null

  const workspaceRow = (workspace: any, fallbackPath: string | null) => {
    const workspaceId = workspace !== null && workspace !== undefined && typeof workspace.workspaceId === 'string'
      ? workspace.workspaceId
      : ''
    return h('button', {
      key: workspaceId !== '' ? workspaceId : `mhp-path:${String(fallbackPath ?? '')}`,
      type: 'button',
      className: `mhp-workspace-row${workspaceId !== '' && workspaceId === currentWorkspace?.workspaceId ? ' mhp-current' : ''}`,
      disabled: busy,
      title: typeof workspace?.path === 'string' ? workspace.path : undefined,
      onClick: () => { void openTarget(workspaceId, fallbackPath ?? undefined) },
    },
    h('span', { className: 'mhp-workspace-title' }, workspaceLabel(workspace, t)),
    typeof workspace?.path === 'string' && workspace.path !== ''
      ? h('span', { className: 'mhp-workspace-path' }, workspace.path)
      : null)
  }

  const groupNode = (group: HostWorkspaceGroup) => {
    if (projectMode) {
      const matches = projectMatches(group)
      const isCurrent = group.hostId === currentHostId
      const disabled = busy || isCurrent || matches.length === 0
      return h('div', { key: group.key, className: 'mhp-group' },
        h('button', {
          type: 'button',
          className: `mhp-host-row${isCurrent ? ' mhp-current' : ''}`,
          'aria-expanded': matches.length > 1 ? expanded === group.key : undefined,
          disabled,
          title: matches.length === 0
            ? workspacePhase !== 'ready' || (needsMemberLookup && resolving)
              ? t('loading')
              : t('hostPicker.noProject')
            : undefined,
          onClick: () => { selectProjectHost(group, matches) },
        },
        h('span', { className: 'mhp-host-name' }, group.name)),
        h('div', { className: 'mhp-workspaces', hidden: expanded !== group.key },
          matches.length > 1
            ? matches.map(workspaceId => workspaceRow(
              workspaceById.get(workspaceId) ?? { workspaceId, path: projectPath ?? undefined },
              projectPath))
            : null))
    }
    return h('div', { key: group.key, className: 'mhp-group' },
      h('button', {
        type: 'button',
        className: `mhp-host-row${group.hostId === currentHostId ? ' mhp-current' : ''}`,
        'aria-expanded': group.workspaces.length === 1 ? undefined : expanded === group.key,
        disabled: busy,
        onClick: () => { selectHost(group) },
      },
      h('span', { className: 'mhp-host-name' }, group.name),
      h('span', { className: 'mhp-host-count' }, String(group.workspaces.length))),
      h('div', { className: 'mhp-workspaces', hidden: expanded !== group.key },
        group.workspaces.length === 0
          ? workspacePhase !== 'ready'
            ? h('p', { className: 'mhp-empty-text' }, t('loading'))
            : h('div', { className: 'mhp-empty' },
              h('p', { className: 'mhp-empty-text' }, t('hostPicker.noWorkspaces')),
              h('button', {
                type: 'button',
                className: 'mhp-action',
                disabled: busy,
                onClick: () => { void createDefault(group) },
              }, t('hostPicker.createDefault')))
          : group.workspaces.map(workspace => workspaceRow(workspace, null))))
  }

  const groupNodes = groups.map(groupNode)

  return h(Fragment, null,
    h('style', null, HOST_PICKER_CSS),
    h('div', { className: 'mhp-root', ref: rootRef },
      h('button', {
        type: 'button',
        className: 'mhp-trigger',
        'aria-expanded': open,
        'aria-label': `${t('hostPicker.label')}: ${currentName}`,
        title: t('hostPicker.menu'),
        disabled: busy,
        onClick: () => {
          setOpen(value => !value)
          setExpanded(null)
          setError(null)
        },
      },
      h('span', { className: 'mhp-trigger-icon', 'aria-hidden': true }, h(HostIcon, { size: 14 })),
      h('span', { className: 'mhp-trigger-label' }, currentName),
      h('span', { className: 'mhp-trigger-chevron', 'aria-hidden': true }, h(ChevronIcon, { size: 12, open }))),
      h('section', { className: 'mhp-menu', 'aria-label': t('hostPicker.menu'), hidden: !open },
        errorNode,
        groupNodes)))
}
