import { OAUTH_CALLBACK_PATH, ROUTE_PATHS } from '../protocol/routes.js'
import { Fragment, h, useCallback, useEffect, useMemo, useRef, useState } from './react.js'
import { requestJson } from './api.js'
import type { HostListEntry, HubStore } from './store.js'
import { useHubData } from './store.js'
import type { HubKey, Translate } from './locale.js'
import { CSS } from './style.js'
import { isObject } from './util.js'

const HOST_ERROR_KEYS: Record<string, HubKey> = {
  'invalid-name': 'hosts.error.name',
  'invalid-url': 'hosts.error.url',
  'invalid-token': 'hosts.error.dshToken',
  'invalid-dsh-token': 'hosts.error.dshToken',
  'auth-url-mismatch': 'hosts.error.authUrlMismatch',
  'not-found': 'hosts.error.notFound',
  storage: 'hosts.error.storage',
}

function formErrorKey(code: unknown): HubKey {
  return typeof code === 'string' && HOST_ERROR_KEYS[code] !== undefined ? HOST_ERROR_KEYS[code] : 'hosts.error.generic'
}

const OAUTH_ERROR_KEYS: Record<string, HubKey> = {
  'oauth-unavailable': 'hosts.oauth.error.unavailable',
  'oauth-registration-failed': 'hosts.oauth.error.registration',
  'oauth-denied': 'hosts.oauth.error.denied',
  'oauth-expired': 'hosts.oauth.error.expired',
  'oauth-token-failed': 'hosts.oauth.error.token',
  'oauth-popup-blocked': 'hosts.oauth.error.popupBlocked',
  'bad-request': 'hosts.oauth.error.restart',
  'not-found': 'hosts.error.notFound',
}

function oauthErrorText(code: unknown, detail: unknown, redirectUri: string, t: Translate): string {
  const key = typeof code === 'string' && OAUTH_ERROR_KEYS[code] !== undefined ? OAUTH_ERROR_KEYS[code] : 'hosts.oauth.error.generic'
  const base = t(key, { uri: redirectUri })
  const extra = typeof detail === 'string' ? detail.trim() : ''
  return extra === '' ? base : `${base} (${extra})`
}

function authUrlBase(raw: string): string | null {
  const text = raw.trim()
  if (!/^https?:\/\//i.test(text)) return null
  if (/[\s\u0000-\u001f\u007f]/.test(text)) return null
  let parsed: URL
  try {
    parsed = new URL(text)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  if (parsed.username !== '' || parsed.password !== '' || parsed.hash !== '') return null
  const tokens = parsed.searchParams.getAll('token')
  if (tokens.length !== 1) return null
  const token = tokens[0]
  if (token === undefined || token.trim() === '' || /[\s\u0000-\u001f\u007f]/.test(token.trim())) return null
  let path = parsed.pathname.replace(/\/+$/, '')
  if (path === '/connect') path = ''
  else if (path.endsWith('/connect')) path = path.slice(0, -'/connect'.length)
  return `${parsed.origin}${path}`
}

function HostForm(props: {
  t: Translate
  host: HostListEntry | null
  onSaved: (host: any) => void | Promise<void>
  onCancel: () => void
}) {
  const { t, host, onSaved, onCancel } = props
  const editing = host !== null
  const [name, setName] = useState(host !== null ? host.name : '')
  const [url, setUrl] = useState(host !== null ? host.url : '')
  const [dshToken, setDshToken] = useState('')
  const [saving, setSaving] = useState<boolean>(false)
  const [errorKey, setErrorKey] = useState<HubKey | null>(null)
  const autoUrlRef = useRef<string | null>(null)
  const submit = useCallback(async (event: any) => {
    event.preventDefault()
    if (saving) return
    setSaving(true)
    setErrorKey(null)
    const payload: Record<string, any> = { action: 'save', name, url, dshToken }
    if (host !== null) payload.id = host.id
    try {
      const result = await requestJson(ROUTE_PATHS.hosts, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = result.data
      if (!result.ok || !isObject(data) || data.ok !== true) {
        const code = isObject(data) && isObject(data.error) ? data.error.code : undefined
        setErrorKey(formErrorKey(code))
        return
      }
      await onSaved(isObject(data.host) ? data.host : null)
    } catch {
      setErrorKey('hosts.error.storage')
    } finally {
      setSaving(false)
    }
  }, [editing, host, name, url, dshToken, saving, onSaved])
  return h('form', { className: 'mhh-form', onSubmit: submit, noValidate: true },
    h('h3', { className: 'mhh-form-title' }, editing ? t('hosts.formTitleEdit') : t('hosts.formTitleAdd')),
    errorKey !== null ? h('p', { className: 'mhh-form-error', role: 'alert' }, t(errorKey)) : null,
    h('label', { className: 'mhh-field' },
      h('span', { className: 'mhh-field-label' }, t('hosts.name')),
      h('input', {
        className: 'mhh-input',
        type: 'text',
        name: 'name',
        value: name,
        placeholder: t('hosts.namePlaceholder'),
        autoComplete: 'off',
        maxLength: 80,
        required: true,
        disabled: saving,
        onChange: (event: any) => { setName(event.target.value) },
      }),
    ),
    h('label', { className: 'mhh-field' },
      h('span', { className: 'mhh-field-label' }, t('hosts.url')),
      h('input', {
        className: 'mhh-input',
        type: 'url',
        name: 'url',
        value: url,
        placeholder: t('hosts.urlPlaceholder'),
        autoComplete: 'off',
        inputMode: 'url',
        spellCheck: false,
        maxLength: 2048,
        required: true,
        disabled: saving,
        onChange: (event: any) => {
          autoUrlRef.current = null
          setUrl(event.target.value)
        },
      }),
    ),
    h('label', { className: 'mhh-field' },
      h('span', { className: 'mhh-field-label' }, t('hosts.dshToken')),
      h('input', {
        className: 'mhh-input',
        type: 'password',
        name: 'dshToken',
        value: dshToken,
        placeholder: editing ? t('hosts.dshTokenPlaceholderKeep') : t('hosts.dshTokenPlaceholderNew'),
        autoComplete: 'off',
        spellCheck: false,
        maxLength: 4096,
        disabled: saving,
        onChange: (event: any) => {
          const value = event.target.value
          setDshToken(value)
          const derived = authUrlBase(value)
          if (derived === null) return
          if (url.trim() === '' || url === autoUrlRef.current) {
            autoUrlRef.current = derived
            setUrl(derived)
          }
        },
      }),
    ),
    h('p', { className: 'mhh-help' }, t('hosts.dshTokenHelp')),
    h('div', { className: 'mhh-form-actions' },
      h('button', { type: 'submit', className: 'mhh-btn mhh-btn-primary', disabled: saving }, saving ? t('hosts.saving') : t('hosts.save')),
      h('button', { type: 'button', className: 'mhh-btn', disabled: saving, onClick: onCancel }, t('hosts.cancel')),
    ),
  )
}

function HostsTab(props: {
  t: Translate
  hosts: HostListEntry[]
  hostStatus: Record<string, any> | undefined
  loaded: boolean
  loading: boolean
  onChanged: (kind: string) => void | Promise<void>
}) {
  const { t, hosts, hostStatus, loaded, loading, onChanged } = props
  const [editing, setEditing] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null)
  const [busy, setBusy] = useState<boolean>(false)
  const [errorKey, setErrorKey] = useState<HubKey | null>(null)
  const [oauthError, setOauthError] = useState<{ code: string; detail: string } | null>(null)
  const [pendingFlow, setPendingFlow] = useState<{ hostId: string; wasConnected: boolean; expiresAt: number | null } | null>(null)
  const popupRef = useRef<Window | null>(null)
  const redirectUri = typeof window !== 'undefined' && window.location ? `${window.location.origin}${OAUTH_CALLBACK_PATH}` : ''
  useEffect(() => {
    if (editing !== null && editing !== 'new' && !hosts.some(host => host.id === editing)) {
      setEditing(null)
    }
  }, [hosts, editing])
  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const onMessage = (event: MessageEvent): void => {
      if (event.origin !== window.location.origin) return
      const data = event.data
      if (!isObject(data) || data.type !== 'multi-host-hub:oauth') return
      setPendingFlow(null)
      if (data.ok === true) {
        setOauthError(null)
        setErrorKey(null)
        void onChanged('oauth')
      } else {
        setOauthError({
          code: typeof data.code === 'string' ? data.code : 'oauth-token-failed',
          detail: typeof data.detail === 'string' ? data.detail : '',
        })
      }
    }
    window.addEventListener('message', onMessage)
    return () => { window.removeEventListener('message', onMessage) }
  }, [onChanged])
  useEffect(() => {
    if (pendingFlow === null) return undefined
    const flow = pendingFlow
    let cancelled = false
    const timer = setInterval(async () => {
      if (cancelled) return
      try {
        const result = await requestJson(ROUTE_PATHS.hosts)
        if (cancelled || !result.ok || !isObject(result.data) || !Array.isArray(result.data.hosts)) return
        const target = result.data.hosts.find((host: any) => isObject(host) && host.id === flow.hostId)
        const oauth = isObject(target) && isObject(target.oauth) ? target.oauth : null
        if (oauth !== null && oauth.connected === true) {
          const expiresAt = typeof oauth.expiresAt === 'number' ? oauth.expiresAt : null
          if (flow.wasConnected !== true || expiresAt !== flow.expiresAt) {
            clearInterval(timer)
            setPendingFlow(null)
            setOauthError(null)
            await onChanged('oauth')
            return
          }
        }
        if (popupRef.current !== null && popupRef.current.closed) {
          clearInterval(timer)
          setPendingFlow(null)
          void onChanged('oauth')
        }
      } catch {
        // Polling continues until the flow resolves or its timeout elapses.
      }
    }, 1500)
    const timeout = setTimeout(() => {
      if (!cancelled) setPendingFlow(null)
    }, 300000)
    return () => {
      cancelled = true
      clearInterval(timer)
      clearTimeout(timeout)
    }
  }, [pendingFlow, onChanged])
  const editingHost = editing !== null && editing !== 'new' ? hosts.find(host => host.id === editing) || null : null
  const signIn = useCallback(async (host: HostListEntry) => {
    setOauthError(null)
    setErrorKey(null)
    if (typeof window === 'undefined' || typeof window.open !== 'function') return
    const popup = window.open('about:blank', 'multi-host-hub-oauth', 'popup,width=560,height=720')
    if (popup === null || popup === undefined) {
      setOauthError({ code: 'oauth-popup-blocked', detail: '' })
      return
    }
    popupRef.current = popup
    const hostOAuth = isObject(host.oauth) ? host.oauth : { connected: false, expiresAt: null }
    let result
    try {
      result = await requestJson(ROUTE_PATHS.hosts, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'oauth-start',
          id: host.id,
          origin: window.location.origin,
          locale: typeof document !== 'undefined' && typeof document.documentElement.lang === 'string' ? document.documentElement.lang : '',
        }),
      })
    } catch {
      try { popup.close() } catch { /* popup already closed */ }
      setOauthError({ code: '', detail: '' })
      return
    }
    if (!result.ok || !isObject(result.data) || result.data.ok !== true || typeof result.data.authorizeUrl !== 'string') {
      const error = isObject(result.data) && isObject(result.data.error) ? result.data.error : {}
      try { popup.close() } catch { /* popup already closed */ }
      setOauthError({
        code: typeof error.code === 'string' ? error.code : 'oauth-unavailable',
        detail: typeof error.detail === 'string' ? error.detail : '',
      })
      return
    }
    try { popup.location.href = result.data.authorizeUrl } catch { /* the user can close the blank window */ }
    setPendingFlow({
      hostId: host.id,
      wasConnected: hostOAuth.connected === true,
      expiresAt: typeof hostOAuth.expiresAt === 'number' ? hostOAuth.expiresAt : null,
    })
  }, [])
  const remove = useCallback(async (id: string) => {
    setBusy(true)
    setErrorKey(null)
    try {
      const result = await requestJson(ROUTE_PATHS.hosts, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'delete', id }),
      })
      if (!result.ok || !isObject(result.data) || result.data.ok !== true) {
        const code = isObject(result.data) && isObject(result.data.error) ? result.data.error.code : undefined
        setErrorKey(code === 'not-found' ? 'hosts.error.notFound' : 'hosts.error.storage')
        return
      }
      setConfirming(null)
      await onChanged('removed')
    } catch {
      setErrorKey('hosts.error.storage')
    } finally {
      setBusy(false)
    }
  }, [onChanged])
  const saved = useCallback(async () => {
    setEditing(null)
    setOauthError(null)
    await onChanged('saved')
  }, [onChanged])
  return h(Fragment, null,
    h('div', { className: 'mhh-section-head' },
      h('h2', { className: 'mhh-section-title' }, t('hosts.title')),
      editing === null
        ? h('button', {
          type: 'button',
          className: 'mhh-btn mhh-btn-primary mhh-btn-small',
          onClick: () => { setEditing('new'); setConfirming(null); setErrorKey(null) },
        }, t('hosts.add'))
        : null,
    ),
    errorKey !== null ? h('p', { className: 'mhh-form-error', role: 'alert' }, t(errorKey)) : null,
    oauthError !== null
      ? h('p', { className: 'mhh-form-error', role: 'alert' }, oauthErrorText(oauthError.code, oauthError.detail, redirectUri, t))
      : null,
    h('p', { className: 'mhh-help' }, t('hosts.oauth.help', { uri: redirectUri })),
    editing !== null
      ? h(HostForm, {
        key: editing,
        t,
        host: editingHost,
        onSaved: saved,
        onCancel: () => { if (!busy) { setEditing(null); setErrorKey(null) } },
      })
      : null,
    !loaded
      ? (loading ? h('p', { className: 'mhh-loading', role: 'status' }, t('loading')) : null)
      : hosts.length === 0
        ? (editing === null
          ? h('div', { className: 'mhh-empty' },
            h('p', { className: 'mhh-empty-title' }, t('hosts.empty')),
            h('p', { className: 'mhh-empty-text' }, t('hosts.emptyHint')),
          )
          : null)
        : h('ul', { className: 'mhh-host-list' },
          hosts.map((host) => {
            const isConfirming = confirming === host.id
            const status = hostStatus !== undefined && hostStatus !== null ? hostStatus[host.id] : undefined
            const accessRequired = isObject(status) && status.status === 'error' && isObject(status.error) && status.error.code === 'access-required'
            const oauth = isObject(host.oauth) ? host.oauth : { connected: false, expiresAt: null }
            return h('li', { key: host.id, className: 'mhh-host-row' },
              h('div', { className: 'mhh-host-main' },
                h('span', { className: 'mhh-host-name' }, host.name),
                h('span', { className: 'mhh-host-url' }, host.url),
              ),
              h('div', { className: 'mhh-host-actions' },
                h('span', { className: 'mhh-badge mhh-badge-neutral' }, t('hosts.tokenSaved')),
                !isConfirming
                  ? h(Fragment, null,
                    h('button', {
                      type: 'button',
                      className: 'mhh-btn mhh-btn-small',
                      disabled: busy,
                      onClick: () => { setEditing(host.id); setConfirming(null); setErrorKey(null) },
                    }, t('hosts.edit')),
                    h('button', {
                      type: 'button',
                      className: 'mhh-btn mhh-btn-small',
                      disabled: busy,
                      onClick: () => { setConfirming(host.id); setErrorKey(null) },
                    }, t('hosts.remove')),
                  )
                  : null,
              ),
              h('div', { className: 'mhh-host-access' },
                oauth.connected === true
                  ? h(Fragment, null,
                    h('span', { className: 'mhh-badge mhh-badge-success' }, t('hosts.oauth.connected')),
                    h('button', {
                      type: 'button',
                      className: 'mhh-btn mhh-btn-small',
                      disabled: busy,
                      onClick: () => { void signIn(host) },
                    }, t('hosts.oauth.reconnect')),
                  )
                  : accessRequired
                    ? h(Fragment, null,
                      h('span', { className: 'mhh-host-access-text' }, t('hosts.oauth.required')),
                      h('button', {
                        type: 'button',
                        className: 'mhh-btn mhh-btn-primary mhh-btn-small',
                        disabled: busy,
                        onClick: () => { void signIn(host) },
                      }, t('hosts.oauth.signIn')),
                    )
                    : null,
              ),
              isConfirming
                ? h('div', { className: 'mhh-confirm' },
                  h('span', null, t('hosts.removeWarning', { name: host.name })),
                  h('button', {
                    type: 'button',
                    className: 'mhh-btn mhh-btn-danger mhh-btn-small',
                    disabled: busy,
                    onClick: () => { void remove(host.id) },
                  }, t('hosts.confirmRemove')),
                  h('button', {
                    type: 'button',
                    className: 'mhh-btn mhh-btn-small',
                    disabled: busy,
                    onClick: () => { setConfirming(null) },
                  }, t('hosts.cancel')),
                )
                : null,
            )
          }),
        ),
  )
}

export function HubPage(props: { t: Translate; closePanel: () => void; hubStore?: HubStore }) {
  const t = props.t
  const closePanel = props.closePanel
  const hubStore = props.hubStore
  const data = useHubData(hubStore)
  const { hosts, hostsLoaded, aggregate, loading, refreshing, loadError, transportStale } = data
  const [activityKey, setActivityKey] = useState<HubKey | null>(null)
  const activityTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const announce = useCallback((key: HubKey) => {
    setActivityKey(key)
    if (activityTimer.current !== null) clearTimeout(activityTimer.current)
    activityTimer.current = setTimeout(() => {
      activityTimer.current = null
      setActivityKey(null)
    }, 4000)
  }, [])
  const refreshNow = useCallback(async () => {
    if (!hubStore) return false
    return hubStore.refresh(false)
  }, [hubStore])
  const hostsChanged = useCallback(async (kind: string) => {
    const ok = await refreshNow()
    if (ok) announce(kind === 'removed' ? 'hosts.removed' : kind === 'oauth' ? 'hosts.oauthConnected' : 'hosts.saved')
  }, [refreshNow, announce])
  useEffect(() => () => {
    if (activityTimer.current !== null) clearTimeout(activityTimer.current)
  }, [])
  const hostStatus = useMemo(() => {
    const map: Record<string, any> = {}
    if (aggregate !== null && Array.isArray(aggregate.hosts)) {
      for (const host of aggregate.hosts) {
        if (isObject(host) && typeof host.id === 'string') map[host.id] = host
      }
    }
    return map
  }, [aggregate])
  return h('section', { className: 'mhh-page', 'aria-label': t('title'), 'data-multi-host-hub': '' },
    h('style', null, CSS),
    h('div', { className: 'mhh-scroll' },
      h('div', { className: 'mhh-content' },
        h('header', { className: 'mhh-heading' },
          h('h1', { className: 'mhh-title' }, t('title')),
          h('div', { className: 'mhh-heading-actions' },
            h('button', {
              type: 'button',
              className: 'mhh-btn mhh-btn-small',
              disabled: refreshing,
              'aria-busy': refreshing,
              onClick: () => { void refreshNow() },
            }, refreshing ? t('refreshing') : t('refresh')),
            h('button', {
              type: 'button',
              className: 'mhh-btn mhh-btn-small',
              onClick: () => { closePanel() },
            }, t('backToConversation')),
          ),
        ),
        activityKey !== null ? h('p', { className: 'mhh-activity', role: 'status' }, t(activityKey)) : null,
        transportStale === true
          ? h('div', { className: 'mhh-banner', role: 'alert' },
            h('span', null, t('transport.stale')),
          )
          : null,
        loadError !== null
          ? h('div', { className: 'mhh-banner', role: 'alert' },
            h('span', null, t('loadError'), ' ', h('span', { className: 'mhh-detail' }, loadError)),
            h('button', { type: 'button', className: 'mhh-btn mhh-btn-small', onClick: () => { void refreshNow() } }, t('retry')),
          )
          : null,
        h(HostsTab, { t, hosts, hostStatus, loaded: hostsLoaded, loading, onChanged: hostsChanged }),
      ),
    ),
  )
}
