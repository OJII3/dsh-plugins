/** Minimal RFC 8030/8291/8292 Web Push sender built on Node crypto. */

import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  hkdfSync,
  randomBytes,
  sign,
} from 'node:crypto'
import type { PushSubscriptionJson } from './shared.ts'

export interface VapidKeys {
  publicKey: string
  privateKey: string
}

export interface PushSendResult {
  ok: boolean
  status?: number
  error?: string
}

function base64Url(bytes: Uint8Array | Buffer): string {
  return Buffer.from(bytes).toString('base64url')
}

/** Generate a P-256 VAPID key pair in the base64url form expected by PushManager. */
export function generateVapidKeys(): VapidKeys {
  const ecdh = createECDH('prime256v1')
  ecdh.generateKeys()
  return {
    publicKey: base64Url(ecdh.getPublicKey()),
    privateKey: base64Url(ecdh.getPrivateKey()),
  }
}

/** Build the VAPID authorization JWT for one push endpoint. */
export function vapidJwt(endpoint: string, subject: string, keys: VapidKeys): string {
  const now = Math.floor(Date.now() / 1000)
  const header = base64Url(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })))
  const payload = base64Url(Buffer.from(JSON.stringify({
    iat: now,
    exp: now + 12 * 3600,
    aud: new URL(endpoint).origin,
    sub: subject,
  })))
  const input = `${header}.${payload}`
  const publicKey = Buffer.from(keys.publicKey, 'base64url')
  const privateKey = createPrivateKey({
    format: 'jwk',
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: base64Url(publicKey.subarray(1, 33)),
      y: base64Url(publicKey.subarray(33, 65)),
      d: keys.privateKey,
    },
  })
  const signature = sign('sha256', Buffer.from(input), { key: privateKey, dsaEncoding: 'ieee-p1363' })
  return `${input}.${base64Url(signature)}`
}

/** Encrypt one JSON payload for a browser subscription using RFC 8291 aes128gcm. */
export function encryptPayload(plaintext: string, subscription: PushSubscriptionJson): Buffer {
  const userAgentPublic = Buffer.from(subscription.keys.p256dh, 'base64url')
  const authSecret = Buffer.from(subscription.keys.auth, 'base64url')
  const ephemeral = createECDH('prime256v1')
  ephemeral.generateKeys()
  const applicationPublic = ephemeral.getPublicKey()
  const sharedSecret = ephemeral.computeSecret(userAgentPublic)
  const keyInfo = Buffer.concat([
    Buffer.from('WebPush: info\0'),
    userAgentPublic,
    applicationPublic,
  ])
  const ikm = Buffer.from(hkdfSync('sha256', sharedSecret, authSecret, keyInfo, 32))
  const salt = randomBytes(16)
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16))
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12))
  const plain = Buffer.concat([Buffer.from(plaintext, 'utf8'), Buffer.from([0x02])])
  const cipher = createCipheriv('aes-128-gcm', cek, nonce)
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()])
  const header = Buffer.concat([
    salt,
    Buffer.from([0x00, 0x00, 0x10, 0x00]),
    Buffer.from([65]),
    applicationPublic,
  ])
  return Buffer.concat([header, ciphertext, cipher.getAuthTag()])
}

/** Send one encrypted payload to one browser subscription. */
export async function sendPush(
  subscription: PushSubscriptionJson,
  payload: string,
  keys: VapidKeys,
  subject: string,
  ttlSeconds: number,
  timeoutMs: number,
  fetchImpl: typeof fetch = fetch,
): Promise<PushSendResult> {
  const body = encryptPayload(payload, subscription)
  let response: Response
  try {
    response = await fetchImpl(subscription.endpoint, {
      method: 'POST',
      headers: {
        authorization: `vapid t=${vapidJwt(subscription.endpoint, subject, keys)}, k=${keys.publicKey}`,
        'content-encoding': 'aes128gcm',
        ttl: String(ttlSeconds),
        urgency: 'normal',
        'content-type': 'application/octet-stream',
      },
      body: Uint8Array.from(body),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.name : 'request failed' }
  }
  if (response.status === 201 || response.status === 202) {
    try {
      await response.body?.cancel()
    } catch {
      // The push service already accepted the message.
    }
    return { ok: true, status: response.status }
  }
  try {
    await response.body?.cancel()
  } catch {
    // The status is all the diagnostic this sender retains.
  }
  return { ok: false, status: response.status, error: `push service returned ${response.status}` }
}
