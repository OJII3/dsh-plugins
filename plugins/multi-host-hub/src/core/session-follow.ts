import { randomUUID } from 'node:crypto'
import { toHostError } from '../remote.js'
import type { StatusStream } from '../remote.js'
import { MAX_FOLLOW_PENDING_FRAMES, MAX_PROMPT_LENGTH, MAX_SESSION_REQUEST_BYTES, READ_THROUGH_TURN } from './constants.js'
import {
  HubError,
  errorResponse,
  isRecord,
  jsonResponse,
  normalizeHostId,
  normalizeSessionId,
  sessionFailureStatus,
} from './util.js'

export interface SessionFollowDeps {
  callRemote: (hostId: string, endpoint: string, args: object, signal: AbortSignal | undefined) => Promise<unknown>
  openRemoteFollow: (hostId: string, sessionId: string, signal: AbortSignal | undefined) => Promise<StatusStream>
  invalidate: () => void
}

export interface SessionFollowModule {
  handleSession(request: Request): Promise<Response>
  handleSessionFollow(request: Request): Promise<Response>
  dispose(): void
}

export function createSessionFollow(deps: SessionFollowDeps): SessionFollowModule {
  const followStreams = new Set<{ stop: () => void }>()

  async function handleSession(request: Request): Promise<Response> {
    if (request.method !== 'POST') return errorResponse('bad-request', 405)
    let text: string
    try {
      text = await request.text()
    } catch {
      return errorResponse('bad-request', 400)
    }
    if (text.length > MAX_SESSION_REQUEST_BYTES) return errorResponse('too-large', 413)
    let input: unknown
    try {
      input = JSON.parse(text)
    } catch {
      return errorResponse('bad-request', 400)
    }
    if (!isRecord(input)) return errorResponse('bad-request', 400)
    const hostId = normalizeHostId(input.hostId)
    const sessionId = normalizeSessionId(input.sessionId)
    if (hostId === null || sessionId === null) return errorResponse('bad-request', 400)
    const action = input.action
    if (action !== 'prompt' && action !== 'cancel' && action !== 'markRead') return errorResponse('bad-request', 400)
    let endpoint: string
    let args: object
    if (action === 'prompt') {
      if (typeof input.text !== 'string' || input.text.length > MAX_PROMPT_LENGTH || input.text.trim() === '') {
        return errorResponse('bad-request', 400)
      }
      const mode = input.mode === undefined ? 'queue' : input.mode
      if (mode !== 'queue' && mode !== 'steer') return errorResponse('bad-request', 400)
      endpoint = 'session/prompt'
      args = {
        request: {
          requestId: randomUUID(),
          sessionId,
          mode,
          content: [{ type: 'text', text: input.text }],
        },
      }
    } else if (action === 'cancel') {
      endpoint = 'session/cancel'
      args = { request: { sessionId } }
    } else {
      endpoint = 'sessionStatus/mark'
      args = { sessionId, action: { type: 'read', throughTurn: READ_THROUGH_TURN } }
    }
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(30000)])
    try {
      await deps.callRemote(hostId, endpoint, args, signal)
      deps.invalidate()
      return jsonResponse({ ok: true })
    } catch (error) {
      const failure = error instanceof HubError ? error : toHostError(error)
      return errorResponse(failure.code, sessionFailureStatus(failure), failure.detail)
    }
  }

  async function handleSessionFollow(request: Request): Promise<Response> {
    if (request.method !== 'GET') return errorResponse('bad-request', 405)
    let url: URL
    try {
      url = new URL(request.url)
    } catch {
      return errorResponse('bad-request', 400)
    }
    const hostId = normalizeHostId(url.searchParams.get('hostId'))
    const sessionId = normalizeSessionId(url.searchParams.get('sessionId'))
    if (hostId === null || sessionId === null) return errorResponse('bad-request', 400)
    let stream: StatusStream
    try {
      stream = await deps.openRemoteFollow(hostId, sessionId, request.signal)
    } catch (error) {
      const failure = error instanceof HubError ? error : toHostError(error)
      return errorResponse(failure.code, sessionFailureStatus(failure), failure.detail)
    }
    const encoder = new TextEncoder()
    const encode = (value: unknown): Uint8Array => encoder.encode(`${JSON.stringify(value)}\n`)
    let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null
    let pending: Uint8Array[] = []
    let finished = false
    let followHandle: { stop: () => void } | null = null
    const flush = (): void => {
      const controller = controllerRef
      if (controller === null) return
      while (pending.length > 0) {
        const desired = controller.desiredSize
        if (desired === null || desired <= 0) return
        const chunk = pending.shift()
        if (chunk === undefined) return
        try {
          controller.enqueue(chunk)
        } catch {
          finish(true)
          return
        }
      }
    }
    function onAbort(): void { finish(true) }
    function finish(close: boolean): void {
      if (finished) return
      finished = true
      request.signal.removeEventListener('abort', onAbort)
      if (followHandle !== null) followStreams.delete(followHandle)
      try { stream.cancel() } catch { /* already closed */ }
      if (close) {
        const controller = controllerRef
        if (controller !== null) {
          try {
            while (pending.length > 0) {
              const chunk = pending.shift()
              if (chunk !== undefined) controller.enqueue(chunk)
            }
            controller.close()
          } catch { /* stream already closed */ }
        }
      }
      pending = []
    }
    const queue = (value: unknown): void => {
      if (finished) return
      pending.push(encode(value))
      if (pending.length > MAX_FOLLOW_PENDING_FRAMES) {
        pending = [encode({ type: 'error', error: { code: 'too-large', detail: 'stream backlog' } })]
        finish(true)
        return
      }
      flush()
    }
    followHandle = { stop: () => finish(true) }
    followStreams.add(followHandle)
    if (request.signal.aborted) finish(true)
    else request.signal.addEventListener('abort', onAbort, { once: true })
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controllerRef = controller
        if (finished) {
          try { controller.close() } catch { /* already closed */ }
          return
        }
        stream.on('item', (value) => {
          if (value === undefined) return
          queue(value)
        })
        stream.on('error', (error) => {
          const failure = toHostError(error)
          queue({ type: 'error', error: { code: failure.code, detail: failure.detail } })
          finish(true)
        })
        stream.on('end', () => { finish(true) })
        stream.on('close', () => { finish(true) })
      },
      pull() {
        flush()
      },
      cancel() {
        finish(false)
      },
    })
    return new Response(body, {
      status: 200,
      headers: {
        'content-type': 'application/x-ndjson; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    })
  }

  function dispose(): void {
    for (const handle of [...followStreams]) handle.stop()
    followStreams.clear()
  }

  return {
    handleSession,
    handleSessionFollow,
    dispose,
  }
}
