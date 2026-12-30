import type { SessionFollowFrame, SessionWireEvent } from '@deepseek-ai/dsh-api-session-controller/types'
import { API_ROOT, ROUTE_PATHS } from '../../protocol/routes.js'
import { h, useCallback, useEffect, useRef, useState } from '../react.js'
import { postSessionAction } from '../api.js'
import type { HubStore } from '../store.js'
import { useHubData } from '../store.js'
import type { HubKey, Translate } from '../locale.js'
import { SESSION_CSS } from '../style.js'
import { displayTitle, documentIsVisible, errorMessage, hostDisplay, isObject } from '../util.js'

interface TranscriptEntry {
  seq: number
  kind: 'user' | 'assistant' | 'tool'
  text?: string
  reasoning?: string
  toolCallId?: string
  isError?: boolean
}

interface TranscriptState {
  entries: TranscriptEntry[]
  toolNames: Record<string, string>
  liveText: string
  hasMore: boolean
}

const EMPTY_TRANSCRIPT: TranscriptState = {
  entries: [],
  toolNames: {},
  liveText: '',
  hasMore: false,
}

type RemoteSessionFollowFrame = SessionFollowFrame | { type: 'error'; error: { code?: string; detail?: string } }

function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (!isObject(block)) continue
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n')
}

function contentReasoning(content: unknown): string {
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (!isObject(block)) continue
    if (block.type === 'reasoning' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n')
}

function buildTranscriptEntry(event: SessionWireEvent, seq: number): TranscriptEntry | null {
  const data: Record<string, any> = isObject(event.data as unknown)
    ? event.data as unknown as Record<string, any>
    : {}
  if (event.type === 'user/message') {
    const source = isObject(data.source) ? data.source : null
    if (source === null || source.kind !== 'user') return null
    const text = contentText(data.content)
    if (text === '') return null
    return { seq, kind: 'user', text }
  }
  if (event.type === 'assistant/message') {
    const message = isObject(data.message) ? data.message : {}
    const content = message.content
    const text = contentText(content)
    const reasoning = contentReasoning(content)
    if (text === '' && reasoning === '') return null
    return {
      seq,
      kind: 'assistant',
      text: text === '' ? undefined : text,
      reasoning: reasoning === '' ? undefined : reasoning,
    }
  }
  if (event.type === 'tool/result') {
    const message = isObject(data.message) ? data.message : {}
    const toolCallId = typeof data.toolCallId === 'string'
      ? data.toolCallId
      : (typeof message.toolCallId === 'string' ? message.toolCallId : '')
    const content = data.content !== undefined ? data.content : message.content
    const text = contentText(content)
    const isError = data.isError === true || message.isError === true
    return {
      seq,
      kind: 'tool',
      text: text === '' ? undefined : text,
      toolCallId: toolCallId === '' ? undefined : toolCallId,
      isError,
    }
  }
  return null
}

export function applyTranscriptEvent(state: TranscriptState, event: SessionWireEvent): TranscriptState {
  const seq = typeof event.seq === 'number' && Number.isFinite(event.seq) ? event.seq : 0
  let next: TranscriptState = state
  if (event.type === 'tool/call') {
    const data: Record<string, any> = isObject(event.data as unknown)
      ? event.data as unknown as Record<string, any>
      : {}
    const callId = typeof data.callId === 'string' ? data.callId : ''
    const name = typeof data.name === 'string' ? data.name : ''
    if (callId !== '' && name !== '') {
      next = { ...next, toolNames: { ...next.toolNames, [callId]: name } }
    }
  }
  if (event.surfaceOp === 'append') {
    const entry = buildTranscriptEntry(event, seq)
    if (event.type === 'assistant/message') next = { ...next, liveText: '' }
    if (entry !== null) {
      const entries = next.entries.filter(existing => existing.seq !== seq)
      entries.push(entry)
      entries.sort((left, right) => left.seq - right.seq)
      next = { ...next, entries }
    }
  }
  return next
}

function recordEvent(record: unknown): SessionWireEvent | null {
  if (!isObject(record) || record.type !== 'event' || !isObject(record.event)) return null
  return record.event as SessionWireEvent
}

export function applyTranscriptFrame(state: TranscriptState, frame: SessionFollowFrame): TranscriptState {
  if (frame.type === 'snapshot') {
    let next: TranscriptState = {
      entries: [],
      toolNames: {},
      liveText: '',
      hasMore: frame.hasMore === true,
    }
    const events: SessionWireEvent[] = []
    if (Array.isArray(frame.records)) {
      for (const record of frame.records) {
        const event = recordEvent(record)
        if (event !== null) events.push(event)
      }
    }
    events.sort((left, right) => {
      const a = typeof left.seq === 'number' && Number.isFinite(left.seq) ? left.seq : 0
      const b = typeof right.seq === 'number' && Number.isFinite(right.seq) ? right.seq : 0
      return a - b
    })
    for (const event of events) {
      next = applyTranscriptEvent(next, event)
    }
    return next
  }
  if (frame.type === 'event' && isObject(frame.event)) {
    return applyTranscriptEvent(state, frame.event)
  }
  if (frame.type === 'assistant-stream' && isObject(frame.frame)) {
    const inner = frame.frame
    if (inner.type === 'start') return { ...state, liveText: '' }
    if (inner.type === 'chunk') {
      const chunk: Record<string, any> | null = isObject(inner.chunk as unknown)
        ? inner.chunk as unknown as Record<string, any>
        : null
      if (chunk !== null && chunk.type === 'text-delta' && typeof chunk.text === 'string') {
        return { ...state, liveText: state.liveText + chunk.text }
      }
      return state
    }
    if (inner.type === 'end') return { ...state, liveText: '' }
  }
  return state
}

export function panelErrorMessage(error: unknown, t: Translate, fallbackKey: HubKey = 'sessionPanel.loadFailed'): string {
  const known = ['access-required', 'auth-failed', 'timeout', 'unreachable', 'forbidden', 'http', 'protocol', 'remote-error']
  if (isObject(error) && typeof error.code === 'string' && known.includes(error.code)) {
    return errorMessage(error, t)
  }
  const detail = isObject(error) && typeof error.detail === 'string' ? error.detail.trim() : ''
  const base = t(fallbackKey)
  return detail === '' ? base : `${base} (${detail})`
}

function snapshotRunning(frame: Extract<SessionFollowFrame, { type: 'snapshot' }>): boolean | null {
  const assistantStream = isObject(frame.assistantStream) ? frame.assistantStream : null
  if (assistantStream !== null && isObject(assistantStream.activeAttempt)) return true
  let lastType: 'turn/start' | 'turn/end' | null = null
  let lastSeq = Number.NEGATIVE_INFINITY
  if (Array.isArray(frame.records)) {
    for (const record of frame.records) {
      const event = recordEvent(record)
      if (event === null || (event.type !== 'turn/start' && event.type !== 'turn/end')) continue
      const seq = typeof event.seq === 'number' && Number.isFinite(event.seq) ? event.seq : 0
      if (seq >= lastSeq) {
        lastSeq = seq
        lastType = event.type
      }
    }
  }
  if (lastType === 'turn/start') return true
  if (lastType === 'turn/end') return false
  return null
}

export function RemoteSessionPanel(props: { t: Translate; closePanel: () => void; hubStore?: HubStore }) {
  const t = props.t
  const closePanel = props.closePanel
  const hubStore = props.hubStore
  const data = useHubData(hubStore)
  const remote = data.remoteSession ?? null
  const hostId = remote !== null ? remote.hostId : null
  const sessionId = remote !== null ? remote.sessionId : null
  const aggregate = data.aggregate
  const aggregateSessions = aggregate !== null && Array.isArray(aggregate.sessions) ? aggregate.sessions : []
  const aggregateHosts = aggregate !== null && Array.isArray(aggregate.hosts) ? aggregate.hosts : []
  const session = hostId !== null && sessionId !== null
    ? aggregateSessions.find((item: any) => isObject(item) && item.hostId === hostId && item.sessionId === sessionId)
    : undefined
  const hostById = new Map<string, any>()
  for (const hostEntry of data.hosts) {
    if (isObject(hostEntry) && typeof hostEntry.id === 'string' && typeof hostEntry.name === 'string' && typeof hostEntry.url === 'string') {
      hostById.set(hostEntry.id, hostEntry)
    }
  }
  for (const hostEntry of aggregateHosts) {
    if (isObject(hostEntry) && typeof hostEntry.id === 'string' && !hostById.has(hostEntry.id)) hostById.set(hostEntry.id, hostEntry)
  }
  const host = hostId !== null
    ? hostDisplay(hostById, { hostId, hostName: session?.hostName, hostUrl: session?.hostUrl })
    : { name: '', url: '' }
  const title = session !== undefined ? displayTitle(session.title, t) : t('session.untitled')
  const aggregateRunning = session !== undefined && session.running === true

  const [transcript, setTranscript] = useState<TranscriptState>(() => EMPTY_TRANSCRIPT)
  const [runningOverride, setRunningOverride] = useState<boolean | null>(null)
  const [loading, setLoading] = useState<boolean>(true)
  const [streamError, setStreamError] = useState<{ code?: string; detail?: string } | null>(null)
  const [streamEnded, setStreamEnded] = useState<boolean>(false)
  const [reloadToken, setReloadToken] = useState<number>(0)
  const [input, setInput] = useState<string>('')
  const [sending, setSending] = useState<boolean>(false)
  const [stopping, setStopping] = useState<boolean>(false)
  const [composerError, setComposerError] = useState<string | null>(null)
  const running = runningOverride !== null ? runningOverride : aggregateRunning
  const transcriptRef = useRef<any>(null)
  const stickToBottomRef = useRef<boolean>(true)

  const markRead = useCallback(() => {
    if (hostId === null || sessionId === null) return
    if (!documentIsVisible()) return
    void (async () => {
      try {
        const result = await postSessionAction(hostId, sessionId, 'markRead')
        if (result.ok && isObject(result.data) && result.data.ok === true) {
          if (hubStore && typeof hubStore.refresh === 'function') await hubStore.refresh(true)
        }
      } catch {
        // Read-state updates are best effort.
      }
    })()
  }, [hostId, sessionId, hubStore])
  const markReadRef = useRef(markRead)
  markReadRef.current = markRead

  const sessionKey = hostId !== null && sessionId !== null ? `${hostId}:${sessionId}` : ''
  useEffect(() => {
    setTranscript(EMPTY_TRANSCRIPT)
    setRunningOverride(null)
    setLoading(hostId !== null && sessionId !== null)
    setStreamError(null)
    setStreamEnded(false)
    setComposerError(null)
    setSending(false)
    setStopping(false)
    setInput('')
    stickToBottomRef.current = true
    if (hostId === null || sessionId === null) return undefined
    void markReadRef.current()
    return undefined
  }, [sessionKey])

  useEffect(() => {
    if (hostId === null || sessionId === null) return undefined
    const retry = (): void => { void markReadRef.current() }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', retry)
    if (typeof window !== 'undefined') window.addEventListener('focus', retry)
    return () => {
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', retry)
      if (typeof window !== 'undefined') window.removeEventListener('focus', retry)
    }
  }, [sessionKey])

  useEffect(() => {
    if (hostId === null || sessionId === null) return undefined
    const controller = new AbortController()
    let active = true
    let failed = false
    const handleFrame = (frame: RemoteSessionFollowFrame): void => {
      if (!isObject(frame)) return
      if (frame.type === 'error') {
        failed = true
        const error: Record<string, unknown> = isObject(frame.error)
          ? frame.error as unknown as Record<string, unknown>
          : {}
        setStreamError({
          code: typeof error.code === 'string' ? error.code : 'remote-error',
          detail: typeof error.detail === 'string' ? error.detail : '',
        })
        setLoading(false)
        return
      }
      if (frame.type === 'snapshot') {
        setLoading(false)
        setRunningOverride(snapshotRunning(frame))
      }
      if (frame.type === 'event' && isObject(frame.event)) {
        const event = frame.event
        if (event.type === 'turn/start') setRunningOverride(true)
        if (event.type === 'turn/end') {
          setRunningOverride(false)
          void markReadRef.current()
        }
      }
      setTranscript(previous => applyTranscriptFrame(previous, frame))
    }
    const run = async (): Promise<void> => {
      try {
        const query = `hostId=${encodeURIComponent(hostId)}&sessionId=${encodeURIComponent(sessionId)}`
        const response = await fetch(`${API_ROOT}${ROUTE_PATHS.sessionFollow}?${query}`, {
          method: 'GET',
          headers: { accept: 'application/x-ndjson' },
          cache: 'no-store',
          signal: controller.signal,
        })
        if (!response.ok) {
          let error: { code?: string; detail?: string } = { code: 'http', detail: `HTTP ${response.status}` }
          try {
            const body = await response.json()
            if (isObject(body) && isObject(body.error)) {
              error = {
                code: typeof body.error.code === 'string' ? body.error.code : 'http',
                detail: typeof body.error.detail === 'string' ? body.error.detail : '',
              }
            }
          } catch {
            // Keep the HTTP status as the error detail.
          }
          failed = true
          if (active) {
            setStreamError(error)
            setLoading(false)
          }
          return
        }
        if (response.body === null || response.body === undefined) {
          failed = true
          if (active) {
            setStreamError({ code: 'protocol', detail: '' })
            setLoading(false)
          }
          return
        }
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let newline = buffer.indexOf('\n')
          while (newline !== -1) {
            const line = buffer.slice(0, newline).trim()
            buffer = buffer.slice(newline + 1)
            if (line !== '' && active) {
              try {
                handleFrame(JSON.parse(line))
              } catch {
                // Ignore a malformed stream line.
              }
            }
            newline = buffer.indexOf('\n')
          }
        }
        buffer += decoder.decode()
        const tail = buffer.trim()
        if (tail !== '' && active) {
          try { handleFrame(JSON.parse(tail)) } catch { /* ignore malformed tail */ }
        }
        if (active) {
          setLoading(false)
          if (!failed) setStreamEnded(true)
        }
      } catch (error) {
        if (!active || controller.signal.aborted) return
        failed = true
        setStreamError({
          code: error instanceof Error && error.name === 'AbortError' ? 'timeout' : 'unreachable',
          detail: error instanceof Error ? error.message : String(error),
        })
        setLoading(false)
      }
    }
    void run()
    return () => {
      active = false
      controller.abort()
    }
  }, [sessionKey, reloadToken])

  const onTranscriptScroll = useCallback((event: any) => {
    const element = event !== null && event !== undefined && event.currentTarget !== undefined && event.currentTarget !== null
      ? event.currentTarget
      : event?.target
    if (element === null || element === undefined) return
    const scrollHeight = typeof element.scrollHeight === 'number' ? element.scrollHeight : 0
    const scrollTop = typeof element.scrollTop === 'number' ? element.scrollTop : 0
    const clientHeight = typeof element.clientHeight === 'number' ? element.clientHeight : 0
    stickToBottomRef.current = scrollHeight - scrollTop - clientHeight <= 32
  }, [])

  useEffect(() => {
    const element = transcriptRef.current
    if (element === null || element === undefined) return
    if (!stickToBottomRef.current) return
    element.scrollTop = element.scrollHeight
  }, [transcript, loading, streamError, streamEnded, sessionKey])

  const send = useCallback(async () => {
    if (sending || stopping || hostId === null || sessionId === null) return
    if (input.trim() === '') return
    setSending(true)
    setComposerError(null)
    try {
      const result = await postSessionAction(hostId, sessionId, 'prompt', { text: input, mode: 'queue' })
      if (!result.ok || !isObject(result.data) || result.data.ok !== true) {
        const error = isObject(result.data) && isObject(result.data.error) ? result.data.error : null
        setComposerError(error !== null ? panelErrorMessage(error, t, 'sessionPanel.sendFailed') : t('sessionPanel.sendFailed'))
        return
      }
      setInput('')
    } catch {
      setComposerError(t('sessionPanel.sendFailed'))
    } finally {
      setSending(false)
    }
  }, [sending, stopping, hostId, sessionId, input, t])
  const stop = useCallback(async () => {
    if (stopping || sending || hostId === null || sessionId === null) return
    setStopping(true)
    setComposerError(null)
    try {
      const result = await postSessionAction(hostId, sessionId, 'cancel')
      if (!result.ok || !isObject(result.data) || result.data.ok !== true) {
        const error = isObject(result.data) && isObject(result.data.error) ? result.data.error : null
        setComposerError(error !== null ? panelErrorMessage(error, t, 'sessionPanel.stopFailed') : t('sessionPanel.stopFailed'))
      }
    } catch {
      setComposerError(t('sessionPanel.stopFailed'))
    } finally {
      setStopping(false)
    }
  }, [stopping, sending, hostId, sessionId, t])
  const reconnect = useCallback(() => {
    setStreamError(null)
    setStreamEnded(false)
    setLoading(true)
    setReloadToken(value => value + 1)
  }, [])

  const header = h('header', { className: 'mhsr-header' },
    h('div', { className: 'mhsr-heading' },
      h('h1', { className: 'mhsr-title', title }, title),
      host.name !== '' ? h('span', { className: 'mhsr-host' }, host.name) : null),
    h('div', { className: 'mhsr-header-actions' },
      h('button', { type: 'button', className: 'mhsr-button', onClick: closePanel }, t('backToConversation'))))

  if (remote === null) {
    return h('section', { className: 'mhsr-page', 'aria-label': t('sessionPanel.title'), 'data-multi-host-hub-session': '' },
      h('style', null, SESSION_CSS),
      header,
      h('div', { className: 'mhsr-transcript', role: 'log', 'aria-live': 'polite' },
        h('p', { className: 'mhsr-notice' }, t('sessionPanel.noSession'))))
  }

  const rows: any[] = []
  if (transcript.hasMore) rows.push(h('p', { key: 'older', className: 'mhsr-notice' }, t('sessionPanel.olderHidden')))
  for (const entry of transcript.entries) {
    if (entry.kind === 'user') {
      rows.push(h('div', { key: `entry:${entry.seq}`, className: 'mhsr-message mhsr-user' },
        h('div', { className: 'mhsr-text' }, entry.text ?? '')))
    } else if (entry.kind === 'assistant') {
      rows.push(h('div', { key: `entry:${entry.seq}`, className: 'mhsr-message mhsr-assistant' },
        entry.reasoning !== undefined
          ? h('div', { className: 'mhsr-reasoning' },
            h('span', { className: 'mhsr-label' }, t('sessionPanel.reasoning')),
            entry.reasoning)
          : null,
        entry.text !== undefined ? h('div', { className: 'mhsr-text' }, entry.text) : null))
    } else {
      const toolName = entry.toolCallId !== undefined && transcript.toolNames[entry.toolCallId] !== undefined
        ? transcript.toolNames[entry.toolCallId]
        : t('sessionPanel.tool')
      rows.push(h('div', { key: `entry:${entry.seq}`, className: `mhsr-tool${entry.isError === true ? ' mhsr-tool-error' : ''}` },
        h('span', { className: 'mhsr-tool-name' }, toolName),
        entry.text !== undefined ? h('span', { className: 'mhsr-tool-result' }, entry.text) : null))
    }
  }
  if (transcript.liveText !== '') {
    rows.push(h('div', { key: 'live', className: 'mhsr-message mhsr-assistant mhsr-live' },
      h('div', { className: 'mhsr-text' }, transcript.liveText)))
  }
  if (streamError !== null) {
    rows.push(h('div', { key: 'error', className: 'mhsr-error', role: 'alert' },
      h('span', null, panelErrorMessage(streamError, t)),
      h('button', { type: 'button', className: 'mhsr-button', onClick: reconnect }, t('sessionPanel.reconnect'))))
  } else if (streamEnded) {
    rows.push(h('div', { key: 'ended', className: 'mhsr-notice' },
      h('span', null, t('sessionPanel.streamEnded')),
      ' ',
      h('button', { type: 'button', className: 'mhsr-button', onClick: reconnect }, t('sessionPanel.reconnect'))))
  } else if (loading && transcript.entries.length === 0 && transcript.liveText === '') {
    rows.push(h('p', { key: 'loading', className: 'mhsr-notice', role: 'status' }, t('sessionPanel.loading')))
  } else if (transcript.entries.length === 0 && transcript.liveText === '') {
    rows.push(h('p', { key: 'empty', className: 'mhsr-notice' }, t('sessionPanel.empty')))
  }

  const onKeyDown = (event: any) => {
    if (event.key !== 'Enter' || event.shiftKey) return
    const native = event.nativeEvent
    if (event.isComposing === true || (native !== undefined && native !== null && native.isComposing === true)) return
    event.preventDefault()
    void send()
  }

  return h('section', { className: 'mhsr-page', 'aria-label': t('sessionPanel.title'), 'data-multi-host-hub-session': '' },
    h('style', null, SESSION_CSS),
    header,
    h('div', {
      className: 'mhsr-transcript',
      role: 'log',
      'aria-live': 'polite',
      ref: transcriptRef,
      onScroll: onTranscriptScroll,
    }, rows),
    h('div', { className: 'mhsr-composer' },
      h('textarea', {
        className: 'mhsr-input',
        value: input,
        placeholder: t('sessionPanel.placeholder'),
        'aria-label': t('sessionPanel.placeholder'),
        rows: 3,
        disabled: sending,
        onChange: (event: any) => { setInput(event.target.value) },
        onKeyDown,
      }),
      composerError !== null ? h('p', { className: 'mhsr-composer-error', role: 'alert' }, composerError) : null,
      h('div', { className: 'mhsr-composer-actions' },
        running
          ? h('button', {
            type: 'button',
            className: 'mhsr-button mhsr-button-danger',
            disabled: stopping || sending,
            onClick: () => { void stop() },
          }, stopping ? t('sessionPanel.stopping') : t('sessionPanel.stop'))
          : null,
        h('button', {
          type: 'button',
          className: 'mhsr-button mhsr-button-primary',
          disabled: sending || stopping,
          onClick: () => { void send() },
        }, sending ? t('sessionPanel.sending') : t('sessionPanel.send')))))
}
