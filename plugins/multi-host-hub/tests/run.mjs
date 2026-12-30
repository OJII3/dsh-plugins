/** Checks for the multi-host hub plugin package: metadata, remote helpers, Host routes, and Client registration. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from 'node:fs'
import http from 'node:http'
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

function expandTree(node, depth = 0) {
  if (node === null || node === undefined) return []
  if (typeof node !== 'object') return [node]
  if (Array.isArray(node)) return node.flatMap(child => expandTree(child, depth + 1))
  if (typeof node.type === 'function') {
    if (depth > 100) throw new Error('component expansion exceeded depth limit')
    const children = node.children ?? []
    const rendered = node.type({ ...node.props, children: children.length === 1 ? children[0] : children })
    return expandTree(rendered, depth + 1)
  }
  const children = (node.children ?? []).flatMap(child => expandTree(child, depth + 1))
  return [{ ...node, children }]
}

function walkTree(nodes, visit) {
  for (const node of nodes) {
    if (node === null || node === undefined || typeof node !== 'object') continue
    visit(node)
    if (Array.isArray(node.children)) walkTree(node.children, visit)
  }
}

function findAll(nodes, predicate) {
  const found = []
  walkTree(nodes, node => { if (predicate(node)) found.push(node) })
  return found
}

function findOne(nodes, predicate) {
  return findAll(nodes, predicate)[0]
}

function treeText(node) {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(treeText).join('')
  return (node.children ?? []).map(treeText).join('')
}

function hasClass(node, name) {
  return node !== null && node !== undefined && typeof node.props?.className === 'string'
    && node.props.className.split(/\s+/).includes(name)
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

await test('Remote follow stream maps WebSocket handshake failures', async () => {
  const dsh = await startFakeDsh({ token: 'tokWs', sessions: [] })
  const oauthFake = await startFakeOAuth()
  const secured = await startFakeDsh({
    token: 'tokWsO',
    oauth: { url: oauthFake.url, verify: token => oauthFake.isAccessTokenValid(token) },
    sessions: [],
  })
  const remote = await import(pathToFileURL(join(pkgDir, 'lib', 'remote.js')).href)
  const forbidden = http.createServer((request, response) => {
    response.writeHead(403, { 'content-type': 'text/plain' })
    response.end('forbidden')
  })
  await new Promise(resolve => forbidden.listen(0, '127.0.0.1', resolve))
  const forbiddenUrl = `http://127.0.0.1:${forbidden.address().port}`
  try {
    await assert.rejects(
      remote.followStream(dsh.url, { dshToken: 'tokWs' }, '', 'session/follow', {}, undefined),
      error => error?.code === 'auth-failed',
      '401 handshake maps to auth-failed',
    )
    await assert.rejects(
      remote.followStream(`${dsh.url}/missing`, { dshToken: 'tokWs' }, '', 'session/follow', {}, undefined),
      error => error?.code === 'not-found',
      '404 handshake maps to not-found',
    )
    await assert.rejects(
      remote.followStream(forbiddenUrl, { dshToken: 'tokWs' }, '', 'session/follow', {}, undefined),
      error => error?.code === 'forbidden',
      '403 handshake maps to forbidden',
    )
    await assert.rejects(
      remote.followStream(secured.url, { dshToken: 'tokWsO' }, '', 'session/follow', {}, undefined),
      error => error?.code === 'access-required',
      'Access challenge handshake stays access-required',
    )
  } finally {
    await new Promise(resolve => forbidden.close(resolve))
    await dsh.close()
    await secured.close()
    await oauthFake.close()
  }
})

let fakeA
let fakeB
let fakeC
let fakeD
let fakeOAuth
let hostContext
let loadedClientPlugin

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
  assert.ok(routes.has('/api/multi-host-hub/session'))
  assert.ok(routes.has('/api/multi-host-hub/session/follow'))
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

await test('Host session routes proxy remote follow streams and session actions', async () => {
  const dsh = await startFakeDsh({
    token: 'tokS',
    sessions: [
      { sessionId: 's1', updatedAt: 1000, running: true, blank: false, cwd: '/work/proj', projections: { values: { title: 'Session one' } } },
    ],
    readStates: [
      { sessionId: 's1', completedTurn: 2, failed: false, readTurn: 1, manualUnread: false },
    ],
  })
  const oauthFake = await startFakeOAuth()
  const secured = await startFakeDsh({
    token: 'tokO',
    oauth: { url: oauthFake.url, verify: token => oauthFake.isAccessTokenValid(token) },
    sessions: [],
  })
  const wrong = await startFakeDsh({ token: 'tokW', sessions: [] })
  const credentials = createCredentials(new Map())
  const context = createHostContext(credentials)
  const index = await import(pathToFileURL(join(pkgDir, 'lib', 'index.js')).href)
  await index.apply(context.ctx)
  const { routes, disposers } = context
  const postSession = async (body) => {
    const response = await request(routes, '/api/multi-host-hub/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })
    let data = null
    try { data = await response.json() } catch { /* error bodies are JSON */ }
    return { status: response.status, data }
  }
  const follow = (query, init = {}) => requestUrl(routes, `/api/multi-host-hub/session/follow${query}`, { method: 'GET', ...init })
  try {
    assert.ok(routes.has('/api/multi-host-hub/session'))
    assert.ok(routes.has('/api/multi-host-hub/session/follow'))
    const save = await postHosts(routes, { action: 'save', name: 'Session host', url: dsh.url, dshToken: 'tokS' })
    const hostId = save.data.host.id
    const saveWrong = await postHosts(routes, { action: 'save', name: 'Wrong host', url: wrong.url, dshToken: 'wrong' })
    const wrongHostId = saveWrong.data.host.id
    const saveSecured = await postHosts(routes, { action: 'save', name: 'Secured host', url: secured.url, dshToken: 'tokO' })
    const securedHostId = saveSecured.data.host.id
    const started = await postHosts(routes, { action: 'oauth-start', id: securedHostId, origin: 'https://hub.example', locale: 'en' })
    assert.equal(started.status, 200)
    const callback = await getCallback(routes, oauthFake.approve(started.data.authorizeUrl))
    assert.equal(callback.status, 200)

    assert.equal((await request(routes, '/api/multi-host-hub/session', { method: 'GET' })).status, 405)
    assert.equal((await request(routes, '/api/multi-host-hub/session/follow', { method: 'POST' })).status, 405)
    assert.equal((await postSession('not json')).status, 400)
    assert.equal((await postSession({ hostId, sessionId: 's1', action: 'explode' })).data.error.code, 'bad-request')
    assert.equal((await postSession({ hostId, action: 'cancel' })).status, 400)
    assert.equal((await postSession({ hostId, sessionId: 's1', action: 'prompt', text: '   ' })).status, 400)
    assert.equal((await postSession({ hostId, sessionId: 's1', action: 'prompt', text: 'x'.repeat(100001) })).status, 400)
    assert.equal((await postSession({ hostId, sessionId: 's1', action: 'prompt', text: 'hi', mode: 'later' })).status, 400)
    const missingHost = await postSession({ hostId: 'host-missing', sessionId: 's1', action: 'cancel' })
    assert.equal(missingHost.status, 404)
    assert.equal(missingHost.data.error.code, 'not-found')
    assert.equal((await follow('')).status, 400)
    assert.equal((await follow(`?hostId=${hostId}`)).status, 400)
    assert.equal((await follow('?hostId=host-missing&sessionId=s1')).status, 404)
    const wrongFollow = await follow(`?hostId=${wrongHostId}&sessionId=s1`)
    assert.equal(wrongFollow.status, 401)
    assert.equal((await wrongFollow.json()).error.code, 'auth-failed')

    const prompt1 = await postSession({ hostId, sessionId: 's1', action: 'prompt', text: '  hello  ', mode: 'steer' })
    assert.equal(prompt1.status, 200)
    assert.deepEqual(prompt1.data, { ok: true })
    const prompt2 = await postSession({ hostId, sessionId: 's1', action: 'prompt', text: 'queued' })
    assert.equal(prompt2.data.ok, true)
    const cancel = await postSession({ hostId, sessionId: 's1', action: 'cancel' })
    assert.equal(cancel.data.ok, true)
    const mark = await postSession({ hostId, sessionId: 's1', action: 'markRead' })
    assert.equal(mark.data.ok, true)
    const actions = dsh.state.sessionActions
    const prompts = actions.filter(entry => entry.endpoint === 'session/prompt')
    assert.equal(prompts.length, 2)
    assert.equal(prompts[0].args.request.sessionId, 's1')
    assert.equal(prompts[0].args.request.mode, 'steer')
    assert.deepEqual(prompts[0].args.request.content, [{ type: 'text', text: '  hello  ' }])
    assert.match(prompts[0].args.request.requestId, /^[0-9a-f-]{36}$/)
    assert.equal(prompts[1].args.request.mode, 'queue')
    assert.notEqual(prompts[1].args.request.requestId, prompts[0].args.request.requestId)
    const cancelAction = actions.find(entry => entry.endpoint === 'session/cancel')
    assert.deepEqual(cancelAction.args, { request: { sessionId: 's1' } })
    const markAction = actions.find(entry => entry.endpoint === 'sessionStatus/mark')
    assert.deepEqual(markAction.args, { sessionId: 's1', action: { type: 'read', throughTurn: 2147483647 } })

    // Successful session actions invalidate the aggregate cache.
    await getAggregate(routes)
    dsh.state.sessions.push({ sessionId: 's2', updatedAt: 2000, running: false, blank: false, cwd: '/work/proj', projections: { values: { title: 'Session two' } } })
    const markAgain = await postSession({ hostId, sessionId: 's1', action: 'markRead' })
    assert.equal(markAgain.data.ok, true)
    const refreshedAggregate = await getAggregate(routes)
    assert.ok(refreshedAggregate.data.sessions.some(item => item.sessionId === 's2'), 'markRead invalidates the aggregate cache')

    dsh.state.unaryErrors['session/cancel'] = { code: 'denied', message: 'no cancel' }
    const cancelError = await postSession({ hostId, sessionId: 's1', action: 'cancel' })
    assert.equal(cancelError.status, 502)
    assert.equal(cancelError.data.error.code, 'remote-error')
    assert.ok(cancelError.data.error.detail.includes('denied: no cancel'))
    delete dsh.state.unaryErrors['session/cancel']
    const wrongAction = await postSession({ hostId: wrongHostId, sessionId: 's1', action: 'cancel' })
    assert.equal(wrongAction.status, 401)
    assert.equal(wrongAction.data.error.code, 'auth-failed')

    dsh.state.sessionFollow = {
      snapshot: {
        type: 'snapshot',
        header: { sessionId: 's1' },
        cursor: 2,
        hasMore: true,
        projections: {},
        records: [
          { type: 'event', event: { type: 'user/message', seq: 1, time: 1, data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'hello' }] }, surfaceOp: 'append' } },
          { type: 'event', event: { type: 'tool/call', seq: 2, time: 2, data: { name: 'read_file', callId: 'c1', arguments: {} } } },
        ],
      },
      events: [
        { type: 'tool/result', seq: 3, time: 3, data: { toolCallId: 'c1', content: [{ type: 'text', text: 'file body' }] }, surfaceOp: 'append' },
        { type: 'assistant/message', seq: 4, time: 4, data: { message: { content: [{ type: 'text', text: 'done' }] } }, surfaceOp: 'append' },
        { type: 'turn/end', seq: 5, time: 5, data: { turn: 1 } },
      ],
      assistantFrames: [
        { type: 'start', attemptId: 'a1', revision: 1, startedAfterSeq: 5, turn: 1, step: 1 },
        { type: 'chunk', attemptId: 'a1', revision: 1, index: 0, time: 1, chunk: { type: 'text-delta', index: 0, text: 'partial' } },
        { type: 'end', attemptId: 'a1', revision: 1, index: 0, outcome: 'ok' },
      ],
      end: true,
      delayMs: 1,
    }
    const connectsBefore = dsh.state.connects
    const followResponse = await follow(`?hostId=${hostId}&sessionId=s1`)
    assert.equal(followResponse.status, 200)
    assert.equal(followResponse.headers.get('content-type'), 'application/x-ndjson; charset=utf-8')
    assert.equal(followResponse.headers.get('cache-control'), 'no-store')
    assert.equal(followResponse.headers.get('x-content-type-options'), 'nosniff')
    const lines = (await followResponse.text()).trim().split('\n').map(line => JSON.parse(line))
    assert.equal(lines[0].type, 'snapshot')
    assert.equal(lines[0].hasMore, true)
    assert.equal(lines[0].records.length, 2)
    assert.equal(lines[0].records[0].type, 'event')
    assert.equal(lines[0].records[0].event.type, 'user/message')
    assert.equal(lines[0].records[0].event.surfaceOp, 'append')
    assert.equal(lines[0].records[1].type, 'event')
    assert.equal(lines[0].records[1].event.type, 'tool/call')
    assert.ok(lines.some(line => line.type === 'event' && line.event.type === 'tool/result'))
    assert.ok(lines.some(line => line.type === 'event' && line.event.type === 'turn/end'))
    assert.ok(lines.some(line => line.type === 'assistant-stream' && line.frame.type === 'chunk'))
    assert.ok(lines.some(line => line.type === 'assistant-stream' && line.frame.type === 'end'))
    const followOpen = dsh.state.followOpens.find(entry => entry.endpoint === 'session/follow')
    assert.deepEqual(followOpen.args, {
      request: { address: { kind: 'session', sessionId: 's1' }, activate: true, assistantStream: true },
    })
    assert.ok(dsh.state.connects > connectsBefore, 'follow exchanges a fresh cookie')

    dsh.state.sessionFollow = {
      snapshot: { type: 'snapshot', header: {}, cursor: 0, hasMore: false, projections: {}, records: [] },
      error: { code: 'boom', message: 'session failed' },
      end: true,
    }
    const errorResponse = await follow(`?hostId=${hostId}&sessionId=s1`)
    assert.equal(errorResponse.status, 200)
    const errorLines = (await errorResponse.text()).trim().split('\n').map(line => JSON.parse(line))
    const errorLine = errorLines[errorLines.length - 1]
    assert.equal(errorLine.type, 'error')
    assert.equal(errorLine.error.code, 'remote-error')
    assert.ok(errorLine.error.detail.includes('boom: session failed'))

    dsh.state.sessionFollow = {
      snapshot: { type: 'snapshot', header: {}, cursor: 0, hasMore: false, projections: {}, records: [] },
      end: false,
    }
    const socketsBefore = dsh.state.openSockets.size
    const abortController = new AbortController()
    const abortResponse = await follow(`?hostId=${hostId}&sessionId=s1`, { signal: abortController.signal })
    assert.equal(abortResponse.status, 200)
    const abortReader = abortResponse.body.getReader()
    const firstChunk = await abortReader.read()
    assert.ok(new TextDecoder().decode(firstChunk.value).includes('"snapshot"'))
    abortController.abort()
    await waitFor(() => dsh.state.openSockets.size === socketsBefore, 'follow socket closes after request abort')

    const cancelResponse = await follow(`?hostId=${hostId}&sessionId=s1`)
    const cancelReader = cancelResponse.body.getReader()
    const cancelChunk = await cancelReader.read()
    assert.ok(new TextDecoder().decode(cancelChunk.value).includes('"snapshot"'))
    await cancelReader.cancel()
    await waitFor(() => dsh.state.openSockets.size === socketsBefore, 'follow socket closes after stream cancel')

    const backlogEvents = Array.from({ length: 1010 }, (_, index) => ({
      type: 'user/message',
      seq: 100 + index,
      time: 100 + index,
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: `message ${index}` }] },
      surfaceOp: 'append',
    }))
    dsh.state.sessionFollow = {
      snapshot: { type: 'snapshot', header: {}, cursor: 0, hasMore: false, projections: {}, records: [] },
      events: backlogEvents,
      end: false,
    }
    const backlogClosedBefore = dsh.state.followClosed
    const backlogFollowsBefore = dsh.state.followOpens.length
    const backlogResponse = await follow(`?hostId=${hostId}&sessionId=s1`)
    assert.equal(backlogResponse.status, 200)
    await waitFor(() => dsh.state.followOpens.length > backlogFollowsBefore, 'backlog follow opens its socket')
    await waitFor(() => dsh.state.followClosed > backlogClosedBefore, 'follow socket closes when the backlog overflows')
    const backlogLines = (await backlogResponse.text()).trim().split('\n').map(line => JSON.parse(line))
    const backlogError = backlogLines[backlogLines.length - 1]
    assert.equal(backlogError.type, 'error')
    assert.equal(backlogError.error.code, 'too-large')
    assert.equal(backlogError.error.detail, 'stream backlog')

    dsh.state.sessionFollow = {
      snapshot: { type: 'snapshot', header: {}, cursor: 0, hasMore: false, projections: {}, records: [] },
      end: true,
    }
    const securedPrompt = await postSession({ hostId: securedHostId, sessionId: 's1', action: 'prompt', text: 'secured' })
    assert.equal(securedPrompt.status, 200)
    assert.ok(
      secured.state.requests.some(entry => entry.path === '/api/session/prompt'
        && typeof entry.authorization === 'string' && entry.authorization.startsWith('Bearer oauth:access-')),
      'OAuth bearer reaches unary session action',
    )
    const securedFollow = await follow(`?hostId=${securedHostId}&sessionId=s1`)
    assert.equal(securedFollow.status, 200)
    await securedFollow.text()
    assert.ok(
      secured.state.requests.some(entry => entry.upgrade === true && entry.path === '/api/remote.mux'
        && typeof entry.authorization === 'string' && entry.authorization.startsWith('Bearer oauth:access-')),
      'OAuth bearer reaches follow stream',
    )
  } finally {
    for (const dispose of disposers.reverse()) await dispose()
    await dsh.close()
    await secured.close()
    await wrong.close()
    await oauthFake.close()
  }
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
  loadedClientPlugin = plugin
  assert.deepEqual(plugin.inject, ['slots', 'locale', 'layout', 'uiWorkspace', 'workspaces', 'uiSession', 'uiSession:sessionStatus'])
  assert.equal(typeof plugin.apply, 'function')

  const registrations = []
  const localeRegistrations = []
  const selected = []
  const cleanups = []
  const panelInfo = { activePanelId: null }
  const slotEntries = new Map()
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
      entries(key) {
        return slotEntries.get(key) ?? []
      },
      subscribe(key, listener) {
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
  for (const removed of ['host.connected', 'host.unavailable', 'workspaces.remote']) {
    assert.ok(!(removed in en), `unused key removed: ${removed}`)
  }
  assert.ok('workspaces.defaultName' in en, 'default workspace label key exists')

  const main = registrations.find(registration => registration.options.name === 'main' && registration.options.key === 'multi-host-hub')
  const remoteMain = registrations.find(registration => registration.options.name === 'main' && registration.options.key === 'multi-host-hub-session')
  const sidebar = registrations.find(registration => registration.options.name === 'sidebar.panellist')
  const workspacesSidebar = registrations.find(registration => registration.options.name === 'sidebar.workspaces')
  assert.ok(main, 'main page registered')
  assert.ok(remoteMain, 'remote session main panel registered')
  assert.ok(sidebar, 'sidebar entry registered')
  assert.ok(workspacesSidebar, 'sidebar workspace list registered')
  assert.equal(typeof main.options.key, 'string')
  assert.equal(main.options.key, 'multi-host-hub', 'panel key is the plugin name')
  assert.equal(remoteMain.options.locale, 'multi-host-hub')
  assert.equal(sidebar.options.id, main.options.key, 'launcher and page share one key')
  assert.equal(main.options.locale, 'multi-host-hub')
  assert.equal(sidebar.options.locale, 'multi-host-hub')
  assert.equal(workspacesSidebar.options.locale, 'multi-host-hub')
  assert.equal(workspacesSidebar.options.priority, -1, 'sidebar workspace list shadows ui-workspace at priority -1')
  assert.equal(typeof workspacesSidebar.component, 'function')
  assert.ok(workspacesSidebar.options.children === undefined || Object.keys(workspacesSidebar.options.children).length === 0, 'sidebar workspace registration declares no children')
  assert.equal(typeof sidebar.options.label, 'function')
  assert.equal(sidebar.options.label(), 'Multi-host hub')
  assert.equal(typeof sidebar.options.order, 'number')

  const icon = sidebar.component({ size: 16 })
  assert.equal(icon.type, 'svg')
  assert.equal(icon.props.width, 16)
  assert.equal(icon.props.height, 16)
  assert.equal(icon.props['aria-hidden'], true)
  assert.equal(icon.props.focusable, false)

  const injected = main.options.inject()
  const tree = main.component({ t: makeT(en), ...injected })
  assert.equal(tree.type, 'section')
  assert.equal(tree.props.className, 'mhh-page')
  const style = tree.children.find(child => child.type === 'style')
  assert.ok(style && typeof style.children[0] === 'string' && style.children[0].includes('.mhh-page'), 'page carries its own styles')
  assert.ok(!/--dsw-alias-\w+\s*:\s*#/.test(style.children[0]), 'styles do not redefine theme tokens')
  const expandedHub = expandTree(tree)
  assert.equal(findAll(expandedHub, node => hasClass(node, 'mhh-tab')).length, 0, 'hub page keeps host management only')
  assert.ok(treeText(expandedHub).includes('Hosts'), 'hub page shows the hosts section')

  injected.closePanel()
  assert.deepEqual(selected, [null], 'close returns to the conversation panel')

  const makePanelStore = snapshot => ({
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    refresh: async () => true,
  })
  const panelSnapshot = {
    hosts: [{ id: 'h1', name: 'Work desktop', url: 'https://host.example', oauth: { connected: false, expiresAt: null } }],
    hostsLoaded: true,
    aggregate: {
      hosts: [{ id: 'h1', name: 'Work desktop', url: 'https://host.example', status: 'ok', notifications: 'ok' }],
      sessions: [
        { hostId: 'h1', sessionId: 'r1', title: 'Remote one', cwd: '/remote/project', updatedAt: 4000, running: true, unread: false, failed: false, hostName: 'Work desktop', hostUrl: 'https://host.example' },
      ],
      notifications: [],
    },
    loading: false,
    refreshing: false,
    loadError: null,
    remoteSession: { hostId: 'h1', sessionId: 'r1' },
  }
  const remoteInjected = remoteMain.options.inject()
  assert.equal(typeof remoteInjected.closePanel, 'function', 'remote panel can close itself')
  assert.equal(typeof remoteInjected.hubStore, 'object', 'remote panel shares the hub store')
  let panelClosed = 0
  const remoteTree = remoteMain.component({
    t: makeT(en),
    closePanel: () => { panelClosed += 1 },
    hubStore: makePanelStore(panelSnapshot),
  })
  assert.equal(remoteTree.type, 'section')
  assert.equal(remoteTree.props.className, 'mhsr-page')
  assert.equal(remoteTree.props['aria-label'], 'Remote session', 'session panel uses its dedicated aria-label')
  const remoteStyle = remoteTree.children.find(child => child.type === 'style')
  assert.ok(remoteStyle && typeof remoteStyle.children[0] === 'string' && remoteStyle.children[0].includes('.mhsr-page'), 'session panel carries its own styles')
  assert.ok(!/--dsw-alias-\w+\s*:\s*#/.test(remoteStyle.children[0]), 'session panel styles do not redefine theme tokens')
  const remoteExpanded = expandTree(remoteTree)
  const remotePanelText = treeText(remoteExpanded)
  assert.ok(remotePanelText.includes('Remote one'), 'session panel shows the session title')
  assert.ok(remotePanelText.includes('Work desktop'), 'session panel shows the host name')
  assert.ok(remotePanelText.includes('Loading conversation…'), 'session panel shows its loading state')
  assert.ok(remotePanelText.includes('Open on host'), 'session panel offers the host fallback link')
  const openLink = findOne(remoteExpanded, node => node.type === 'a' && treeText(node) === 'Open on host')
  assert.equal(openLink.props.href, 'https://host.example/#session=r1')
  assert.equal(openLink.props.target, '_blank')
  assert.equal(openLink.props.rel, 'noopener noreferrer')
  const textarea = findOne(remoteExpanded, node => node.type === 'textarea')
  assert.ok(textarea, 'session panel has a composer')
  assert.equal(textarea.props.placeholder, 'Message this session…')
  assert.equal(textarea.props['aria-label'], 'Message this session…', 'composer textarea has an accessible label')
  const transcriptNode = findOne(remoteExpanded, node => hasClass(node, 'mhsr-transcript'))
  assert.ok(transcriptNode, 'session panel renders the transcript region')
  assert.equal(transcriptNode.props.role, 'log', 'transcript is an accessible log')
  assert.equal(transcriptNode.props['aria-live'], 'polite', 'transcript announces updates politely')
  assert.equal(typeof transcriptNode.props.onScroll, 'function', 'transcript tracks scroll position for stick-to-bottom')
  assert.ok(transcriptNode.props.ref !== undefined && transcriptNode.props.ref !== null, 'transcript exposes a ref for auto-scrolling')
  assert.ok(findOne(remoteExpanded, node => node.type === 'button' && treeText(node) === 'Send'), 'session panel has a send button')
  assert.ok(findOne(remoteExpanded, node => node.type === 'button' && treeText(node) === 'Stop'), 'running session shows a stop button')
  const backButton = findOne(remoteExpanded, node => node.type === 'button' && treeText(node) === 'Back to conversation')
  assert.ok(backButton, 'session panel has a back button')
  backButton.props.onClick()
  assert.equal(panelClosed, 1, 'back button closes the session panel')
  const noSessionTree = expandTree(remoteMain.component({
    t: makeT(en),
    closePanel: () => {},
    hubStore: makePanelStore({ ...panelSnapshot, remoteSession: null }),
  }))
  assert.equal(noSessionTree.find(node => node.type === 'section').props['aria-label'], 'Remote session')
  assert.ok(treeText(noSessionTree).includes('No remote session selected.'), 'session panel shows an empty selection state')

  // The combined sidebar workspace list renders with local and remote workspaces.
  const sidebarInjected = workspacesSidebar.options.inject()
  assert.equal(typeof sidebarInjected.hooks.directoryFlowAvailable.getSnapshot, 'function', 'sidebar receives a directory flow availability observable')
  assert.equal(sidebarInjected.hooks.directoryFlowAvailable.getSnapshot(), false, 'directory flow is unavailable while no occupant is registered')
  slotEntries.set('sidebar.workspaces.directoryFlow', [{}])
  assert.equal(sidebarInjected.hooks.directoryFlowAvailable.getSnapshot(), true, 'directory flow availability follows the slot occupant')
  slotEntries.delete('sidebar.workspaces.directoryFlow')
  const sessionsSnapshot = {
    ids: ['s1', 's2', 's3', 's4', 's5'],
    byId: {
      s1: { id: 's1', title: 'Alpha session', displayTitle: 'Alpha session', cwd: '/work/alpha', running: false, blank: false, updatedAt: 3000, retainedBy: { mainView: 1 } },
      s2: { id: 's2', title: '', displayTitle: 'Beta session', cwd: '/work/alpha', running: true, blank: false, updatedAt: 2000, retainedBy: {} },
      s3: { id: 's3', title: 'Other session', displayTitle: 'Other session', cwd: '/work/other', running: false, blank: false, updatedAt: 1000, retainedBy: {} },
      s4: { id: 's4', title: '', displayTitle: 's4', cwd: '/work/other', running: false, blank: true, updatedAt: 900, retainedBy: {} },
      s5: { id: 's5', title: 'Ungrouped session', displayTitle: 'Ungrouped session', cwd: '/work/stray', running: false, blank: false, updatedAt: 500, retainedBy: {} },
    },
    phase: 'ready',
  }
  const workspacesSnapshot = {
    items: [
      { workspaceId: 'w1', defaultEnvironmentId: 'e1', path: '/work/alpha', title: 'Alpha', sessionIds: ['s1', 's2'], createdAt: '', updatedAt: '' },
      { workspaceId: 'w2', defaultEnvironmentId: 'e2', path: '/work/other', title: 'Other', sessionIds: ['s3', 's4'], createdAt: '', updatedAt: '' },
    ],
    archivedSessionIds: [],
    pinnedSessionIds: [],
    state: 'idle',
    phase: 'ready',
    error: null,
  }
  const statuses = new Map([
    ['s1', { running: false, pendingInteraction: undefined, completionUnread: true, completionFailed: false }],
    ['s2', { running: true, pendingInteraction: undefined, completionUnread: false, completionFailed: false }],
  ])
  const baseHubSnapshot = {
    hosts: [
      { id: 'h1', name: 'Work desktop', url: 'https://host.example', oauth: { connected: false, expiresAt: null } },
      { id: 'h2', name: 'Home server', url: 'https://home.example', oauth: { connected: false, expiresAt: null } },
    ],
    hostsLoaded: true,
    aggregate: {
      hosts: [
        { id: 'h1', name: 'Aggregate work', url: 'https://host.example', status: 'ok', notifications: 'ok' },
        { id: 'h2', name: 'Aggregate home', url: 'https://home.example', status: 'ok', notifications: 'ok' },
      ],
      sessions: [
        { hostId: 'h1', sessionId: 'r1', title: 'Remote one', cwd: '/remote/project', updatedAt: 4000, running: true, unread: true, failed: false, hostName: 'Work desktop', hostUrl: 'https://host.example' },
        { hostId: 'h1', sessionId: 'r2', title: 'Remote two', cwd: '/remote/project', updatedAt: 3500, running: false, unread: false, failed: true, hostName: 'Work desktop', hostUrl: 'https://host.example' },
        { hostId: 'h1', sessionId: 'r3', title: 'Other remote', cwd: '/remote/other', updatedAt: 2000, running: false, unread: true, failed: false, hostName: 'Work desktop', hostUrl: 'https://host.example' },
        { hostId: 'h2', sessionId: 'r4', title: 'Home remote', cwd: '/remote/project', updatedAt: 1000, running: false, unread: false, failed: false, hostName: 'Home server', hostUrl: 'https://home.example' },
        { hostId: 'h1', sessionId: 'r5', title: 'Integrated remote', cwd: '/work/alpha', updatedAt: 2500, running: false, unread: false, failed: false, hostName: 'Work desktop', hostUrl: 'https://host.example' },
        { hostId: 'h2', sessionId: 'r6', title: 'Elsewhere remote', cwd: '/elsewhere/other', updatedAt: 1500, running: false, unread: false, failed: false, hostName: 'Home server', hostUrl: 'https://home.example' },
        { hostId: 'h2', sessionId: 'r7', title: 'Alpha remote', cwd: '/remote/alpha', updatedAt: 1800, running: false, unread: false, failed: false, hostName: 'Home server', hostUrl: 'https://home.example' },
      ],
      notifications: [],
    },
    loading: false,
    refreshing: false,
    loadError: null,
    remoteSession: null,
  }
  const makeHubStore = snapshot => ({
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    refresh: async () => true,
  })
  const makeSidebarProps = (overrides = {}) => ({
    t: makeT(en),
    wide: true,
    collapsed: false,
    expandSidebar: () => {},
    useSessions: selector => selector(sessionsSnapshot),
    useWorkspaces: selector => selector(workspacesSnapshot),
    useSessionStatus: selector => selector(statuses),
    usePanelInfo: selector => selector({ activePanelId: null }),
    useWorkspaceAccess: () => true,
    useSessionAccess: () => true,
    useSectionScroller: () => ({ bindScrollerRef: () => {} }),
    useDirectoryFlowAvailable: selector => selector(true),
    renderFactorySlot: () => null,
    ...sidebarInjected,
    hubStore: makeHubStore(baseHubSnapshot),
    ...overrides,
  })
  const sidebarTree = workspacesSidebar.component(makeSidebarProps())
  assert.equal(sidebarTree.type, 'section')
  assert.match(sidebarTree.props.className, /\bmhs-root\b/)
  assert.match(sidebarTree.props.className, /\bmhs-wide\b/)
  const sidebarStyle = sidebarTree.children.find(child => child.type === 'style')
  assert.ok(sidebarStyle && typeof sidebarStyle.children[0] === 'string' && sidebarStyle.children[0].includes('.mhs-root'), 'sidebar carries its own styles')
  assert.ok(!/--dsw-alias-\w+\s*:\s*#/.test(sidebarStyle.children[0]), 'sidebar styles do not redefine theme tokens')
  const listArea = sidebarTree.children.find(child => child && child.props && child.props['data-sidebar-list-area'] !== undefined)
  assert.ok(listArea, 'sidebar renders the workspace list area when wide')
  assert.equal(typeof sidebarInjected.hubStore.getSnapshot, 'function', 'sidebar receives the shared hub store snapshot reader')
  assert.equal(typeof sidebarInjected.hubStore.subscribe, 'function', 'sidebar receives the shared hub store subscriber')
  assert.equal(typeof sidebarInjected.hubStore.refresh, 'function', 'sidebar receives the shared hub store refresher')
  assert.equal(typeof sidebarInjected.openHosts, 'function', 'sidebar can open the host management page')
  assert.equal(typeof sidebarInjected.openRemoteSession, 'function', 'sidebar can open a remote session panel')
  const originalSelectPanel = ctx.layout.selectPanel
  ctx.layout.selectPanel = () => { throw new Error('layout disposed') }
  assert.doesNotThrow(() => sidebarInjected.openHosts(), 'open hosts tolerates a disposed layout service')
  assert.doesNotThrow(() => sidebarInjected.openRemoteSession('h1', 'r1'), 'open remote session tolerates a disposed layout service')
  ctx.layout.selectPanel = originalSelectPanel
  selected.length = 0
  sidebarInjected.openRemoteSession('h1', 'r1')
  assert.deepEqual(selected, ['multi-host-hub-session'], 'opening a remote session selects its main panel')
  assert.deepEqual(sidebarInjected.hubStore.getSnapshot().remoteSession, { hostId: 'h1', sessionId: 'r1' }, 'opening a remote session stores the target')
  sidebarInjected.hubStore.closeRemoteSession()
  assert.equal(sidebarInjected.hubStore.getSnapshot().remoteSession, null, 'closing a remote session clears the target')

  const expanded = expandTree(sidebarTree)
  const localSessionRows = findAll(expanded, node => hasClass(node, 'mhs-session-row') && !hasClass(node, 'mhs-remote-session'))
  const localSessionText = localSessionRows.map(row => treeText(row)).join('\n')
  assert.equal(localSessionRows.length, 3, 'local session rows show the current workspace and ungrouped sessions')
  assert.ok(localSessionText.includes('Alpha session'), 'current workspace session is visible')
  assert.ok(localSessionText.includes('Untitled session'), 'second session of the current workspace is visible')
  assert.ok(localSessionText.includes('Ungrouped session'), 'ungrouped session is visible')
  assert.ok(!localSessionText.includes('Other session'), 'workspace without the current session starts collapsed')
  assert.ok(!localSessionText.includes('New session'), 'blank non-current session is hidden')
  const selectedRows = findAll(expanded, node => hasClass(node, 'mhs-selected'))
  assert.equal(selectedRows.length, 1, 'only the current local session is highlighted')
  assert.ok(treeText(selectedRows[0]).includes('Alpha session'))
  const activeFolders = findAll(expanded, node => hasClass(node, 'mhs-folder-active'))
  assert.equal(activeFolders.length, 1, 'only the workspace containing the current session highlights its folder')
  assert.ok(hasClass(findOne(expanded, node => hasClass(node, 'mhs-workspace-row')), 'mhs-has-actions'), 'local workspace rows carry actions')
  const actionStrip = findOne(expanded, node => hasClass(node, 'mhs-row-actions'))
  let actionStripStopped = false
  actionStrip.props.onClick({ stopPropagation: () => { actionStripStopped = true } })
  assert.equal(actionStripStopped, true, 'row action strip stops click propagation')

  const defaultWorkspaces = {
    items: [
      { workspaceId: 'wd1', defaultEnvironmentId: 'e1', path: '/work/other', title: 'default-workspace', sessionIds: [], createdAt: '', updatedAt: '' },
      { workspaceId: 'wd2', defaultEnvironmentId: 'e2', path: '/work/default-workspace', title: '', sessionIds: [], createdAt: '', updatedAt: '' },
    ],
    archivedSessionIds: [],
    pinnedSessionIds: [],
    state: 'idle',
    phase: 'ready',
    error: null,
  }
  const defaultExpanded = expandTree(workspacesSidebar.component(makeSidebarProps({
    useWorkspaces: selector => selector(defaultWorkspaces),
  })))
  const defaultRows = findAll(defaultExpanded, node => hasClass(node, 'mhs-workspace-row') && treeText(node).includes('Default workspace'))
  assert.equal(defaultRows.length, 2, 'default workspace titles are localized')

  const remoteTitle = row => {
    const title = findOne([row], node => hasClass(node, 'mhs-row-title'))
    return title === undefined ? '' : title.props.title
  }
  const remoteWorkspaceRows = findAll(expanded, node => hasClass(node, 'mhs-workspace-row'))
    .filter(row => remoteTitle(row).startsWith('/'))
  assert.equal(remoteWorkspaceRows.length, 4, 'only unmatched remote groups form their own rows')
  assert.deepEqual(
    remoteWorkspaceRows.map(row => treeText(row)).sort(),
    ['alpha', 'other', 'other', 'project'],
    'remote workspace rows show only working-directory labels',
  )
  assert.deepEqual(
    remoteWorkspaceRows.map(row => remoteTitle(row)),
    ['/remote/project', '/remote/other', '/remote/alpha', '/elsewhere/other'],
    'unmatched remote groups use the full working directory as their title and sort by latest session',
  )
  assert.ok(remoteWorkspaceRows.every(row => !hasClass(row, 'mhs-has-actions') && findOne([row], node => hasClass(node, 'mhs-row-actions')) === undefined), 'remote workspace rows carry no actions')
  assert.ok(!treeText(expanded).includes('Work desktop') && !treeText(expanded).includes('Home server'), 'visible sidebar text hides host names')
  assert.equal(findAll(expanded, node => hasClass(node, 'mhs-section-label')).length, 0, 'remote divider label is removed')
  assert.ok(!treeText(expanded).includes('Remote'), 'no remote divider text is shown')
  const integratedRows = findAll(expanded, node => hasClass(node, 'mhs-remote-session') && treeText(node).includes('Integrated remote'))
  assert.equal(integratedRows.length, 1, 'matching remote session is merged into the local workspace')
  assert.equal(integratedRows[0].type, 'div', 'remote session rows are not new-tab links')
  assert.ok(String(integratedRows[0].props.title).includes('Work desktop'), 'host name stays in the tooltip')
  const alphaWorkspace = findAll(expanded, node => hasClass(node, 'mhs-workspace'))
    .find(node => treeText(node).includes('Alpha session') && treeText(node).includes('Integrated remote'))
  assert.ok(alphaWorkspace, 'local and remote sessions share one workspace group')
  assert.ok(!treeText(alphaWorkspace).includes('Alpha remote'), 'a matching basename with a different path does not merge into a local workspace')
  const rowTitle = row => treeText(findOne([row], node => hasClass(node, 'mhs-row-title')))
  const alphaSessionRows = findAll(alphaWorkspace ? [alphaWorkspace] : [], node => hasClass(node, 'mhs-session-row'))
  assert.deepEqual(
    alphaSessionRows.map(rowTitle),
    ['Alpha session', 'Untitled session', 'Integrated remote'],
    'local sessions precede remote sessions in the merged group',
  )
  const otherSelectedExpanded = expandTree(workspacesSidebar.component(makeSidebarProps({
    hubStore: makeHubStore({ ...baseHubSnapshot, remoteSession: { hostId: 'h1', sessionId: 'r3' } }),
    usePanelInfo: selector => selector({ activePanelId: 'multi-host-hub-session' }),
  })))
  const otherWorkspace = findAll(otherSelectedExpanded, node => hasClass(node, 'mhs-workspace'))
    .find(node => treeText(node).includes('Other remote'))
  assert.ok(otherWorkspace, 'a remote group with the same label but a different path stays separate')
  assert.ok(!treeText(otherWorkspace).includes('Other session'), 'a label match does not merge remote sessions into a local workspace')
  const localOtherWorkspace = findAll(otherSelectedExpanded, node => hasClass(node, 'mhs-workspace'))
    .find(node => treeText(node).includes('Other') && !treeText(node).includes('Other remote') && !treeText(node).includes('Elsewhere remote'))
  assert.ok(localOtherWorkspace, 'the local workspace remains its own row')

  // With a main panel active, the current session still drives visibility and expansion, but is not highlighted.
  const panelActiveExpanded = expandTree(workspacesSidebar.component(makeSidebarProps({
    usePanelInfo: selector => selector({ activePanelId: 'multi-host-hub' }),
  })))
  assert.equal(findAll(panelActiveExpanded, node => hasClass(node, 'mhs-session-row') && !hasClass(node, 'mhs-remote-session')).length, 3, 'current workspace stays expanded while a panel is active')
  assert.equal(findAll(panelActiveExpanded, node => hasClass(node, 'mhs-selected')).length, 0, 'no local session is highlighted while a panel is active')

  const remoteSelectedSnapshot = {
    ...baseHubSnapshot,
    remoteSession: { hostId: 'h1', sessionId: 'r1' },
  }
  const remoteOpenCalls = []
  const remoteSelectedExpanded = expandTree(workspacesSidebar.component(makeSidebarProps({
    hubStore: makeHubStore(remoteSelectedSnapshot),
    usePanelInfo: selector => selector({ activePanelId: 'multi-host-hub-session' }),
    openRemoteSession: (hostId, sessionId) => { remoteOpenCalls.push([hostId, sessionId]) },
  })))
  const remoteSelectedRows = findAll(remoteSelectedExpanded, node => hasClass(node, 'mhs-selected'))
  assert.equal(remoteSelectedRows.length, 1, 'only the active remote session is highlighted')
  assert.ok(treeText(remoteSelectedRows[0]).includes('Remote one'))
  assert.equal(findAll(remoteSelectedExpanded, node => hasClass(node, 'mhs-session-row') && !hasClass(node, 'mhs-remote-session')).length, 3, 'local sessions stay visible without highlight')
  assert.ok(!treeText(remoteSelectedExpanded).includes('Work desktop') && !treeText(remoteSelectedExpanded).includes('Home server'), 'visible remote rows hide host names')
  const projectRows = findAll(remoteSelectedExpanded, node => hasClass(node, 'mhs-workspace-row'))
    .filter(row => remoteTitle(row) === '/remote/project')
  assert.equal(projectRows.length, 1, 'sessions with the same cwd on different hosts share one workspace row')
  const projectWorkspace = findAll(remoteSelectedExpanded, node => hasClass(node, 'mhs-workspace'))
    .find(node => treeText(node).includes('Remote one') && treeText(node).includes('Home remote'))
  assert.ok(projectWorkspace, 'sessions with the same cwd on different hosts share one group')
  const projectSessionRows = findAll(projectWorkspace ? [projectWorkspace] : [], node => hasClass(node, 'mhs-remote-session'))
  assert.deepEqual(
    projectSessionRows.map(rowTitle),
    ['Remote one', 'Remote two', 'Home remote'],
    'shared remote groups list sessions from every host, newest first',
  )
  remoteSelectedRows[0].props.onClick()
  assert.deepEqual(remoteOpenCalls, [['h1', 'r1']], 'remote row click opens the session panel')

  const noProjectSnapshot = {
    ...baseHubSnapshot,
    aggregate: {
      ...baseHubSnapshot.aggregate,
      sessions: [
        { hostId: 'h1', sessionId: 'np1', title: 'No cwd one', cwd: null, updatedAt: 30, running: false, unread: false, failed: false },
        { hostId: 'h2', sessionId: 'np2', title: 'No cwd two', cwd: '', updatedAt: 20, running: false, unread: false, failed: false },
      ],
    },
    remoteSession: { hostId: 'h1', sessionId: 'np1' },
  }
  const noProjectExpanded = expandTree(workspacesSidebar.component(makeSidebarProps({
    hubStore: makeHubStore(noProjectSnapshot),
    usePanelInfo: selector => selector({ activePanelId: 'multi-host-hub-session' }),
  })))
  const noProjectRows = findAll(noProjectExpanded, node => hasClass(node, 'mhs-workspace-row'))
    .filter(row => treeText(row).includes('No project'))
  assert.equal(noProjectRows.length, 1, 'sessions without a cwd share one no-project group')
  const noProjectWorkspace = findAll(noProjectExpanded, node => hasClass(node, 'mhs-workspace'))
    .find(node => treeText(node).includes('No cwd one') && treeText(node).includes('No cwd two'))
  assert.ok(noProjectWorkspace, 'the no-project group contains sessions from every host')

  const blankCurrentSessions = {
    ids: ['b1'],
    byId: {
      b1: { id: 'b1', title: '', displayTitle: 'b1', cwd: '/work/alpha', running: false, blank: true, updatedAt: 100, retainedBy: { mainView: 1 } },
    },
    phase: 'ready',
  }
  const blankCurrentWorkspaces = {
    items: [{ workspaceId: 'wb', defaultEnvironmentId: 'eb', path: '/work/alpha', title: '', sessionIds: ['b1'], createdAt: '', updatedAt: '' }],
    archivedSessionIds: [],
    pinnedSessionIds: [],
    state: 'idle',
    phase: 'ready',
    error: null,
  }
  const blankExpanded = expandTree(workspacesSidebar.component(makeSidebarProps({
    useSessions: selector => selector(blankCurrentSessions),
    useWorkspaces: selector => selector(blankCurrentWorkspaces),
    usePanelInfo: selector => selector({ activePanelId: 'multi-host-hub' }),
  })))
  const blankRows = findAll(blankExpanded, node => hasClass(node, 'mhs-session-row') && !hasClass(node, 'mhs-remote-session'))
  assert.equal(blankRows.length, 1, 'current blank session stays visible while a panel is active')
  assert.ok(treeText(blankRows[0]).includes('New session'), 'current blank session shows the new session label')
  assert.equal(findAll(blankExpanded, node => hasClass(node, 'mhs-selected')).length, 0, 'current blank session is not highlighted while a panel is active')

  // Host errors and notification warnings are shown compactly; missing notification details add no fallback text.
  const errorHubSnapshot = {
    hosts: [
      { id: 'h1', name: 'Broken host', url: 'https://broken.example', oauth: { connected: false, expiresAt: null } },
      { id: 'h2', name: 'Quiet host', url: 'https://quiet.example', oauth: { connected: false, expiresAt: null } },
    ],
    hostsLoaded: true,
    aggregate: {
      hosts: [
        { id: 'h1', name: 'Broken host', url: 'https://broken.example', status: 'error', error: { code: 'auth-failed' }, notifications: 'error', notificationsError: null },
        { id: 'h2', name: 'Quiet host', url: 'https://quiet.example', status: 'ok', notifications: 'error', notificationsError: { code: 'timeout' } },
      ],
      sessions: [],
      notifications: [],
    },
    loading: false,
    refreshing: false,
    loadError: null,
  }
  const errorExpanded = expandTree(workspacesSidebar.component(makeSidebarProps({ hubStore: makeHubStore(errorHubSnapshot) })))
  const errorText = treeText(errorExpanded)
  assert.ok(errorText.includes('Broken host: The host rejected the auth token.'), 'host error is shown')
  assert.ok(errorText.includes('Broken host: Notifications unavailable'), 'notification warning is shown')
  assert.ok(!errorText.includes('Could not reach the host.'), 'missing notification error detail adds no unreachable text')
  assert.ok(errorText.includes('Quiet host: Notifications unavailable — The host did not respond in time.'), 'notification error detail is appended when present')
  assert.equal(findAll(errorExpanded, node => hasClass(node, 'mhs-host-error')).length, 1, 'host error list item is present')

  // No hosts configured shows the empty state and opens the hosts page.
  let openedHosts = 0
  const noHostsSnapshot = {
    hosts: [],
    hostsLoaded: true,
    aggregate: { hosts: [], sessions: [], notifications: [] },
    loading: false,
    refreshing: false,
    loadError: null,
    remoteSession: null,
  }
  const noHostsWithLocal = expandTree(workspacesSidebar.component(makeSidebarProps({
    hubStore: makeHubStore(noHostsSnapshot),
    openHosts: () => { openedHosts += 1 },
  })))
  assert.ok(!treeText(noHostsWithLocal).includes('No hosts registered'), 'no-hosts empty state is hidden while local sessions exist')
  const emptySessionsSnapshot = { ids: [], byId: {}, phase: 'ready' }
  const emptyWorkspacesSnapshot = {
    items: [],
    archivedSessionIds: [],
    pinnedSessionIds: [],
    state: 'idle',
    phase: 'ready',
    error: null,
  }
  const noHostsExpanded = expandTree(workspacesSidebar.component(makeSidebarProps({
    hubStore: makeHubStore(noHostsSnapshot),
    useSessions: selector => selector(emptySessionsSnapshot),
    useWorkspaces: selector => selector(emptyWorkspacesSnapshot),
    openHosts: () => { openedHosts += 1 },
  })))
  const noHostsText = treeText(noHostsExpanded)
  assert.ok(noHostsText.includes('No hosts registered'), 'no-hosts empty state is shown when the local list is empty')
  const openHostsButton = findOne(noHostsExpanded, node => node.type === 'button' && treeText(node) === 'Open hosts')
  assert.ok(openHostsButton, 'open hosts button is shown')
  openHostsButton.props.onClick()
  assert.equal(openedHosts, 1, 'open hosts button selects the hub panel')

  // Rail mode hides the list area but keeps the header controls.
  const railExpanded = expandTree(workspacesSidebar.component(makeSidebarProps({ wide: false })))
  assert.equal(findAll(railExpanded, node => node.props && node.props['data-sidebar-list-area'] !== undefined).length, 0, 'rail mode omits the workspace list area')
  assert.ok(findOne(railExpanded, node => node.type === 'button' && node.props['aria-label'] === 'Add workspace'), 'rail mode keeps the add workspace button')
  assert.ok(findOne(railExpanded, node => node.type === 'button' && node.props['aria-label'] === 'Refresh'), 'rail mode keeps the refresh button')

  // Directory-flow availability hides the add button and the directory factory when absent.
  let factoryCalls = 0
  const factoryAvailableExpanded = expandTree(workspacesSidebar.component(makeSidebarProps({
    useDirectoryFlowAvailable: selector => selector(true),
    renderFactorySlot: (name, props, options) => {
      factoryCalls += 1
      assert.equal(name, 'directory.browser')
      assert.equal(props.open, false)
      assert.equal(props.busy, false)
      assert.equal(options.fallback, null)
      return null
    },
  })))
  assert.equal(factoryCalls, 1, 'directory browser factory renders when available')
  assert.ok(findOne(factoryAvailableExpanded, node => node.type === 'button' && node.props['aria-label'] === 'Add workspace'), 'add workspace button renders when the directory flow is available')

  let hiddenFactoryCalls = 0
  const factoryHiddenExpanded = expandTree(workspacesSidebar.component(makeSidebarProps({
    useDirectoryFlowAvailable: selector => selector(false),
    renderFactorySlot: () => { hiddenFactoryCalls += 1; return null },
  })))
  assert.equal(hiddenFactoryCalls, 0, 'directory browser factory is not rendered when unavailable')
  assert.equal(findOne(factoryHiddenExpanded, node => node.type === 'button' && node.props['aria-label'] === 'Add workspace'), undefined, 'add workspace button is hidden when the directory flow is unavailable')
  assert.ok(findOne(factoryHiddenExpanded, node => node.type === 'button' && node.props['aria-label'] === 'Refresh'), 'refresh button remains when the directory flow is unavailable')

  // Shared hub store refresh behavior.
  const { hubStore: sharedHubStore } = main.options.inject()
  const originalFetch = globalThis.fetch
  const jsonResponse = (status, data) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  })
  try {
    let fetchCalls = []
    globalThis.fetch = async (url) => {
      const text = String(url)
      fetchCalls.push(text)
      if (text.endsWith('/hosts')) {
        return jsonResponse(200, { hosts: [{ id: 'h1', name: 'Refreshed host', url: 'https://refreshed.example', oauth: { connected: true, expiresAt: 42 } }] })
      }
      if (text.endsWith('/aggregate')) {
        return jsonResponse(200, { hosts: [{ id: 'h1', name: 'Refreshed host', url: 'https://refreshed.example', status: 'ok', notifications: 'ok' }], sessions: [], notifications: [] })
      }
      return jsonResponse(404, {})
    }
    assert.equal(await sharedHubStore.refresh(false), true, 'successful refresh resolves true')
    const snapshot = sharedHubStore.getSnapshot()
    assert.equal(snapshot.hostsLoaded, true)
    assert.equal(snapshot.hosts.length, 1)
    assert.equal(snapshot.hosts[0].name, 'Refreshed host')
    assert.equal(snapshot.hosts[0].oauth.connected, true)
    assert.equal(snapshot.aggregate.hosts.length, 1)
    assert.equal(snapshot.loading, false)
    assert.equal(snapshot.refreshing, false)
    assert.equal(snapshot.loadError, null)
    assert.equal(fetchCalls.length, 2, 'one refresh fetches hosts and aggregate')

    // Two concurrent quiet refreshes share one in-flight request.
    let pending = []
    let quietFetchCount = 0
    globalThis.fetch = (url) => new Promise(resolve => {
      quietFetchCount += 1
      pending.push({ url: String(url), resolve })
    })
    const quietOne = sharedHubStore.refresh(true)
    const quietTwo = sharedHubStore.refresh(true)
    assert.equal(quietOne, quietTwo, 'quiet refresh reuses the in-flight promise')
    assert.equal(quietFetchCount, 2, 'quiet refresh shares one hosts/aggregate fetch pair')
    for (const item of pending) {
      if (item.url.endsWith('/hosts')) item.resolve(jsonResponse(200, { hosts: [] }))
      else item.resolve(jsonResponse(200, { hosts: [], sessions: [], notifications: [] }))
    }
    assert.equal(await quietOne, true, 'shared quiet refresh resolves true')
    assert.equal(sharedHubStore.getSnapshot().hosts.length, 0)

    // A non-quiet refresh supersedes an in-flight quiet refresh.
    pending = []
    let raceFetchCount = 0
    globalThis.fetch = (url) => new Promise(resolve => {
      raceFetchCount += 1
      pending.push({ url: String(url), resolve })
    })
    const quietSuperseded = sharedHubStore.refresh(true)
    const freshRefresh = sharedHubStore.refresh(false)
    assert.equal(raceFetchCount, 4, 'non-quiet refresh starts its own fetch pair')
    for (const item of pending) {
      if (item.url.endsWith('/hosts')) item.resolve(jsonResponse(200, { hosts: [] }))
      else item.resolve(jsonResponse(200, { hosts: [], sessions: [], notifications: [] }))
    }
    assert.equal(await quietSuperseded, false, 'superseded quiet refresh resolves false')
    assert.equal(await freshRefresh, true, 'latest non-quiet refresh resolves true')

    // Normalization failures and HTTP failures report distinct errors.
    globalThis.fetch = async (url) => {
      const text = String(url)
      if (text.endsWith('/hosts')) return jsonResponse(200, { hosts: 'not-an-array' })
      return jsonResponse(200, { hosts: [], sessions: [], notifications: [] })
    }
    assert.equal(await sharedHubStore.refresh(false), false)
    assert.equal(sharedHubStore.getSnapshot().loadError, 'unexpected hub response')
    globalThis.fetch = async (url) => {
      const text = String(url)
      if (text.endsWith('/hosts')) return jsonResponse(503, {})
      return jsonResponse(200, { hosts: [], sessions: [], notifications: [] })
    }
    assert.equal(await sharedHubStore.refresh(false), false)
    assert.equal(sharedHubStore.getSnapshot().loadError, 'HTTP 503')
  } finally {
    globalThis.fetch = originalFetch
  }

  // Disposal leaves the panel only when this plugin owns the selected panel.
  panelInfo.activePanelId = 'plugins'
  selected.length = 0
  for (const cleanup of [...cleanups].reverse()) cleanup()
  assert.deepEqual(selected, [], 'disposal leaves a foreign panel untouched')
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

await test('Client transcript frames use the remote snapshot shape and ignore replacements', async () => {
  const plugin = loadedClientPlugin
  assert.ok(plugin, 'client plugin loaded from the bundle')
  assert.equal(typeof plugin.applyTranscriptFrame, 'function', 'client exports applyTranscriptFrame')
  assert.equal(typeof plugin.applyTranscriptEvent, 'function', 'client exports applyTranscriptEvent')
  assert.equal(typeof plugin.panelErrorMessage, 'function', 'client exports panelErrorMessage')

  let dicts
  const ctx = {
    effect(fn) {
      fn()
      return () => {}
    },
    locale: {
      register(ns, value) {
        dicts = value
        return () => {}
      },
      bind() {
        return key => key
      },
    },
    slots: {
      inject(slot, callback) {
        return callback()
      },
      register() {
        return () => {}
      },
      entries() {
        return []
      },
      subscribe() {
        return () => {}
      },
    },
    layout: {
      panelInfo: { getSnapshot: () => ({ activePanelId: null }) },
      selectPanel() {},
    },
  }
  plugin.apply(ctx)
  const t = makeT(dicts.en)
  const empty = { entries: [], toolNames: {}, liveText: '', hasMore: false }
  const eventRecord = event => ({ type: 'event', event })
  const userEvent = (seq, text, surfaceOp) => ({
    type: 'user/message',
    seq,
    time: seq,
    data: { source: { kind: 'user' }, content: [{ type: 'text', text }] },
    ...(surfaceOp === undefined ? {} : { surfaceOp }),
  })
  const snapshot = {
    type: 'snapshot',
    hasMore: true,
    records: [
      eventRecord(userEvent(1, 'hello', 'append')),
      eventRecord({ type: 'tool/call', seq: 2, time: 2, data: { callId: 'c1', name: 'read_file' } }),
      eventRecord({
        type: 'tool/result',
        seq: 3,
        time: 3,
        data: { toolCallId: 'c1', content: [{ type: 'text', text: 'file body' }] },
        surfaceOp: 'append',
      }),
      eventRecord({
        type: 'assistant/message',
        seq: 4,
        time: 4,
        data: { message: { content: [{ type: 'text', text: 'done' }] } },
        surfaceOp: 'append',
      }),
      eventRecord({
        type: 'assistant/message',
        seq: 5,
        time: 5,
        data: { message: { content: [{ type: 'text', text: 'compacted' }] } },
        surfaceOp: { op: 'replace', startSeq: 1, endSeq: 4 },
      }),
      eventRecord(userEvent(6, 'not appended')),
    ],
  }
  const state = plugin.applyTranscriptFrame(empty, snapshot)
  assert.deepEqual(state.entries.map(entry => entry.kind), ['user', 'tool', 'assistant'], 'snapshot records produce user, tool, and assistant entries')
  assert.equal(state.entries[0].text, 'hello')
  assert.equal(state.entries[1].toolCallId, 'c1')
  assert.equal(state.entries[1].text, 'file body')
  assert.equal(state.entries[2].text, 'done')
  assert.equal(state.toolNames.c1, 'read_file', 'tool/call resolves the tool name for tool/result')
  assert.equal(state.hasMore, true)

  const appended = plugin.applyTranscriptFrame(state, { type: 'event', event: userEvent(7, 'next', 'append') })
  assert.equal(appended.entries.length, state.entries.length + 1, 'append events extend the transcript')
  assert.equal(appended.entries[appended.entries.length - 1].text, 'next')

  const replaceFrame = {
    type: 'event',
    event: {
      type: 'user/message',
      seq: 10,
      time: 10,
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'replacement' }] },
      surfaceOp: { op: 'replace', startSeq: 1, endSeq: 10 },
    },
  }
  const replaced = plugin.applyTranscriptFrame(state, replaceFrame)
  assert.deepEqual(replaced.entries, state.entries, 'replace events do not remove or replace transcript entries')
  const liveState = { ...state, liveText: 'partial' }
  const replacedLive = plugin.applyTranscriptFrame(liveState, {
    type: 'event',
    event: {
      type: 'assistant/message',
      seq: 11,
      time: 11,
      data: { message: { content: [{ type: 'text', text: 'compacted' }] } },
      surfaceOp: { op: 'replace', startSeq: 1, endSeq: 10 },
    },
  })
  assert.equal(replacedLive.liveText, 'partial', 'replace events leave live text untouched')
  assert.deepEqual(replacedLive.entries, state.entries)

  let live = plugin.applyTranscriptFrame(empty, { type: 'assistant-stream', frame: { type: 'start' } })
  assert.equal(live.liveText, '')
  live = plugin.applyTranscriptFrame(live, { type: 'assistant-stream', frame: { type: 'chunk', chunk: { type: 'text-delta', text: 'par' } } })
  live = plugin.applyTranscriptFrame(live, { type: 'assistant-stream', frame: { type: 'chunk', chunk: { type: 'text-delta', text: 'tial' } } })
  assert.equal(live.liveText, 'partial', 'assistant-stream text deltas render live text')
  const durable = plugin.applyTranscriptFrame(live, {
    type: 'event',
    event: {
      type: 'assistant/message',
      seq: 8,
      time: 8,
      data: { message: { content: [{ type: 'text', text: 'final' }] } },
      surfaceOp: 'append',
    },
  })
  assert.equal(durable.liveText, '', 'a durable assistant message clears live text')
  assert.ok(durable.entries.some(entry => entry.kind === 'assistant' && entry.text === 'final'))
  const direct = plugin.applyTranscriptEvent(
    { ...empty, liveText: 'draft' },
    {
      type: 'assistant/message',
      seq: 9,
      time: 9,
      data: { message: { content: [{ type: 'text', text: 'direct' }] } },
      surfaceOp: 'append',
    },
  )
  assert.equal(direct.liveText, '', 'applyTranscriptEvent clears live text on durable assistant messages')

  assert.equal(plugin.panelErrorMessage({ code: 'bad-request', detail: 'nope' }, t), `${t('sessionPanel.loadFailed')} (nope)`)
  assert.equal(plugin.panelErrorMessage({ code: 'bad-request' }, t), t('sessionPanel.loadFailed'))
  assert.equal(plugin.panelErrorMessage({ code: 'bad-request', detail: 'nope' }, t, 'sessionPanel.sendFailed'), `${t('sessionPanel.sendFailed')} (nope)`)
  assert.equal(plugin.panelErrorMessage({ code: 'not-found', detail: 'gone' }, t, 'sessionPanel.stopFailed'), `${t('sessionPanel.stopFailed')} (gone)`)
  assert.equal(plugin.panelErrorMessage({ code: 'auth-failed', detail: 'HTTP 401' }, t, 'sessionPanel.sendFailed'), `${t('error.auth-failed')} (HTTP 401)`)
  assert.equal(plugin.panelErrorMessage({ code: 'auth-failed' }, t, 'sessionPanel.sendFailed'), t('error.auth-failed'))
})

await test('styles use host theme tokens only for colors', async () => {
  const source = readFileSync(join(pkgDir, 'lib', 'client.js'), 'utf8')
  const extractCss = (name) => {
    const match = source.match(new RegExp(`const ${name} = String\\.raw\`([\\s\\S]*?)\`;\\n`))
    assert.ok(match, `${name} styles are present`)
    return match[1]
  }
  const css = extractCss('CSS')
  const sidebarCss = extractCss('SIDEBAR_CSS')
  const sessionCss = extractCss('SESSION_CSS')
  for (const [name, text] of [['page', css], ['sidebar', sidebarCss], ['session', sessionCss]]) {
    const colors = text.match(/#[0-9a-fA-F]{3,8}\b|\brgba?\(/g) ?? []
    assert.deepEqual(colors, [], `no literal colors in ${name} styles`)
  }
  assert.ok(css.includes('var(--dsw-alias-bg-base)'))
  assert.ok(css.includes('var(--dsw-alias-label-primary)'))
  assert.ok(css.includes('var(--dsw-focus-ring') || css.includes('outline'))
  assert.ok(sidebarCss.includes('var(--dsw-alias-label-primary)'))
  assert.ok(sidebarCss.includes('var(--dsw-alias-label-secondary)'))
  assert.ok(sidebarCss.includes('var(--dsw-alias-label-tertiary)'))
  assert.ok(sidebarCss.includes('var(--dsw-alias-interactive-bg-hover)'))
  assert.ok(sidebarCss.includes('var(--dsw-alias-state-business-primary)'))
  assert.ok(sidebarCss.includes('var(--dsw-alias-state-error-primary)'))
  assert.ok(sidebarCss.includes('var(--dsw-alias-state-warn-'))
  assert.ok(sidebarCss.includes('var(--dsw-focus-ring') || sidebarCss.includes('outline'))
  assert.ok(sidebarCss.includes('@container scroll-state(scrollable: bottom)'))
  assert.ok(sidebarCss.includes('.mhs-status'))
  assert.ok(!sidebarCss.includes('.mhs-section-label'), 'removed remote divider styles are gone')
  assert.ok(!sidebarCss.includes('.mhs-row-host'), 'removed host label styles are gone')
  assert.ok(/\.mhs-status\s*\{[^}]*min-width:\s*16px/.test(sidebarCss), 'status slot fits multiple dots')
  assert.ok(/\.mhs-row-chevron\s*\{[^}]*display:\s*none/.test(sidebarCss), 'workspace chevron is hidden until hover or focus')
  assert.ok(!/\.mhs-error\s*\{/.test(sidebarCss), 'unused .mhs-error rule is removed')
  assert.ok(!/\.mhs-session-row\s*\{[^}]*padding-inline-start/.test(sidebarCss), 'session rows do not double-count the status slot indent')
  assert.ok(sessionCss.includes('var(--dsw-alias-bg-base)'))
  assert.ok(sessionCss.includes('var(--dsw-alias-label-primary)'))
  assert.ok(sessionCss.includes('var(--dsw-alias-label-secondary)'))
  assert.ok(sessionCss.includes('var(--dsw-alias-label-tertiary)'))
  assert.ok(sessionCss.includes('var(--dsw-alias-state-business-primary)'))
  assert.ok(sessionCss.includes('var(--dsw-alias-state-error-primary)'))
  assert.ok(sessionCss.includes('var(--dsw-focus-ring') || sessionCss.includes('outline'))
  assert.ok(sessionCss.includes('.mhsr-transcript'))
  assert.ok(sessionCss.includes('.mhsr-composer'))
  assert.ok(/@media \(pointer: coarse\)\s*\{\s*\.mhsr-input\s*\{[^}]*font-size:\s*16px/.test(sessionCss), 'coarse pointers use a 16px composer font')
  assert.ok(!source.includes('@deepseek-ai/dsh-client-ui-primitives'), 'client bundle imports no Harness client package')
})

if (fakeA) await fakeA.close()
if (fakeB) await fakeB.close()
if (fakeC) await fakeC.close()
if (fakeD) await fakeD.close()
if (fakeOAuth) await fakeOAuth.close()
console.log(`\n${passed} checks passed`)
