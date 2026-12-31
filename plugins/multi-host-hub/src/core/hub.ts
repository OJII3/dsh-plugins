import { createAggregate } from './aggregate.js'
import { createAuth } from './auth.js'
import { createMonitor } from './monitor.js'
import { createRegistry } from './registry.js'
import { createRemote } from './remote.js'
import { createRoutes } from './routes.js'
import { createMultiHostHubService } from './hub-service.js'
import { createSessionFollow } from './session-follow.js'
import { isRecord } from './util.js'
import type { CreateHubDeps, HostEntry, HubRuntime, Monitor, SessionCompletion } from './types.js'

interface CoreLinks {
  findHost(id: string): HostEntry | undefined
  listHosts(): HostEntry[]
  refreshHosts(): Promise<void>
  settled(): Promise<void>
  getMonitor(id: string): Monitor | undefined
  stopMonitor(id: string): void
  invalidate(): void
}

export function createHub(deps: CreateHubDeps): HubRuntime {
  const {
    credentials,
    logger = console,
    fetchImpl = fetch,
    now = () => Date.now(),
  } = deps
  if (credentials === undefined || credentials === null) {
    throw new Error('multi-host-hub: credentials service is required')
  }
  const warn = (message: string): void => {
    try {
      logger.warn(`multi-host-hub: ${message}`)
    } catch {}
  }

  const links: CoreLinks = {
    findHost: () => undefined,
    listHosts: () => [],
    refreshHosts: async () => {},
    settled: async () => {},
    getMonitor: () => undefined,
    stopMonitor: () => {},
    invalidate: () => {},
  }

  const auth = createAuth({
    credentials,
    fetchImpl,
    now,
    warn,
    findHost: id => links.findHost(id),
    refreshHosts: () => links.refreshHosts(),
    awaitHostsSettled: () => links.settled(),
    stopMonitor: id => links.stopMonitor(id),
    invalidate: () => links.invalidate(),
  })
  const completionListeners = new Set<(completion: SessionCompletion) => void>()
  const onCompleted = (completion: SessionCompletion): void => {
    for (const listener of [...completionListeners]) {
      try {
        listener(completion)
      } catch {
        warn('session completion listener failed')
      }
    }
  }
  const monitor = createMonitor({
    fetchImpl,
    authFor: auth.authFor,
    cookieFor: auth.cookieFor,
    invalidateDshCookie: auth.invalidateDshCookie,
    onCompleted,
  })
  const remote = createRemote({
    fetchImpl,
    authFor: auth.authFor,
    cookieFor: auth.cookieFor,
    invalidateDshCookie: auth.invalidateDshCookie,
    findHost: id => links.findHost(id),
    refreshHosts: () => links.refreshHosts(),
    getMonitor: id => links.getMonitor(id),
  })
  const aggregate = createAggregate({
    now,
    refreshHosts: () => links.refreshHosts(),
    listHosts: () => links.listHosts(),
    getMonitor: id => links.getMonitor(id),
    sessionsFor: remote.sessionsFor,
  })
  const registry = createRegistry({
    credentials,
    warn,
    auth,
    monitor,
    invalidate: () => links.invalidate(),
  })

  links.findHost = registry.find
  links.listHosts = registry.list
  links.refreshHosts = registry.refreshHosts
  links.settled = registry.settled
  links.getMonitor = monitor.get
  links.stopMonitor = monitor.stop
  links.invalidate = aggregate.invalidate

  const sessionFollow = createSessionFollow({
    callRemote: remote.callRemote,
    openRemoteFollow: remote.openRemoteFollow,
    invalidate: aggregate.invalidate,
  })
  const routes = createRoutes({
    refreshHosts: registry.refreshHosts,
    listHosts: registry.list,
    saveHost: registry.saveHost,
    deleteHost: registry.deleteHost,
    startOAuth: auth.startOAuth,
    completeOAuth: auth.completeOAuth,
    getOAuthFlow: auth.getFlow,
    oauthView: auth.oauthView,
    aggregate: aggregate.aggregate,
    initializeWorkspace: async (hostId) => {
      const value = await remote.callRemote(hostId, 'workspace/initializeDefault', {}, undefined)
      return isRecord(value) && isRecord(value.workspace) ? value.workspace : null
    },
  })
  const service = createMultiHostHubService({
    hostViews: aggregate.monitorHostViews,
    findHost: registry.find,
    refreshHosts: registry.refreshHosts,
    invalidateAggregate: aggregate.invalidate,
    onInvalidate: aggregate.onInvalidate,
    onSessionCompleted: (listener) => {
      completionListeners.add(listener)
      return () => { completionListeners.delete(listener) }
    },
    listSessions: remote.listSessions,
    callRemoteRaw: remote.callRemoteRaw,
    openRemoteStreamRaw: remote.openRemoteStreamRaw,
    openRemoteEvents: remote.openRemoteEvents,
    callRemoteEventsResult: remote.callRemoteEventsResult,
    upload: remote.upload,
    hasEventConnection: remote.hasEventConnection,
  })

  function start(): Promise<void> {
    return registry.refreshHosts()
  }

  function dispose(): void {
    registry.dispose()
    remote.dispose()
    sessionFollow.dispose()
    monitor.stopAll()
    auth.dispose()
    aggregate.dispose()
    completionListeners.clear()
  }

  return {
    start,
    dispose,
    refreshHosts: registry.refreshHosts,
    invalidateAggregate: aggregate.invalidate,
    service,
    handleHosts: routes.handleHosts,
    handleAggregate: routes.handleAggregate,
    handleOAuthCallback: routes.handleOAuthCallback,
    handleSession: sessionFollow.handleSession,
    handleSessionFollow: sessionFollow.handleSessionFollow,
    handleWorkspace: routes.handleWorkspace,
  }
}
