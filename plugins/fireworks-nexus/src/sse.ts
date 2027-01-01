/** Incremental SSE framing for OpenAI-compatible chat completion streams. */

import { LlmError } from '@deepseek-ai/dsh-llm'

export type SseEvent =
  | { kind: 'json'; value: Record<string, unknown> }
  | { kind: 'done' }

/** Decode complete SSE frames, ignoring comments and keepalives. */
export async function* parseSse(body: ReadableStream<Uint8Array>): AsyncGenerator<SseEvent> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let dataLines: string[] = []
  let firstChunk = true

  const dispatch = (): SseEvent | undefined => {
    if (dataLines.length === 0) return undefined
    const data = dataLines.join('\n')
    dataLines = []
    const trimmed = data.trim()
    if (trimmed === '') return undefined
    if (trimmed === '[DONE]') return { kind: 'done' }
    let value: unknown
    try {
      value = JSON.parse(trimmed)
    } catch (error) {
      throw new LlmError('Fireworks Nexus SSE contains invalid JSON', 'MALFORMED_RESPONSE', { cause: error })
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new LlmError('Fireworks Nexus SSE event is not a JSON object', 'MALFORMED_RESPONSE')
    }
    return { kind: 'json', value: value as Record<string, unknown> }
  }

  const processLine = (line: string): SseEvent | undefined => {
    if (line === '') return dispatch()
    if (line.startsWith(':')) return undefined
    const colon = line.indexOf(':')
    const field = colon === -1 ? line : line.slice(0, colon)
    let value = colon === -1 ? '' : line.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'data') dataLines.push(value)
    return undefined
  }

  const append = (chunk: string): void => {
    buffer += chunk
    const hold = buffer.endsWith('\r')
    const bodyText = hold ? buffer.slice(0, -1) : buffer
    buffer = bodyText.replaceAll('\r\n', '\n').replaceAll('\r', '\n') + (hold ? '\r' : '')
  }

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      let text = decoder.decode(value, { stream: true })
      if (firstChunk) {
        firstChunk = false
        if (text.startsWith('\uFEFF')) text = text.slice(1)
      }
      append(text)
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        const event = processLine(line)
        if (event !== undefined) {
          yield event
          if (event.kind === 'done') return
        }
      }
    }
    const tail = decoder.decode()
    if (tail.length > 0) append(tail)
    if (buffer.endsWith('\r')) buffer = buffer.slice(0, -1)
    if (buffer.length > 0) {
      const line = buffer
      buffer = ''
      const event = processLine(line)
      if (event !== undefined) {
        yield event
        if (event.kind === 'done') return
      }
    }
    const finalEvent = dispatch()
    if (finalEvent !== undefined) yield finalEvent
  } finally {
    await reader.cancel().catch(() => {
      // The stream already ended or was cancelled; cleanup is best effort.
    })
  }
}
