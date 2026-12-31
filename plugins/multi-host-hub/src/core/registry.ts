import { randomUUID } from 'node:crypto'
import { isHostId } from '../protocol/ids.js'
import { normalizeBaseUrl } from '../remote-host/api.js'
import { SCOPE } from './constants.js'
import { HubError, normalizeName, readAuthFields, readPayload, readSaveDshToken, resolveHostUrl } from './util.js'
import type { AuthModule } from './auth.js'
import type { MonitorModule } from './monitor.js'
import type { CredentialsService, HostEntry } from './types.js'

export interface RegistryDeps {
  credentials: CredentialsService
  warn: (message: string) => void
  auth: AuthModule
  monitor: MonitorModule
  invalidate: () => void
}

export interface RegistryModule {
  list(): HostEntry[]
  find(id: string): HostEntry | undefined
  refreshHosts(): Promise<void>
  settled(): Promise<void>
  saveHost(input: Record<string, any>): Promise<{ id: string; name: string; url: string }>
  deleteHost(rawId: unknown): Promise<void>
  dispose(): void
}

const LEGACY_CLOUDFLARE_ID = 'cloudflare'

export function createRegistry(deps: RegistryDeps): RegistryModule {
  const { credentials, warn } = deps
  let hosts: HostEntry[] = []
  let disposed = false
  let reconcileChain: Promise<void> = Promise.resolve()

  async function loadHosts(): Promise<HostEntry[]> {
    const entries = await credentials.listRecords()
    const result: HostEntry[] = []
    for (const entry of entries) {
      const key = typeof entry?.key === 'string' ? entry.key : ''
      if (!key.startsWith(`${SCOPE}/`)) continue
      const id = key.slice(SCOPE.length + 1)
      if (id === LEGACY_CLOUDFLARE_ID) continue
      let record: any
      try {
        record = await credentials.readRecord(key)
      } catch (error) {
        warn(`could not read host ${id}: ${error instanceof Error ? error.message : String(error)}`)
        continue
      }
      const payload = readPayload(record)
      if (payload === null) continue
      const name = normalizeName(payload.name) ?? id
      const auth = readAuthFields(payload)
      if ('error' in auth) {
        warn(`skipping host ${id} with invalid stored settings`)
        continue
      }
      const url = resolveHostUrl(payload.url, auth)
      if ('error' in url) {
        warn(`skipping host ${id} with invalid stored settings`)
        continue
      }
      deps.auth.syncOAuthState(id, payload.oauth, url.value)
      await deps.auth.restorePendingFlow(id, payload.oauthPending)
      deps.auth.syncDshCookie(id, payload.dshCookie)
      result.push({ id, name, url: url.value, dshToken: auth.dshToken })
    }
    result.sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id))
    return result
  }

  function applyHosts(next: HostEntry[]): void {
    const desired = new Map(next.map(host => [host.id, host] as const))
    for (const monitor of deps.monitor.list()) {
      const host = desired.get(monitor.host.id)
      if (host === undefined || host.url !== monitor.host.url || host.dshToken !== monitor.host.dshToken) {
        deps.monitor.stop(monitor.host.id)
      }
    }
    deps.auth.retainHosts(next)
    hosts = next
    for (const host of next) {
      if (!deps.monitor.has(host.id)) deps.monitor.start(host)
    }
  }

  function refreshHosts(): Promise<void> {
    reconcileChain = reconcileChain.then(async () => {
      if (disposed) return
      const next = await loadHosts()
      if (disposed) return
      applyHosts(next)
    }).catch((error) => {
      warn(`could not load hosts: ${error instanceof Error ? error.message : String(error)}`)
    })
    return reconcileChain
  }

  async function saveHost(input: Record<string, any>): Promise<{ id: string; name: string; url: string }> {
    const name = normalizeName(input.name)
    if (name === null) throw new HubError('invalid-name')
    const token = readSaveDshToken(input)
    if ('error' in token) throw new HubError(token.error)
    let url: { value: string }
    if (token.url !== undefined && (input.url === undefined || (typeof input.url === 'string' && input.url.trim() === ''))) {
      url = { value: token.url }
    } else {
      const normalizedUrl = normalizeBaseUrl(input.url)
      if ('error' in normalizedUrl) throw new HubError('invalid-url')
      if (token.url !== undefined && normalizedUrl.value !== token.url) throw new HubError('auth-url-mismatch')
      url = normalizedUrl
    }
    const creating = input.id === undefined
    const id = creating ? `host-${randomUUID()}` : String(input.id)
    if (!isHostId(id)) throw new HubError('invalid-id')
    if (creating && token.value === null) throw new HubError('invalid-dsh-token')
    let urlChanged = false
    try {
      await credentials.modifyRecord(`${SCOPE}/${id}`, async (current) => {
        if (creating) {
          if (current !== undefined) throw new HubError('invalid-id')
          return { kind: 'grant', payload: { name, url: url.value, dshToken: token.value } }
        }
        if (current === undefined) throw new HubError('not-found')
        const stored = readPayload(current)
        const existingAuth = stored === null ? { error: 'token' } : readAuthFields(stored)
        const existingUrl = stored === null
          ? { error: 'url' }
          : resolveHostUrl(stored.url, 'error' in existingAuth ? {} : existingAuth)
        const existingUrlValue = 'error' in existingUrl ? null : existingUrl.value
        urlChanged = existingUrlValue !== url.value
        const existingDsh = 'error' in existingAuth ? null : existingAuth.dshToken
        const nextDsh = token.value ?? existingDsh
        if (nextDsh === null || nextDsh === '') throw new HubError('invalid-dsh-token')
        const payload: Record<string, any> = { ...current.payload, name, url: url.value, dshToken: nextDsh }
        delete payload.token
        delete payload.accessToken
        if (urlChanged) {
          delete payload.oauth
          delete payload.oauthPending
          delete payload.dshCookie
        }
        return { ...current, payload }
      })
    } catch (error) {
      if (error instanceof HubError) throw error
      throw new HubError('storage', error instanceof Error ? error.message : String(error))
    }
    if (urlChanged) deps.auth.dropHost(id)
    deps.invalidate()
    await refreshHosts()
    return { id, name, url: url.value }
  }

  async function deleteHost(rawId: unknown): Promise<void> {
    const id = typeof rawId === 'string' ? rawId : ''
    if (!isHostId(id)) throw new HubError('invalid-id')
    const key = `${SCOPE}/${id}`
    let current: unknown
    try {
      current = await credentials.readRecord(key)
    } catch (error) {
      throw new HubError('storage', error instanceof Error ? error.message : String(error))
    }
    if (current === undefined) throw new HubError('not-found')
    try {
      await credentials.deleteRecord(key)
    } catch (error) {
      throw new HubError('storage', error instanceof Error ? error.message : String(error))
    }
    deps.monitor.stop(id)
    deps.auth.dropHost(id)
    deps.invalidate()
    await refreshHosts()
  }

  function dispose(): void {
    disposed = true
  }

  return {
    list: () => hosts,
    find: id => hosts.find(entry => entry.id === id),
    refreshHosts,
    settled: () => reconcileChain,
    saveHost,
    deleteHost,
    dispose,
  }
}
