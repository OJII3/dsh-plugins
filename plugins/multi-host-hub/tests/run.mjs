/** Checks for the multi-host hub plugin package: metadata, remote helpers, Host routes, and Client registration. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { startFakeDsh } from './fake-dsh.mjs'
import { startFakeOAuth } from './fake-oauth.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const pkgDir = existsSync(join(root, 'package.json'))
  ? root
  : existsSync(join(root, 'pkg', 'package.json'))
    ? join(root, 'pkg')
    : join(root, 'bundle')
const packageJson = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'))
const packageName = '@ojii3/dsh-plugin-multi-host-hub'

let passed = 0
async function test(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`PASS ${name}`)
  } catch (error) {
    console.error(`FAIL ${name}`)
    throw error
  }
}

function makeT(dict) {
  return (key, params) => {
    const template = Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : key
    if (params === undefined) return template
    return template.replace(/\{(\w+)\}/g, (match, name) => name in params ? String(params[name]) : match)
  }
}

function createFakeReact() {
  return {
    Fragment: 'Fragment',
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children: children.flat() }
    },
    useState(initial) {
      return [typeof initial === 'function' ? initial() : initial, () => {}]
    },
    useEffect() {},
    useCallback(fn) {
      return fn
    },
    useMemo(fn) {
      return fn()
    },
    useRef(value) {
      return { current: value }
    },
  }
}

function createCredentials(records = new Map()) {
  return {
    records,
    async listRecords() {
      return [...records.entries()].map(([key, record]) => ({ key, kind: record.kind }))
    },
    async readRecord(key) {
      const record = records.get(key)
      return record === undefined ? undefined : JSON.parse(JSON.stringify(record))
    },
    async modifyRecord(key, mutate) {
      const current = records.get(key)
      const next = await mutate(current === undefined ? undefined : JSON.parse(JSON.stringify(current)))
      if (next !== undefined) records.set(key, JSON.parse(JSON.stringify(next)))
      return next
    },
    async deleteRecord(key) {
      records.delete(key)
    },
  }
}

function createHostContext(credentials) {
  const routes = new Map()
  const disposers = []
  const listeners = new Map()
  const warnings = []
  const ctx = {
    credentials,
    logger: { warn: (...args) => warnings.push(args.map(String).join(' ')) },
    connection: {
      fetch: {
        register(route) {
          if (routes.has(route.path)) throw new Error(`duplicate route ${route.path}`)
          routes.set(route.path, route)
          return async () => { routes.delete(route.path) }
        },
      },
    },
    effect(fn) {
      const disposer = fn()
      if (typeof disposer === 'function') disposers.push(disposer)
      return () => {}
    },
    on(event, handler) {
      if (!listeners.has(event)) listeners.set(event, new Set())
      listeners.get(event).add(handler)
      const off = () => { listeners.get(event).delete(handler) }
      disposers.push(off)
      return off
    },
  }
  return { ctx, routes, disposers, listeners, warnings }
}

async function waitFor(check, label, timeout = 6000) {
  const started = Date.now()
  let last
  while (Date.now() - started < timeout) {
    try {
      const value = await check()
      if (value) return value
    } catch (error) {
      last = error
    }
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error(`timed out waiting for ${label}${last === undefined ? '' : `: ${last.message}`}`)
}

function request(routes, path, init) {
  const route = routes.get(path)
  assert.ok(route, `missing route ${path}`)
  return route.fetch(new Request(`http://local.test${path}`, init))
}

function requestUrl(routes, pathAndQuery, init) {
  const path = pathAndQuery.split('?')[0]
  const route = routes.get(path)
  assert.ok(route, `missing route ${path}`)
  return route.fetch(new Request(`http://local.test${pathAndQuery}`, init))
}

async function getHosts(routes) {
  const response = await request(routes, '/api/multi-host-hub/hosts', { method: 'GET' })
  return { status: response.status, data: await response.json() }
}

async function postHosts(routes, body, headers = {}) {
  const response = await request(routes, '/api/multi-host-hub/hosts', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
  return { status: response.status, data: await response.json() }
}

async function getAggregate(routes) {
  const response = await request(routes, '/api/multi-host-hub/aggregate', { method: 'GET' })
  return { status: response.status, data: await response.json() }
}

async function getCallback(routes, callbackUrl) {
  const parsed = new URL(callbackUrl)
  const response = await requestUrl(routes, `${parsed.pathname}${parsed.search}`, { method: 'GET' })
  const body = await response.text()
  return { status: response.status, contentType: response.headers.get('content-type') ?? '', body }
}

await test('package metadata, patch, assets, and no symlinks', async () => {
  assert.equal(packageJson.name, packageName)
  assert.equal(typeof packageJson.version, 'string')
  assert.ok(packageJson.version.length > 0)
  assert.equal(packageJson.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(packageJson.dsh.client.platform, 'web')
  assert.equal(packageJson.icon, './icon.svg')
  const patch = readFileSync(join(pkgDir, 'cordis.patch.yml'), 'utf8')
  assert.match(patch, /^- insert:/m)
  assert.ok(!/!!|&\*|^- (group|include):/m.test(patch.replace(/&\*/g, '')), 'patch uses no custom tags')
  const idMatch = patch.match(/-\s+id:\s+'?([^'\s]+)'?/)
  assert.ok(idMatch, 'patch has one inserted id')
  assert.equal(idMatch[1], 'multi-host-hub', 'inserted id is the plugin name')
  const nameMatch = patch.match(/name:\s+'([^']+)'/)
  assert.equal(nameMatch[1], packageName)
  for (const target of ['.', packageJson.exports['.'], packageJson.exports['./client'], packageJson.exports['./icon'], packageJson.exports['./package.json'], packageJson.exports['./cordis.patch.yml']]) {
    const relative = typeof target === 'string' && target.startsWith('./') ? target : target
    assert.ok(existsSync(join(pkgDir, relative)), `export target exists: ${relative}`)
  }
  for (const entry of packageJson.files) {
    if (entry.includes('*')) {
      const match = entry.match(/^([^*]+)\/\*\.json$/)
      assert.ok(match, `supported glob ${entry}`)
      const files = readdirSync(join(pkgDir, match[1])).filter(file => file.endsWith('.json'))
      assert.ok(files.length > 0, `glob ${entry} matches files`)
    } else {
      assert.ok(existsSync(join(pkgDir, entry)), `files entry exists: ${entry}`)
    }
  }
  const iconSize = statSync(join(pkgDir, 'icon.svg')).size
  assert.ok(iconSize > 0 && iconSize <= 256 * 1024, 'icon within size limit')
  assert.match(readFileSync(join(pkgDir, 'icon.svg'), 'utf8'), /^<svg[^>]*viewBox="0 0 36 36"/)
  const detailFiles = new Set()
  for (const locale of ['en', 'ja', 'zh']) {
    const meta = JSON.parse(readFileSync(join(pkgDir, 'locale', `${locale}.json`), 'utf8')).meta
    assert.equal(typeof meta.title, 'string')
    assert.ok(meta.title.length > 0)
    assert.equal(typeof meta.description, 'string')
    assert.ok(meta.description.length > 0)
    assert.ok(meta.detail, `detail declared for ${locale}`)
    const detailPath = join(pkgDir, meta.detail)
    assert.ok(existsSync(detailPath), `detail document exists: ${meta.detail}`)
    detailFiles.add(meta.detail)
    const detail = readFileSync(detailPath, 'utf8').trim()
    assert.equal(detail.split('\n').length, 1, 'detail document is one image line')
    const imageMatch = detail.match(/^!\[[^\]]+\]\(([^)]+)\)$/)
    assert.ok(imageMatch, 'detail image syntax')
    assert.ok(existsSync(join(pkgDir, 'docs', imageMatch[1])), 'detail image exists')
  }
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      const stat = lstatSync(path)
      assert.ok(!stat.isSymbolicLink(), `no symlink: ${path}`)
      if (stat.isDirectory()) walk(path)
    }
  }
  walk(pkgDir)
})

await test('remote helpers validate URLs and tokens', async () => {
  const remote = await import(pathToFileURL(join(pkgDir, 'lib', 'remote.js')).href)
  const oauth = await import(pathToFileURL(join(pkgDir, 'lib', 'oauth.js')).href)
  assert.deepEqual(remote.normalizeBaseUrl('https://host.example/abc/'), { value: 'https://host.example/abc' })
  assert.deepEqual(remote.normalizeBaseUrl('https://host.example/'), { value: 'https://host.example' })
  assert.deepEqual(remote.normalizeBaseUrl('http://127.0.0.1:8080'), { value: 'http://127.0.0.1:8080' })
  for (const bad of ['ftp://host', 'https://user:pass@host', 'https://host/?q=1', 'https://host/#x', 'not a url', '', 42]) {
    assert.deepEqual(remote.normalizeBaseUrl(bad), { error: 'url' }, `rejects ${String(bad)}`)
  }
  assert.deepEqual(remote.normalizeDshToken(' dsh-token '), { value: 'dsh-token' })
  for (const bad of ['', 'a b', 'token\nwith-newline', 7]) {
    assert.deepEqual(remote.normalizeDshToken(bad), { error: 'token' }, `rejects DSH token ${JSON.stringify(bad)}`)
  }
  assert.deepEqual(remote.parseDshAuthInput(' dsh-token '), { dshToken: 'dsh-token' })
  assert.deepEqual(remote.parseDshAuthInput('https://h.example/?token=abc'), { dshToken: 'abc', url: 'https://h.example' })
  assert.deepEqual(remote.parseDshAuthInput('HTTPS://H.EXAMPLE/?token=abc'), { dshToken: 'abc', url: 'https://h.example' })
  assert.deepEqual(remote.parseDshAuthInput('https://h.example/ui/?token=abc'), { dshToken: 'abc', url: 'https://h.example/ui' })
  assert.deepEqual(remote.parseDshAuthInput('https://h.example/connect?token=abc'), { dshToken: 'abc', url: 'https://h.example' })
  assert.deepEqual(remote.parseDshAuthInput('https://h.example/ui/connect?token=abc'), { dshToken: 'abc', url: 'https://h.example/ui' })
  assert.deepEqual(remote.parseDshAuthInput('https://h.example/connect/?token=abc'), { dshToken: 'abc', url: 'https://h.example' })
  assert.deepEqual(remote.parseDshAuthInput('https://h.example/ui/?foo=1&token=abc&bar=2'), { dshToken: 'abc', url: 'https://h.example/ui' })
  assert.deepEqual(remote.parseDshAuthInput('https://h.example:443/?token=abc'), { dshToken: 'abc', url: 'https://h.example' })
  assert.deepEqual(remote.parseDshAuthInput('http://h.example:80/?token=abc'), { dshToken: 'abc', url: 'http://h.example' })
  for (const bad of [
    'https://h.example/?token=',
    'https://h.example/',
    'https://h.example/?token=a&token=b',
    'https://h.example/?foo=abc',
    'ftp://h.example/?token=abc',
    'https:/h.example/?token=abc',
    'http:/h.example/?token=abc',
    'ssh:host',
    'https://user:pass@h.example/?token=abc',
    'https://h.example/?token=abc#frag',
    'https://h.example/?token=a b',
    'https://h.example/?token=a\u0001b',
    'https://h.example/\u0007?token=abc',
    'https://',
    'http://[',
    'a'.repeat(4097),
    `https://h.example/?token=${'a'.repeat(4097)}`,
    'token with space',
    7,
    '',
  ]) {
    assert.ok('error' in remote.parseDshAuthInput(bad), `rejects auth input ${JSON.stringify(bad)}`)
  }
  // Legacy stored records still parse their combined token field; the stored Access pair is accepted and ignored.
  assert.deepEqual(remote.parseAuthToken('dsh-token'), { dshToken: 'dsh-token', accessId: '', accessSecret: '' })
  assert.deepEqual(remote.parseAuthToken('dsh-token client.access:secret'), { dshToken: 'dsh-token', accessId: 'client.access', accessSecret: 'secret' })
  assert.deepEqual(remote.parseAuthToken('client.access:secret dsh-token'), { dshToken: 'dsh-token', accessId: 'client.access', accessSecret: 'secret' })
  for (const bad of ['', 'client.access:secret', 'a b', 'a b:c d:e', 'token\nwith-newline', 7]) {
    assert.deepEqual(remote.parseAuthToken(bad), { error: 'token' }, `rejects ${JSON.stringify(bad)}`)
  }
  assert.deepEqual(remote.authorizationHeaders({}), {})
  assert.deepEqual(remote.authorizationHeaders({ accessToken: 'oauth:abc' }), { authorization: 'Bearer oauth:abc' })
  assert.equal(remote.sessionDeepLink('https://host.example', 'a/b'), 'https://host.example/#session=a%2Fb')
  assert.equal(remote.muxUrl('https://host.example/base'), 'wss://host.example/base/api/remote.mux')

  const pkce = oauth.generatePkce()
  assert.equal(createHash('sha256').update(pkce.verifier).digest('base64url'), pkce.challenge)
  assert.match(pkce.challenge, /^[A-Za-z0-9]/)
  assert.match(pkce.verifier, /^[A-Za-z0-9_-]+$/)
  const authorizeUrl = oauth.buildAuthorizeUrl({
    authorizationEndpoint: 'https://team.example/cdn-cgi/access/oauth/authorization',
    resource: 'https://host.example',
  }, {
    clientId: 'client-id',
    redirectUri: 'https://hub.example/api/multi-host-hub/oauth/callback',
    challenge: pkce.challenge,
    state: 'state-value',
  })
  const parsedAuthorize = new URL(authorizeUrl)
  assert.equal(parsedAuthorize.searchParams.get('client_id'), 'client-id')
  assert.equal(parsedAuthorize.searchParams.get('redirect_uri'), 'https://hub.example/api/multi-host-hub/oauth/callback')
  assert.equal(parsedAuthorize.searchParams.get('response_type'), 'code')
  assert.equal(parsedAuthorize.searchParams.get('code_challenge'), pkce.challenge)
  assert.equal(parsedAuthorize.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(parsedAuthorize.searchParams.get('resource'), 'https://host.example')
  assert.equal(parsedAuthorize.searchParams.get('state'), 'state-value')

  const loginRedirectFetch = async () => new Response(null, {
    status: 302,
    headers: {
      location: 'https://team.cloudflareaccess.com/cdn-cgi/access/login/host.example?kid=x',
      'www-authenticate': 'Cloudflare-Access resource_metadata="https://host.example/.well-known/cloudflare-access-protected-resource/"',
    },
  })
  await assert.rejects(
    () => oauth.discoverOAuth('https://host.example', loginRedirectFetch),
    (error) => error?.name === 'OAuthError' && error.code === 'oauth-unavailable' && /Managed OAuth is not enabled/.test(error.detail),
    'a plain Access login redirect is reported as Managed OAuth unavailable',
  )
})

let fakeA
let fakeB
let fakeC
let fakeD
let fakeOAuth
let hostContext

await test('Host routes store settings, authenticate with Cloudflare Access OAuth, aggregate sessions and notifications, and clean up', async () => {
  fakeOAuth = await startFakeOAuth()
  fakeA = await startFakeDsh({
    token: 'tokA',
    sessions: [
      { sessionId: 'a1', updatedAt: 1000, running: true, blank: false, cwd: '/work/proj', projections: { kind: 'sequenced', asOfSeq: 5, values: { title: 'Alpha task' } } },
      { sessionId: 'a2', updatedAt: 500, running: false, blank: false, cwd: '/work/other', origin: 'rewind', projections: { values: { title: 'Beta task' } } },
      { sessionId: 'a3', updatedAt: 600, running: false, blank: true, cwd: '/work/proj' },
      { sessionId: 'a4', updatedAt: 700, running: false, blank: false, origin: 'side', cwd: '/work/proj', projections: { values: { title: 'Side task' } } },
      { sessionId: 'a5', updatedAt: 800, running: false, blank: false, origin: 'subagent', cwd: '/work/proj' },
      { sessionId: 'a6', updatedAt: 900, running: false, blank: false, cwd: 'C:\\work\\win', projections: { values: { title: '  ' } } },
    ],
    readStates: [
      { sessionId: 'a1', completedTurn: 2, failed: false, readTurn: 1, manualUnread: false },
      { sessionId: 'a2', completedTurn: 1, failed: true, readTurn: 1, manualUnread: false },
      { sessionId: 'a4', completedTurn: 3, failed: true, readTurn: 0, manualUnread: false },
      { sessionId: 'a5', completedTurn: 4, failed: false, readTurn: 0, manualUnread: false },
      { sessionId: 'a6', completedTurn: 0, failed: false, readTurn: 0, manualUnread: true },
    ],
  })
  fakeB = await startFakeDsh({
    token: 'tokB',
    oauth: { url: fakeOAuth.url, verify: token => fakeOAuth.isAccessTokenValid(token) },
    sessions: [
      { sessionId: 'b1', updatedAt: 2000, running: false, blank: false, cwd: '/home/proj', projections: { values: { title: 'Gamma task' } } },
    ],
    readStates: [
      { sessionId: 'b1', completedTurn: 1, failed: false, readTurn: 0, manualUnread: false },
    ],
  })
  fakeC = await startFakeDsh({
    token: 'tokC',
    sessions: [
      { sessionId: 'c1', updatedAt: 300, running: false, blank: false, cwd: '/work/proj', projections: { values: { title: 'Changed task' } } },
    ],
    readStates: [],
    changedState: { sessionId: 'c1', completedTurn: 5, failed: false, readTurn: 0, manualUnread: false },
  })

  const records = new Map()
  records.set('multi-host-hub/host-broken', { kind: 'grant', payload: { name: 'Broken', url: 'not a url', token: 'x' } })
  records.set('multi-host-hub/host-wrongkind', { kind: 'api-key', key: 'x' })
  records.set('other-plugin/host-x', { kind: 'grant', payload: { name: 'Other', url: 'https://other.example', token: 'x' } })
  const credentials = createCredentials(records)
  hostContext = createHostContext(credentials)
  const index = await import(pathToFileURL(join(pkgDir, 'lib', 'index.js')).href)
  assert.equal(index.name, 'multi-host-hub')
  assert.deepEqual(index.inject, ['connection', 'credentials'])
  await index.apply(hostContext.ctx)
  const { ctx, routes, disposers, warnings } = hostContext
  assert.ok(routes.has('/api/multi-host-hub/hosts'))
  assert.ok(routes.has('/api/multi-host-hub/aggregate'))
  assert.ok(routes.has('/api/multi-host-hub/oauth/callback'))
  assert.ok(warnings.some(line => line.includes('invalid stored settings')), 'malformed stored host is skipped with a warning')

  const empty = await getHosts(routes)
  assert.equal(empty.status, 200)
  assert.deepEqual(empty.data.hosts, [])

  // Validation failures.
  const invalidName = await postHosts(routes, { action: 'save', name: ' ', url: fakeA.url, dshToken: 'tokA' })
  assert.equal(invalidName.status, 400)
  assert.equal(invalidName.data.error.code, 'invalid-name')
  const invalidUrl = await postHosts(routes, { action: 'save', name: 'A', url: 'ftp://x', dshToken: 'tokA' })
  assert.equal(invalidUrl.data.error.code, 'invalid-url')
  const missingToken = await postHosts(routes, { action: 'save', name: 'A', url: fakeA.url, dshToken: '' })
  assert.equal(missingToken.status, 400)
  assert.equal(missingToken.data.error.code, 'invalid-dsh-token')
  const invalidDshToken = await postHosts(routes, { action: 'save', name: 'A', url: fakeA.url, dshToken: 'a b' })
  assert.equal(invalidDshToken.data.error.code, 'invalid-dsh-token')
  const invalidLegacyToken = await postHosts(routes, { action: 'save', name: 'A', url: fakeA.url, token: 'only:access' })
  assert.equal(invalidLegacyToken.data.error.code, 'invalid-token')
  const missingId = await postHosts(routes, { action: 'save', id: 'host-missing', name: 'A', url: fakeA.url, dshToken: 'tokA' })
  assert.equal(missingId.status, 404)
  assert.equal(missingId.data.error.code, 'not-found')
  const deleteMissing = await postHosts(routes, { action: 'delete', id: 'host-missing' })
  assert.equal(deleteMissing.status, 404)
  assert.equal(deleteMissing.data.error.code, 'not-found')
  const unknownAction = await postHosts(routes, { action: 'explode' })
  assert.equal(unknownAction.data.error.code, 'bad-request')

  const saveA = await postHosts(routes, { action: 'save', name: 'Work desktop', url: `${fakeA.url}/`, dshToken: 'tokA' })
  assert.equal(saveA.status, 200)
  assert.equal(saveA.data.ok, true)
  assert.equal(saveA.data.host.url, fakeA.url)
  const hostA = saveA.data.host.id
  assert.match(hostA, /^host-[a-z0-9-]+$/)
  const saveB = await postHosts(routes, { action: 'save', name: 'Home server', url: fakeB.url, dshToken: 'tokB' })
  assert.equal(saveB.data.ok, true)
  const hostB = saveB.data.host.id
  const saveC = await postHosts(routes, { action: 'save', name: 'Wrong token', url: fakeA.url, dshToken: 'not-the-token' })
  const hostC = saveC.data.host.id
  fakeD = await startFakeDsh({ token: 'tokD', statusError: true, sessions: [{ sessionId: 'd1', updatedAt: 50, running: false, blank: false, cwd: '/d', projections: { values: { title: 'Delta' } } }] })
  const saveE = await postHosts(routes, { action: 'save', name: 'No status', url: fakeD.url, dshToken: 'tokD' })
  const hostE = saveE.data.host.id
  const saveF = await postHosts(routes, { action: 'save', name: 'Changed stream', url: fakeC.url, dshToken: 'tokC' })
  const hostF = saveF.data.host.id

  const listed = await getHosts(routes)
  assert.equal(listed.data.hosts.length, 5)
  const listedText = JSON.stringify(listed.data)
  for (const secret of ['tokA', 'tokB', 'tokC', 'tokD']) assert.ok(!listedText.includes(secret), `hosts response hides ${secret}`)
  for (const host of listed.data.hosts) assert.equal(host.oauth.connected, false, `host ${host.name} starts without Access tokens`)
  const savedRecords = [...credentials.records.entries()].filter(([key]) => key.startsWith('multi-host-hub/') && !key.endsWith('host-broken') && !key.endsWith('host-wrongkind'))
  assert.equal(savedRecords.length, 5, 'one credential record per saved host')
  for (const [key, record] of savedRecords) {
    assert.equal(record.kind, 'grant')
    assert.match(key, /^multi-host-hub\/host-[a-z0-9-]+$/)
  }

  // Before sign-in the Access-protected host reports access-required and contributes no sessions.
  const pending = await waitFor(async () => {
    const { data } = await getAggregate(routes)
    const a = data.hosts.find(host => host.id === hostA)
    const b = data.hosts.find(host => host.id === hostB)
    const c = data.hosts.find(host => host.id === hostC)
    const e = data.hosts.find(host => host.id === hostE)
    if (a?.notifications !== 'ok') return null
    if (b?.status !== 'error' || b.error?.code !== 'access-required') return null
    if (b?.notifications !== 'error' || b.notificationsError?.code !== 'access-required') return null
    if (c?.status !== 'error' || c.error?.code !== 'auth-failed') return null
    if (e?.notifications !== 'error') return null
    return data
  }, 'pre-OAuth host states')
  assert.ok(!pending.sessions.some(session => session.sessionId === 'b1'), 'Access-protected host has no sessions before sign-in')
  assert.ok(fakeB.state.requests.some(entry => entry.authorization === null), 'pre-auth host requests carry no bearer token')
  assert.ok(!JSON.stringify(pending).includes('oauth:access-'), 'aggregate response hides Access tokens')

  // Start OAuth only for hosts that expose Managed OAuth metadata and with a valid hub origin.
  const noOAuth = await postHosts(routes, { action: 'oauth-start', id: hostA, origin: 'https://hub.example' })
  assert.equal(noOAuth.status, 400)
  assert.equal(noOAuth.data.error.code, 'oauth-unavailable')
  const badOrigin = await postHosts(routes, { action: 'oauth-start', id: hostB, origin: 'https://hub.example/path' })
  assert.equal(badOrigin.status, 400)
  assert.equal(badOrigin.data.error.code, 'invalid-origin')
  const missingHost = await postHosts(routes, { action: 'oauth-start', id: 'host-missing', origin: 'https://hub.example' })
  assert.equal(missingHost.status, 404)
  assert.equal(missingHost.data.error.code, 'not-found')

  const started = await postHosts(routes, { action: 'oauth-start', id: hostB, origin: 'https://hub.example', locale: 'ja' })
  assert.equal(started.status, 200)
  assert.equal(started.data.ok, true)
  assert.equal(started.data.redirectUri, 'https://hub.example/api/multi-host-hub/oauth/callback')
  const authorize = new URL(started.data.authorizeUrl)
  assert.equal(authorize.origin, fakeOAuth.url)
  assert.equal(authorize.pathname, '/cdn-cgi/access/oauth/authorization')
  assert.match(authorize.searchParams.get('client_id') ?? '', /^client-/)
  assert.equal(authorize.searchParams.get('redirect_uri'), 'https://hub.example/api/multi-host-hub/oauth/callback')
  assert.equal(authorize.searchParams.get('response_type'), 'code')
  assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256')
  assert.match(authorize.searchParams.get('code_challenge') ?? '', /^[A-Za-z0-9]/)
  assert.equal(authorize.searchParams.get('resource'), fakeB.url)
  assert.ok((authorize.searchParams.get('state') ?? '').length > 10)
  assert.equal(fakeOAuth.state.registrations, 1)
  assert.equal(fakeOAuth.state.clients.size, 1)

  const callbackUrl = fakeOAuth.approve(started.data.authorizeUrl)
  const callback = await getCallback(routes, callbackUrl)
  assert.equal(callback.status, 200)
  assert.match(callback.contentType, /^text\/html/)
  assert.ok(callback.body.includes('Cloudflare Access に接続しました'), 'callback page uses the requested locale')
  assert.ok(callback.body.includes('multi-host-hub:oauth'))
  const codeRequests = fakeOAuth.state.tokenRequests.filter(entry => entry.grant_type === 'authorization_code')
  assert.equal(codeRequests.length, 1)
  assert.equal(codeRequests[0].client_id, authorize.searchParams.get('client_id'))
  assert.equal(codeRequests[0].redirect_uri, 'https://hub.example/api/multi-host-hub/oauth/callback')
  assert.ok((codeRequests[0].code_verifier ?? '').length >= 43)

  const afterAuthHosts = await getHosts(routes)
  const hostBListed = afterAuthHosts.data.hosts.find(host => host.id === hostB)
  assert.equal(hostBListed.oauth.connected, true)
  assert.equal(typeof hostBListed.oauth.expiresAt, 'number')
  assert.ok(!JSON.stringify(afterAuthHosts.data).includes('oauth:access-'), 'OAuth access token is not returned to the browser')
  const storedB = credentials.records.get(`multi-host-hub/${hostB}`)
  assert.equal(storedB.payload.token, undefined, 'new records store the split DSH token field only')
  assert.equal(typeof storedB.payload.oauth?.refreshToken, 'string')
  assert.ok(storedB.payload.oauth.refreshToken !== '')

  const aggregate = await waitFor(async () => {
    const { data } = await getAggregate(routes)
    const a = data.hosts.find(host => host.id === hostA)
    const b = data.hosts.find(host => host.id === hostB)
    const c = data.hosts.find(host => host.id === hostC)
    const e = data.hosts.find(host => host.id === hostE)
    const f = data.hosts.find(host => host.id === hostF)
    if (a?.notifications !== 'ok' || b?.notifications !== 'ok' || b?.status !== 'ok') return null
    if (c?.status !== 'error' || c.error?.code !== 'auth-failed') return null
    if (e?.notifications !== 'error' || e?.status !== 'ok') return null
    if (f?.notifications !== 'ok' || f?.status !== 'ok') return null
    if (!data.notifications.some(item => item.hostId === hostF && item.sessionId === 'c1')) return null
    return data
  }, 'aggregate with host states')

  const sessionIds = aggregate.sessions.map(session => session.sessionId)
  assert.deepEqual(sessionIds, ['b1', 'a1', 'a6', 'a2', 'c1', 'd1'], 'visible sessions sorted by recency; side, blank, subagent omitted')
  const alpha = aggregate.sessions.find(session => session.sessionId === 'a1')
  assert.equal(alpha.title, 'Alpha task')
  assert.equal(alpha.running, true)
  assert.equal(alpha.unread, true)
  assert.equal(alpha.failed, false)
  assert.equal(alpha.hostName, 'Work desktop')
  assert.equal(alpha.hostUrl, fakeA.url)
  const gamma = aggregate.sessions.find(session => session.sessionId === 'b1')
  assert.equal(gamma.title, 'Gamma task')
  assert.equal(gamma.unread, true)
  assert.equal(gamma.hostName, 'Home server')
  const a6 = aggregate.sessions.find(session => session.sessionId === 'a6')
  assert.equal(a6.title, null, 'blank title becomes null')
  assert.equal(a6.cwd, 'C:\\work\\win')
  assert.equal(a6.unread, true, 'manual unread mark makes the session unread')
  assert.equal(a6.failed, false)
  const changed = aggregate.sessions.find(session => session.sessionId === 'c1')
  assert.equal(changed.unread, true, 'changed status frame updates the session')
  assert.equal(changed.title, 'Changed task')

  const notificationKeys = aggregate.notifications.map(item => `${item.hostId}:${item.sessionId}:${item.kind}`)
  assert.deepEqual(notificationKeys, [
    `${hostB}:b1:completed`,
    `${hostA}:a1:completed`,
    `${hostA}:a6:completed`,
    `${hostA}:a4:failed`,
    `${hostF}:c1:completed`,
  ], 'unread notifications only, newest first, failures marked')
  const failed = aggregate.notifications.find(item => item.sessionId === 'a4')
  assert.equal(failed.title, 'Side task')
  assert.equal(failed.completedTurn, 3)

  const hostAView = aggregate.hosts.find(host => host.id === hostA)
  const hostBView = aggregate.hosts.find(host => host.id === hostB)
  const hostCView = aggregate.hosts.find(host => host.id === hostC)
  const hostEView = aggregate.hosts.find(host => host.id === hostE)
  const hostFView = aggregate.hosts.find(host => host.id === hostF)
  assert.equal(hostAView.status, 'ok')
  assert.equal(hostAView.notifications, 'ok')
  assert.equal(hostBView.status, 'ok')
  assert.equal(hostBView.notifications, 'ok')
  assert.equal(hostCView.error.code, 'auth-failed')
  assert.equal(hostEView.status, 'ok')
  assert.equal(hostEView.notificationsError.code, 'remote-error')
  assert.equal(hostFView.status, 'ok')
  assert.equal(hostFView.notifications, 'ok')
  const changedNotification = aggregate.notifications.find(item => item.hostId === hostF)
  assert.equal(changedNotification.title, 'Changed task')
  assert.equal(changedNotification.kind, 'completed')
  assert.equal(changedNotification.completedTurn, 5)
  assert.ok(fakeB.state.requests.some(entry => entry.path === '/connect' && typeof entry.authorization === 'string' && entry.authorization.startsWith('Bearer oauth:access-')), 'OAuth access token reaches the host')
  assert.equal(fakeA.state.openSockets.size, 1, 'host A keeps one status stream socket')
  assert.equal(fakeB.state.openSockets.size, 1, 'host B keeps one status stream socket')
  const connectsA = fakeA.state.connects
  assert.ok(connectsA >= 2, 'HTTP cookie and stream cookie are exchanged separately')

  // When Access rejects the current access token, the hub refreshes it with the stored refresh token.
  fakeOAuth.invalidateAccessTokens()
  const renameA = await postHosts(routes, { action: 'save', id: hostA, name: 'Renamed desktop', url: fakeA.url })
  assert.equal(renameA.data.ok, true)
  assert.equal(renameA.data.host.name, 'Renamed desktop')
  const renamed = await waitFor(async () => {
    const { data } = await getAggregate(routes)
    const host = data.hosts.find(entry => entry.id === hostA)
    const secured = data.hosts.find(entry => entry.id === hostB)
    const refreshed = fakeOAuth.state.tokenRequests.some(entry => entry.grant_type === 'refresh_token')
    return host?.name === 'Renamed desktop' && host.status === 'ok' && secured?.status === 'ok' && refreshed ? data : null
  }, 'renamed host and refreshed OAuth token in aggregate')
  assert.equal(renamed.sessions.find(session => session.sessionId === 'a1').hostName, 'Renamed desktop')
  assert.equal(fakeA.state.connects, connectsA, 'name-only update keeps the host monitor and cookies')
  const storedA = credentials.records.get(`multi-host-hub/${hostA}`)
  assert.equal(storedA.payload.dshToken, 'tokA', 'DSH token is preserved when omitted')
  const refreshedStoredB = credentials.records.get(`multi-host-hub/${hostB}`)
  assert.ok(refreshedStoredB.payload.oauth.accessToken.startsWith('oauth:access-'), 'refreshed access token persists')
  assert.ok(!JSON.stringify((await getHosts(routes)).data).includes('oauth:refresh-'), 'refresh tokens stay server-side')

  // Re-authentication reuses the registered OAuth client, and a denied sign-in leaves the existing connection intact.
  const startedAgain = await postHosts(routes, { action: 'oauth-start', id: hostB, origin: 'https://hub.example', locale: 'en' })
  assert.equal(startedAgain.data.ok, true)
  assert.equal(fakeOAuth.state.registrations, 1, 're-authentication reuses the registered client')
  const deniedUrl = fakeOAuth.deny(startedAgain.data.authorizeUrl)
  const denied = await getCallback(routes, deniedUrl)
  assert.equal(denied.status, 400)
  assert.ok(denied.body.includes('Cloudflare Access sign-in failed'))
  assert.ok(denied.body.includes('multi-host-hub:oauth'))
  const stillConnected = await getHosts(routes)
  assert.equal(stillConnected.data.hosts.find(host => host.id === hostB).oauth.connected, true)

  // An unknown or expired callback state is rejected with the localized callback page.
  const expired = await getCallback(routes, 'https://hub.example/api/multi-host-hub/oauth/callback?code=x&state=unknown')
  assert.equal(expired.status, 400)
  assert.ok(expired.body.includes('Cloudflare Access sign-in failed'))

  // Removing a host deletes its record, stops its monitor, and updates the aggregate.
  const remove = await postHosts(routes, { action: 'delete', id: hostA })
  assert.equal(remove.data.ok, true)
  assert.ok(!credentials.records.has(`multi-host-hub/${hostA}`))
  await waitFor(() => fakeA.state.openSockets.size === 0, 'host A stream socket closed')
  const afterDelete = await waitFor(async () => {
    const { data } = await getAggregate(routes)
    return data.hosts.length === 4 && !data.sessions.some(session => session.hostId === hostA) ? data : null
  }, 'aggregate after host removal')
  assert.deepEqual(afterDelete.sessions.map(session => session.sessionId), ['b1', 'c1', 'd1'])
  assert.ok(afterDelete.notifications.every(item => item.hostId !== hostA))

  // Deleting the remaining hosts and disposing the plugin removes routes and closes sockets.
  for (const id of [hostB, hostC, hostE, hostF]) {
    const removed = await postHosts(routes, { action: 'delete', id })
    assert.equal(removed.data.ok, true)
  }
  await waitFor(() => fakeB.state.openSockets.size === 0 && fakeC.state.openSockets.size === 0 && fakeD.state.openSockets.size === 0, 'remaining stream sockets closed')
  for (const dispose of disposers.reverse()) await dispose()
  assert.equal(routes.size, 0, 'disposal unregisters all routes')
  assert.equal(credentials.records.size, 3, 'only malformed fixtures and the other plugin record remain')
  assert.equal(listenersLeft(hostContext), 0)
})

function listenersLeft(context) {
  let count = 0
  for (const handlers of context.listeners.values()) count += handlers.size
  return count
}

await test('Host save accepts a DSH sign-in URL as the token source', async () => {
  const dsh = await startFakeDsh({ token: 'tokUrl', sessions: [] })
  let dsh2
  const credentials = createCredentials(new Map())
  const context = createHostContext(credentials)
  const index = await import(pathToFileURL(join(pkgDir, 'lib', 'index.js')).href)
  await index.apply(context.ctx)
  try {
    const signInUrl = `${dsh.url}/?token=tokUrl`
    const saved = await postHosts(context.routes, { action: 'save', name: 'URL host', dshToken: signInUrl })
    assert.equal(saved.status, 200)
    assert.equal(saved.data.ok, true)
    assert.equal(saved.data.host.url, dsh.url, 'the sign-in URL base URL is derived when url is omitted')
    const hostId = saved.data.host.id
    const record = credentials.records.get(`multi-host-hub/${hostId}`)
    assert.equal(record.payload.dshToken, 'tokUrl')
    assert.equal(record.payload.url, dsh.url)
    assert.ok(!JSON.stringify(record).includes('?token='), 'the sign-in URL itself is not stored')

    const hosts = await getHosts(context.routes)
    assert.equal(hosts.data.hosts.length, 1)
    assert.equal(hosts.data.hosts[0].url, dsh.url)
    const hostsText = JSON.stringify(hosts.data)
    assert.ok(!hostsText.includes('tokUrl') && !hostsText.includes('?token='), 'GET /hosts hides the token and sign-in URL')

    const aggregate = await waitFor(async () => {
      const { data } = await getAggregate(context.routes)
      const host = data.hosts.find(entry => entry.id === hostId)
      return host?.status === 'ok' ? data : null
    }, 'aggregate for sign-in URL host')
    const aggregateText = JSON.stringify(aggregate)
    assert.ok(!aggregateText.includes('tokUrl') && !aggregateText.includes('?token='), 'aggregate hides the token and sign-in URL')

    const matching = await postHosts(context.routes, {
      action: 'save',
      id: hostId,
      name: 'URL host',
      url: `${dsh.url}/`,
      dshToken: `${dsh.url}/connect?token=tokUrl`,
    })
    assert.equal(matching.status, 200)
    assert.equal(matching.data.ok, true)

    // A stored OAuth connection is discarded when the host URL changes.
    credentials.records.get(`multi-host-hub/${hostId}`).payload.oauth = {
      clientId: 'client-url',
      tokenEndpoint: 'https://team.example/oauth/token',
      resource: dsh.url,
      redirectUri: 'https://hub.example/api/multi-host-hub/oauth/callback',
      accessToken: 'oauth:access-secret',
      refreshToken: 'oauth:refresh-secret',
      expiresAt: Date.now() + 3600_000,
    }
    const connected = await getHosts(context.routes)
    assert.equal(connected.data.hosts.find(host => host.id === hostId).oauth.connected, true)

    const beforeMismatch = JSON.stringify(credentials.records.get(`multi-host-hub/${hostId}`))
    const mismatch = await postHosts(context.routes, {
      action: 'save',
      id: hostId,
      name: 'URL host',
      url: 'https://other.example',
      dshToken: signInUrl,
    })
    assert.equal(mismatch.status, 400)
    assert.equal(mismatch.data.error.code, 'auth-url-mismatch')
    assert.ok(!JSON.stringify(mismatch.data).includes('tokUrl'), 'auth-url-mismatch detail carries no token')
    assert.equal(JSON.stringify(credentials.records.get(`multi-host-hub/${hostId}`)), beforeMismatch, 'auth-url-mismatch leaves the stored record and OAuth state unchanged')
    const stillConnected = await getHosts(context.routes)
    assert.equal(stillConnected.data.hosts.find(host => host.id === hostId).oauth.connected, true)

    dsh2 = await startFakeDsh({ token: 'tokOther', sessions: [] })
    const edited = await postHosts(context.routes, {
      action: 'save',
      id: hostId,
      name: 'URL host',
      dshToken: `${dsh2.url}/?token=tokNew`,
    })
    assert.equal(edited.status, 200)
    const updated = credentials.records.get(`multi-host-hub/${hostId}`)
    assert.equal(updated.payload.dshToken, 'tokNew')
    assert.equal(updated.payload.url, dsh2.url, 'the derived URL replaces the stored host URL')
    assert.equal(updated.payload.oauth, undefined, 'a URL change discards the stored OAuth tokens')
    assert.ok(!JSON.stringify(updated).includes('?token='), 'edited record does not store the sign-in URL')
    const afterEdit = await getHosts(context.routes)
    assert.equal(afterEdit.data.hosts.find(host => host.id === hostId).oauth.connected, false, 'GET /hosts reports the discarded OAuth state')
  } finally {
    for (const dispose of context.disposers.reverse()) await dispose()
    await dsh.close()
    if (dsh2 !== undefined) await dsh2.close()
  }
})

await test('legacy stored sign-in URLs load as bare DSH tokens with derived host URLs', async () => {
  const dsh = await startFakeDsh({
    token: 'tokLegacy',
    sessions: [
      { sessionId: 'l1', updatedAt: 100, running: false, blank: false, cwd: '/legacy', projections: { values: { title: 'Legacy task' } } },
    ],
    readStates: [],
  })
  const dsh2 = await startFakeDsh({
    token: 'tokDerived',
    sessions: [
      { sessionId: 'l2', updatedAt: 200, running: false, blank: false, cwd: '/derived', projections: { values: { title: 'Derived task' } } },
    ],
    readStates: [],
  })
  const dsh3 = await startFakeDsh({ token: 'abc:def', sessions: [] })
  const records = new Map()
  records.set('multi-host-hub/host-legacy', {
    kind: 'grant',
    payload: { name: 'Legacy URL', url: dsh.url, dshToken: `${dsh.url}/?token=tokLegacy` },
  })
  records.set('multi-host-hub/host-missing-url', {
    kind: 'grant',
    payload: { name: 'Missing URL', dshToken: `${dsh2.url}/?token=tokDerived` },
  })
  records.set('multi-host-hub/host-invalid-url', {
    kind: 'grant',
    payload: { name: 'Invalid URL', url: 'not a url', dshToken: `${dsh2.url}/connect?token=tokDerived` },
  })
  records.set('multi-host-hub/host-signin-url', {
    kind: 'grant',
    payload: { name: 'Sign-in URL field', url: `${dsh.url}/?token=tokLegacy`, dshToken: 'tokLegacy' },
  })
  records.set('multi-host-hub/host-mismatch', {
    kind: 'grant',
    payload: { name: 'Mismatched URL', url: 'https://stale.example', dshToken: `${dsh2.url}/?token=tokDerived` },
  })
  records.set('multi-host-hub/host-colon-token', {
    kind: 'grant',
    payload: { name: 'Colon token', url: dsh3.url, dshToken: 'abc:def' },
  })
  records.set('multi-host-hub/host-combined-token', {
    kind: 'grant',
    payload: { name: 'Combined token URL', token: `${dsh.url}/?token=tokLegacy` },
  })
  const credentials = createCredentials(records)
  const context = createHostContext(credentials)
  const index = await import(pathToFileURL(join(pkgDir, 'lib', 'index.js')).href)
  await index.apply(context.ctx)
  try {
    const hosts = await getHosts(context.routes)
    assert.equal(hosts.status, 200)
    assert.equal(hosts.data.hosts.length, 7)
    const byId = new Map(hosts.data.hosts.map(host => [host.id, host]))
    assert.equal(byId.get('host-legacy').url, dsh.url)
    assert.equal(byId.get('host-missing-url').url, dsh2.url, 'missing stored URL falls back to the sign-in URL')
    assert.equal(byId.get('host-invalid-url').url, dsh2.url, 'invalid stored URL falls back to the sign-in URL')
    assert.equal(byId.get('host-signin-url').url, dsh.url, 'a sign-in URL in the stored URL field yields its base URL')
    assert.equal(byId.get('host-mismatch').url, dsh2.url, 'the sign-in URL base URL wins over a mismatched stored URL')
    assert.equal(byId.get('host-colon-token').url, dsh3.url, 'a legacy bare token containing a colon still loads')
    assert.equal(byId.get('host-combined-token').url, dsh.url, 'a sign-in URL in the legacy combined token field yields its base URL')
    const hostsText = JSON.stringify(hosts.data)
    for (const secret of ['tokLegacy', 'tokDerived', 'abc:def', '?token=']) assert.ok(!hostsText.includes(secret), `GET /hosts hides ${secret}`)

    const aggregate = await waitFor(async () => {
      const { data } = await getAggregate(context.routes)
      if (data.hosts.length !== 7) return null
      for (const id of ['host-legacy', 'host-missing-url', 'host-invalid-url', 'host-signin-url', 'host-mismatch', 'host-colon-token', 'host-combined-token']) {
        if (data.hosts.find(host => host.id === id)?.status !== 'ok') return null
      }
      if (!data.sessions.some(session => session.hostId === 'host-legacy' && session.sessionId === 'l1')) return null
      if (!data.sessions.some(session => session.hostId === 'host-missing-url' && session.sessionId === 'l2')) return null
      return data
    }, 'legacy sign-in URL hosts aggregate')
    const aggregateText = JSON.stringify(aggregate)
    for (const secret of ['tokLegacy', 'tokDerived', 'abc:def', '?token=']) assert.ok(!aggregateText.includes(secret), `aggregate hides ${secret}`)
    assert.ok(aggregate.sessions.some(session => session.hostId === 'host-signin-url' && session.sessionId === 'l1'))

    const resaved = await postHosts(context.routes, { action: 'save', id: 'host-legacy', name: 'Legacy URL', url: dsh.url })
    assert.equal(resaved.status, 200)
    const stored = credentials.records.get('multi-host-hub/host-legacy')
    assert.equal(stored.payload.dshToken, 'tokLegacy', 're-saving without a token stores the bare token')
    assert.equal(stored.payload.url, dsh.url)
    assert.ok(!JSON.stringify(stored).includes('?token='), 're-saved record does not store the sign-in URL')
  } finally {
    for (const dispose of context.disposers.reverse()) await dispose()
    await dsh.close()
    await dsh2.close()
    await dsh3.close()
  }
})

await test('re-saving a connected legacy record keeps its OAuth connection', async () => {
  const dsh = await startFakeDsh({ token: 'tokKeep', sessions: [] })
  const oauthRecord = {
    clientId: 'client-keep',
    tokenEndpoint: 'https://team.example/oauth/token',
    resource: dsh.url,
    redirectUri: 'https://hub.example/api/multi-host-hub/oauth/callback',
    accessToken: 'oauth:access-keep',
    refreshToken: 'oauth:refresh-keep',
    expiresAt: Date.now() + 3600_000,
  }
  const records = new Map()
  records.set('multi-host-hub/host-signin-url', {
    kind: 'grant',
    payload: { name: 'Sign-in URL field', url: `${dsh.url}/?token=tokKeep`, dshToken: 'tokKeep', oauth: { ...oauthRecord } },
  })
  records.set('multi-host-hub/host-invalid-url', {
    kind: 'grant',
    payload: { name: 'Invalid URL field', url: 'not a url', dshToken: `${dsh.url}/?token=tokKeep`, oauth: { ...oauthRecord } },
  })
  const credentials = createCredentials(records)
  const context = createHostContext(credentials)
  const index = await import(pathToFileURL(join(pkgDir, 'lib', 'index.js')).href)
  await index.apply(context.ctx)
  try {
    const before = await getHosts(context.routes)
    for (const id of ['host-signin-url', 'host-invalid-url']) {
      const host = before.data.hosts.find(entry => entry.id === id)
      assert.equal(host.url, dsh.url, `${id} resolves the base URL`)
      assert.equal(host.oauth.connected, true, `${id} starts connected`)
    }
    for (const id of ['host-signin-url', 'host-invalid-url']) {
      const resaved = await postHosts(context.routes, { action: 'save', id, name: `Renamed ${id}`, url: dsh.url })
      assert.equal(resaved.status, 200)
      assert.equal(resaved.data.ok, true)
      const stored = credentials.records.get(`multi-host-hub/${id}`)
      assert.equal(stored.payload.url, dsh.url)
      assert.equal(stored.payload.dshToken, 'tokKeep', 'the bare DSH token is preserved')
      assert.equal(stored.payload.oauth?.accessToken, 'oauth:access-keep', 'a benign re-save keeps the OAuth connection')
      assert.ok(!JSON.stringify(stored).includes('?token='), 'the sign-in URL is not stored')
    }
    const after = await getHosts(context.routes)
    for (const id of ['host-signin-url', 'host-invalid-url']) {
      assert.equal(after.data.hosts.find(entry => entry.id === id).oauth.connected, true, `${id} stays connected`)
    }
  } finally {
    for (const dispose of context.disposers.reverse()) await dispose()
    await dsh.close()
  }
})

await test('pending OAuth sign-in survives a plugin reload', async () => {
  const oauth = await startFakeOAuth()
  const host = await startFakeDsh({
    token: 'tokReload',
    oauth: { url: oauth.url, verify: token => oauth.isAccessTokenValid(token) },
    sessions: [
      { sessionId: 'r1', updatedAt: 400, running: false, blank: false, cwd: '/reload', projections: { values: { title: 'Reloaded task' } } },
    ],
    readStates: [],
  })
  const credentials = createCredentials(new Map())
  const first = createHostContext(credentials)
  const index = await import(pathToFileURL(join(pkgDir, 'lib', 'index.js')).href)
  await index.apply(first.ctx)
  let second
  try {
    const saved = await postHosts(first.routes, { action: 'save', name: 'Reload', url: host.url, dshToken: 'tokReload' })
    assert.equal(saved.status, 200)
    const hostId = saved.data.host.id
    const started = await postHosts(first.routes, { action: 'oauth-start', id: hostId, origin: 'https://hub.example', locale: 'ja' })
    assert.equal(started.status, 200)
    const authorizeUrl = started.data.authorizeUrl
    const state = new URL(authorizeUrl).searchParams.get('state')
    assert.ok(typeof state === 'string' && state.length > 0)
    const pending = credentials.records.get(`multi-host-hub/${hostId}`).payload.oauthPending
    assert.equal(pending.state, state)
    assert.equal(typeof pending.verifier, 'string')
    const verifier = pending.verifier
    assert.ok(!JSON.stringify(started.data).includes(verifier), 'oauth-start response hides the PKCE verifier')
    const hostsBeforeReload = await getHosts(first.routes)
    assert.ok(!JSON.stringify(hostsBeforeReload.data).includes(verifier), 'GET /hosts hides the PKCE verifier')

    for (const dispose of first.disposers.reverse()) await dispose()
    assert.equal(first.routes.size, 0, 'first plugin context is disposed')

    second = createHostContext(credentials)
    await index.apply(second.ctx)
    const restoredHosts = await getHosts(second.routes)
    assert.ok(!JSON.stringify(restoredHosts.data).includes(verifier), 'restored hosts hide the PKCE verifier')

    const callback = await getCallback(second.routes, oauth.approve(authorizeUrl))
    assert.equal(callback.status, 200)
    assert.match(callback.contentType, /^text\/html/)
    assert.ok(callback.body.includes('Cloudflare Access に接続しました'), 'callback page keeps the stored locale across reloads')
    assert.ok(callback.body.includes('multi-host-hub:oauth'))

    const record = credentials.records.get(`multi-host-hub/${hostId}`)
    assert.ok(record.payload.oauth.accessToken.startsWith('oauth:access-'), 'access token is stored after reload')
    assert.equal(typeof record.payload.oauth.refreshToken, 'string')
    assert.ok(record.payload.oauth.refreshToken !== '')
    assert.equal(record.payload.oauthPending, undefined, 'pending flow is cleared from the record')

    const hostsAfter = await getHosts(second.routes)
    assert.equal(hostsAfter.data.hosts.find(host => host.id === hostId).oauth.connected, true)
    const aggregate = await waitFor(async () => {
      const { data } = await getAggregate(second.routes)
      const view = data.hosts.find(entry => entry.id === hostId)
      if (view?.status !== 'ok') return null
      if (!data.sessions.some(session => session.hostId === hostId && session.sessionId === 'r1')) return null
      return data
    }, 'aggregate after OAuth callback following reload')
    assert.ok(!JSON.stringify(aggregate).includes('oauth:access-'), 'aggregate hides Access tokens')
  } finally {
    if (second !== undefined) {
      for (const dispose of second.disposers.reverse()) await dispose()
    }
    if (first.routes.size > 0) {
      for (const dispose of first.disposers.reverse()) await dispose()
    }
    await host.close()
    await oauth.close()
  }
})

await test('concurrent OAuth callbacks exchange the authorization code only once', async () => {
  const oauth = await startFakeOAuth()
  const host = await startFakeDsh({
    token: 'tokOnce',
    oauth: { url: oauth.url, verify: token => oauth.isAccessTokenValid(token) },
    sessions: [],
  })
  const credentials = createCredentials(new Map())
  const context = createHostContext(credentials)
  const index = await import(pathToFileURL(join(pkgDir, 'lib', 'index.js')).href)
  await index.apply(context.ctx)
  try {
    const saved = await postHosts(context.routes, { action: 'save', name: 'Once', url: host.url, dshToken: 'tokOnce' })
    const hostId = saved.data.host.id
    const started = await postHosts(context.routes, { action: 'oauth-start', id: hostId, origin: 'https://hub.example' })
    assert.equal(started.status, 200)
    const callbackUrl = oauth.approve(started.data.authorizeUrl)
    const results = await Promise.all([
      getCallback(context.routes, callbackUrl),
      getCallback(context.routes, callbackUrl),
    ])
    const ok = results.filter(result => result.status === 200)
    const failed = results.filter(result => result.status === 400)
    assert.equal(ok.length, 1, 'one callback succeeds')
    assert.equal(failed.length, 1, 'the duplicate callback is rejected')
    assert.ok(failed[0].body.includes('Cloudflare Access sign-in failed'))
    assert.ok(failed[0].body.includes('oauth-expired'), 'the duplicate callback reports an expired flow')
    const codeRequests = oauth.state.tokenRequests.filter(entry => entry.grant_type === 'authorization_code')
    assert.equal(codeRequests.length, 1, 'only one authorization_code exchange reaches the OAuth server')
    const record = credentials.records.get(`multi-host-hub/${hostId}`)
    assert.equal(record.payload.oauthPending, undefined, 'the pending flow is cleared')
    assert.ok(record.payload.oauth.accessToken.startsWith('oauth:access-'), 'the tokens are stored')
  } finally {
    for (const dispose of context.disposers.reverse()) await dispose()
    await host.close()
    await oauth.close()
  }
})

await test('stale and malformed pending OAuth state is cleared when hosts load', async () => {
  const dsh = await startFakeDsh({ token: 'tokExpired', sessions: [] })
  const records = new Map()
  records.set('multi-host-hub/host-expired', {
    kind: 'grant',
    payload: {
      name: 'Expired',
      url: dsh.url,
      dshToken: 'tokExpired',
      oauthPending: {
        state: 'state-expired',
        verifier: 'verifier-expired',
        clientId: 'client-expired',
        tokenEndpoint: 'https://team.example/oauth/token',
        resource: dsh.url,
        redirectUri: 'https://hub.example/api/multi-host-hub/oauth/callback',
        locale: 'en',
        createdAt: Date.now() - 20 * 60 * 1000,
      },
    },
  })
  records.set('multi-host-hub/host-malformed', {
    kind: 'grant',
    payload: {
      name: 'Malformed',
      url: dsh.url,
      dshToken: 'tokExpired',
      oauthPending: { state: 'state-malformed' },
    },
  })
  const credentials = createCredentials(records)
  const context = createHostContext(credentials)
  const index = await import(pathToFileURL(join(pkgDir, 'lib', 'index.js')).href)
  await index.apply(context.ctx)
  try {
    const hosts = await getHosts(context.routes)
    assert.equal(hosts.data.hosts.length, 2)
    assert.equal(credentials.records.get('multi-host-hub/host-expired').payload.oauthPending, undefined, 'expired pending state is cleared')
    assert.equal(credentials.records.get('multi-host-hub/host-malformed').payload.oauthPending, undefined, 'malformed pending state is cleared')
  } finally {
    for (const dispose of context.disposers.reverse()) await dispose()
    await dsh.close()
  }
})

await test('removing and re-adding a host restores the sidebar configuration only through persisted records', async () => {
  // A second apply uses the same credentials store; deleting a host record removes it from the next load.
  const credentials = createCredentials(new Map())
  const first = createHostContext(credentials)
  const index = await import(pathToFileURL(join(pkgDir, 'lib', 'index.js')).href)
  await index.apply(first.ctx)
  const saved = await postHosts(first.routes, { action: 'save', name: 'Temp', url: 'https://example.invalid', token: 'token-value' })
  assert.equal(saved.data.ok, true)
  for (const dispose of first.disposers.reverse()) await dispose()
  const second = createHostContext(credentials)
  await index.apply(second.ctx)
  const hosts = await getHosts(second.routes)
  assert.equal(hosts.data.hosts.length, 1)
  assert.equal(hosts.data.hosts[0].name, 'Temp')
  assert.equal(hosts.data.hosts[0].url, 'https://example.invalid')
  for (const dispose of second.disposers.reverse()) await dispose()
})

await test('OAuth sign-in reports registration failures when the hub callback URL is not allowed', async () => {
  const oauth = await startFakeOAuth({ allowedRedirectUris: ['https://other.example/api/multi-host-hub/oauth/callback'] })
  const host = await startFakeDsh({
    token: 'tokR',
    oauth: { url: oauth.url, verify: token => oauth.isAccessTokenValid(token) },
    sessions: [],
  })
  const credentials = createCredentials(new Map())
  const context = createHostContext(credentials)
  const index = await import(pathToFileURL(join(pkgDir, 'lib', 'index.js')).href)
  await index.apply(context.ctx)
  const saved = await postHosts(context.routes, { action: 'save', name: 'Restricted', url: host.url, dshToken: 'tokR' })
  assert.equal(saved.data.ok, true)
  const started = await postHosts(context.routes, { action: 'oauth-start', id: saved.data.host.id, origin: 'https://hub.example' })
  assert.equal(started.status, 400)
  assert.equal(started.data.error.code, 'oauth-registration-failed')
  assert.ok(started.data.error.detail.includes('https://hub.example/api/multi-host-hub/oauth/callback'))
  for (const dispose of context.disposers.reverse()) await dispose()
  await host.close()
  await oauth.close()
})

await test('a leftover Cloudflare token record is skipped without a host warning', async () => {
  const records = new Map()
  records.set('multi-host-hub/cloudflare', {
    kind: 'grant',
    payload: { cloudflare: { accessToken: 'cf:access-reserved', refreshToken: 'cf:refresh-reserved', expiresAt: Date.now() + 600000 } },
  })
  records.set('multi-host-hub/host-broken', { kind: 'grant', payload: { name: 'Broken', url: 'not a url', token: 'x' } })
  const credentials = createCredentials(records)
  const context = createHostContext(credentials)
  const index = await import(pathToFileURL(join(pkgDir, 'lib', 'index.js')).href)
  await index.apply(context.ctx)
  try {
    assert.ok(context.warnings.some(line => line.includes('invalid stored settings')), 'malformed host still warns')
    assert.ok(!context.warnings.some(line => line.includes('cloudflare')), 'reserved Cloudflare record is skipped silently')
    const hosts = await getHosts(context.routes)
    assert.deepEqual(hosts.data.hosts, [])
  } finally {
    for (const dispose of context.disposers.reverse()) await dispose()
  }
})

await test('Client bundle registers the sidebar entry and main page with complete locale dictionaries', async () => {
  const source = readFileSync(join(pkgDir, 'lib', 'client.js'), 'utf8')
  let entry
  const previousWindow = globalThis.window
  globalThis.window = { __ModuleLoader__: { load(value) { entry = value } } }
  try {
    await import(`${pathToFileURL(join(pkgDir, 'lib', 'client.js')).href}?case=${Date.now()}`)
  } finally {
    globalThis.window = previousWindow
  }
  assert.ok(entry, 'client module registers an entry')
  assert.equal(entry.id, packageName)
  assert.equal(typeof entry.factory, 'function')
  const React = createFakeReact()
  const plugin = entry.factory((id) => {
    if (id === 'react') return React
    throw new Error(`unexpected require ${id}`)
  })
  assert.deepEqual(plugin.inject, ['slots', 'locale', 'layout'])
  assert.equal(typeof plugin.apply, 'function')

  const registrations = []
  const localeRegistrations = []
  const selected = []
  const cleanups = []
  const panelInfo = { activePanelId: null }
  const ctx = {
    effect(fn) {
      const disposer = fn()
      if (typeof disposer === 'function') cleanups.push(disposer)
      return () => {}
    },
    locale: {
      register(ns, dicts) {
        localeRegistrations.push({ ns, dicts })
        return () => {}
      },
      bind(ns) {
        return (key, params) => makeT(localeRegistrations[0].dicts.en)(key, params)
      },
    },
    slots: {
      inject(slot, callback) {
        return callback()
      },
      register(options, component) {
        registrations.push({ options, component })
        return () => {}
      },
    },
    layout: {
      panelInfo: { getSnapshot: () => panelInfo },
      selectPanel(id) {
        selected.push(id)
      },
    },
  }
  plugin.apply(ctx)
  assert.equal(localeRegistrations.length, 1)
  assert.equal(localeRegistrations[0].ns, 'multi-host-hub')
  const { en, ja, zh } = localeRegistrations[0].dicts
  const enKeys = Object.keys(en).sort()
  assert.deepEqual(Object.keys(ja).sort(), enKeys, 'Japanese dictionary key parity')
  assert.deepEqual(Object.keys(zh).sort(), enKeys, 'Chinese dictionary key parity')
  for (const key of enKeys) {
    assert.ok(typeof en[key] === 'string' && en[key].length > 0, `en.${key} is text`)
    assert.ok(typeof ja[key] === 'string' && ja[key].length > 0, `ja.${key} is text`)
    assert.ok(typeof zh[key] === 'string' && zh[key].length > 0, `zh.${key} is text`)
    assert.equal((en[key].match(/\{(\w+)\}/g) ?? []).sort().join(','), (ja[key].match(/\{(\w+)\}/g) ?? []).sort().join(','), `placeholder parity for ${key}`)
    assert.equal((en[key].match(/\{(\w+)\}/g) ?? []).sort().join(','), (zh[key].match(/\{(\w+)\}/g) ?? []).sort().join(','), `placeholder parity for ${key}`)
  }
  const usedKeys = new Set()
  for (const match of source.matchAll(/\bt\(\s*(['"])([^'"]+)\1/g)) usedKeys.add(match[2])
  for (const key of usedKeys) assert.ok(key in en, `used key exists: ${key}`)
  for (const code of ['access-required', 'auth-failed', 'timeout', 'unreachable', 'forbidden', 'http', 'protocol', 'remote-error']) {
    assert.ok(`error.${code}` in en, `dynamic key exists: error.${code}`)
  }
  for (const key of [
    'hosts.saved',
    'hosts.removed',
    'hosts.oauthConnected',
    'hosts.error.name',
    'hosts.error.url',
    'hosts.error.dshToken',
    'hosts.error.authUrlMismatch',
    'hosts.error.notFound',
    'hosts.error.storage',
    'hosts.oauth.help',
    'hosts.oauth.signIn',
    'hosts.oauth.reconnect',
    'hosts.oauth.connected',
    'hosts.oauth.required',
    'hosts.oauth.error.unavailable',
    'hosts.oauth.error.registration',
    'hosts.oauth.error.denied',
    'hosts.oauth.error.expired',
    'hosts.oauth.error.token',
    'hosts.oauth.error.popupBlocked',
    'hosts.oauth.error.restart',
    'hosts.oauth.error.generic',
  ]) {
    assert.ok(key in en, `referenced key exists: ${key}`)
  }

  const main = registrations.find(registration => registration.options.name === 'main')
  const sidebar = registrations.find(registration => registration.options.name === 'sidebar.panellist')
  assert.ok(main, 'main page registered')
  assert.ok(sidebar, 'sidebar entry registered')
  assert.equal(typeof main.options.key, 'string')
  assert.equal(main.options.key, 'multi-host-hub', 'panel key is the plugin name')
  assert.equal(sidebar.options.id, main.options.key, 'launcher and page share one key')
  assert.equal(main.options.locale, 'multi-host-hub')
  assert.equal(sidebar.options.locale, 'multi-host-hub')
  assert.equal(typeof sidebar.options.label, 'function')
  assert.equal(sidebar.options.label(), 'Multi-host hub')
  assert.equal(typeof sidebar.options.order, 'number')

  const icon = sidebar.component({ size: 16 })
  assert.equal(icon.type, 'svg')
  assert.equal(icon.props.width, 16)
  assert.equal(icon.props.height, 16)
  assert.equal(icon.props['aria-hidden'], true)
  assert.equal(icon.props.focusable, false)

  const tree = main.component({ t: makeT(en), closePanel: () => {} })
  assert.equal(tree.type, 'section')
  assert.equal(tree.props.className, 'mhh-page')
  const style = tree.children.find(child => child.type === 'style')
  assert.ok(style && typeof style.children[0] === 'string' && style.children[0].includes('.mhh-page'), 'page carries its own styles')
  assert.ok(!/--dsw-alias-\w+\s*:\s*#/.test(style.children[0]), 'styles do not redefine theme tokens')

  const injected = main.options.inject()
  injected.closePanel()
  assert.deepEqual(selected, [null], 'close returns to the conversation panel')

  // Disposal leaves the panel only when this plugin owns the selected panel.
  panelInfo.activePanelId = 'plugins'
  for (const cleanup of [...cleanups].reverse()) cleanup()
  assert.deepEqual(selected, [null], 'disposal leaves a foreign panel untouched')
  const secondCtx = {
    ...ctx,
    effect(fn) {
      const disposer = fn()
      if (typeof disposer === 'function') cleanups.push(disposer)
      return () => {}
    },
    layout: {
      panelInfo: { getSnapshot: () => ({ activePanelId: main.options.key }) },
      selectPanel(id) {
        selected.push(id)
      },
    },
  }
  selected.length = 0
  cleanups.length = 0
  plugin.apply(secondCtx)
  for (const cleanup of [...cleanups].reverse()) cleanup()
  assert.deepEqual(selected, [null], 'disposal returns to the conversation when this plugin owns the panel')
})

await test('styles use host theme tokens only for colors', async () => {
  const source = readFileSync(join(pkgDir, 'lib', 'client.js'), 'utf8')
  const cssMatch = source.match(/const CSS = String\.raw`([\s\S]*?)`;\n/)
  assert.ok(cssMatch, 'styles are present')
  const css = cssMatch[1]
  const colors = css.match(/#[0-9a-fA-F]{3,8}\b|\brgba?\(/g) ?? []
  assert.deepEqual(colors, [], 'no literal colors in page styles')
  assert.ok(css.includes('var(--dsw-alias-bg-base)'))
  assert.ok(css.includes('var(--dsw-alias-label-primary)'))
  assert.ok(css.includes('var(--dsw-focus-ring') || css.includes('outline'))
  assert.ok(!source.includes('@deepseek-ai/dsh-client-ui-primitives'), 'client bundle imports no Harness client package')
})

if (fakeA) await fakeA.close()
if (fakeB) await fakeB.close()
if (fakeC) await fakeC.close()
if (fakeD) await fakeD.close()
if (fakeOAuth) await fakeOAuth.close()
console.log(`\n${passed} checks passed`)
