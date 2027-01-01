import http from 'node:http'
import { createHash, randomUUID } from 'node:crypto'

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

function encodeServerFrame(opcode, payload) {
  const length = payload.length
  let header
  if (length < 126) {
    header = Buffer.from([0x80 | opcode, length])
  } else if (length < 65536) {
    header = Buffer.alloc(4)
    header[0] = 0x80 | opcode
    header[1] = 126
    header.writeUInt16BE(length, 2)
  } else {
    header = Buffer.alloc(10)
    header[0] = 0x80 | opcode
    header[1] = 127
    header.writeBigUInt64BE(BigInt(length), 2)
  }
  return Buffer.concat([header, payload])
}

function writeFrameIfOpen(socket, frame) {
  try {
    socket.write(frame)
  } catch {}
}

function cookieValue(header, name) {
  if (typeof header !== 'string') return undefined
  for (const part of header.split(';')) {
    const index = part.indexOf('=')
    if (index === -1) continue
    const key = part.slice(0, index).trim()
    const value = part.slice(index + 1).trim()
    if (key === name && value !== '') return value
  }
  return undefined
}

export async function startFakeDsh(options = {}) {
  const rawBasePath = typeof options.basePath === 'string' ? options.basePath.trim() : ''
  const basePath = rawBasePath === '' || rawBasePath === '/'
    ? ''
    : `/${rawBasePath.replace(/^\/+|\/+$/g, '')}`
  const state = {
    token: options.token ?? 'dsh-launch-token',
    oauth: options.oauth ?? null,
    rootExchange: options.rootExchange !== false,
    basePath,
    url: '',
    sessions: options.sessions ?? [],
    readStates: options.readStates ?? [],
    statusError: options.statusError === true,
    changedState: options.changedState ?? null,
    unaryErrors: options.unaryErrors ?? {},
    unaryValues: options.unaryValues ?? {},
    sessionFollow: options.sessionFollow ?? null,
    eventsFrames: options.eventsFrames ?? [],
    eventsEnd: options.eventsEnd === true,
    eventsError: options.eventsError ?? null,
    streamScripts: options.streamScripts ?? {},
    endpointOpens: {},
    statusBaselineDelayMs: options.statusBaselineDelayMs ?? 0,
    statusChangedDelayMs: options.statusChangedDelayMs ?? 25,
    sessionListDelayMs: options.sessionListDelayMs ?? 0,
    connectDelayMs: options.connectDelayMs ?? 0,
    uploadFailures: options.uploadFailures ?? 0,
    uploadResponseHeaders: options.uploadResponseHeaders ?? null,
    uploadIncludeContentLength: options.uploadIncludeContentLength === true,
    uploadRejectedCookies: [],
    peers: new Map(),
    browserSessions: new Map(),
    connects: 0,
    rootExchanges: 0,
    connectInteractions: [],
    listCalls: 0,
    streamOpens: 0,
    followClosed: 0,
    sessionActions: [],
    followOpens: [],
    eventOpens: [],
    eventResults: [],
    uplinkFrames: [],
    uploads: [],
    openSockets: new Set(),
    eventSockets: new Set(),
    requests: [],
  }
  const accessChallengeHeaders = () => ({
    'content-type': 'application/json',
    'www-authenticate': `Bearer realm="OAuth", error="invalid_token", error_description="Missing or invalid access token", resource_metadata="${state.url}/.well-known/cloudflare-access-protected-resource/"`,
  })
  const accessChallengeBody = () => JSON.stringify({
    error: 'invalid_token',
    error_description: 'Missing or invalid access token',
    resource_metadata: `${state.url}/.well-known/cloudflare-access-protected-resource/`,
  })
  const authorized = (request) => {
    if (state.oauth === null) return true
    const header = request.headers.authorization ?? ''
    const token = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : ''
    return token !== '' && state.oauth.verify(token) === true
  }
  const resolvePeer = (request) => {
    const browserId = cookieValue(request.headers.cookie, 'dsh-browser')
    if (browserId !== undefined) {
      return { id: browserId, peer: state.browserSessions.get(browserId) }
    }
    const id = cookieValue(request.headers.cookie, 'dsh-fake')
    return { id, peer: id === undefined ? undefined : state.peers.get(id) }
  }
  const stripBase = (pathname) => {
    if (state.basePath === '') return pathname
    if (pathname === state.basePath) return '/'
    if (pathname.startsWith(`${state.basePath}/`)) return pathname.slice(state.basePath.length)
    return null
  }
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://fake')
    const pathname = stripBase(url.pathname)
    state.requests.push({
      method: request.method,
      path: url.pathname,
      authorization: request.headers.authorization ?? null,
    })
    if (pathname === null) {
      response.writeHead(404, { 'content-type': 'text/plain' })
      response.end('not found')
      return
    }
    if (request.method === 'GET' && (pathname === '/.well-known/cloudflare-access-protected-resource' || pathname === '/.well-known/cloudflare-access-protected-resource/')) {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({
        resource: state.url,
        protected: true,
        ...(state.oauth === null ? {} : { team_domain: 'fake-team' }),
        authorization_servers: state.oauth === null ? [] : [state.oauth.url],
        ...(state.oauth === null ? {} : { authentication_methods: [{ name: 'oauth' }] }),
      }))
      return
    }
    if (!authorized(request)) {
      response.writeHead(401, accessChallengeHeaders())
      response.end(accessChallengeBody())
      return
    }
    if (request.method === 'GET' && pathname === '/') {
      if (url.searchParams.has('token')) {
        if (!state.rootExchange) {
          response.writeHead(200, { 'content-type': 'text/plain' })
          response.end('ok')
          return
        }
        if (url.searchParams.get('token') !== state.token) {
          response.writeHead(401, { 'content-type': 'text/plain' })
          response.end('unauthorized')
          return
        }
        const id = randomUUID()
        state.browserSessions.set(id, {
          revoked: false,
          browser: true,
          interactions: 'answer',
          eventClientId: undefined,
          eventIds: new Set(),
        })
        state.rootExchanges += 1
        const respond = () => {
          if (response.destroyed || response.writableEnded) return
          response.writeHead(303, {
            'cache-control': 'no-store',
            location: '/',
            'set-cookie': `dsh-browser=${id}; Path=/; HttpOnly; Max-Age=2592000`,
          })
          response.end()
        }
        if (state.connectDelayMs > 0) setTimeout(respond, state.connectDelayMs).unref?.()
        else respond()
        return
      }
      response.writeHead(200, { 'content-type': 'text/plain' })
      response.end('ok')
      return
    }
    if (request.method === 'GET' && pathname === '/connect') {
      if (url.searchParams.get('token') !== state.token) {
        response.writeHead(401, { 'content-type': 'text/plain' })
        response.end('unauthorized')
        return
      }
      const id = randomUUID()
      state.peers.set(id, {
        revoked: false,
        ws: false,
        interactions: url.searchParams.get('interactions'),
        eventClientId: undefined,
        eventIds: new Set(),
      })
      state.connects += 1
      state.connectInteractions.push(url.searchParams.get('interactions'))
      const respond = () => {
        if (response.destroyed || response.writableEnded) return
        response.writeHead(302, {
          'cache-control': 'no-store',
          location: './api/remote.mux',
          'set-cookie': `dsh-fake=${id}; Path=/; HttpOnly; Max-Age=3600`,
        })
        response.end()
      }
      if (state.connectDelayMs > 0) setTimeout(respond, state.connectDelayMs).unref?.()
      else respond()
      return
    }
    if (request.method === 'POST' && pathname.startsWith('/api/')) {
      const endpoint = pathname.slice('/api/'.length)
      const { id, peer } = resolvePeer(request)
      if (peer === undefined || peer.revoked) {
        response.writeHead(401, { 'content-type': 'text/plain' })
        response.end('unauthorized')
        return
      }
      if (endpoint === 'session/uploadFileBinary') {
        if (state.uploadFailures > 0) {
          state.uploadFailures -= 1
          state.uploadRejectedCookies.push(id ?? null)
          peer.revoked = true
          response.writeHead(401, { 'content-type': 'text/plain' })
          response.end('unauthorized')
          return
        }
        const chunks = []
        for await (const chunk of request) chunks.push(Buffer.from(chunk))
        const body = Buffer.concat(chunks)
        const sessionId = url.searchParams.get('sessionId')
        const name = url.searchParams.get('name')
        const mediaType = url.searchParams.get('mediaType')
        state.uploads.push({
          sessionId,
          name,
          mediaType,
          body: body.toString('utf8'),
          bytes: body.length,
          contentType: request.headers['content-type'] ?? null,
          cookie: id,
          authorization: request.headers.authorization ?? null,
        })
        const index = state.uploads.length
        const value = mediaType === null
          ? {
            receiptId: `receipt-${index}`,
            file: { attachmentId: `att-${index}`, name: name ?? 'upload', bytes: body.length },
          }
          : {
            receiptId: `receipt-${index}`,
            image: {
              attachmentId: `att-${index}`,
              mediaType,
              bytes: body.length,
              width: 1,
              height: 1,
              ...(name === null ? {} : { name }),
            },
          }
        const payload = JSON.stringify({ ok: true, value })
        const headers = {
          'content-type': 'application/json',
          ...(state.uploadIncludeContentLength ? { 'content-length': String(Buffer.byteLength(payload)) } : {}),
          ...(state.uploadResponseHeaders ?? {}),
        }
        response.writeHead(200, headers)
        response.end(payload)
        return
      }
      let text = ''
      for await (const chunk of request) text += chunk
      let message
      try {
        message = JSON.parse(text)
      } catch {
        response.writeHead(400)
        response.end('bad json')
        return
      }
      if (message?.type !== 'client-request' || message.method !== endpoint) {
        response.writeHead(400)
        response.end('bad envelope')
        return
      }
      state.sessionActions.push({
        endpoint,
        args: message.payload?.args ?? null,
        rpcId: message.rpcId,
        cookie: id,
      })
      if (endpoint.startsWith('workspace/')) {
        const injectedError = state.unaryErrors[endpoint]
        if (injectedError !== undefined && injectedError !== null) {
          const body = {
            type: 'server-response',
            rpcId: message.rpcId,
            result: {
              ok: false,
              error: typeof injectedError === 'object'
                ? injectedError
                : { code: 'fake-error', message: 'injected failure' },
            },
          }
          response.writeHead(200, { 'content-type': 'application/json' })
          response.end(JSON.stringify(body))
          return
        }
        const configured = state.unaryValues[endpoint]
        const value = typeof configured === 'function'
          ? configured(message.payload?.args ?? null)
          : configured !== undefined ? configured : {}
        const body = {
          type: 'server-response',
          rpcId: message.rpcId,
          result: { ok: true, value },
        }
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify(body))
        return
      }
      if (![
        'session/list',
        'session/prompt',
        'session/cancel',
        'sessionStatus/mark',
        'session/events',
        'session/fork',
        'session/rename',
        'session/updateQueue',
        'session/resumeQueue',
        'session/selectModel',
        'session/projections',
        'session/attachment',
        'commands/list',
        'commands/execute',
        'userQuestions/answer',
        'userQuestions/holdTimeout',
        'skills/list',
        'fileReferences/search',
        'workspaceFiles/read',
        'officePreview/open',
        'agentPresets/list',
        'goals/list',
        'actionCards/list',
        'worktreeUi/list',
        'sessionReferenceResolver/resolve',
        'fileUploads/upload',
        'terminal/list',
        'terminal/create',
        'terminal/close',
        'terminal/rename',
        'terminal/handBack',
        'terminal/environment',
        'terminal/shells',
        'subagents/prompt',
        'subagents/interruptByUser',
        'subagents/selectModelByUser',
        'job/kill',
        'sessionAutoResume/decide',
        'messageFeedback/list',
        'messageFeedback/put',
        'messageFeedback/delete',
        'sessionFeedback/record',
        'officePreview/command',
        'officePreview/availability',
        'officePreview/info',
        'officePreview/input',
        'officePreview/pagePreview',
        'officePreview/paint',
        'officePreview/part',
        'officePreview/presentation',
        'officePreview/reconnect',
        'officePreview/release',
        'officePreview/selection',
        'officePreview/values',
        'officePreview/viewport',
        'forgePanel/localDiff',
        '$events/result',
      ].includes(endpoint)) {
        response.writeHead(404, { 'content-type': 'text/plain' })
        response.end('not found')
        return
      }
      if (endpoint === '$events/result') {
        const args = message.payload?.args ?? null
        const argsRecord = typeof args === 'object' && args !== null && !Array.isArray(args)
        let failure = null
        if (!argsRecord || typeof args.clientId !== 'string' || typeof args.eventId !== 'string') {
          failure = { code: 'gateway/arguments-invalid', message: 'invalid Remote event result', details: {} }
        } else if (peer.eventClientId === undefined || peer.eventClientId !== args.clientId) {
          failure = { code: 'gateway/interactions-forbidden', message: 'Remote event result belongs to another Peer', details: {} }
        } else if (!peer.eventIds.has(args.eventId)) {
          failure = { code: 'gateway/internal', message: 'Remote event result identifies no pending event', details: {} }
        }
        if (failure !== null) {
          const body = {
            type: 'server-response',
            rpcId: message.rpcId,
            result: { ok: false, error: failure },
          }
          response.writeHead(200, { 'content-type': 'application/json' })
          response.end(JSON.stringify(body))
          return
        }
        state.eventResults.push({ peerId: id, args })
        const body = {
          type: 'server-response',
          rpcId: message.rpcId,
          result: { ok: true, value: undefined },
        }
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify(body))
        return
      }
      const injectedError = state.unaryErrors[endpoint]
      if (injectedError !== undefined && injectedError !== null) {
        const body = {
          type: 'server-response',
          rpcId: message.rpcId,
          result: {
            ok: false,
            error: typeof injectedError === 'object'
              ? injectedError
              : { code: 'fake-error', message: 'injected failure' },
          },
        }
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify(body))
        return
      }
      if (endpoint === 'session/list') state.listCalls += 1
      let value
      if (Object.prototype.hasOwnProperty.call(state.unaryValues, endpoint)) {
        const configured = state.unaryValues[endpoint]
        value = typeof configured === 'function' ? configured(message.payload?.args ?? null) : configured
      } else if (endpoint === 'session/list') {
        value = { items: state.sessions }
      } else if (endpoint === 'session/events') {
        value = { records: [], hasMore: false }
      } else if (endpoint === 'officePreview/command') {
        value = { documentId: message.payload?.args?.documentId }
      } else {
        value = {}
      }
      const body = {
        type: 'server-response',
        rpcId: message.rpcId,
        result: { ok: true, value },
      }
      const respond = () => {
        if (response.destroyed || response.writableEnded) return
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify(body))
      }
      if (endpoint === 'session/list' && state.sessionListDelayMs > 0) {
        setTimeout(respond, state.sessionListDelayMs).unref?.()
      } else {
        respond()
      }
      return
    }
    response.writeHead(404, { 'content-type': 'text/plain' })
    response.end('not found')
  })
  server.on('upgrade', (request, socket) => {
    const url = new URL(request.url ?? '/', 'http://fake')
    const pathname = stripBase(url.pathname)
    state.requests.push({
      method: request.method,
      path: url.pathname,
      authorization: request.headers.authorization ?? null,
      upgrade: true,
    })
    const deny = (status) => {
      socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`)
      socket.destroy()
    }
    if (!authorized(request)) {
      const challenge = accessChallengeHeaders()['www-authenticate']
      socket.write(`HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: ${challenge}\r\nConnection: close\r\n\r\n`)
      socket.destroy()
      return
    }
    if (pathname !== '/api/remote.mux') {
      deny('404 Not Found')
      return
    }
    const { id, peer } = resolvePeer(request)
    if (peer === undefined || peer.revoked || (!peer.browser && peer.ws)) {
      deny('401 Unauthorized')
      return
    }
    if (!peer.browser) peer.ws = true
    const key = request.headers['sec-websocket-key']
    if (typeof key !== 'string') {
      deny('400 Bad Request')
      return
    }
    const accept = createHash('sha1').update(`${key}${GUID}`).digest('base64')
    socket.write([
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '',
      '',
    ].join('\r\n'))
    state.openSockets.add(socket)
    let buffer = Buffer.alloc(0)
    let closed = false
    let followOpened = false
    const sendJson = (value) => {
      if (closed || socket.destroyed) return
      try {
        socket.write(encodeServerFrame(0x1, Buffer.from(JSON.stringify(value), 'utf8')))
      } catch {}
    }
    const runStreamScript = (streamId, endpoint, entries) => {
      let index = 0
      const next = () => {
        if (closed || index >= entries.length) return
        const entry = entries[index]
        index += 1
        let delayMs = 0
        let kind = 'item'
        let payload = entry
        if (entry !== null && typeof entry === 'object' && !Array.isArray(entry)) {
          if (typeof entry.delayMs === 'number' && entry.delayMs > 0) delayMs = entry.delayMs
          if (typeof entry.type !== 'string') {
            if (Object.prototype.hasOwnProperty.call(entry, 'end')) {
              kind = 'end'
              payload = null
            } else if (Object.prototype.hasOwnProperty.call(entry, 'error')) {
              kind = 'error'
              payload = entry.error
            } else if (Object.prototype.hasOwnProperty.call(entry, 'value')) {
              kind = 'item'
              payload = entry.value
            }
          }
        }
        const sendStep = () => {
          if (closed) return
          if (kind === 'item') sendJson({ type: 'item', streamId, value: payload })
          else if (kind === 'error') sendJson({ type: 'error', streamId, error: payload })
          else if (kind === 'end') sendJson({ type: 'end', streamId })
          next()
        }
        if (delayMs > 0) setTimeout(sendStep, delayMs).unref?.()
        else sendStep()
      }
      next()
    }
    const finish = () => {
      if (closed) return
      closed = true
      state.openSockets.delete(socket)
      state.eventSockets.delete(socket)
      if (followOpened) state.followClosed += 1
      if (!peer.browser && peer.ws) {
        peer.ws = false
        peer.revoked = true
      }
    }
    socket.on('close', finish)
    socket.on('error', finish)
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk])
      for (;;) {
        if (buffer.length < 2) return
        const first = buffer[0]
        const second = buffer[1]
        const opcode = first & 0x0f
        const masked = (second & 0x80) !== 0
        let length = second & 0x7f
        let offset = 2
        if (length === 126) {
          if (buffer.length < 4) return
          length = buffer.readUInt16BE(2)
          offset = 4
        } else if (length === 127) {
          if (buffer.length < 10) return
          length = Number(buffer.readBigUInt64BE(2))
          offset = 10
        }
        let mask
        if (masked) {
          if (buffer.length < offset + 4) return
          mask = buffer.subarray(offset, offset + 4)
          offset += 4
        }
        if (buffer.length < offset + length) return
        const payload = Buffer.from(buffer.subarray(offset, offset + length))
        if (masked) {
          for (let index = 0; index < payload.length; index += 1) payload[index] ^= mask[index & 3]
        }
        buffer = buffer.subarray(offset + length)
        if (opcode === 0x8) {
          writeFrameIfOpen(socket, encodeServerFrame(0x8, Buffer.alloc(0)))
          socket.end()
          return
        }
        if (opcode === 0x9) {
          writeFrameIfOpen(socket, encodeServerFrame(0xa, payload))
          continue
        }
        if (opcode !== 0x1) continue
        let message
        try {
          message = JSON.parse(payload.toString('utf8'))
        } catch {
          continue
        }
        if (message?.type === 'item' || message?.type === 'end' || message?.type === 'cancel') {
          state.uplinkFrames.push({
            type: message.type,
            streamId: message.streamId,
            ...(Object.prototype.hasOwnProperty.call(message, 'value') ? { value: message.value } : {}),
          })
          continue
        }
        if (message?.type !== 'open') continue
        const endpoint = message.endpoint
        state.endpointOpens[endpoint] = (state.endpointOpens[endpoint] ?? 0) + 1
        const scriptFor = (targetEndpoint) => {
          const configured = state.streamScripts[targetEndpoint]
          if (configured === undefined) return null
          return typeof configured === 'function'
            ? configured(message.payload?.args ?? null, { count: state.endpointOpens[targetEndpoint], state })
            : configured
        }
        const defaultStreamScript = (targetEndpoint, args) => {
          if (targetEndpoint === 'terminal/attach') {
            return [{
              value: {
                type: 'snapshot',
                sequence: 0,
                screen: '',
                info: {
                  id: args?.id ?? 'terminal-1',
                  title: 'terminal',
                  shell: 'bash',
                  cwd: '/work',
                  cols: 80,
                  rows: 24,
                  state: 'running',
                  exitCode: null,
                  origin: 'user',
                  control: 'user',
                },
                writable: true,
              },
            }]
          }
          if (targetEndpoint === 'terminal/watch') return [{ value: [] }, { end: true }]
          if (targetEndpoint === 'terminal/retain') return [{ value: {}, end: true }]
          if (targetEndpoint === 'job/list') return [{ value: { type: 'rows', jobs: [] } }, { end: true }]
          if (targetEndpoint === 'job/follow') {
            return [{
              value: {
                type: 'status',
                job: { id: 'job-1', kind: 'bash', label: 'job', status: 'finished', startedAt: 1, output: { total: 0, earliest: 0 } },
              },
            }, { end: true }]
          }
          if (targetEndpoint === 'toolResults/watch') return [{ value: { available: true, value: null } }, { end: true }]
          if (targetEndpoint === 'sessionAutoResume/watch') {
            return [{
              value: { previousRun: 'settled', selectionLimit: 5, items: [], earlierRuns: [] },
            }, { end: true }]
          }
          if (targetEndpoint === 'officePreview/open') {
            return [
              { value: { kind: 'stage', stage: 'document' } },
              {
                value: {
                  kind: 'opened',
                  document: {
                    documentId: 'doc-1',
                    info: {},
                    format: 'docx',
                    version: '1',
                    rendering: {
                      operationTimeoutMs: 1000,
                      overscanViewports: 0.1,
                      reanchorHysteresis: 0.1,
                      zoomSettleMs: 100,
                      creditRetryLimit: 3,
                      maxPagePreviewBytes: 1024,
                    },
                  },
                },
              },
              { end: true },
            ]
          }
          if (targetEndpoint === 'officePreview/events') {
            return [{
              value: { documentId: 'doc-1', event: { kind: 'callback', type: 1, payload: 'x' } },
            }, { end: true }]
          }
          if (targetEndpoint === 'forgePanel/follow') {
            return [{
              value: {
                directory: '/work',
                checkout: { state: 'none' },
                repository: null,
                readiness: null,
                changeRequests: [],
                worktree: { created: null, missing: null, restoration: null },
                local: null,
              },
            }, { end: true }]
          }
          return null
        }
        const genericStreams = new Set([
          'terminal/attach',
          'terminal/watch',
          'terminal/retain',
          'job/list',
          'job/follow',
          'toolResults/watch',
          'sessionAutoResume/watch',
          'officePreview/open',
          'officePreview/events',
          'forgePanel/follow',
        ])
        if (genericStreams.has(message.endpoint)) {
          state.streamOpens += 1
          state.followOpens.push({ endpoint: message.endpoint, args: message.payload?.args ?? null, streamId: message.streamId })
          const configured = scriptFor(message.endpoint)
          if (configured !== null) {
            runStreamScript(message.streamId, message.endpoint, configured)
            continue
          }
          const defaults = defaultStreamScript(message.endpoint, message.payload?.args ?? null)
          if (defaults !== null) runStreamScript(message.streamId, message.endpoint, defaults)
          continue
        }
        if (message.endpoint === 'sessionStatus/follow') {
          state.streamOpens += 1
          state.followOpens.push({ endpoint: message.endpoint, args: message.payload?.args ?? null, streamId: message.streamId })
          const configured = scriptFor(message.endpoint)
          if (configured !== null) {
            runStreamScript(message.streamId, message.endpoint, configured)
            continue
          }
          if (state.statusError) {
            sendJson({
              type: 'error',
              streamId: message.streamId,
              error: { code: 'gateway/unknown-endpoint', message: 'no status service', details: {} },
            })
            continue
          }
          const sendBaseline = () => {
            if (closed) return
            sendJson({
              type: 'item',
              streamId: message.streamId,
              value: { type: 'baseline', items: state.readStates },
            })
          }
          if (state.statusBaselineDelayMs > 0) setTimeout(sendBaseline, state.statusBaselineDelayMs).unref?.()
          else sendBaseline()
          if (state.changedState !== null) {
            setTimeout(() => {
              if (closed) return
              sendJson({
                type: 'item',
                streamId: message.streamId,
                value: { type: 'changed', state: state.changedState },
              })
            }, state.statusChangedDelayMs).unref?.()
          }
          continue
        }
        if (message.endpoint === 'session/control' || message.endpoint === 'workspace/follow' || message.endpoint === 'session/searchStream') {
          state.streamOpens += 1
          state.followOpens.push({ endpoint: message.endpoint, args: message.payload?.args ?? null, streamId: message.streamId })
          const configured = scriptFor(message.endpoint)
          if (configured !== null) {
            runStreamScript(message.streamId, message.endpoint, configured)
            continue
          }
          if (message.endpoint === 'session/control') {
            runStreamScript(message.streamId, message.endpoint, [{ value: { type: 'baseline', value: { projections: {} } } }])
          } else if (message.endpoint === 'workspace/follow') {
            runStreamScript(message.streamId, message.endpoint, [{
              value: { type: 'baseline', value: { items: [], environments: [], archivedSessionIds: [], pinnedSessionIds: [] } },
            }])
          } else {
            runStreamScript(message.streamId, message.endpoint, [
              { value: { type: 'matches', items: [] } },
              { value: { type: 'done', hasMore: false, available: true, complete: true } },
              { end: true },
            ])
          }
          continue
        }
        if (message.endpoint === 'session/follow') {
          followOpened = true
          state.streamOpens += 1
          state.followOpens.push({ endpoint: message.endpoint, args: message.payload?.args ?? null, streamId: message.streamId })
          const config = state.sessionFollow ?? {}
          const snapshot = config.snapshot ?? {
            type: 'snapshot',
            header: {},
            cursor: 0,
            records: [],
            hasMore: false,
            projections: {},
          }
          const steps = []
          steps.push(() => sendJson({ type: 'item', streamId: message.streamId, value: snapshot }))
          for (const event of config.events ?? []) {
            steps.push(() => sendJson({
              type: 'item',
              streamId: message.streamId,
              value: { type: 'event', event },
            }))
          }
          for (const frame of config.assistantFrames ?? []) {
            steps.push(() => sendJson({
              type: 'item',
              streamId: message.streamId,
              value: { type: 'assistant-stream', frame },
            }))
          }
          if (config.error !== undefined && config.error !== null) {
            steps.push(() => sendJson({ type: 'error', streamId: message.streamId, error: config.error }))
          } else if (config.end !== false) {
            steps.push(() => sendJson({ type: 'end', streamId: message.streamId }))
          }
          const delayMs = typeof config.delayMs === 'number' && config.delayMs > 0 ? config.delayMs : 0
          let stepIndex = 0
          const runStep = () => {
            if (closed || stepIndex >= steps.length) return
            if (delayMs > 0) {
              const step = steps[stepIndex]
              stepIndex += 1
              step()
              if (stepIndex < steps.length && !closed) setTimeout(runStep, delayMs).unref?.()
              return
            }
            while (!closed && stepIndex < steps.length) {
              const step = steps[stepIndex]
              stepIndex += 1
              step()
            }
          }
          runStep()
          continue
        }
        if (message.endpoint === '$events') {
          state.eventSockets.add(socket)
          state.streamOpens += 1
          state.eventOpens.push({
            endpoint: message.endpoint,
            args: message.payload?.args ?? null,
            streamId: message.streamId,
            peerId: id,
          })
          if (peer.interactions !== 'answer') {
            sendJson({
              type: 'error',
              streamId: message.streamId,
              error: { code: 'gateway/interactions-forbidden', message: 'forwarded Remote events require interactions=answer', details: {} },
            })
            continue
          }
          const clientId = randomUUID()
          peer.eventClientId = clientId
          peer.eventIds = new Set()
          state.eventOpens[state.eventOpens.length - 1].clientId = clientId
          sendJson({
            type: 'item',
            streamId: message.streamId,
            value: { type: 'ready', clientId, host: { home: '/home/fake' } },
          })
          for (const frame of state.eventsFrames) {
            if (closed) break
            if (frame !== null && typeof frame === 'object' && frame.type === 'waterfall' && typeof frame.eventId === 'string') {
              peer.eventIds.add(frame.eventId)
            } else if (frame !== null && typeof frame === 'object' && frame.type === 'cancel' && typeof frame.eventId === 'string') {
              peer.eventIds.delete(frame.eventId)
            }
            sendJson({ type: 'item', streamId: message.streamId, value: frame })
          }
          if (state.eventsError !== null && state.eventsError !== undefined) {
            sendJson({ type: 'error', streamId: message.streamId, error: state.eventsError })
          } else if (state.eventsEnd) {
            sendJson({ type: 'end', streamId: message.streamId })
          }
          continue
        }
      }
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const url = `http://127.0.0.1:${address.port}`
  state.url = url
  return {
    url,
    state,
    async close() {
      for (const socket of [...state.openSockets]) socket.destroy()
      const closed = new Promise((resolve) => server.close(resolve))
      server.closeAllConnections?.()
      await closed
    },
  }
}
