import { isHostId } from '../protocol/ids.js'
import { OAUTH_CALLBACK_PATH } from '../protocol/routes.js'
import { OAuthError, buildAuthorizeUrl, discoverOAuth, exchangeOAuthCode, generatePkce, generateState, refreshOAuthToken, registerOAuthClient } from '../remote-host/oauth.js'
import type { OAuthMetadata, TokenSet } from '../remote-host/oauth.js'
import { HostError, exchangeDshSession, toHostError } from '../remote-host/api.js'
import type { ApiCookie, RemoteAuth } from '../remote-host/api.js'
import { MAX_PENDING_FLOWS, OAUTH_FLOW_TTL_MS, OAUTH_REFRESH_MARGIN_MS, SCOPE } from './constants.js'
import {
  HubError,
  isRecord,
  normalizeDshCookie,
  normalizeLocale,
  normalizeOAuthFlow,
  normalizeOAuthState,
  normalizeOrigin,
  oauthHubError,
  snapshotOAuth,
} from './util.js'
import type { CredentialsService, HostEntry, OAuthCallbackParams, OAuthFlow, OAuthState } from './types.js'

export interface AuthDeps {
  credentials: CredentialsService
  fetchImpl: typeof fetch
  now: () => number
  warn: (message: string) => void
  findHost: (id: string) => HostEntry | undefined
  refreshHosts: () => Promise<void>
  awaitHostsSettled: () => Promise<void>
  stopMonitor: (id: string) => void
  invalidate: () => void
}

export interface AuthModule {
  syncOAuthState(id: string, rawOAuth: unknown, hostUrl: string): void
  restorePendingFlow(hostId: string, rawPending: unknown): Promise<void>
  syncDshCookie(hostId: string, raw: unknown): void
  invalidateDshCookie(hostId: string, cookie?: string): Promise<void>
  cookieFor(host: HostEntry, auth: RemoteAuth, signal: AbortSignal | undefined): Promise<string>
  retainHosts(hosts: HostEntry[]): void
  dropHost(id: string): void
  oauthView(id: string): { connected: boolean; expiresAt: number | null }
  getFlow(state: string): OAuthFlow | undefined
  authFor(host: HostEntry, signal: AbortSignal | undefined, forceAccess?: boolean): Promise<{ dshToken: string; accessToken: string }>
  startOAuth(input: Record<string, any>): Promise<{ authorizeUrl: string; redirectUri: string }>
  completeOAuth(params: OAuthCallbackParams): Promise<{ hostId: string; hostName: string }>
  dispose(): void
}

function abortFailure(signal: AbortSignal): HostError {
  const reason = signal.reason
  if (reason instanceof HostError) return reason
  return new HostError('timeout', '')
}

async function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return promise
  if (signal.aborted) throw abortFailure(signal)
  let onAbort: (() => void) | null = null
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(abortFailure(signal))
    signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    return await Promise.race([promise, aborted])
  } finally {
    if (onAbort !== null) signal.removeEventListener('abort', onAbort)
  }
}

export function createAuth(deps: AuthDeps): AuthModule {
  const { credentials, fetchImpl, now, warn } = deps
  const oauthStates = new Map<string, OAuthState>()
  const oauthFlows = new Map<string, OAuthFlow>()
  const consumedStates = new Set<string>()
  const stalePendingAttempts = new Set<string>()
  const dshCookies = new Map<string, ApiCookie>()
  const dshCookiePending = new Map<string, Promise<string>>()
  const hostGenerations = new Map<string, number>()
  const knownHosts = new Map<string, string>()

  function bumpHostGeneration(hostId: string): void {
    hostGenerations.set(hostId, (hostGenerations.get(hostId) ?? 0) + 1)
    dshCookiePending.delete(hostId)
    dshCookies.delete(hostId)
  }

  function syncOAuthState(id: string, rawOAuth: unknown, hostUrl: string): void {
    const existing = oauthStates.get(id)
    if (existing !== undefined) {
      if (existing.resource !== new URL(hostUrl).origin) oauthStates.delete(id)
      return
    }
    const state = normalizeOAuthState(rawOAuth)
    if (state !== null) oauthStates.set(id, state)
  }

  function syncDshCookie(hostId: string, raw: unknown): void {
    const cookie = normalizeDshCookie(raw)
    if (cookie === null) return
    const existing = dshCookies.get(hostId)
    if (existing !== undefined && existing.expiresAt >= cookie.expiresAt) return
    dshCookies.set(hostId, cookie)
  }

  async function persistDshCookie(hostId: string, cookie: ApiCookie, generation: number): Promise<void> {
    try {
      await credentials.modifyRecord(`${SCOPE}/${hostId}`, async (current) => {
        if ((hostGenerations.get(hostId) ?? 0) !== generation) return undefined
        if (current === undefined || !isRecord(current.payload)) return undefined
        return { ...current, payload: { ...current.payload, dshCookie: { cookie: cookie.cookie, expiresAt: cookie.expiresAt } } }
      })
    } catch (error) {
      warn(`could not store DSH session cookie for ${hostId}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  async function invalidateDshCookie(hostId: string, cookie?: string): Promise<void> {
    if (cookie === undefined) {
      dshCookies.delete(hostId)
    } else {
      const current = dshCookies.get(hostId)
      if (current !== undefined && current.cookie === cookie) dshCookies.delete(hostId)
    }
    try {
      await credentials.modifyRecord(`${SCOPE}/${hostId}`, async (current) => {
        if (current === undefined || !isRecord(current.payload)) return undefined
        const stored = current.payload.dshCookie
        if (stored === undefined) return undefined
        if (cookie !== undefined && (!isRecord(stored) || stored.cookie !== cookie)) return undefined
        const payload = { ...current.payload }
        delete payload.dshCookie
        return { ...current, payload }
      })
    } catch (error) {
      warn(`could not clear DSH session cookie for ${hostId}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  async function cookieFor(
    host: HostEntry,
    auth: RemoteAuth,
    signal: AbortSignal | undefined,
  ): Promise<string> {
    const current = dshCookies.get(host.id)
    if (current !== undefined && current.expiresAt - 60000 > now()) return current.cookie
    if (signal?.aborted === true) throw abortFailure(signal)
    let pending = dshCookiePending.get(host.id)
    if (pending === undefined) {
      const generation = hostGenerations.get(host.id) ?? 0
      pending = (async () => {
        const connection = await exchangeDshSession(host.url, auth, undefined, fetchImpl, 'answer')
        if ((hostGenerations.get(host.id) ?? 0) !== generation) {
          throw new HostError('auth-failed', 'host changed during DSH session exchange')
        }
        dshCookies.set(host.id, connection)
        await persistDshCookie(host.id, connection, generation)
        if ((hostGenerations.get(host.id) ?? 0) !== generation) {
          await invalidateDshCookie(host.id, connection.cookie)
          throw new HostError('auth-failed', 'host changed during DSH session exchange')
        }
        return connection.cookie
      })()
      dshCookiePending.set(host.id, pending)
      const cleanup = (): void => {
        if (dshCookiePending.get(host.id) === pending) dshCookiePending.delete(host.id)
      }
      void pending.then(cleanup, cleanup)
    }
    return raceWithSignal(pending, signal)
  }

  function pruneOAuthFlows(nowMs: number): void {
    for (const [state, flow] of [...oauthFlows.entries()]) {
      if (nowMs - flow.createdAt > OAUTH_FLOW_TTL_MS) oauthFlows.delete(state)
    }
  }

  function evictOAuthFlows(): void {
    while (oauthFlows.size > MAX_PENDING_FLOWS) {
      let oldestState: string | undefined
      let oldestAt = Number.POSITIVE_INFINITY
      for (const [state, flow] of oauthFlows) {
        if (flow.createdAt < oldestAt) {
          oldestAt = flow.createdAt
          oldestState = state
        }
      }
      if (oldestState === undefined) break
      oauthFlows.delete(oldestState)
    }
  }

  function restoreOAuthFlow(state: string, flow: OAuthFlow): void {
    if (consumedStates.has(state)) return
    if (oauthFlows.has(state)) return
    const nowMs = now()
    if (nowMs - flow.createdAt > OAUTH_FLOW_TTL_MS) return
    pruneOAuthFlows(nowMs)
    oauthFlows.set(state, flow)
    evictOAuthFlows()
  }

  async function clearStaleOAuthPending(hostId: string, state: string): Promise<boolean> {
    const attemptKey = `${hostId}:${state}`
    if (stalePendingAttempts.has(attemptKey)) return false
    stalePendingAttempts.add(attemptKey)
    try {
      await credentials.modifyRecord(`${SCOPE}/${hostId}`, async (current) => {
        if (current === undefined || !isRecord(current.payload)) return undefined
        const pendingRaw = current.payload.oauthPending
        if (pendingRaw === undefined || pendingRaw === null) return undefined
        const pending = normalizeOAuthFlow(pendingRaw, hostId)
        if (pending !== null) {
          if (now() - pending.flow.createdAt <= OAUTH_FLOW_TTL_MS) return undefined
          if (oauthFlows.has(pending.state)) return undefined
          if (state !== '' && pending.state !== state) return undefined
        } else {
          const pendingState = isRecord(pendingRaw) && typeof pendingRaw.state === 'string' ? pendingRaw.state.trim() : ''
          if (pendingState !== '' && oauthFlows.has(pendingState)) return undefined
          if (state !== '' && pendingState !== state) return undefined
        }
        const payload = { ...current.payload }
        delete payload.oauthPending
        return { ...current, payload }
      })
      stalePendingAttempts.delete(attemptKey)
      return true
    } catch (error) {
      warn(`could not clear stale pending OAuth sign-in for ${hostId}: ${error instanceof Error ? error.message : String(error)}`)
      return false
    }
  }

  async function restorePendingFlow(hostId: string, rawPending: unknown): Promise<void> {
    const pending = normalizeOAuthFlow(rawPending, hostId)
    if (pending !== null) {
      if (now() - pending.flow.createdAt <= OAUTH_FLOW_TTL_MS) {
        restoreOAuthFlow(pending.state, pending.flow)
      } else if (!oauthFlows.has(pending.state)) {
        if (await clearStaleOAuthPending(hostId, pending.state)) consumedStates.delete(pending.state)
      }
    } else if (rawPending !== undefined && rawPending !== null) {
      const pendingState = isRecord(rawPending) && typeof rawPending.state === 'string' ? rawPending.state.trim() : ''
      if (!(pendingState !== '' && oauthFlows.has(pendingState))) {
        if (await clearStaleOAuthPending(hostId, pendingState)) {
          if (pendingState !== '') consumedStates.delete(pendingState)
        }
      }
    }
  }

  function retainHosts(hosts: HostEntry[]): void {
    const desired = new Map(hosts.map(host => [host.id, host] as const))
    for (const [id, url] of [...knownHosts.entries()]) {
      const host = desired.get(id)
      if (host === undefined || host.url !== url) bumpHostGeneration(id)
    }
    for (const id of [...dshCookies.keys()]) {
      if (!desired.has(id)) dshCookies.delete(id)
    }
    knownHosts.clear()
    for (const host of hosts) knownHosts.set(host.id, host.url)
    for (const id of [...oauthStates.keys()]) {
      const host = desired.get(id)
      if (host === undefined) {
        oauthStates.delete(id)
        continue
      }
      const state = oauthStates.get(id)
      if (state !== undefined && state.resource !== new URL(host.url).origin) oauthStates.delete(id)
    }
    for (const [state, flow] of [...oauthFlows.entries()]) {
      if (!desired.has(flow.hostId)) oauthFlows.delete(state)
    }
  }

  function dropHost(id: string): void {
    bumpHostGeneration(id)
    oauthStates.delete(id)
    for (const [state, flow] of [...oauthFlows.entries()]) {
      if (flow.hostId === id) oauthFlows.delete(state)
    }
  }

  function oauthView(id: string): { connected: boolean; expiresAt: number | null } {
    const oauth = oauthStates.get(id)
    return oauth === undefined
      ? { connected: false, expiresAt: null }
      : { connected: oauth.accessToken !== '' || oauth.refreshToken !== '', expiresAt: oauth.expiresAt > 0 ? oauth.expiresAt : null }
  }

  function getFlow(state: string): OAuthFlow | undefined {
    return oauthFlows.get(state)
  }

  async function refreshOAuth(host: { id: string }, state: OAuthState): Promise<string> {
    if (state.refreshing !== null) return state.refreshing
    const generation = hostGenerations.get(host.id) ?? 0
    const changed = (): boolean => (hostGenerations.get(host.id) ?? 0) !== generation
    const pending = (async () => {
      try {
        const tokens = await refreshOAuthToken(state.tokenEndpoint, {
          clientId: state.clientId,
          refreshToken: state.refreshToken,
        }, fetchImpl)
        if (changed()) throw new HostError('auth-failed', 'host changed during OAuth refresh')
        state.accessToken = tokens.accessToken
        state.refreshToken = tokens.refreshToken === '' ? state.refreshToken : tokens.refreshToken
        state.expiresAt = now() + tokens.expiresIn * 1000
        await persistOAuth(host.id, state, generation)
        if (changed()) throw new HostError('auth-failed', 'host changed during OAuth refresh')
        return state.accessToken
      } catch (error) {
        if (error instanceof HostError) throw error
        if (error instanceof OAuthError) {
          if (error.network) {
            const timedOut = error.detail.includes('timed out') || error.detail.includes('aborted')
            throw new HostError(timedOut ? 'timeout' : 'unreachable', error.detail)
          }
          if (changed()) throw new HostError('auth-failed', 'host changed during OAuth refresh')
          state.accessToken = ''
          state.refreshToken = ''
          state.expiresAt = 0
          await persistOAuth(host.id, state, generation)
          throw new HostError('access-required', error.detail)
        }
        throw toHostError(error)
      }
    })()
    state.refreshing = pending
    const cleanup = (): void => {
      if (state.refreshing === pending) state.refreshing = null
    }
    void pending.then(cleanup, cleanup)
    return pending
  }

  async function authFor(host: HostEntry, signal: AbortSignal | undefined, forceAccess = false): Promise<{ dshToken: string; accessToken: string }> {
    const state = oauthStates.get(host.id)
    if (state === undefined) return { dshToken: host.dshToken, accessToken: '' }
    if (state.accessToken === '' && state.refreshToken === '') return { dshToken: host.dshToken, accessToken: '' }
    const nowMs = now()
    if (!forceAccess && state.accessToken !== '' && state.expiresAt - OAUTH_REFRESH_MARGIN_MS > nowMs) {
      return { dshToken: host.dshToken, accessToken: state.accessToken }
    }
    if (state.refreshToken !== '') {
      if (signal?.aborted === true) throw abortFailure(signal)
      const accessToken = await raceWithSignal(refreshOAuth(host, state), signal)
      return { dshToken: host.dshToken, accessToken }
    }
    if (state.accessToken !== '' && state.expiresAt > nowMs) {
      return { dshToken: host.dshToken, accessToken: state.accessToken }
    }
    throw new HostError('access-required', 'Cloudflare Access re-authentication is required.')
  }

  async function persistOAuth(hostId: string, state: OAuthState, generation?: number): Promise<void> {
    try {
      await credentials.modifyRecord(`${SCOPE}/${hostId}`, async (current) => {
        if (generation !== undefined && (hostGenerations.get(hostId) ?? 0) !== generation) return undefined
        if (current === undefined || !isRecord(current.payload)) return undefined
        return { ...current, payload: { ...current.payload, oauth: snapshotOAuth(state) } }
      })
    } catch (error) {
      warn(`could not store OAuth tokens for ${hostId}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  async function persistOAuthPending(hostId: string, state: string, flow: OAuthFlow): Promise<void> {
    try {
      await credentials.modifyRecord(`${SCOPE}/${hostId}`, async (current) => {
        if (current === undefined || !isRecord(current.payload)) return undefined
        return {
          ...current,
          payload: {
            ...current.payload,
            oauthPending: {
              state,
              verifier: flow.verifier,
              clientId: flow.clientId,
              tokenEndpoint: flow.tokenEndpoint,
              resource: flow.resource,
              redirectUri: flow.redirectUri,
              locale: flow.locale,
              createdAt: flow.createdAt,
            },
          },
        }
      })
    } catch (error) {
      warn(`could not store pending OAuth sign-in for ${hostId}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  async function clearOAuthPending(hostId: string, state: string): Promise<boolean> {
    try {
      await credentials.modifyRecord(`${SCOPE}/${hostId}`, async (current) => {
        if (current === undefined || !isRecord(current.payload)) return undefined
        const pending = current.payload.oauthPending
        if (!isRecord(pending) || pending.state !== state) return undefined
        const payload = { ...current.payload }
        delete payload.oauthPending
        return { ...current, payload }
      })
      return true
    } catch (error) {
      warn(`could not clear pending OAuth sign-in for ${hostId}: ${error instanceof Error ? error.message : String(error)}`)
      return false
    }
  }

  async function startOAuth(input: Record<string, any>): Promise<{ authorizeUrl: string; redirectUri: string }> {
    const id = typeof input.id === 'string' ? input.id : ''
    if (!isHostId(id)) throw new HubError('invalid-id')
    const origin = normalizeOrigin(input.origin)
    if ('error' in origin) throw new HubError('invalid-origin')
    await deps.refreshHosts()
    const host = deps.findHost(id)
    if (host === undefined) throw new HubError('not-found')
    const redirectUri = `${origin.value}${OAUTH_CALLBACK_PATH}`
    const signal = AbortSignal.timeout(25000)
    let metadata: OAuthMetadata
    try {
      metadata = await discoverOAuth(host.url, fetchImpl, signal)
    } catch (error) {
      throw oauthHubError(error)
    }
    let clientId = ''
    const existing = oauthStates.get(id)
    if (existing !== undefined && existing.redirectUri === redirectUri && existing.tokenEndpoint === metadata.tokenEndpoint && existing.resource === metadata.resource) {
      clientId = existing.clientId
    }
    if (clientId === '') {
      try {
        const registered = await registerOAuthClient(metadata, { redirectUri, fetchImpl, signal })
        clientId = registered.clientId
      } catch (error) {
        throw oauthHubError(error)
      }
    }
    const pkce = generatePkce()
    const state = generateState()
    const nowMs = now()
    const flow: OAuthFlow = {
      hostId: id,
      verifier: pkce.verifier,
      clientId,
      tokenEndpoint: metadata.tokenEndpoint,
      resource: metadata.resource,
      redirectUri,
      locale: normalizeLocale(input.locale),
      createdAt: nowMs,
    }
    pruneOAuthFlows(nowMs)
    oauthFlows.set(state, flow)
    evictOAuthFlows()
    await persistOAuthPending(id, state, flow)
    const authorizeUrl = buildAuthorizeUrl(metadata, {
      clientId,
      redirectUri,
      challenge: pkce.challenge,
      state,
    })
    return { authorizeUrl, redirectUri }
  }

  async function completeOAuth(params: OAuthCallbackParams): Promise<{ hostId: string; hostName: string }> {
    const state = typeof params.state === 'string' ? params.state : ''
    if (state === '' || consumedStates.has(state)) throw new HubError('oauth-expired')
    let found = oauthFlows.get(state)
    if (found === undefined) {
      await deps.refreshHosts()
      if (consumedStates.has(state)) throw new HubError('oauth-expired')
      found = oauthFlows.get(state)
      if (found === undefined) throw new HubError('oauth-expired')
    }
    const flow = found
    oauthFlows.delete(state)
    consumedStates.add(state)
    const cleared = await clearOAuthPending(flow.hostId, state)
    if (cleared) {
      await deps.awaitHostsSettled()
      consumedStates.delete(state)
    }
    if (now() - flow.createdAt > OAUTH_FLOW_TTL_MS) throw new HubError('oauth-expired')
    if (typeof params.error === 'string' && params.error !== '') {
      const description = typeof params.errorDescription === 'string' && params.errorDescription !== '' ? params.errorDescription : params.error
      throw new HubError(params.error === 'access_denied' ? 'oauth-denied' : 'oauth-token-failed', description)
    }
    if (typeof params.code !== 'string' || params.code === '') throw new HubError('oauth-token-failed', 'missing authorization code')
    await deps.refreshHosts()
    const host = deps.findHost(flow.hostId)
    if (host === undefined) throw new HubError('not-found')
    let tokens: TokenSet
    try {
      tokens = await exchangeOAuthCode(flow.tokenEndpoint, {
        code: params.code,
        clientId: flow.clientId,
        redirectUri: flow.redirectUri,
        verifier: flow.verifier,
      }, fetchImpl, AbortSignal.timeout(25000))
    } catch (error) {
      throw oauthHubError(error)
    }
    const oauth: OAuthState = {
      clientId: flow.clientId,
      tokenEndpoint: flow.tokenEndpoint,
      resource: flow.resource,
      redirectUri: flow.redirectUri,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt: now() + tokens.expiresIn * 1000,
      refreshing: null,
    }
    oauthStates.set(flow.hostId, oauth)
    await persistOAuth(flow.hostId, oauth)
    deps.stopMonitor(flow.hostId)
    deps.invalidate()
    await deps.refreshHosts()
    return { hostId: flow.hostId, hostName: host.name }
  }

  function dispose(): void {
    const ids = new Set<string>([
      ...hostGenerations.keys(),
      ...dshCookiePending.keys(),
      ...dshCookies.keys(),
      ...knownHosts.keys(),
    ])
    for (const id of ids) bumpHostGeneration(id)
    oauthFlows.clear()
    oauthStates.clear()
    consumedStates.clear()
    stalePendingAttempts.clear()
    knownHosts.clear()
  }

  return {
    syncOAuthState,
    restorePendingFlow,
    syncDshCookie,
    invalidateDshCookie,
    cookieFor,
    retainHosts,
    dropHost,
    oauthView,
    getFlow,
    authFor,
    startOAuth,
    completeOAuth,
    dispose,
  }
}
