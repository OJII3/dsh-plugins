/**
 * Minimal RFC 6455 WebSocket client for authenticated Host-to-Host requests.
 * Only text messages, ping, pong, and close frames are needed by the multi-host
 * hub; permessage-deflate is never offered, so the peer keeps frames uncompressed.
 */
import http from 'node:http'
import https from 'node:https'
import { createHash, randomBytes } from 'node:crypto'

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const OPCODE = { continuation: 0x0, text: 0x1, binary: 0x2, close: 0x8, ping: 0x9, pong: 0xa }

/**
 * Open one WebSocket connection with arbitrary request headers.
 * @param {URL|string} target - ws(s):// or http(s):// URL of the upgrade endpoint.
 * @param {{headers?: Record<string, string>, timeoutMs?: number, signal?: AbortSignal}} [options] - request headers, handshake deadline, and cancellation.
 * @returns {Promise<ClientWebSocket>} the connected socket.
 */
export function openWebSocket(target, options = {}) {
  const url = target instanceof URL ? target : new URL(target)
  const secure = url.protocol === 'https:' || url.protocol === 'wss:'
  const transport = secure ? https : http
  const key = randomBytes(16).toString('base64')
  const timeoutMs = options.timeoutMs ?? 10000
  const signal = options.signal
  return new Promise((resolve, reject) => {
    let settled = false
    let timer
    let request
    const onAbort = () => {
      const error = new Error('WebSocket handshake aborted')
      error.name = 'AbortError'
      fail(error)
      request?.destroy()
    }
    const fail = (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      reject(error)
    }
    if (signal?.aborted) {
      fail(Object.assign(new Error('WebSocket handshake aborted'), { name: 'AbortError' }))
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    timer = setTimeout(() => {
      fail(new Error('WebSocket handshake timed out'))
      request.destroy()
    }, timeoutMs)
    request = transport.request({
      protocol: secure ? 'https:' : 'http:',
      hostname: url.hostname,
      port: url.port || (secure ? 443 : 80),
      path: `${url.pathname}${url.search}`,
      method: 'GET',
      agent: false,
      headers: {
        ...(options.headers ?? {}),
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': key,
        'Sec-WebSocket-Version': '13',
      },
    })
    request.on('upgrade', (response, socket, head) => {
      if (settled) {
        socket.destroy()
        return
      }
      const accept = response.headers['sec-websocket-accept']
      const expected = createHash('sha1').update(`${key}${GUID}`).digest('base64')
      if (response.statusCode !== 101 || accept !== expected) {
        socket.destroy()
        const error = new Error(`WebSocket upgrade refused: HTTP ${response.statusCode}`)
        error.statusCode = response.statusCode
        error.responseHeaders = response.headers
        fail(error)
        return
      }
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve(new ClientWebSocket(socket, head))
    })
    request.on('response', (response) => {
      response.resume()
      const error = new Error(`WebSocket upgrade refused: HTTP ${response.statusCode}`)
      error.statusCode = response.statusCode
      error.responseHeaders = response.headers
      fail(error)
    })
    request.on('error', (error) => fail(error))
    request.end()
  })
}

/** One connected client socket that emits text messages and close events. */
class ClientWebSocket {
  /**
   * @param {import('node:stream').Duplex} socket - upgraded TCP/TLS socket.
   * @param {Buffer} head - bytes already read past the HTTP response.
   */
  constructor(socket, head) {
    this.socket = socket
    this.buffer = Buffer.isBuffer(head) && head.length > 0 ? Buffer.from(head) : Buffer.alloc(0)
    this.fragments = []
    this.fragmentOpcode = 0
    this.closed = false
    this.listeners = new Map()
    socket.on('data', (chunk) => {
      this.buffer = this.buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.buffer, chunk])
      this.drain()
    })
    socket.on('close', () => this.finish())
    socket.on('end', () => this.finish())
    socket.on('error', (error) => {
      this.emit('error', error)
      this.finish()
    })
    queueMicrotask(() => this.drain())
  }

  /**
   * Subscribe to `message`, `close`, or `error`.
   * @param {string} event - event name.
   * @param {(...args: unknown[]) => void} handler - listener.
   * @returns {() => void} unsubscribe function.
   */
  on(event, handler) {
    let set = this.listeners.get(event)
    if (set === undefined) {
      set = new Set()
      this.listeners.set(event, set)
    }
    set.add(handler)
    return () => { set.delete(handler) }
  }

  /**
   * Send one text message.
   * @param {string} text - UTF-8 text payload.
   * @returns {void}
   */
  sendText(text) {
    if (this.closed) throw new Error('WebSocket is closed')
    this.writeFrame(OPCODE.text, Buffer.from(text, 'utf8'))
  }

  /** Close the socket and stop reading frames. */
  close() {
    if (this.closed) return
    try {
      this.writeFrame(OPCODE.close, Buffer.alloc(0))
    } catch {
      // The peer may already have dropped the transport; closing is still complete.
    }
    try {
      this.socket.end()
    } catch {
      // A destroyed socket needs no further end.
    }
    this.finish()
  }

  /** Mark the socket closed once and notify listeners. */
  finish() {
    if (this.closed) return
    this.closed = true
    this.buffer = Buffer.alloc(0)
    this.fragments = []
    this.emit('close')
  }

  /**
   * Deliver one event to its listeners without letting one listener break the socket.
   * @param {string} event - event name.
   * @param {...unknown} args - listener arguments.
   */
  emit(event, ...args) {
    const set = this.listeners.get(event)
    if (set === undefined) return
    for (const handler of [...set]) {
      try {
        handler(...args)
      } catch {
        // A subscriber's failure belongs to the subscriber; transport cleanup continues.
      }
    }
  }

  /**
   * Write one masked client frame.
   * @param {number} opcode - frame opcode.
   * @param {Buffer} payload - frame payload.
   */
  writeFrame(opcode, payload) {
    if (this.socket.destroyed) throw new Error('WebSocket is closed')
    const length = payload.length
    let header
    if (length < 126) {
      header = Buffer.from([0x80 | opcode, 0x80 | length])
    } else if (length < 65536) {
      header = Buffer.alloc(4)
      header[0] = 0x80 | opcode
      header[1] = 0x80 | 126
      header.writeUInt16BE(length, 2)
    } else {
      header = Buffer.alloc(10)
      header[0] = 0x80 | opcode
      header[1] = 0x80 | 127
      header.writeBigUInt64BE(BigInt(length), 2)
    }
    const mask = randomBytes(4)
    const masked = Buffer.allocUnsafe(length)
    for (let index = 0; index < length; index += 1) {
      masked[index] = payload[index] ^ mask[index & 3]
    }
    this.socket.write(Buffer.concat([header, mask, masked]))
  }

  /** Parse every complete frame currently buffered. */
  drain() {
    if (this.closed) return
    for (;;) {
      const buffer = this.buffer
      if (buffer.length < 2) return
      const first = buffer[0]
      const second = buffer[1]
      const fin = (first & 0x80) !== 0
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
        const wide = buffer.readBigUInt64BE(2)
        if (wide > BigInt(Number.MAX_SAFE_INTEGER)) {
          this.close()
          return
        }
        length = Number(wide)
        offset = 10
      }
      let maskKey
      if (masked) {
        if (buffer.length < offset + 4) return
        maskKey = buffer.subarray(offset, offset + 4)
        offset += 4
      }
      if (buffer.length < offset + length) return
      const payload = Buffer.from(buffer.subarray(offset, offset + length))
      if (masked) {
        for (let index = 0; index < payload.length; index += 1) {
          payload[index] ^= maskKey[index & 3]
        }
      }
      this.buffer = buffer.subarray(offset + length)
      this.handleFrame(fin, opcode, payload)
      if (this.closed) return
    }
  }

  /**
   * Dispatch one complete frame.
   * @param {boolean} fin - whether this is the final fragment.
   * @param {number} opcode - frame opcode.
   * @param {Buffer} payload - unmasked payload.
   */
  handleFrame(fin, opcode, payload) {
    if (opcode === OPCODE.ping) {
      try {
        this.writeFrame(OPCODE.pong, payload)
      } catch {
        // The connection is already going away.
      }
      return
    }
    if (opcode === OPCODE.pong) return
    if (opcode === OPCODE.close) {
      try {
        this.writeFrame(OPCODE.close, Buffer.alloc(0))
      } catch {
        // The peer closed first.
      }
      try {
        this.socket.end()
      } catch {
        // Already ended.
      }
      this.finish()
      return
    }
    if (opcode === OPCODE.text || opcode === OPCODE.binary) {
      if (fin) {
        this.fragments = []
        this.fragmentOpcode = 0
        if (opcode === OPCODE.text) this.emit('message', payload.toString('utf8'))
        return
      }
      this.fragmentOpcode = opcode
      this.fragments = [payload]
      return
    }
    if (opcode === OPCODE.continuation && this.fragmentOpcode !== 0) {
      this.fragments.push(payload)
      if (!fin) return
      const combined = Buffer.concat(this.fragments)
      const kind = this.fragmentOpcode
      this.fragments = []
      this.fragmentOpcode = 0
      if (kind === OPCODE.text) this.emit('message', combined.toString('utf8'))
    }
  }
}
