import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import vm from 'node:vm'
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
  const listenerOptions = []
  const warnings = []
  const services = new Map()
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
    on(event, handler, options) {
      if (!listeners.has(event)) listeners.set(event, new Set())
      listeners.get(event).add(handler)
      listenerOptions.push({ event, handler, options })
      const off = () => { listeners.get(event).delete(handler) }
      disposers.push(off)
      return off
    },
    provide(name, value) {
      if (services.has(name)) throw new Error(`service already provided: ${name}`)
      services.set(name, value)
      ctx[name] = value
      let disposed = false
      const dispose = () => {
        if (disposed) return
        disposed = true
        if (services.get(name) === value) {
          services.delete(name)
          if (ctx[name] === value) delete ctx[name]
        }
      }
      disposers.push(dispose)
      return dispose
    },
    get(name) {
      return services.get(name)
    },
  }
  return { ctx, routes, disposers, listeners, listenerOptions, warnings, services }
}

async function applyPluginRows(context, transportConfig) {
  const index = await import(pathToFileURL(join(pkgDir, 'lib', 'index.js')).href)
  await index.apply(context.ctx)
  if (transportConfig === false) return { index, transportHost: null }
  const transportHost = await import(pathToFileURL(join(pkgDir, 'lib', 'transport-host.js')).href)
  await transportHost.apply(context.ctx, transportConfig)
  return { index, transportHost }
}

function createFakeStatusStream() {
  const handlers = new Map()
  const stream = {
    cancelled: false,
    sentItems: [],
    sentEnds: 0,
    sendItem(value) {
      stream.sentItems.push(value)
    },
    sendEnd() {
      stream.sentEnds += 1
    },
    on(event, handler) {
      if (!handlers.has(event)) handlers.set(event, new Set())
      handlers.get(event).add(handler)
    },
    emit(event, value) {
      for (const handler of handlers.get(event) ?? []) handler(value)
    },
    cancel() {
      stream.cancelled = true
    },
  }
  return stream
}

function createFakeHubService(config = {}) {
  const hosts = config.hosts ?? [{ id: 'host-a', name: 'Host A' }]
  const calls = {
    refreshHosts: 0,
    listSessions: [],
    call: [],
    openStream: [],
    openEvents: [],
    eventsResult: [],
    upload: [],
  }
  const listeners = new Set()
  const streams = []
  const eventConnections = new Set(config.eventConnections ?? [])
  const rowsFor = hostId => config.rows?.[hostId] ?? config.rows?.default ?? []
  const remoteFor = (hostId) => {
    const remoteConfig = config.remotes?.[hostId] ?? config.remote ?? {}
    return {
      async listSessions(signal) {
        calls.listSessions.push({ hostId, signal })
        if (remoteConfig.listSessions !== undefined) return remoteConfig.listSessions(signal, hostId)
        return rowsFor(hostId)
      },
      async call(endpoint, args, signal) {
        calls.call.push({ hostId, endpoint, args, signal })
        if (remoteConfig.call !== undefined) return remoteConfig.call(endpoint, args, signal)
        return { ok: true, value: { endpoint } }
      },
      async openStream(endpoint, args, signal) {
        calls.openStream.push({ hostId, endpoint, args, signal })
        if (remoteConfig.openStream !== undefined) return remoteConfig.openStream(endpoint, args, signal)
        const stream = createFakeStatusStream()
        streams.push(stream)
        return stream
      },
      async openEvents(connectionId, signal) {
        calls.openEvents.push({ hostId, connectionId, signal })
        if (remoteConfig.openEvents !== undefined) return remoteConfig.openEvents(connectionId, signal)
        const stream = createFakeStatusStream()
        streams.push(stream)
        return stream
      },
      async eventsResult(connectionId, args, signal) {
        calls.eventsResult.push({ hostId, connectionId, args, signal })
        if (remoteConfig.eventsResult !== undefined) return remoteConfig.eventsResult(connectionId, args, signal)
        return { ok: true }
      },
      async upload(sessionId, query, body) {
        calls.upload.push({ hostId, sessionId, query, body })
        if (remoteConfig.upload !== undefined) return remoteConfig.upload(sessionId, query, body)
        return new Response(JSON.stringify({ ok: true, value: { sessionId, query } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      },
    }
  }
  const service = {
    hosts: () => hosts,
    refreshHosts: async () => {
      calls.refreshHosts += 1
    },
    invalidateAggregate: () => {
      for (const listener of [...listeners]) listener()
    },
    onInvalidate: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    remote: hostId => hosts.some(host => host.id === hostId) ? remoteFor(hostId) : null,
    hasEventConnection: (hostId, connectionId) => eventConnections.has(`${hostId}:${connectionId}`),
    hostFingerprint: hostId => {
      const host = hosts.find(entry => entry.id === hostId)
      if (host === undefined) return null
      const url = typeof host.url === 'string' ? host.url : ''
      const token = typeof host.dshToken === 'string' ? host.dshToken : ''
      return `${url}\u0000${token}`
    },
  }
  return { service, hosts, calls, streams, listeners, eventConnections, invalidate: () => service.invalidateAggregate() }
}

function createTransportOnlyContext(service, config) {
  const context = createHostContext(createCredentials(new Map()))
  context.ctx.provide('multiHostHub', service)
  return import(pathToFileURL(join(pkgDir, 'lib', 'transport-host.js')).href).then((transportHost) => {
    transportHost.apply(context.ctx, config)
    return { ...context, transportHost }
  })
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
  assert.ok(packageJson.dsh.client.inject.includes('@deepseek-ai/dsh-api-session-controller'), 'client declares the sessions controller dependency')
  assert.equal(packageJson.icon, './icon.svg')
  const patch = readFileSync(join(pkgDir, 'cordis.patch.yml'), 'utf8')
  assert.match(patch, /^- insert:/m)
  assert.ok(!/!!|&\*|^- (group|include):/m.test(patch.replace(/&\*/g, '')), 'patch uses no custom tags')
  const ids = [...patch.matchAll(/-\s+id:\s+'?([^'\s]+)'?/g)].map(match => match[1])
  assert.deepEqual(ids, ['multi-host-hub', 'multi-host-hub-transport', 'multi-host-hub-project-merge'], 'patch inserts the core, transport, and project-merge rows')
  const names = [...patch.matchAll(/name:\s+'([^']+)'/g)].map(match => match[1])
  assert.deepEqual(names, [packageName, `${packageName}/transport`, `${packageName}/project-merge`], 'patch rows name the package root, transport, and project-merge subpaths')
  assert.equal(packageJson.exports['./transport'], './lib/transport-host.js', 'transport export points at the flat transport host build')
  assert.equal(packageJson.exports['./project-merge'], './lib/project-merge.js', 'project-merge export points at the flat project-merge host build')
  assert.equal(packageJson.exports['./transport/locale/*.json'], './locale/transport/*.json', 'transport locale export points at the subpath locale files')
  assert.equal(packageJson.exports['./transport/icon'], './icon.svg', 'transport icon export points at the plugin icon')
  assert.equal(packageJson.exports['./project-merge/locale/*.json'], './locale/project-merge/*.json', 'project-merge locale export points at the subpath locale files')
  assert.equal(packageJson.exports['./project-merge/icon'], './icon.svg', 'project-merge icon export points at the plugin icon')
  assert.ok(packageJson.files.includes('locale/transport/*.json'), 'transport locale files are published')
  assert.ok(packageJson.files.includes('locale/project-merge/*.json'), 'project-merge locale files are published')
  for (const target of ['.', packageJson.exports['.'], packageJson.exports['./client'], packageJson.exports['./transport'], packageJson.exports['./project-merge'], packageJson.exports['./icon'], packageJson.exports['./package.json'], packageJson.exports['./cordis.patch.yml']]) {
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
  for (const locale of ['en', 'ja']) {
    const meta = JSON.parse(readFileSync(join(pkgDir, 'locale', `${locale}.json`), 'utf8')).meta
    if (locale === 'en') {
      assert.equal(typeof meta.title, 'string')
      assert.ok(meta.title.length > 0)
    } else {
      assert.equal(meta.title, undefined, `title omitted for ${locale}`)
    }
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
  for (const locale of ['en', 'ja']) {
    const meta = JSON.parse(readFileSync(join(pkgDir, 'locale', 'transport', `${locale}.json`), 'utf8')).meta
    if (locale === 'en') {
      assert.equal(typeof meta.title, 'string')
      assert.ok(meta.title.length > 0, `transport title declared for ${locale}`)
    } else {
      assert.equal(meta.title, undefined, `transport title omitted for ${locale}`)
    }
    assert.equal(typeof meta.description, 'string')
    assert.ok(meta.description.length > 0, `transport description declared for ${locale}`)
  }
  for (const locale of ['en', 'ja']) {
    const meta = JSON.parse(readFileSync(join(pkgDir, 'locale', 'project-merge', `${locale}.json`), 'utf8')).meta
    if (locale === 'en') {
      assert.equal(typeof meta.title, 'string')
      assert.ok(meta.title.length > 0, `project-merge title declared for ${locale}`)
    } else {
      assert.equal(meta.title, undefined, `project-merge title omitted for ${locale}`)
    }
    assert.equal(typeof meta.description, 'string')
    assert.ok(meta.description.length > 0, `project-merge description declared for ${locale}`)
  }
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules') continue
      const path = join(dir, name)
      const stat = lstatSync(path)
      assert.ok(!stat.isSymbolicLink(), `no symlink: ${path}`)
      if (stat.isDirectory()) walk(path)
    }
  }
  walk(pkgDir)
})

await test('transport row exports a Config schema with defaults and validation', async () => {
  assert.equal(packageJson.dependencies['@deepseek-ai/schemastery'], '~3.21.0', 'transport row declares its schemastery runtime dependency')
  const transportHost = await import(pathToFileURL(join(pkgDir, 'lib', 'transport-host.js')).href)
  assert.equal(typeof transportHost.Config, 'function', 'Config schema is exported')
  const defaults = transportHost.Config({})
  assert.equal(defaults.transportSessionsMaxPerHost, 10000)
  assert.equal(defaults.transportSessionsTimeoutMs, 5000)
  assert.equal(defaults.transportSessionsFreshnessMs, 5000)
  const custom = transportHost.Config({ transportSessionsMaxPerHost: 5, transportSessionsTimeoutMs: 40, transportSessionsFreshnessMs: 30 })
  assert.equal(custom.transportSessionsMaxPerHost, 5)
  assert.equal(custom.transportSessionsTimeoutMs, 40)
  assert.equal(custom.transportSessionsFreshnessMs, 30)
  for (const invalid of [0, -1, 1.5, '10', NaN, Infinity]) {
    assert.throws(() => transportHost.Config({ transportSessionsMaxPerHost: invalid }), `rejects transportSessionsMaxPerHost ${String(invalid)}`)
    assert.throws(() => transportHost.Config({ transportSessionsTimeoutMs: invalid }), `rejects transportSessionsTimeoutMs ${String(invalid)}`)
    assert.throws(() => transportHost.Config({ transportSessionsFreshnessMs: invalid }), `rejects transportSessionsFreshnessMs ${String(invalid)}`)
  }
  const source = readFileSync(join(pkgDir, 'lib', 'transport-host.js'), 'utf8')
  assert.match(source, /from ["']@deepseek-ai\/schemastery["']/, 'unbundled host output imports schemastery at runtime')
})

await test('protocol exposes shared ids, routes, contracts, and wire constants', async () => {
  const protocolDir = join(pkgDir, 'lib', 'protocol')
  const ids = await import(pathToFileURL(join(protocolDir, 'ids.js')).href)
  const routes = await import(pathToFileURL(join(protocolDir, 'routes.js')).href)
  const contracts = await import(pathToFileURL(join(protocolDir, 'contracts.js')).href)
  const wire = await import(pathToFileURL(join(protocolDir, 'wire.js')).href)

  assert.equal(ids.VIRTUAL_SESSION_PREFIX, 'mhh:')
  assert.equal(ids.virtualSessionId('host-1', 'session-1'), 'mhh:host-1:session-1')
  assert.deepEqual(ids.parseVirtualSessionId('mhh:host-1:session-1'), { hostId: 'host-1', sessionId: 'session-1' })
  for (const malformed of ['session-1', 'mhh::session-1', 'mhh:host-1:', 'mhh:host-1:a:b', 'mhh:host 1:session-1', 'mhh:host-1:session 1', 'mhh:host-1:session\u00001', 42]) {
    assert.equal(ids.parseVirtualSessionId(malformed), null, `rejects ${String(malformed)}`)
  }
  for (const [hostId, sessionId] of [['', 'session-1'], ['host-1', 'a:b'], ['host 1', 'session-1'], ['host-1', 'session 1'], ['h'.repeat(201), 'session-1'], ['host-1', 's'.repeat(257)]]) {
    assert.equal(ids.virtualSessionId(hostId, sessionId), '')
  }
  assert.equal(ids.syntheticEventId('host-1', 'event-1'), 'mhh:host-1:event-1')
  assert.equal(ids.HOST_ID_PATTERN.source, '^host-[a-z0-9-]{1,80}$')
  assert.ok(ids.isHostId('host-abc-123'))
  assert.ok(ids.isHostId(`host-${'a'.repeat(80)}`))
  for (const invalid of ['host-', 'host-ABC', 'other-1', `host-${'a'.repeat(81)}`, 42]) {
    assert.ok(!ids.isHostId(invalid), `rejects host id ${String(invalid)}`)
  }

  assert.equal(routes.API_ROOT, '/api/multi-host-hub')
  assert.equal(routes.OAUTH_CALLBACK_PATH, '/api/multi-host-hub/oauth/callback')
  assert.equal(routes.TRANSPORT_MARKER, '__DSH_MULTI_HOST_TRANSPORT__')
  assert.equal(routes.PROJECT_MERGE_MARKER, '__DSH_MULTI_HOST_PROJECT_MERGE__')
  const expectedRoutes = {
    HOSTS_PATH: '/api/multi-host-hub/hosts',
    AGGREGATE_PATH: '/api/multi-host-hub/aggregate',
    SESSION_PATH: '/api/multi-host-hub/session',
    SESSION_FOLLOW_PATH: '/api/multi-host-hub/session/follow',
    WORKSPACE_PATH: '/api/multi-host-hub/workspace',
    TRANSPORT_SESSIONS_PATH: '/api/multi-host-hub/transport/sessions',
    TRANSPORT_RPC_PATH: '/api/multi-host-hub/transport/rpc',
    TRANSPORT_STREAM_PATH: '/api/multi-host-hub/transport/stream',
    TRANSPORT_STREAM_ITEM_PATH: '/api/multi-host-hub/transport/stream/item',
    TRANSPORT_STREAM_END_PATH: '/api/multi-host-hub/transport/stream/end',
    TRANSPORT_UPLOAD_PATH: '/api/multi-host-hub/transport/upload',
  }
  for (const [name, expected] of Object.entries(expectedRoutes)) {
    assert.equal(routes[name], expected, name)
    assert.ok(routes[name].startsWith(`${routes.API_ROOT}/`), `${name} is below API_ROOT`)
  }
  assert.equal(routes.ROUTE_PATHS.oauthCallback, '/oauth/callback')
  assert.equal(new Set(Object.values(routes.ROUTE_PATHS)).size, Object.keys(routes.ROUTE_PATHS).length, 'route suffixes are unique')
  for (const [name, suffix] of Object.entries(routes.ROUTE_PATHS)) {
    assert.ok(!suffix.startsWith('/api/'), `${name} is a suffix`)
  }

  for (const prefix of contracts.TRANSPORT_RPC_PREFIXES) {
    assert.ok(contracts.isAllowedRpcEndpoint(`${prefix}probe`), `RPC prefix ${prefix}`)
  }
  for (const prefix of contracts.TRANSPORT_STREAM_PREFIXES) {
    assert.ok(contracts.isAllowedStreamEndpoint(`${prefix}probe`), `stream prefix ${prefix}`)
  }
  assert.ok(contracts.isAllowedRpcEndpoint('forgePanel/localDiff'), 'forgePanel unary endpoints are allowed')
  assert.ok(contracts.isAllowedStreamEndpoint('forgePanel/follow'), 'forgePanel stream endpoints are allowed')
  assert.ok(contracts.isAllowedRpcEndpoint('$events/result'))
  assert.ok(!contracts.isAllowedRpcEndpoint('$events'))
  assert.ok(contracts.isAllowedStreamEndpoint('$events'))
  assert.ok(!contracts.isAllowedStreamEndpoint('$events/result'))
  for (const invalid of ['notallowed/run', 'session/../prompt', 'session/prompt?x=1', 'session/prompt#x', '', 42]) {
    assert.ok(!contracts.isAllowedRpcEndpoint(invalid), `rejects RPC ${String(invalid)}`)
    assert.ok(!contracts.isAllowedStreamEndpoint(invalid), `rejects stream ${String(invalid)}`)
  }

  assert.equal(wire.REMOTE_STREAM_MUX_PATH, '/api/remote.mux')
  assert.equal(wire.REMOTE_EVENT_STREAM_ENDPOINT, '$events')
  assert.equal(wire.REMOTE_EVENT_RESULT_ENDPOINT, '$events/result')
  assert.deepEqual(wire.REMOTE_EVENT_STREAM_PAYLOAD, { args: {} })
  assert.deepEqual(wire.REMOTE_EVENT_STREAM_READY, { type: 'ready' })
  assert.equal(wire.FILE_UPLOAD_PATH, '/api/session/uploadFileBinary')
  const gatewayProtocol = await import('@deepseek-ai/dsh-api-gateway/stream-protocol')
  const fileUploadProtocol = await import('@deepseek-ai/dsh-client-file-upload/src/protocol.ts')
  assert.equal(wire.REMOTE_STREAM_MUX_PATH, gatewayProtocol.REMOTE_STREAM_MUX_PATH)
  assert.equal(wire.REMOTE_EVENT_STREAM_ENDPOINT, gatewayProtocol.REMOTE_EVENT_STREAM_ENDPOINT)
  assert.equal(wire.REMOTE_EVENT_RESULT_ENDPOINT, gatewayProtocol.REMOTE_EVENT_RESULT_ENDPOINT)
  assert.deepEqual(wire.REMOTE_EVENT_STREAM_PAYLOAD, gatewayProtocol.REMOTE_EVENT_STREAM_PAYLOAD)
  assert.deepEqual(wire.REMOTE_EVENT_STREAM_READY, gatewayProtocol.REMOTE_EVENT_STREAM_READY)
  assert.equal(wire.FILE_UPLOAD_PATH, fileUploadProtocol.FILE_UPLOAD_PATH)

  for (const file of readdirSync(protocolDir).filter(name => name.endsWith('.js'))) {
    const source = readFileSync(join(protocolDir, file), 'utf8')
    assert.ok(!/from\s+["']@deepseek-ai\//.test(source), `${file} has no runtime DSH import`)
  }
  for (const name of ['index.js', 'remote-host/api.js', 'remote-host/oauth.js', 'remote-host/websocket.js']) {
    const source = readFileSync(join(pkgDir, 'lib', name), 'utf8')
    assert.ok(!/from\s+["']@deepseek-ai\//.test(source), `${name} has no runtime DSH import`)
  }
  for (const name of ['transport-router.js', 'transport-browser.js']) {
    const source = readFileSync(join(pkgDir, 'lib', name), 'utf8')
    assert.ok(!/from\s+["']@deepseek-ai\//.test(source), `${name} has no runtime DSH import`)
    assert.ok(!/require\(\s*["']@deepseek-ai\//.test(source), `${name} has no runtime DSH require`)
    assert.ok(!/import\(\s*["']@deepseek-ai\//.test(source), `${name} has no runtime DSH dynamic import`)
  }
  const transportHostSource = readFileSync(join(pkgDir, 'lib', 'transport-host.js'), 'utf8')
  for (const match of transportHostSource.matchAll(/from\s+["']([^"']+)["']/g)) {
    const specifier = match[1]
    assert.ok(
      specifier.startsWith('node:') || specifier.startsWith('./protocol/') || specifier === '@deepseek-ai/schemastery',
      `transport-host runtime import stays protocol and schema only: ${specifier}`,
    )
  }
})

await test('remote helpers validate URLs and tokens', async () => {
  const remote = await import(pathToFileURL(join(pkgDir, 'lib', 'remote-host', 'api.js')).href)
  const oauth = await import(pathToFileURL(join(pkgDir, 'lib', 'remote-host', 'oauth.js')).href)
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
  const malformedErrorFetch = async (url, init) => {
    const request = JSON.parse(init.body)
    return new Response(JSON.stringify({
      type: 'server-response',
      rpcId: request.rpcId,
      result: { ok: false, error: 'broken' },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  assert.deepEqual(
    await remote.rpcCall('https://host.example', { dshToken: 'tok' }, 'cookie', 'session/cancel', {}, undefined, malformedErrorFetch),
    { ok: false, error: { code: '', message: '', details: {} } },
    'a non-object remote error does not throw',
  )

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
  const remote = await import(pathToFileURL(join(pkgDir, 'lib', 'remote-host', 'api.js')).href)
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
  assert.ok(routes.has('/api/multi-host-hub/workspace'))
  assert.equal(routes.size, 6, 'the root row registers only the six core routes')
  for (const path of [
    '/api/multi-host-hub/transport/sessions',
    '/api/multi-host-hub/transport/rpc',
    '/api/multi-host-hub/transport/stream',
    '/api/multi-host-hub/transport/stream/item',
    '/api/multi-host-hub/transport/stream/end',
    '/api/multi-host-hub/transport/upload',
  ]) {
    assert.ok(!routes.has(path), `the root row does not register ${path}`)
  }
  assert.ok(hostContext.services.get('multiHostHub'), 'the root row provides the multiHostHub service')
  assert.ok(!hostContext.listenerOptions.some(entry => entry.event === 'webserver/index-inject'), 'the root row does not inject the transport script')
  assert.ok(warnings.some(line => line.includes('invalid stored settings')), 'malformed stored host is skipped with a warning')
  const completions = []
  disposers.push(hostContext.services.get('multiHostHub').onSessionCompleted(completion => { completions.push(completion) }))

  const empty = await getHosts(routes)
  assert.equal(empty.status, 200)
  assert.deepEqual(empty.data.hosts, [])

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
  assert.ok(completions.some(completion =>
    completion.hostId === hostF && completion.sessionId === 'c1' && completion.completedTurn === 5 && completion.failed === false),
  'a changed status frame publishes the completed turn through onSessionCompleted')
  assert.ok(fakeB.state.requests.some(entry => entry.path === '/' && typeof entry.authorization === 'string' && entry.authorization.startsWith('Bearer oauth:access-')), 'OAuth access token reaches the host')
  assert.equal(fakeA.state.openSockets.size, 1, 'host A keeps one status stream socket')
  assert.equal(fakeB.state.openSockets.size, 1, 'host B keeps one status stream socket')
  const connectsA = fakeA.state.connects
  assert.equal(connectsA, 0, 'the hub uses the root browser-session cookie instead of /connect')
  assert.ok(fakeA.state.rootExchanges >= 1, 'the root token exchange obtains the browser-session cookie')
  const rootExchangesA = fakeA.state.rootExchanges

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
  assert.equal(fakeA.state.rootExchanges, rootExchangesA, 'name-only update keeps the stored browser-session cookie')
  const storedA = credentials.records.get(`multi-host-hub/${hostA}`)
  assert.equal(storedA.payload.dshToken, 'tokA', 'DSH token is preserved when omitted')
  const refreshedStoredB = credentials.records.get(`multi-host-hub/${hostB}`)
  assert.ok(refreshedStoredB.payload.oauth.accessToken.startsWith('oauth:access-'), 'refreshed access token persists')
  assert.ok(!JSON.stringify((await getHosts(routes)).data).includes('oauth:refresh-'), 'refresh tokens stay server-side')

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

  const expired = await getCallback(routes, 'https://hub.example/api/multi-host-hub/oauth/callback?code=x&state=unknown')
  assert.equal(expired.status, 400)
  assert.ok(expired.body.includes('Cloudflare Access sign-in failed'))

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
    try { data = await response.json() } catch {}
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
    const rootExchangesBefore = dsh.state.rootExchanges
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
    assert.equal(dsh.state.connects, connectsBefore, 'follow reuses the stored browser-session cookie')
    assert.equal(dsh.state.rootExchanges, rootExchangesBefore, 'follow needs no new token exchange')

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

await test('Hub keeps remote access after the remote DSH restarts and changes its launch token', async () => {
  const dsh = await startFakeDsh({
    token: 'tokBefore',
    sessions: [{ sessionId: 'r1', updatedAt: 1000, running: false, blank: false, cwd: '/restart', projections: { values: { title: 'Restart task' } } }],
  })
  const credentials = createCredentials(new Map())
  const context = createHostContext(credentials)
  await applyPluginRows(context)
  const { routes, disposers } = context
  const postJson = async (path, body) => {
    const response = await request(routes, path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    let data = null
    try { data = await response.json() } catch {}
    return { status: response.status, data }
  }
  const postStream = (body) => request(routes, '/api/multi-host-hub/transport/stream', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  try {
    const saved = await postHosts(routes, { action: 'save', name: 'Restart host', url: dsh.url, dshToken: 'tokBefore' })
    assert.equal(saved.status, 200)
    const hostId = saved.data.host.id
    await waitFor(async () => {
      const response = await request(routes, '/api/multi-host-hub/transport/sessions', { method: 'GET' })
      const data = await response.json()
      const host = data.hosts.find(entry => entry.id === hostId)
      return host?.error === null && host.items.some(item => item.sessionId === 'r1')
    }, 'initial remote session listing')
    const rootExchangesBefore = dsh.state.rootExchanges
    assert.ok(rootExchangesBefore >= 1, 'the initial connection exchanges the launch token')

    dsh.state.peers.clear()
    dsh.state.token = 'tokAfter'

    const afterRestart = await request(routes, '/api/multi-host-hub/transport/sessions', { method: 'GET' })
    const afterRestartData = await afterRestart.json()
    const hostView = afterRestartData.hosts.find(entry => entry.id === hostId)
    assert.equal(hostView.error, null)
    assert.deepEqual(hostView.items.map(item => item.sessionId), ['r1'])

    const rpc = await postJson('/api/multi-host-hub/transport/rpc', {
      hostId,
      endpoint: 'session/cancel',
      args: { request: { sessionId: 'r1' } },
    })
    assert.equal(rpc.status, 200)
    assert.deepEqual(rpc.data, { ok: true, value: {} })

    dsh.state.sessionFollow = {
      snapshot: { type: 'snapshot', header: {}, cursor: 0, hasMore: false, projections: {}, records: [] },
      end: true,
    }
    const stream = await postStream({ hostId, endpoint: 'session/follow', args: { request: {} } })
    assert.equal(stream.status, 200)
    const lines = (await stream.text()).trim().split('\n').filter(line => line !== '').map(line => JSON.parse(line))
    assert.equal(lines[0].type, 'item')
    assert.equal(lines[0].value.type, 'snapshot')

    assert.equal(dsh.state.rootExchanges, rootExchangesBefore, 'the stored browser-session cookie needs no token exchange after restart')
    const record = credentials.records.get(`multi-host-hub/${hostId}`)
    assert.equal(record.payload.dshToken, 'tokBefore', 'the stored launch token is not rewritten')
  } finally {
    for (const dispose of disposers.reverse()) await dispose()
    await dsh.close()
  }
})

await test('Hub restart reuses the persisted browser-session cookie after the remote token changed', async () => {
  const dsh = await startFakeDsh({
    token: 'tokOld',
    sessions: [{ sessionId: 'h1', updatedAt: 1000, running: false, blank: false, cwd: '/hub' }],
  })
  const credentials = createCredentials(new Map())
  const first = createHostContext(credentials)
  await applyPluginRows(first)
  let hostId = ''
  try {
    const saved = await postHosts(first.routes, { action: 'save', name: 'Persisted host', url: dsh.url, dshToken: 'tokOld' })
    assert.equal(saved.status, 200)
    hostId = saved.data.host.id
    await waitFor(async () => {
      const response = await request(first.routes, '/api/multi-host-hub/transport/sessions', { method: 'GET' })
      const data = await response.json()
      const host = data.hosts.find(entry => entry.id === hostId)
      return host?.error === null && host.items.some(item => item.sessionId === 'h1')
    }, 'first hub connects and stores the browser-session cookie')
    const stored = credentials.records.get(`multi-host-hub/${hostId}`)
    assert.equal(typeof stored.payload.dshCookie?.cookie, 'string')
    assert.ok(stored.payload.dshCookie.cookie.includes('dsh-browser='))
  } finally {
    for (const dispose of first.disposers.reverse()) await dispose()
  }
  assert.ok(hostId !== '')
  await waitFor(() => dsh.state.openSockets.size === 0, 'first hub sockets close')

  dsh.state.peers.clear()
  dsh.state.token = 'tokNew'
  const rootExchangesBefore = dsh.state.rootExchanges

  const second = createHostContext(credentials)
  await applyPluginRows(second)
  try {
    const response = await request(second.routes, '/api/multi-host-hub/transport/sessions', { method: 'GET' })
    assert.equal(response.status, 200)
    const data = await response.json()
    const hostView = data.hosts.find(entry => entry.id === hostId)
    assert.equal(hostView.error, null)
    assert.deepEqual(hostView.items.map(item => item.sessionId), ['h1'])
    const rpc = await request(second.routes, '/api/multi-host-hub/transport/rpc', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ hostId, endpoint: 'session/cancel', args: { request: { sessionId: 'h1' } } }),
    })
    assert.equal(rpc.status, 200)
    assert.deepEqual(await rpc.json(), { ok: true, value: {} })
    assert.equal(dsh.state.rootExchanges, rootExchangesBefore, 'the new hub reuses the persisted browser-session cookie')
    assert.equal(credentials.records.get(`multi-host-hub/${hostId}`).payload.dshToken, 'tokOld')
  } finally {
    for (const dispose of second.disposers.reverse()) await dispose()
    await dsh.close()
  }
})

await test('Hub re-exchanges a revoked browser-session cookie with the still-valid launch token', async () => {
  const dsh = await startFakeDsh({
    token: 'tokValid',
    sessions: [{ sessionId: 'c1', updatedAt: 1000, running: false, blank: false, cwd: '/cookie' }],
  })
  const credentials = createCredentials(new Map())
  const context = createHostContext(credentials)
  await applyPluginRows(context, { transportSessionsFreshnessMs: 20 })
  const { routes, disposers } = context
  const postJson = async (path, body) => {
    const response = await request(routes, path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    let data = null
    try { data = await response.json() } catch {}
    return { status: response.status, data }
  }
  try {
    const saved = await postHosts(routes, { action: 'save', name: 'Cookie host', url: dsh.url, dshToken: 'tokValid' })
    const hostId = saved.data.host.id
    await waitFor(async () => {
      const response = await request(routes, '/api/multi-host-hub/transport/sessions', { method: 'GET' })
      const data = await response.json()
      const host = data.hosts.find(entry => entry.id === hostId)
      return host?.error === null && host.items.some(item => item.sessionId === 'c1')
    }, 'initial cookie connection')
    const firstCookie = credentials.records.get(`multi-host-hub/${hostId}`).payload.dshCookie.cookie
    const rootExchangesBefore = dsh.state.rootExchanges

    dsh.state.browserSessions.clear()
    const rpc = await postJson('/api/multi-host-hub/transport/rpc', {
      hostId,
      endpoint: 'session/cancel',
      args: { request: { sessionId: 'c1' } },
    })
    assert.equal(rpc.status, 200)
    assert.deepEqual(rpc.data, { ok: true, value: {} })
    assert.equal(dsh.state.rootExchanges, rootExchangesBefore + 1, 'the revoked cookie is re-exchanged once')
    const secondCookie = credentials.records.get(`multi-host-hub/${hostId}`).payload.dshCookie.cookie
    assert.notEqual(secondCookie, firstCookie, 'the stored browser-session cookie is replaced')

    dsh.state.browserSessions.clear()
    await new Promise(resolve => setTimeout(resolve, 30))
    const sessionsResponse = await request(routes, '/api/multi-host-hub/transport/sessions', { method: 'GET' })
    const sessionsData = await sessionsResponse.json()
    const hostView = sessionsData.hosts.find(entry => entry.id === hostId)
    assert.equal(hostView.error, null)
    assert.deepEqual(hostView.items.map(item => item.sessionId), ['c1'])
    await waitFor(() => dsh.state.rootExchanges >= rootExchangesBefore + 2, 'the background session list recovers through a new browser-session cookie')
    const thirdCookie = credentials.records.get(`multi-host-hub/${hostId}`).payload.dshCookie.cookie
    assert.notEqual(thirdCookie, secondCookie)

    dsh.state.sessionFollow = {
      snapshot: { type: 'snapshot', header: {}, cursor: 0, hasMore: false, projections: {}, records: [] },
      end: true,
    }
    dsh.state.browserSessions.clear()
    const streamResponse = await request(routes, '/api/multi-host-hub/transport/stream', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ hostId, endpoint: 'session/follow', args: { request: {} } }),
    })
    assert.equal(streamResponse.status, 200)
    const streamLines = (await streamResponse.text()).trim().split('\n').filter(line => line !== '').map(line => JSON.parse(line))
    assert.equal(streamLines[0].type, 'item')
    assert.equal(streamLines[0].value.type, 'snapshot')
    assert.equal(dsh.state.rootExchanges, rootExchangesBefore + 3, 'a stream 401 recovers through a new browser-session cookie')
  } finally {
    for (const dispose of disposers.reverse()) await dispose()
    await dsh.close()
  }
})

await test('Host credentials persist the DSH session cookie without exposing it to the browser', async () => {
  const dsh = await startFakeDsh({
    token: 'tokSecret',
    sessions: [{ sessionId: 'd1', updatedAt: 1000, running: false, blank: false, cwd: '/secret' }],
  })
  const credentials = createCredentials(new Map())
  const context = createHostContext(credentials)
  await applyPluginRows(context)
  const { routes, disposers } = context
  try {
    const saved = await postHosts(routes, { action: 'save', name: 'Secret host', url: dsh.url, dshToken: 'tokSecret' })
    const hostId = saved.data.host.id
    await waitFor(async () => {
      const record = credentials.records.get(`multi-host-hub/${hostId}`)
      return typeof record?.payload?.dshCookie?.cookie === 'string' && record.payload.dshCookie.cookie !== ''
    }, 'DSH session cookie is persisted')
    const record = credentials.records.get(`multi-host-hub/${hostId}`)
    const cookie = record.payload.dshCookie.cookie
    assert.ok(cookie.includes('dsh-browser='), 'the record stores the browser-session cookie')
    assert.equal(typeof record.payload.dshCookie.expiresAt, 'number')
    assert.ok(Number.isFinite(record.payload.dshCookie.expiresAt))
    assert.ok(record.payload.dshCookie.expiresAt > Date.now(), 'the cookie expiry is in the future')
    assert.equal(record.payload.dshToken, 'tokSecret')
    const hosts = await getHosts(routes)
    assert.equal(hosts.status, 200)
    const hostsText = JSON.stringify(hosts.data)
    assert.ok(!hostsText.includes(cookie), 'GET /hosts hides the DSH session cookie')
    assert.ok(!hostsText.includes('dshCookie'), 'GET /hosts omits the DSH session cookie field')
    assert.ok(!hostsText.includes('tokSecret'), 'GET /hosts hides the launch token')
    const aggregate = await waitFor(async () => {
      const { data } = await getAggregate(routes)
      const host = data.hosts.find(entry => entry.id === hostId)
      return host?.status === 'ok' ? data : null
    }, 'aggregate for the cookie host')
    const aggregateText = JSON.stringify(aggregate)
    assert.ok(!aggregateText.includes(cookie), 'aggregate hides the DSH session cookie')
    assert.ok(!aggregateText.includes('dshCookie'), 'aggregate omits the DSH session cookie field')
  } finally {
    for (const dispose of disposers.reverse()) await dispose()
    await dsh.close()
  }
})

await test('Hub falls back to /connect when the root token exchange returns no cookie', async () => {
  const dsh = await startFakeDsh({
    token: 'tokFallback',
    rootExchange: false,
    sessions: [{ sessionId: 'f1', updatedAt: 1000, running: false, blank: false, cwd: '/fallback' }],
  })
  const credentials = createCredentials(new Map())
  const context = createHostContext(credentials)
  await applyPluginRows(context)
  const { routes, disposers } = context
  try {
    const saved = await postHosts(routes, { action: 'save', name: 'Fallback host', url: dsh.url, dshToken: 'tokFallback' })
    assert.equal(saved.status, 200)
    const hostId = saved.data.host.id
    await waitFor(async () => {
      const response = await request(routes, '/api/multi-host-hub/transport/sessions', { method: 'GET' })
      const data = await response.json()
      const host = data.hosts.find(entry => entry.id === hostId)
      return host?.error === null && host.items.some(item => item.sessionId === 'f1')
    }, 'fallback host session listing')
    assert.equal(dsh.state.rootExchanges, 0, 'the root exchange returned no cookie')
    assert.ok(dsh.state.connects >= 1, 'the hub falls back to /connect')
    assert.equal(dsh.state.connectInteractions.at(-1), 'answer', 'the fallback exchange requests answer interactions')
    const record = credentials.records.get(`multi-host-hub/${hostId}`)
    assert.ok(record.payload.dshCookie.cookie.includes('dsh-fake='), 'the fallback API cookie is persisted')
  } finally {
    for (const dispose of disposers.reverse()) await dispose()
    await dsh.close()
  }
})

await test('Hub re-exchanges a persisted expired DSH session cookie on load', async () => {
  const dsh = await startFakeDsh({
    token: 'tokExpired',
    sessions: [{ sessionId: 'e1', updatedAt: 1000, running: false, blank: false, cwd: '/expired' }],
  })
  const records = new Map()
  records.set('multi-host-hub/host-expired-cookie', {
    kind: 'grant',
    payload: {
      name: 'Expired cookie host',
      url: dsh.url,
      dshToken: 'tokExpired',
      dshCookie: { cookie: 'dsh-browser=expired', expiresAt: Date.now() - 1000 },
    },
  })
  const credentials = createCredentials(records)
  const context = createHostContext(credentials)
  await applyPluginRows(context)
  const { routes, disposers } = context
  try {
    const response = await request(routes, '/api/multi-host-hub/transport/sessions', { method: 'GET' })
    const data = await response.json()
    const host = data.hosts.find(entry => entry.id === 'host-expired-cookie')
    assert.equal(host.error, null)
    assert.deepEqual(host.items.map(item => item.sessionId), ['e1'])
    assert.ok(dsh.state.rootExchanges >= 1, 'the expired cookie is replaced through the root exchange')
    const record = records.get('multi-host-hub/host-expired-cookie')
    assert.ok(record.payload.dshCookie.cookie.includes('dsh-browser='))
    assert.notEqual(record.payload.dshCookie.cookie, 'dsh-browser=expired')
    assert.ok(record.payload.dshCookie.expiresAt > Date.now())
  } finally {
    for (const dispose of disposers.reverse()) await dispose()
    await dsh.close()
  }
})

await test('Hub exchanges the browser-session cookie under a base URL path', async () => {
  const dsh = await startFakeDsh({
    token: 'tokPath',
    basePath: '/ui',
    sessions: [{ sessionId: 'p1', updatedAt: 1000, running: false, blank: false, cwd: '/path' }],
  })
  const base = `${dsh.url}/ui`
  const credentials = createCredentials(new Map())
  const context = createHostContext(credentials)
  await applyPluginRows(context)
  const { routes, disposers } = context
  try {
    const saved = await postHosts(routes, { action: 'save', name: 'Path host', url: base, dshToken: 'tokPath' })
    assert.equal(saved.status, 200)
    const hostId = saved.data.host.id
    await waitFor(async () => {
      const response = await request(routes, '/api/multi-host-hub/transport/sessions', { method: 'GET' })
      const data = await response.json()
      const host = data.hosts.find(entry => entry.id === hostId)
      return host?.error === null && host.items.some(item => item.sessionId === 'p1')
    }, 'path host session listing')
    assert.ok(dsh.state.rootExchanges >= 1, 'the root exchange runs under the base path')
    assert.ok(dsh.state.requests.some(entry => entry.path === '/ui/'), 'the root exchange uses the base path')
    assert.ok(!dsh.state.requests.some(entry => entry.path === '/'), 'the root exchange does not hit the bare origin')
    const record = credentials.records.get(`multi-host-hub/${hostId}`)
    assert.ok(record.payload.dshCookie.cookie.includes('dsh-browser='))
  } finally {
    for (const dispose of disposers.reverse()) await dispose()
    await dsh.close()
  }
})

await test('Events streams recover from a 401 and events results invalidate the event cookie', async () => {
  const dsh = await startFakeDsh({ token: 'tokEventAuth', sessions: [] })
  const credentials = createCredentials(new Map())
  const context = createHostContext(credentials)
  await applyPluginRows(context)
  const { routes, disposers } = context
  const postJson = async (path, body) => {
    const response = await request(routes, path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    let data = null
    try { data = await response.json() } catch {}
    return { status: response.status, data }
  }
  const postStream = (body) => request(routes, '/api/multi-host-hub/transport/stream', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  try {
    const saved = await postHosts(routes, { action: 'save', name: 'Event auth host', url: dsh.url, dshToken: 'tokEventAuth' })
    const hostId = saved.data.host.id
    const firstStream = await postStream({ hostId, endpoint: '$events', args: {}, connectionId: 'auth-1' })
    assert.equal(firstStream.status, 200)
    const firstReader = firstStream.body.getReader()
    const firstChunk = await firstReader.read()
    assert.ok(!firstChunk.done && new TextDecoder().decode(firstChunk.value).includes('"ready"'))
    dsh.state.browserSessions.clear()
    const rootExchangesBefore = dsh.state.rootExchanges
    const recoveredStream = await postStream({ hostId, endpoint: '$events', args: {}, connectionId: 'auth-2' })
    assert.equal(recoveredStream.status, 200)
    const recoveredReader = recoveredStream.body.getReader()
    const recoveredChunk = await recoveredReader.read()
    assert.ok(!recoveredChunk.done && new TextDecoder().decode(recoveredChunk.value).includes('"ready"'))
    assert.equal(dsh.state.rootExchanges, rootExchangesBefore + 1, 'an events 401 recovers through a new browser-session cookie')
    const clientId = dsh.state.eventOpens.at(-1).clientId
    const beforeResult = dsh.state.rootExchanges
    dsh.state.browserSessions.clear()
    const result = await postJson('/api/multi-host-hub/transport/rpc', {
      hostId,
      endpoint: '$events/result',
      args: { clientId, eventId: 'missing', outcome: { kind: 'next' } },
      connectionId: 'auth-2',
    })
    assert.equal(result.status, 401)
    assert.equal(result.data.error.code, 'auth-failed')
    assert.equal(dsh.state.rootExchanges, beforeResult, 'events result does not re-exchange the cookie')
    assert.equal(credentials.records.get(`multi-host-hub/${hostId}`).payload.dshCookie, undefined, 'the event cookie is invalidated')
    await recoveredReader.cancel()
    await firstReader.cancel()
  } finally {
    for (const dispose of disposers.reverse()) await dispose()
    await dsh.close()
  }
})

await test('DSH session cookie exchange drops stale in-flight results after host changes', async () => {
  const authModule = await import(pathToFileURL(join(pkgDir, 'lib', 'core', 'auth.js')).href)
  const records = new Map()
  records.set('multi-host-hub/host-1', { kind: 'grant', payload: { name: 'Host 1', url: 'http://old.example', dshToken: 'tok1' } })
  records.set('multi-host-hub/host-2', { kind: 'grant', payload: { name: 'Host 2', url: 'http://retain.example', dshToken: 'tok2' } })
  const credentials = createCredentials(records)
  const gates = new Map()
  const gateFor = (hostname) => {
    const gate = { promise: null, resolve: null }
    gate.promise = new Promise(resolve => { gate.resolve = resolve })
    gates.set(hostname, gate)
    return gate
  }
  let fetchCount = 0
  const fetchImpl = async (input) => {
    const url = new URL(String(input))
    fetchCount += 1
    const gate = gates.get(url.hostname)
    if (gate !== undefined) await gate.promise
    const headers = new Headers()
    headers.append('set-cookie', `dsh-browser=${url.hostname}-${fetchCount}; Path=/; HttpOnly; Max-Age=3600`)
    return new Response(null, { status: 303, headers })
  }
  const auth = authModule.createAuth({
    credentials,
    fetchImpl,
    now: () => Date.now(),
    warn: () => {},
    findHost: () => undefined,
    refreshHosts: async () => {},
    awaitHostsSettled: async () => {},
    stopMonitor: () => {},
    invalidate: () => {},
  })
  const host1 = { id: 'host-1', name: 'Host 1', url: 'http://old.example', dshToken: 'tok1' }
  const host2 = { id: 'host-2', name: 'Host 2', url: 'http://retain.example', dshToken: 'tok2' }
  const authInput = { dshToken: 'tok1' }
  auth.retainHosts([host1, host2])
  const oldGate = gateFor('old.example')
  const dropped = auth.cookieFor(host1, authInput, undefined)
  await waitFor(() => fetchCount === 1, 'old host exchange starts')
  auth.dropHost('host-1')
  oldGate.resolve()
  await assert.rejects(() => dropped, error => error?.code === 'auth-failed', 'a stale exchange after dropHost fails')
  assert.equal(records.get('multi-host-hub/host-1').payload.dshCookie, undefined, 'the stale cookie is not persisted')
  const freshHost1 = { ...host1, url: 'http://new.example' }
  const fresh = await auth.cookieFor(freshHost1, authInput, undefined)
  assert.equal(fresh, 'dsh-browser=new.example-2')
  assert.equal(records.get('multi-host-hub/host-1').payload.dshCookie.cookie, fresh)
  const retainGate = gateFor('retain.example')
  const removed = auth.cookieFor(host2, { dshToken: 'tok2' }, undefined)
  await waitFor(() => fetchCount === 3, 'retain host exchange starts')
  auth.retainHosts([freshHost1])
  retainGate.resolve()
  await assert.rejects(() => removed, error => error?.code === 'auth-failed', 'a stale exchange after retainHosts removal fails')
  assert.equal(records.get('multi-host-hub/host-2').payload.dshCookie, undefined, 'the removed host cookie is not persisted')
})

await test('DSH session cookie invalidation compare-and-deletes without removing a newer cookie', async () => {
  const authModule = await import(pathToFileURL(join(pkgDir, 'lib', 'core', 'auth.js')).href)
  const records = new Map()
  records.set('multi-host-hub/host-1', { kind: 'grant', payload: { name: 'Host 1', url: 'http://host.example', dshToken: 'tok1' } })
  const baseCredentials = createCredentials(records)
  let holdNextModify = false
  let releaseHold = null
  const credentials = {
    listRecords: baseCredentials.listRecords,
    readRecord: baseCredentials.readRecord,
    deleteRecord: baseCredentials.deleteRecord,
    async modifyRecord(key, mutate) {
      if (holdNextModify) {
        holdNextModify = false
        await new Promise(resolve => { releaseHold = resolve })
      }
      return baseCredentials.modifyRecord(key, mutate)
    },
  }
  let fetchCount = 0
  const fetchImpl = async () => {
    fetchCount += 1
    const headers = new Headers()
    headers.append('set-cookie', `dsh-browser=cookie-${fetchCount}; Path=/; HttpOnly; Max-Age=3600`)
    return new Response(null, { status: 303, headers })
  }
  const auth = authModule.createAuth({
    credentials,
    fetchImpl,
    now: () => Date.now(),
    warn: () => {},
    findHost: () => undefined,
    refreshHosts: async () => {},
    awaitHostsSettled: async () => {},
    stopMonitor: () => {},
    invalidate: () => {},
  })
  const host = { id: 'host-1', name: 'Host 1', url: 'http://host.example', dshToken: 'tok1' }
  const authInput = { dshToken: 'tok1' }
  auth.retainHosts([host])
  const first = await auth.cookieFor(host, authInput, undefined)
  assert.equal(first, 'dsh-browser=cookie-1')
  holdNextModify = true
  const invalidating = auth.invalidateDshCookie('host-1', 'dsh-browser=cookie-1')
  await waitFor(() => releaseHold !== null, 'invalidation waits before reading the record')
  const second = await auth.cookieFor(host, authInput, undefined)
  assert.equal(second, 'dsh-browser=cookie-2')
  assert.equal(records.get('multi-host-hub/host-1').payload.dshCookie.cookie, 'dsh-browser=cookie-2')
  releaseHold()
  await invalidating
  assert.equal(records.get('multi-host-hub/host-1').payload.dshCookie.cookie, 'dsh-browser=cookie-2', 'a stale invalidation keeps the newer stored cookie')
  const reused = await auth.cookieFor(host, authInput, undefined)
  assert.equal(reused, 'dsh-browser=cookie-2', 'a stale invalidation keeps the newer memory cookie')
  assert.equal(fetchCount, 2)
})

await test('DSH session cookie exchange survives a caller timeout and an aborted follower', async () => {
  const authModule = await import(pathToFileURL(join(pkgDir, 'lib', 'core', 'auth.js')).href)
  const records = new Map()
  records.set('multi-host-hub/host-1', { kind: 'grant', payload: { name: 'Host 1', url: 'http://host.example', dshToken: 'tok1' } })
  const credentials = createCredentials(records)
  const makeGate = () => {
    const gate = { promise: null, resolve: null }
    gate.promise = new Promise(resolve => { gate.resolve = resolve })
    return gate
  }
  let gate = makeGate()
  let fetchCount = 0
  const fetchImpl = async () => {
    fetchCount += 1
    const sequence = fetchCount
    await gate.promise
    const headers = new Headers()
    headers.append('set-cookie', `dsh-browser=cookie-${sequence}; Path=/; HttpOnly; Max-Age=3600`)
    return new Response(null, { status: 303, headers })
  }
  const auth = authModule.createAuth({
    credentials,
    fetchImpl,
    now: () => Date.now(),
    warn: () => {},
    findHost: () => undefined,
    refreshHosts: async () => {},
    awaitHostsSettled: async () => {},
    stopMonitor: () => {},
    invalidate: () => {},
  })
  const host1 = { id: 'host-1', name: 'Host 1', url: 'http://host.example', dshToken: 'tok1' }
  auth.retainHosts([host1])

  const short = new AbortController()
  const timedOut = auth.cookieFor(host1, { dshToken: 'tok1' }, short.signal)
  await waitFor(() => fetchCount === 1, 'cookie exchange starts')
  short.abort()
  await assert.rejects(() => timedOut, error => error?.code === 'timeout', 'the caller signal times out its wait')
  const joined = auth.cookieFor(host1, { dshToken: 'tok1' }, undefined)
  gate.resolve()
  assert.equal(await joined, 'dsh-browser=cookie-1')
  assert.equal(fetchCount, 1, 'the in-flight exchange is shared and not restarted')
  assert.equal(records.get('multi-host-hub/host-1').payload.dshCookie.cookie, 'dsh-browser=cookie-1')

  await auth.invalidateDshCookie('host-1')
  gate = makeGate()
  const followerGate = gate
  const running = auth.cookieFor(host1, { dshToken: 'tok1' }, undefined)
  await waitFor(() => fetchCount === 2, 'second cookie exchange starts')
  const aborted = new AbortController()
  aborted.abort()
  await assert.rejects(() => auth.cookieFor(host1, { dshToken: 'tok1' }, aborted.signal), error => error?.code === 'timeout', 'an aborted follower fails only itself')
  followerGate.resolve()
  assert.equal(await running, 'dsh-browser=cookie-2')
  assert.equal(fetchCount, 2, 'the aborted follower does not restart or cancel the exchange')
})

await test('OAuth refresh survives a caller timeout and an aborted follower', async () => {
  const authModule = await import(pathToFileURL(join(pkgDir, 'lib', 'core', 'auth.js')).href)
  const records = new Map()
  records.set('multi-host-hub/host-1', { kind: 'grant', payload: { name: 'Host 1', url: 'http://host.example', dshToken: 'tok1' } })
  records.set('multi-host-hub/host-2', { kind: 'grant', payload: { name: 'Host 2', url: 'http://host2.example', dshToken: 'tok2' } })
  records.set('multi-host-hub/host-3', { kind: 'grant', payload: { name: 'Host 3', url: 'http://host3.example', dshToken: 'tok3' } })
  records.set('multi-host-hub/host-4', { kind: 'grant', payload: { name: 'Host 4', url: 'http://host4.example', dshToken: 'tok4' } })
  const credentials = createCredentials(records)
  const makeGate = () => {
    const gate = { promise: null, resolve: null }
    gate.promise = new Promise(resolve => { gate.resolve = resolve })
    return gate
  }
  let gate = makeGate()
  let tokenCalls = 0
  const fetchImpl = async () => {
    tokenCalls += 1
    await gate.promise
    return new Response(JSON.stringify({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 900 }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  const auth = authModule.createAuth({
    credentials,
    fetchImpl,
    now: () => Date.now(),
    warn: () => {},
    findHost: () => undefined,
    refreshHosts: async () => {},
    awaitHostsSettled: async () => {},
    stopMonitor: () => {},
    invalidate: () => {},
  })
  const host1 = { id: 'host-1', name: 'Host 1', url: 'http://host.example', dshToken: 'tok1' }
  const host2 = { id: 'host-2', name: 'Host 2', url: 'http://host2.example', dshToken: 'tok2' }
  const host3 = { id: 'host-3', name: 'Host 3', url: 'http://host3.example', dshToken: 'tok3' }
  const host4 = { id: 'host-4', name: 'Host 4', url: 'http://host4.example', dshToken: 'tok4' }
  auth.retainHosts([host1, host2, host3, host4])
  auth.syncOAuthState('host-1', {
    clientId: 'client',
    tokenEndpoint: 'http://host.example/token',
    resource: 'http://host.example',
    redirectUri: 'http://hub.example/api/multi-host-hub/oauth/callback',
    accessToken: 'access-1',
    refreshToken: 'refresh-1',
    expiresAt: 0,
  }, host1.url)
  auth.syncOAuthState('host-2', {
    clientId: 'client',
    tokenEndpoint: 'http://host2.example/token',
    resource: 'http://host2.example',
    redirectUri: 'http://hub.example/api/multi-host-hub/oauth/callback',
    accessToken: 'access-1',
    refreshToken: 'refresh-1',
    expiresAt: 0,
  }, host2.url)
  auth.syncOAuthState('host-3', {
    clientId: 'client',
    tokenEndpoint: 'http://host3.example/token',
    resource: 'http://host3.example',
    redirectUri: 'http://hub.example/api/multi-host-hub/oauth/callback',
    accessToken: 'access-1',
    refreshToken: 'refresh-1',
    expiresAt: 0,
  }, host3.url)
  auth.syncOAuthState('host-4', {
    clientId: 'client',
    tokenEndpoint: 'http://host4.example/token',
    resource: 'http://host4.example',
    redirectUri: 'http://hub.example/api/multi-host-hub/oauth/callback',
    accessToken: 'old-access',
    refreshToken: 'old-refresh',
    expiresAt: 0,
  }, host4.url)

  const short = new AbortController()
  const timedOut = auth.authFor(host1, short.signal)
  await waitFor(() => tokenCalls === 1, 'OAuth refresh starts')
  short.abort()
  await assert.rejects(() => timedOut, error => error?.code === 'timeout', 'the caller signal times out its wait')
  const joined = auth.authFor(host1, undefined)
  gate.resolve()
  assert.equal((await joined).accessToken, 'access-2')
  assert.equal(tokenCalls, 1, 'the in-flight refresh is shared and not restarted')
  assert.equal(records.get('multi-host-hub/host-1').payload.oauth.accessToken, 'access-2')

  gate = makeGate()
  const followerGate = gate
  const running = auth.authFor(host2, undefined)
  await waitFor(() => tokenCalls === 2, 'second OAuth refresh starts')
  const aborted = new AbortController()
  aborted.abort()
  await assert.rejects(() => auth.authFor(host2, aborted.signal), error => error?.code === 'timeout', 'an aborted follower fails only itself')
  followerGate.resolve()
  assert.equal((await running).accessToken, 'access-2')
  assert.equal(tokenCalls, 2, 'the aborted follower does not restart or cancel the refresh')

  const alreadyAborted = new AbortController()
  alreadyAborted.abort()
  await assert.rejects(() => auth.authFor(host3, alreadyAborted.signal), error => error?.code === 'timeout', 'an already aborted caller fails before starting a refresh')
  assert.equal(tokenCalls, 2, 'an already aborted caller does not start an OAuth refresh')

  gate = makeGate()
  const removedGate = gate
  const removed = auth.authFor(host4, undefined)
  await waitFor(() => tokenCalls === 3, 'refresh for the host to be removed starts')
  auth.dropHost('host-4')
  auth.syncOAuthState('host-4', {
    clientId: 'client',
    tokenEndpoint: 'http://host4.example/token',
    resource: 'http://host4.example',
    redirectUri: 'http://hub.example/api/multi-host-hub/oauth/callback',
    accessToken: 'replacement',
    refreshToken: 'replacement-refresh',
    expiresAt: Date.now() + 3600000,
  }, host4.url)
  removedGate.resolve()
  await assert.rejects(() => removed, error => error?.code === 'auth-failed', 'a refresh for a removed host is dropped')
  assert.equal(records.get('multi-host-hub/host-4').payload.oauth, undefined, 'the stale refresh does not persist tokens after host removal')
})

await test('Host workspace route initializes a registered host default workspace', async () => {
  const dsh = await startFakeDsh({ token: 'tokWs', sessions: [] })
  const credentials = createCredentials(new Map())
  const context = createHostContext(credentials)
  const index = await import(pathToFileURL(join(pkgDir, 'lib', 'index.js')).href)
  await index.apply(context.ctx)
  const { routes, disposers } = context
  const postWorkspace = async (body) => {
    const response = await request(routes, '/api/multi-host-hub/workspace', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })
    return { status: response.status, data: await response.json() }
  }
  try {
    const saved = await postHosts(routes, { action: 'save', name: 'Workspace host', url: dsh.url, dshToken: 'tokWs' })
    assert.equal(saved.data.ok, true)
    const workspace = {
      workspaceId: 'w-default',
      defaultEnvironmentId: 'e-default',
      path: '/work/default',
      title: 'default-workspace',
      sessionIds: [],
      createdAt: '',
      updatedAt: '',
    }
    dsh.state.unaryValues['workspace/initializeDefault'] = { workspace }
    const initialized = await postWorkspace({ hostId: saved.data.host.id })
    assert.equal(initialized.status, 200)
    assert.deepEqual(initialized.data, { ok: true, workspace }, 'the route returns the initialized workspace')
    const action = [...dsh.state.sessionActions].reverse().find(entry => entry.endpoint === 'workspace/initializeDefault')
    assert.ok(action, 'the route relays workspace/initializeDefault to the host')
    assert.deepEqual(action.args, {})
    const missing = await postWorkspace({ hostId: 'host-missing' })
    assert.equal(missing.status, 404)
    assert.equal(missing.data.error.code, 'not-found')
    assert.equal((await postWorkspace({})).status, 400)
    assert.equal((await postWorkspace('not json')).status, 400)
    assert.equal((await request(routes, '/api/multi-host-hub/workspace', { method: 'GET' })).status, 405)
    dsh.state.unaryErrors['workspace/initializeDefault'] = { code: 'denied', message: 'no default' }
    const failed = await postWorkspace({ hostId: saved.data.host.id })
    assert.equal(failed.status, 502)
    assert.equal(failed.data.error.code, 'remote-error')
    assert.ok(failed.data.error.detail.includes('denied: no default'))
    delete dsh.state.unaryErrors['workspace/initializeDefault']
  } finally {
    for (const dispose of disposers.reverse()) await dispose()
    await dsh.close()
  }
})

await test('Host transport routes expose sessions, unary RPC, and structured streams', async () => {
  const dshA = await startFakeDsh({
    token: 'tokA',
    sessions: [
      { sessionId: 's1', updatedAt: 3000, running: false, blank: false, cwd: '/work/a', projections: { values: { title: 'Alpha' } } },
      { sessionId: 's2', updatedAt: 2000, running: false, blank: true, cwd: '/work/a' },
      { sessionId: 's3', updatedAt: 1000, running: false, blank: false, origin: 'subagent', parentSessionId: 's1' },
      { sessionId: 's4', updatedAt: 900, running: false, blank: false, origin: 'side' },
    ],
  })
  const dshB = await startFakeDsh({
    token: 'tokB',
    sessions: [
      { sessionId: 'b1', updatedAt: 1500, running: false, blank: false, cwd: '/work/b' },
    ],
  })
  const wrong = await startFakeDsh({ token: 'tokW', sessions: [] })
  const credentials = createCredentials(new Map())
  const context = createHostContext(credentials)
  await applyPluginRows(context, { transportSessionsFreshnessMs: 20 })
  const { routes, disposers, listenerOptions } = context
  const postJson = async (path, body) => {
    const response = await request(routes, path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })
    let data = null
    try { data = await response.json() } catch {}
    return { status: response.status, data }
  }
  const postStream = async (body, init = {}) => request(routes, '/api/multi-host-hub/transport/stream', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    ...init,
  })
  const linesOf = async (response) => (await response.text()).trim().split('\n').filter(line => line !== '').map(line => JSON.parse(line))
  try {
    assert.ok(routes.has('/api/multi-host-hub/transport/sessions'), 'transport sessions route exists')
    assert.ok(routes.has('/api/multi-host-hub/transport/rpc'), 'transport rpc route exists')
    assert.ok(routes.has('/api/multi-host-hub/transport/stream'), 'transport stream route exists')
    assert.ok(existsSync(join(pkgDir, 'lib', 'transport-browser.js')), 'transport browser script is built')
    assert.ok(!readFileSync(join(pkgDir, 'lib', 'transport-browser.js'), 'utf8').includes('</script'), 'transport script has no closing script tag')

    const injectRegistration = listenerOptions.find(entry => entry.event === 'webserver/index-inject')
    assert.ok(injectRegistration, 'webserver index injection is registered')
    assert.equal(injectRegistration.options?.prepend, true, 'transport injection prepends to the head table')
    const injectTable = []
    injectRegistration.handler(injectTable, { principal: { kind: 'owner' } })
    assert.equal(injectTable.length, 1, 'owner receives the transport script')
    assert.equal(injectTable[0].kind, 'script')
    assert.equal(injectTable[0].placement, 'head')
    assert.ok(injectTable[0].text.includes('__DSH_TRANSPORT__'), 'injected script installs the transport hook')
    const guestTable = []
    injectRegistration.handler(guestTable, { principal: { kind: 'guest' } })
    assert.equal(guestTable.length, 0, 'non-owner peers receive no transport script')
    const anonymousTable = []
    injectRegistration.handler(anonymousTable, {})
    assert.equal(anonymousTable.length, 0, 'anonymous peers receive no transport script')

    const saveA = await postHosts(routes, { action: 'save', name: 'Host A', url: dshA.url, dshToken: 'tokA' })
    const saveB = await postHosts(routes, { action: 'save', name: 'Host B', url: dshB.url, dshToken: 'tokB' })
    const saveWrong = await postHosts(routes, { action: 'save', name: 'Wrong host', url: wrong.url, dshToken: 'wrong' })
    const hostA = saveA.data.host.id
    const hostB = saveB.data.host.id
    const wrongHost = saveWrong.data.host.id

    assert.equal((await request(routes, '/api/multi-host-hub/transport/sessions', { method: 'POST' })).status, 405)
    const sessionsResponse = await request(routes, '/api/multi-host-hub/transport/sessions', { method: 'GET' })
    assert.equal(sessionsResponse.status, 200)
    assert.equal(sessionsResponse.headers.get('cache-control'), 'no-store')
    const sessionsData = await sessionsResponse.json()
    assert.equal(Array.isArray(sessionsData.hosts), true)
    const hostAView = sessionsData.hosts.find(host => host.id === hostA)
    const hostBView = sessionsData.hosts.find(host => host.id === hostB)
    const wrongView = sessionsData.hosts.find(host => host.id === wrongHost)
    assert.ok(hostAView && hostBView && wrongView, 'every registered host is reported')
    assert.equal(hostAView.items.length, 4, 'blank, subagent, and side sessions are included at the hub')
    assert.deepEqual(hostAView.items.map(item => item.sessionId), ['s1', 's2', 's3', 's4'])
    assert.equal(hostAView.error, null)
    assert.deepEqual(hostBView.items.map(item => item.sessionId), ['b1'])
    assert.equal(wrongView.items.length, 0)
    assert.equal(wrongView.error.code, 'auth-failed')

    assert.equal((await request(routes, '/api/multi-host-hub/transport/rpc', { method: 'GET' })).status, 405)
    assert.equal((await postJson('/api/multi-host-hub/transport/rpc', 'not json')).status, 400)
    assert.equal((await postJson('/api/multi-host-hub/transport/rpc', [])).status, 400)
    assert.equal((await postJson('/api/multi-host-hub/transport/rpc', { hostId: 'host-missing', endpoint: 'session/prompt', args: {} })).status, 404)
    assert.equal((await postJson('/api/multi-host-hub/transport/rpc', { hostId: hostA, endpoint: 'workspace/list', args: {} })).status, 200, 'workspace/ unary endpoints are allowed')
    assert.equal((await postJson('/api/multi-host-hub/transport/rpc', { hostId: hostA, endpoint: 'notallowed/run', args: {} })).status, 400, 'unlisted endpoints are not allowed')
    for (const endpoint of [
      'workspaceFiles/read',
      'officePreview/open',
      'agentPresets/list',
      'goals/list',
      'actionCards/list',
      'worktreeUi/list',
      'sessionReferenceResolver/resolve',
      'fileUploads/upload',
      'workspace/checkResources',
      'workspace/rename',
      'terminal/list',
      'subagents/prompt',
      'subagents/interruptByUser',
      'subagents/selectModelByUser',
      'job/kill',
      'sessionAutoResume/decide',
      'messageFeedback/list',
      'messageFeedback/put',
      'sessionFeedback/record',
      'officePreview/command',
      'forgePanel/localDiff',
    ]) {
      const allowed = await postJson('/api/multi-host-hub/transport/rpc', { hostId: hostA, endpoint, args: {} })
      assert.equal(allowed.status, 200, `${endpoint} is allowed`)
    }
    const forgeRpc = await postJson('/api/multi-host-hub/transport/rpc', {
      hostId: hostA,
      endpoint: 'forgePanel/localDiff',
      args: { sessionId: 's1', scope: { kind: 'unstaged' } },
    })
    assert.equal(forgeRpc.status, 200, 'forgePanel/localDiff is allowed')
    const forgeAction = [...dshA.state.sessionActions].reverse().find(entry => entry.endpoint === 'forgePanel/localDiff')
    assert.deepEqual(forgeAction.args, { sessionId: 's1', scope: { kind: 'unstaged' } }, 'forge RPC args pass through the hub')
    await postJson('/api/multi-host-hub/transport/rpc', {
      hostId: hostA,
      endpoint: 'workspaceFiles/read',
      args: { workspaceFileScopeId: 's1', path: 'a.txt' },
    })
    const workspaceAction = [...dshA.state.sessionActions].reverse().find(entry => entry.endpoint === 'workspaceFiles/read')
    assert.deepEqual(workspaceAction.args, { workspaceFileScopeId: 's1', path: 'a.txt' }, 'workspaceFileScopeId passes through the hub')
    assert.equal((await postJson('/api/multi-host-hub/transport/rpc', { hostId: hostA, endpoint: 'session/../prompt', args: {} })).status, 400)
    assert.equal((await postJson('/api/multi-host-hub/transport/rpc', { hostId: hostA, endpoint: 'session/prompt', args: [] })).status, 400)
    assert.equal((await postJson('/api/multi-host-hub/transport/rpc', { hostId: hostA, endpoint: 'session/prompt', args: {}, pad: 'x'.repeat(1024 * 1024) })).status, 413)
    assert.equal((await postJson('/api/multi-host-hub/transport/rpc', { hostId: wrongHost, endpoint: 'session/cancel', args: { request: { sessionId: 's1' } } })).status, 401)

    const promptArgs = { request: { requestId: 'req-1', sessionId: 's1', mode: 'queue', content: [{ type: 'text', text: 'hello' }] } }
    const prompt = await postJson('/api/multi-host-hub/transport/rpc', { hostId: hostA, endpoint: 'session/prompt', args: promptArgs })
    assert.equal(prompt.status, 200)
    assert.deepEqual(prompt.data, { ok: true, value: {} })
    const promptAction = [...dshA.state.sessionActions].reverse().find(entry => entry.endpoint === 'session/prompt')
    assert.deepEqual(promptAction.args, promptArgs, 'rpc args pass through without an extra envelope')
    assert.equal(promptAction.rpcId !== undefined, true, 'remote request gets its own rpcId')

    dshA.state.unaryErrors['session/cancel'] = { code: 'denied', message: 'no cancel', details: { reason: 'busy' } }
    const remoteError = await postJson('/api/multi-host-hub/transport/rpc', { hostId: hostA, endpoint: 'session/cancel', args: { request: { sessionId: 's1' } } })
    assert.equal(remoteError.status, 200)
    assert.deepEqual(remoteError.data, { ok: false, error: { code: 'denied', message: 'no cancel', details: { reason: 'busy' } } })
    delete dshA.state.unaryErrors['session/cancel']

    await getAggregate(routes)
    dshA.state.sessions.push({ sessionId: 's5', updatedAt: 4000, running: false, blank: false, cwd: '/work/a' })
    const mark = await postJson('/api/multi-host-hub/transport/rpc', { hostId: hostA, endpoint: 'sessionStatus/mark', args: { sessionId: 's1', action: { type: 'read', throughTurn: 2147483647 } } })
    assert.equal(mark.status, 200)
    const refreshed = await getAggregate(routes)
    assert.ok(refreshed.data.sessions.some(item => item.sessionId === 's5'), 'successful prompt/cancel/mark invalidates the aggregate cache')

    assert.equal((await request(routes, '/api/multi-host-hub/transport/stream', { method: 'GET' })).status, 405)
    assert.equal((await postStream({ hostId: hostA, endpoint: 'session/follow', args: [] })).status, 400)
    assert.equal((await postStream({ hostId: hostA, endpoint: 'notallowed/follow', args: {} })).status, 400, 'unlisted streams are not allowed')
    assert.equal((await postStream({ hostId: wrongHost, endpoint: 'terminal/attach', args: {} })).status, 401, 'terminal streams are allowed')
    assert.equal((await postStream({ hostId: wrongHost, endpoint: 'job/list', args: {} })).status, 401, 'job streams are allowed')
    assert.equal((await postStream({ hostId: wrongHost, endpoint: 'toolResults/watch', args: {} })).status, 401, 'toolResults streams are allowed')
    assert.equal((await postStream({ hostId: wrongHost, endpoint: 'sessionAutoResume/watch', args: {} })).status, 401, 'sessionAutoResume streams are allowed')
    assert.equal((await postStream({ hostId: wrongHost, endpoint: 'subagents/prompt', args: {} })).status, 401, 'subagents streams are allowed')
    assert.equal((await postStream({ hostId: wrongHost, endpoint: 'workspace/follow', args: {} })).status, 401, 'workspace/follow streams are allowed')
    assert.equal((await postStream({ hostId: wrongHost, endpoint: 'workspaceFiles/read', args: {} })).status, 401, 'workspaceFiles streams are allowed')
    assert.equal((await postStream({ hostId: wrongHost, endpoint: 'officePreview/open', args: {} })).status, 401, 'officePreview streams are allowed')
    assert.equal((await postStream({ hostId: wrongHost, endpoint: 'worktreeUi/list', args: {} })).status, 401, 'worktreeUi streams are allowed')
    assert.equal((await postStream({ hostId: wrongHost, endpoint: 'forgePanel/follow', args: {} })).status, 401, 'forgePanel streams are allowed')
    const wrongStream = await postStream({ hostId: wrongHost, endpoint: 'session/follow', args: { request: {} } })
    assert.equal(wrongStream.status, 401)
    assert.equal((await wrongStream.json()).error.code, 'auth-failed')

    dshA.state.unaryValues['workspace/checkResources'] = { unavailable: [{ path: '/work/missing' }] }
    const checkResources = await postJson('/api/multi-host-hub/transport/rpc', {
      hostId: hostA,
      endpoint: 'workspace/checkResources',
      args: { request: { resources: [{ path: '/work/a' }] } },
    })
    assert.equal(checkResources.status, 200)
    assert.deepEqual(checkResources.data, { ok: true, value: { unavailable: [{ path: '/work/missing' }] } }, 'workspace/checkResources passes through the hub')
    const checkAction = [...dshA.state.sessionActions].reverse().find(entry => entry.endpoint === 'workspace/checkResources')
    assert.deepEqual(checkAction.args, { request: { resources: [{ path: '/work/a' }] } })

    dshA.state.streamScripts['workspace/follow'] = [
      {
        value: {
          type: 'baseline',
          value: {
            items: [{ workspaceId: 'w1', defaultEnvironmentId: 'e1', path: '/work/a', title: 'Alpha', sessionIds: ['s1'] }],
            environments: [{ environmentId: 'e1', resources: [{ path: '/work/a' }] }],
            archivedSessionIds: [],
            pinnedSessionIds: [],
          },
        },
      },
      { value: { type: 'upsert', workspace: { workspaceId: 'w2', defaultEnvironmentId: 'e2', path: '/work/b', title: 'Beta', sessionIds: [] } } },
      { end: true },
    ]
    const workspaceStreamResponse = await postStream({ hostId: hostA, endpoint: 'workspace/follow', args: {} })
    assert.equal(workspaceStreamResponse.status, 200, 'workspace/follow stream is allowed')
    const workspaceLines = await linesOf(workspaceStreamResponse)
    assert.equal(workspaceLines[0].type, 'item')
    assert.equal(workspaceLines[0].value.type, 'baseline')
    assert.equal(workspaceLines[0].value.value.items[0].workspaceId, 'w1', 'hub stream keeps remote ids raw')
    assert.equal(workspaceLines[1].value.type, 'upsert')
    assert.equal(workspaceLines[1].value.workspace.workspaceId, 'w2')
    assert.equal(workspaceLines[workspaceLines.length - 1].type, 'end')

    dshA.state.streamScripts['forgePanel/follow'] = [
      {
        value: {
          directory: '/work/a',
          checkout: { state: 'none' },
          repository: null,
          readiness: null,
          changeRequests: [],
          worktree: { created: null, missing: null, restoration: null },
          local: null,
        },
      },
      { end: true },
    ]
    const forgeStreamResponse = await postStream({ hostId: hostA, endpoint: 'forgePanel/follow', args: { sessionId: 's1' } })
    assert.equal(forgeStreamResponse.status, 200, 'forgePanel/follow stream is allowed')
    const forgeLines = await linesOf(forgeStreamResponse)
    assert.equal(forgeLines[0].type, 'item')
    assert.equal(forgeLines[0].value.directory, '/work/a', 'forgePanel frames pass through the hub')
    assert.equal(forgeLines[forgeLines.length - 1].type, 'end')
    const forgeOpen = [...dshA.state.followOpens].reverse().find(entry => entry.endpoint === 'forgePanel/follow')
    assert.deepEqual(forgeOpen.args, { sessionId: 's1' })

    dshA.state.streamScripts['session/control'] = [
      { value: { type: 'baseline', value: { projections: { s1: { asOfSeq: 1, values: { title: 'Alpha' } } } } } },
      { value: { type: 'projection', sessionId: 's1', seq: 2, changes: [{ key: 'title', val: 'Beta' }] } },
      { end: true },
    ]
    const controlResponse = await postStream({ hostId: hostA, endpoint: 'session/control', args: {} })
    const controlLines = await linesOf(controlResponse)
    assert.equal(controlLines[0].value.type, 'baseline')
    assert.equal(controlLines[0].value.value.projections.s1.values.title, 'Alpha')
    assert.equal(controlLines[1].value.type, 'projection')
    assert.equal(controlLines[1].value.changes[0].val, 'Beta')
    assert.equal(controlLines[controlLines.length - 1].type, 'end')

    dshA.state.streamScripts['session/searchStream'] = [
      { value: { type: 'matches', items: [{ sessionId: 's1', title: 'Alpha', field: 'title', snippet: 'A', highlights: [] }] } },
      { value: { type: 'done', hasMore: false, available: true, complete: true } },
      { end: true },
    ]
    const searchResponse = await postStream({
      hostId: hostA,
      endpoint: 'session/searchStream',
      args: { request: { query: 'Alpha', seen: [] } },
    })
    const searchLines = await linesOf(searchResponse)
    assert.equal(searchLines[0].value.type, 'matches')
    assert.equal(searchLines[0].value.items[0].sessionId, 's1')
    assert.equal(searchLines[1].value.type, 'done')
    assert.equal(searchLines[searchLines.length - 1].type, 'end')
    const searchOpen = [...dshA.state.followOpens].reverse().find(entry => entry.endpoint === 'session/searchStream')
    assert.deepEqual(searchOpen.args, { request: { query: 'Alpha', seen: [] } })

    dshA.state.sessionFollow = {
      snapshot: { type: 'snapshot', header: { id: 's1' }, cursor: 2, hasMore: false, projections: {}, records: [] },
      events: [{ type: 'turn/end', seq: 3, time: 3, data: { turn: 1 } }],
      end: true,
    }
    const streamResponse = await postStream({
      hostId: hostA,
      endpoint: 'session/follow',
      args: { request: { address: { kind: 'session', sessionId: 's1' }, activate: true, assistantStream: true } },
    })
    assert.equal(streamResponse.status, 200)
    assert.equal(streamResponse.headers.get('content-type'), 'application/x-ndjson; charset=utf-8')
    assert.equal(streamResponse.headers.get('cache-control'), 'no-store')
    const streamLines = await linesOf(streamResponse)
    assert.equal(streamLines[0].type, 'item')
    assert.equal(streamLines[0].value.type, 'snapshot')
    assert.equal(streamLines[0].value.header.id, 's1', 'hub stream keeps remote ids raw for the browser router')
    assert.ok(streamLines.some(line => line.type === 'item' && line.value.type === 'event' && line.value.event.type === 'turn/end'))
    assert.equal(streamLines[streamLines.length - 1].type, 'end')
    const followOpen = [...dshA.state.followOpens].reverse().find(entry => entry.endpoint === 'session/follow')
    assert.deepEqual(followOpen.args, { request: { address: { kind: 'session', sessionId: 's1' }, activate: true, assistantStream: true } })

    dshA.state.sessionFollow = {
      snapshot: { type: 'snapshot', header: {}, cursor: 0, hasMore: false, projections: {}, records: [] },
      error: { code: 'boom', message: 'session failed', details: { reason: 'x' } },
      end: true,
    }
    const errorStream = await postStream({ hostId: hostA, endpoint: 'session/follow', args: { request: {} } })
    const errorLines = await linesOf(errorStream)
    const errorLine = errorLines[errorLines.length - 1]
    assert.equal(errorLine.type, 'error')
    assert.deepEqual(errorLine.error, { code: 'boom', message: 'session failed', details: { reason: 'x' } })

    dshA.state.sessionFollow = {
      snapshot: { type: 'snapshot', header: {}, cursor: 0, hasMore: false, projections: {}, records: [] },
      end: false,
    }
    const socketsBefore = dshA.state.openSockets.size
    const cancelController = new AbortController()
    const abortResponse = await postStream({ hostId: hostA, endpoint: 'session/follow', args: { request: {} } }, { signal: cancelController.signal })
    const abortReader = abortResponse.body.getReader()
    const firstAbortChunk = await abortReader.read()
    assert.ok(new TextDecoder().decode(firstAbortChunk.value).includes('"snapshot"'))
    cancelController.abort()
    await waitFor(() => dshA.state.openSockets.size === socketsBefore, 'transport stream socket closes after request abort')

    const cancelResponse = await postStream({ hostId: hostA, endpoint: 'session/follow', args: { request: {} } })
    const cancelReader = cancelResponse.body.getReader()
    const firstCancelChunk = await cancelReader.read()
    assert.ok(new TextDecoder().decode(firstCancelChunk.value).includes('"snapshot"'))
    await cancelReader.cancel()
    await waitFor(() => dshA.state.openSockets.size === socketsBefore, 'transport stream socket closes after stream cancel')

    const backlogEvents = Array.from({ length: 1010 }, (_, index) => ({
      type: 'turn/end',
      seq: 100 + index,
      time: 100 + index,
      data: { turn: index },
    }))
    dshA.state.sessionFollow = {
      snapshot: { type: 'snapshot', header: {}, cursor: 0, hasMore: false, projections: {}, records: [] },
      events: backlogEvents,
      end: false,
    }
    await new Promise(resolve => setTimeout(resolve, 50))
    const backlogClosedBefore = dshA.state.followClosed
    const backlogResponse = await postStream({ hostId: hostA, endpoint: 'session/follow', args: { request: {} } })
    await waitFor(() => dshA.state.followClosed > backlogClosedBefore, 'transport backlog closes its remote stream')
    const backlogLines = await linesOf(backlogResponse)
    const backlogError = backlogLines[backlogLines.length - 1]
    assert.equal(backlogError.type, 'error')
    assert.equal(backlogError.error.code, 'too-large')
    assert.equal(backlogError.error.message, 'stream backlog')
    assert.deepEqual(backlogError.error.details, {})

    dshA.state.sessions.push(...Array.from({ length: 600 }, (_, index) => ({
      sessionId: `cap-${index}`,
      updatedAt: 5000 + index,
      running: false,
      blank: false,
      cwd: '/work/a',
    })))
    const capInvalidate = await postJson('/api/multi-host-hub/transport/rpc', {
      hostId: hostA,
      endpoint: 'sessionStatus/mark',
      args: { sessionId: 's1', action: { type: 'read', throughTurn: 2147483647 } },
    })
    assert.equal(capInvalidate.status, 200)
    const cappedData = await waitFor(async () => {
      const cappedResponse = await request(routes, '/api/multi-host-hub/transport/sessions', { method: 'GET' })
      const data = await cappedResponse.json()
      const host = data.hosts.find(entry => entry.id === hostA)
      return host?.items.length === 605 ? data : null
    }, 'background session list refresh includes the new sessions')
    const cappedHostA = cappedData.hosts.find(host => host.id === hostA)
    assert.equal(cappedHostA.items.length, 605, 'the hub returns every session without a cap')
    assert.ok(cappedHostA.items.some(item => item.sessionId === 'cap-0'), 'oldest sessions are kept')
    assert.ok(cappedHostA.items.some(item => item.sessionId === 'cap-599'), 'newest sessions are kept')
    assert.ok(cappedHostA.items.some(item => item.blank === true), 'blank sessions are kept')
    assert.ok(cappedHostA.items.some(item => item.origin === 'subagent'), 'subagent sessions are kept')
    assert.ok(cappedHostA.items.some(item => item.origin === 'side'), 'side sessions are kept')

    const remote = await import(pathToFileURL(join(pkgDir, 'lib', 'remote-host', 'api.js')).href)
    const connection = await remote.connectApi(dshA.url, { dshToken: 'tokA' }, undefined, fetch, 'answer')
    assert.equal(dshA.state.connectInteractions.at(-1), 'answer', 'connectApi forwards the interactions choice')
    const rpcOk = await remote.rpcCall(dshA.url, { dshToken: 'tokA' }, connection.cookie, 'session/list', { _request: {} }, undefined, fetch)
    assert.equal(rpcOk.ok, true)
    assert.ok(Array.isArray(rpcOk.value.items), 'rpcCall returns the remote value')
    dshA.state.unaryErrors['session/cancel'] = { code: 'denied', message: 'no cancel', details: { reason: 'busy' } }
    const rpcError = await remote.rpcCall(dshA.url, { dshToken: 'tokA' }, connection.cookie, 'session/cancel', { request: { sessionId: 's1' } }, undefined, fetch)
    assert.deepEqual(rpcError, { ok: false, error: { code: 'denied', message: 'no cancel', details: { reason: 'busy' } } })
    delete dshA.state.unaryErrors['session/cancel']
  } finally {
    for (const dispose of disposers.reverse()) await dispose()
    await dshA.close()
    await dshB.close()
    await wrong.close()
  }
})

await test('Transport sessions route lists credential records once for multiple hosts', async () => {
  const dsh = await startFakeDsh({
    token: 'tokN',
    sessions: [{ sessionId: 'n1', updatedAt: 1000, running: false, blank: false, cwd: '/work/n' }],
  })
  const credentials = createCredentials(new Map())
  let listRecordsCalls = 0
  const listRecords = credentials.listRecords.bind(credentials)
  credentials.listRecords = async () => {
    listRecordsCalls += 1
    return listRecords()
  }
  const context = createHostContext(credentials)
  await applyPluginRows(context)
  const { routes, disposers } = context
  try {
    const first = await postHosts(routes, { action: 'save', name: 'Host N1', url: dsh.url, dshToken: 'tokN' })
    const second = await postHosts(routes, { action: 'save', name: 'Host N2', url: dsh.url, dshToken: 'tokN' })
    assert.equal(first.status, 200)
    assert.equal(second.status, 200)
    listRecordsCalls = 0
    const response = await request(routes, '/api/multi-host-hub/transport/sessions', { method: 'GET' })
    assert.equal(response.status, 200)
    const data = await response.json()
    assert.equal(data.hosts.length, 2)
    for (const host of data.hosts) {
      assert.equal(host.error, null)
      assert.deepEqual(host.items.map(item => item.sessionId), ['n1'])
    }
    assert.equal(listRecordsCalls, 1, 'one sessions request lists credential records once')
  } finally {
    for (const dispose of disposers.reverse()) await dispose()
    await dsh.close()
  }
})

await test('Host transport routes uplink frames and streams file uploads', async () => {
  const dsh = await startFakeDsh({
    token: 'tokU',
    oauth: { url: 'http://127.0.0.1:1', verify: token => token === 'access-token-u' },
    sessions: [],
  })
  const records = new Map()
  records.set('multi-host-hub/host-upload', {
    kind: 'grant',
    payload: {
      name: 'Upload host',
      url: dsh.url,
      dshToken: 'tokU',
      oauth: {
        clientId: 'client-u',
        tokenEndpoint: 'http://127.0.0.1:1/token',
        resource: dsh.url,
        redirectUri: 'http://local.test/api/multi-host-hub/oauth/callback',
        accessToken: 'access-token-u',
        refreshToken: '',
        expiresAt: Date.now() + 3600000,
      },
    },
  })
  const credentials = createCredentials(records)
  const context = createHostContext(credentials)
  await applyPluginRows(context)
  const { routes, disposers } = context
  const hostId = 'host-upload'
  const postJson = async (path, body) => {
    const response = await request(routes, path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })
    let data = null
    try { data = await response.json() } catch {}
    return { status: response.status, data }
  }
  const postStream = async (body) => request(routes, '/api/multi-host-hub/transport/stream', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  try {
    assert.ok(routes.has('/api/multi-host-hub/transport/stream/item'), 'stream item route exists')
    assert.ok(routes.has('/api/multi-host-hub/transport/stream/end'), 'stream end route exists')
    assert.ok(routes.has('/api/multi-host-hub/transport/upload'), 'upload route exists')
    assert.equal(routes.get('/api/multi-host-hub/transport/upload').requestBody, 'streaming', 'upload route accepts a streaming body')

    dsh.state.streamScripts['terminal/attach'] = [
      { value: { type: 'snapshot', sequence: 0, screen: '', info: { id: 't1' }, writable: true } },
    ]
    const streamResponse = await postStream({
      hostId,
      endpoint: 'terminal/attach',
      args: { agentId: 's1', id: 't1' },
      connectionId: 'conn-uplink',
    })
    assert.equal(streamResponse.status, 200)
    const reader = streamResponse.body.getReader()
    const firstChunk = await reader.read()
    assert.ok(new TextDecoder().decode(firstChunk.value).includes('"snapshot"'), 'remote terminal frame reaches the stream')
    const remoteOpen = [...dsh.state.followOpens].reverse().find(entry => entry.endpoint === 'terminal/attach')
    assert.ok(remoteOpen, 'terminal attach stream reaches the remote host')
    assert.deepEqual(remoteOpen.args, { agentId: 's1', id: 't1' })

    const itemOne = await postJson('/api/multi-host-hub/transport/stream/item', {
      hostId,
      connectionId: 'conn-uplink',
      value: { type: 'write', sequence: 1, data: 'hello' },
    })
    assert.equal(itemOne.status, 200)
    assert.deepEqual(itemOne.data, { ok: true })
    const itemTwo = await postJson('/api/multi-host-hub/transport/stream/item', {
      hostId,
      connectionId: 'conn-uplink',
      value: { type: 'resize', sequence: 2, cols: 100, rows: 30 },
    })
    assert.equal(itemTwo.status, 200)
    const end = await postJson('/api/multi-host-hub/transport/stream/end', { hostId, connectionId: 'conn-uplink' })
    assert.equal(end.status, 200)
    await waitFor(() => dsh.state.uplinkFrames.length >= 3, 'uplink frames reach the remote mux')
    assert.deepEqual(dsh.state.uplinkFrames.map(frame => frame.type), ['item', 'item', 'end'])
    assert.deepEqual(dsh.state.uplinkFrames[0], {
      type: 'item',
      streamId: remoteOpen.streamId,
      value: { type: 'write', sequence: 1, data: 'hello' },
    })
    assert.deepEqual(dsh.state.uplinkFrames[1].value, { type: 'resize', sequence: 2, cols: 100, rows: 30 })
    assert.equal(dsh.state.uplinkFrames[2].streamId, remoteOpen.streamId)

    assert.equal((await request(routes, '/api/multi-host-hub/transport/stream/item', { method: 'GET' })).status, 405)
    assert.equal((await request(routes, '/api/multi-host-hub/transport/stream/end', { method: 'GET' })).status, 405)
    assert.equal((await postJson('/api/multi-host-hub/transport/stream/item', 'not json')).status, 400)
    assert.equal((await postJson('/api/multi-host-hub/transport/stream/item', { connectionId: 'conn-uplink', value: {} })).status, 400)
    assert.equal((await postJson('/api/multi-host-hub/transport/stream/item', { hostId, connectionId: 'bad\nid', value: {} })).status, 400)
    assert.equal((await postJson('/api/multi-host-hub/transport/stream/item', { hostId, connectionId: 'conn-uplink' })).status, 400)
    assert.equal((await postJson('/api/multi-host-hub/transport/stream/item', {
      hostId,
      connectionId: 'conn-uplink',
      value: 'x'.repeat(300 * 1024),
    })).status, 413)
    assert.equal((await postJson('/api/multi-host-hub/transport/stream/item', {
      hostId,
      connectionId: 'conn-uplink',
      value: 'あ'.repeat(90 * 1024),
    })).status, 413, 'the uplink item limit is measured in UTF-8 bytes')
    assert.equal((await postJson('/api/multi-host-hub/transport/stream/item', {
      hostId,
      connectionId: 'missing',
      value: {},
    })).status, 404, 'unregistered stream items fail')
    assert.equal((await postJson('/api/multi-host-hub/transport/stream/end', {
      hostId,
      connectionId: 'missing',
    })).status, 404, 'unregistered stream ends fail')
    assert.equal((await postJson('/api/multi-host-hub/transport/stream/end', { hostId })).status, 400)

    await reader.cancel()
    await waitFor(async () => (await postJson('/api/multi-host-hub/transport/stream/item', {
      hostId,
      connectionId: 'conn-uplink',
      value: {},
    })).status === 404, 'cancelled streams release their uplink')

    assert.equal((await requestUrl(routes, `/api/multi-host-hub/transport/upload?hostId=${hostId}&sessionId=s1`, {
      method: 'GET',
    })).status, 405)
    assert.equal((await requestUrl(routes, `/api/multi-host-hub/transport/upload?hostId=${hostId}`, {
      method: 'POST',
      body: 'x',
    })).status, 400)
    assert.equal((await requestUrl(routes, `/api/multi-host-hub/transport/upload?hostId=${hostId}&sessionId=`, {
      method: 'POST',
      body: 'x',
    })).status, 400)
    assert.equal((await requestUrl(routes, `/api/multi-host-hub/transport/upload?hostId=host-missing&sessionId=s1`, {
      method: 'POST',
      body: 'x',
    })).status, 404)
    assert.equal((await requestUrl(routes, `/api/multi-host-hub/transport/upload?hostId=${hostId}&sessionId=s1&name=bad%0Aname`, {
      method: 'POST',
      body: 'x',
    })).status, 400)
    assert.equal((await requestUrl(routes, `/api/multi-host-hub/transport/upload?hostId=${hostId}&sessionId=s1&mediaType=bad%0Atype`, {
      method: 'POST',
      body: 'x',
    })).status, 400)

    const uploadResponse = await requestUrl(
      routes,
      `/api/multi-host-hub/transport/upload?hostId=${hostId}&sessionId=raw-s1&name=a.txt&mediaType=image%2Fpng`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream' },
        body: 'upload-body',
      },
    )
    assert.equal(uploadResponse.status, 200)
    assert.equal(uploadResponse.headers.get('content-type'), 'application/json')
    assert.equal(uploadResponse.headers.get('transfer-encoding'), null, 'transfer-encoding is stripped from upload responses')
    assert.equal(uploadResponse.headers.get('content-length'), null, 'content-length is stripped from upload responses')
    assert.equal(uploadResponse.headers.get('content-encoding'), null, 'content-encoding is stripped from upload responses')
    assert.equal(uploadResponse.headers.get('set-cookie'), null, 'set-cookie is stripped from upload responses')
    const uploadData = await uploadResponse.json()
    assert.equal(uploadData.ok, true)
    assert.equal(uploadData.value.receiptId, 'receipt-1')
    assert.equal(uploadData.value.image.mediaType, 'image/png')
    const upload = dsh.state.uploads[0]
    assert.ok(upload, 'upload reaches the remote host')
    assert.equal(upload.sessionId, 'raw-s1', 'the hub forwards the raw session id')
    assert.equal(upload.name, 'a.txt')
    assert.equal(upload.mediaType, 'image/png')
    assert.equal(upload.body, 'upload-body', 'the raw body is streamed through')
    assert.equal(upload.bytes, 11)
    assert.equal(upload.contentType, 'application/octet-stream', 'the content type is preserved')
    assert.equal(upload.authorization, 'Bearer access-token-u', 'the upload carries the OAuth access token')
    assert.ok(typeof upload.cookie === 'string' && upload.cookie !== '', 'the upload carries the API cookie')
  } finally {
    for (const dispose of disposers.reverse()) await dispose()
    await dsh.close()
  }
})

await test('Host upload retries a 401 with a fresh cookie and strips unsafe upstream headers', async () => {
  const dsh = await startFakeDsh({
    token: 'tokRetry',
    sessions: [],
    uploadFailures: 1,
    uploadIncludeContentLength: true,
    uploadResponseHeaders: {
      'set-cookie': 'upload-leak=1; Path=/',
      'content-encoding': 'identity',
    },
  })
  const credentials = createCredentials(new Map())
  const context = createHostContext(credentials)
  await applyPluginRows(context)
  const { routes, disposers } = context
  try {
    const saved = await postHosts(routes, { action: 'save', name: 'Retry host', url: dsh.url, dshToken: 'tokRetry' })
    assert.equal(saved.status, 200)
    const hostId = saved.data.host.id
    const response = await requestUrl(routes, `/api/multi-host-hub/transport/upload?hostId=${hostId}&sessionId=s1&name=a.txt`, {
      method: 'POST',
    })
    assert.equal(response.status, 200)
    const data = await response.json()
    assert.equal(data.ok, true)
    assert.equal(dsh.state.uploadRejectedCookies.length, 1, 'the first upload attempt is rejected')
    assert.equal(dsh.state.uploads.length, 1, 'the upload is retried with a fresh cookie')
    assert.notEqual(dsh.state.uploads[0].cookie, dsh.state.uploadRejectedCookies[0], 'the retry uses a new API cookie')
    assert.equal(response.headers.get('set-cookie'), null, 'set-cookie is stripped')
    assert.equal(response.headers.get('content-encoding'), null, 'content-encoding is stripped')
    assert.equal(response.headers.get('content-length'), null, 'content-length is stripped')
    assert.equal(response.headers.get('transfer-encoding'), null, 'transfer-encoding is stripped')
    assert.equal(response.headers.get('content-type'), 'application/json')
  } finally {
    for (const dispose of disposers.reverse()) await dispose()
    await dsh.close()
  }
})

await test('Hub transport sessions apply a configurable per-host cap', async () => {
  const dsh = await startFakeDsh({
    token: 'tokCap',
    sessions: [
      { sessionId: 'cap-1', updatedAt: 3000, running: false, blank: false, cwd: '/cap' },
      { sessionId: 'cap-2', updatedAt: 2000, running: false, blank: false, cwd: '/cap' },
      { sessionId: 'cap-3', updatedAt: 1000, running: false, blank: false, cwd: '/cap' },
    ],
  })
  const credentials = createCredentials(new Map())
  const context = createHostContext(credentials)
  await applyPluginRows(context, { transportSessionsMaxPerHost: 2 })
  const { routes, disposers } = context
  try {
    const saved = await postHosts(routes, { action: 'save', name: 'Cap host', url: dsh.url, dshToken: 'tokCap' })
    assert.equal(saved.status, 200)
    const response = await request(routes, '/api/multi-host-hub/transport/sessions', { method: 'GET' })
    assert.equal(response.status, 200)
    const data = await response.json()
    const hostView = data.hosts.find(host => host.id === saved.data.host.id)
    assert.equal(hostView.items.length, 2, 'the configured per-host cap bounds the transport session list')
    assert.deepEqual(hostView.items.map(item => item.sessionId), ['cap-1', 'cap-2'])
  } finally {
    for (const dispose of disposers.reverse()) await dispose()
    await dsh.close()
  }
})

await test('Hub transport sessions time out slow hosts without blocking others', async () => {
  const dshFast = await startFakeDsh({
    token: 'tokFast',
    sessions: [{ sessionId: 'fast-1', updatedAt: 1000, running: false, blank: false, cwd: '/fast' }],
  })
  const dshSlow = await startFakeDsh({
    token: 'tokSlow',
    sessions: [{ sessionId: 'slow-1', updatedAt: 1000, running: false, blank: false, cwd: '/slow' }],
    sessionListDelayMs: 300,
  })
  const credentials = createCredentials(new Map())
  const context = createHostContext(credentials)
  await applyPluginRows(context, { transportSessionsTimeoutMs: 60 })
  const { routes, disposers } = context
  try {
    const fast = await postHosts(routes, { action: 'save', name: 'Fast host', url: dshFast.url, dshToken: 'tokFast' })
    const slow = await postHosts(routes, { action: 'save', name: 'Slow host', url: dshSlow.url, dshToken: 'tokSlow' })
    const started = Date.now()
    const response = await request(routes, '/api/multi-host-hub/transport/sessions', { method: 'GET' })
    const elapsed = Date.now() - started
    assert.equal(response.status, 200)
    const data = await response.json()
    const fastView = data.hosts.find(host => host.id === fast.data.host.id)
    const slowView = data.hosts.find(host => host.id === slow.data.host.id)
    assert.deepEqual(fastView.items.map(item => item.sessionId), ['fast-1'], 'fast host results survive a slow host')
    assert.equal(fastView.error, null)
    assert.equal(slowView.error.code, 'timeout', 'the slow host reports a timeout')
    assert.ok(elapsed < 800, `the slow host timeout bounds the response (${elapsed}ms)`)
  } finally {
    for (const dispose of disposers.reverse()) await dispose()
    await dshFast.close()
    await dshSlow.close()
  }
})

await test('Hub transport sessions keep stale items across prompt/mark invalidation and clear them on host fingerprint changes', async () => {
  let mode = 'down'
  let calls = 0
  let deferred = null
  const hub = createFakeHubService({
    hosts: [{ id: 'host-a', name: 'Host A', url: 'http://a.example', dshToken: 'tok-a' }],
    remotes: {
      'host-a': {
        listSessions: () => {
          calls += 1
          if (mode === 'ok') return [{ sessionId: 'a1', updatedAt: 1000 }]
          if (mode === 'ok2') return [{ sessionId: 'a1', updatedAt: 1000 }, { sessionId: 'a2', updatedAt: 2000 }]
          if (mode === 'timeout') {
            return new Promise((resolve, reject) => { deferred = { resolve, reject } })
          }
          throw new Error('down')
        },
      },
    },
  })
  const context = await createTransportOnlyContext(hub.service, { transportSessionsTimeoutMs: 300, transportSessionsFreshnessMs: 30 })
  const { routes, disposers } = context
  const sessions = () => request(routes, '/api/multi-host-hub/transport/sessions', { method: 'GET' })
  const mutate = (endpoint) => request(routes, '/api/multi-host-hub/transport/rpc', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ hostId: 'host-a', endpoint, args: {} }),
  })
  try {
    const failedFirst = await (await sessions()).json()
    assert.equal(failedFirst.hosts[0].error.code, 'unreachable')
    assert.deepEqual(failedFirst.hosts[0].items, [])
    assert.equal(calls, 1)

    mode = 'ok'
    const first = await (await sessions()).json()
    assert.deepEqual(first.hosts[0].items.map(item => item.sessionId), ['a1'])
    assert.equal(first.hosts[0].error, null)
    assert.equal(first.hosts[0].stale, undefined, 'fresh responses omit the stale flag')
    assert.equal(calls, 2, 'a failed response is not cached')

    await new Promise(resolve => setTimeout(resolve, 40))
    assert.equal((await mutate('session/prompt')).status, 200)
    hub.invalidate()
    mode = 'timeout'
    const started = Date.now()
    const afterPrompt = await (await sessions()).json()
    assert.ok(Date.now() - started < 150, 'stale items return immediately without waiting for the slow listing')
    assert.equal(afterPrompt.hosts[0].error, null)
    assert.equal(afterPrompt.hosts[0].stale, true, 'immediate stale responses carry stale: true even with error: null')
    assert.deepEqual(afterPrompt.hosts[0].items.map(item => item.sessionId), ['a1'], 'prompt invalidation keeps the stale items')
    assert.equal(calls, 3)
    deferred.resolve([{ sessionId: 'a3', updatedAt: 3000 }])
    await new Promise(resolve => setTimeout(resolve, 10))

    assert.equal((await mutate('sessionStatus/mark')).status, 200)
    hub.invalidate()
    mode = 'timeout'
    const freshAfterBackground = await (await sessions()).json()
    assert.equal(freshAfterBackground.hosts[0].error, null)
    assert.equal(freshAfterBackground.hosts[0].stale, undefined, 'background updates are fresh within the freshness window')
    assert.deepEqual(freshAfterBackground.hosts[0].items.map(item => item.sessionId), ['a3'], 'mark invalidation keeps stale items and reflects the background update')
    assert.equal(calls, 3, 'fresh cached items do not start another background listing')

    await new Promise(resolve => setTimeout(resolve, 40))
    assert.equal((await mutate('sessionStatus/mark')).status, 200)
    hub.invalidate()
    mode = 'timeout'
    const afterExpiry = await (await sessions()).json()
    assert.equal(afterExpiry.hosts[0].error, null)
    assert.equal(afterExpiry.hosts[0].stale, true, 'cached items become stale after the freshness window')
    assert.deepEqual(afterExpiry.hosts[0].items.map(item => item.sessionId), ['a3'])
    assert.equal(calls, 4)
    deferred.reject(new Error('down'))
    await new Promise(resolve => setTimeout(resolve, 10))

    mode = 'down'
    const staleWithError = await (await sessions()).json()
    assert.equal(staleWithError.hosts[0].error.code, 'unreachable')
    assert.equal(staleWithError.hosts[0].stale, true)
    assert.deepEqual(staleWithError.hosts[0].items.map(item => item.sessionId), ['a3'], 'a background failure is recorded on the next stale response')

    hub.hosts[0].dshToken = 'tok-b'
    hub.invalidate()
    const tokenChanged = await (await sessions()).json()
    assert.equal(tokenChanged.hosts[0].error.code, 'unreachable')
    assert.equal(tokenChanged.hosts[0].stale, undefined)
    assert.deepEqual(tokenChanged.hosts[0].items, [], 'a same-URL DSH token change clears the stale items')
  } finally {
    for (const dispose of disposers.reverse()) await dispose()
  }
})

await test('Hub transport sessions continue a timed-out host list in the background and return it as stale next time', async () => {
  const dsh = await startFakeDsh({
    token: 'tokBg',
    sessions: [{ sessionId: 'slow-1', updatedAt: 1000, running: false, blank: false, cwd: '/slow' }],
    sessionListDelayMs: 200,
  })
  const credentials = createCredentials(new Map())
  const context = createHostContext(credentials)
  await applyPluginRows(context, { transportSessionsTimeoutMs: 50, transportSessionsFreshnessMs: 200 })
  const { routes, disposers } = context
  try {
    const saved = await postHosts(routes, { action: 'save', name: 'Background host', url: dsh.url, dshToken: 'tokBg' })
    const hostId = saved.data.host.id
    const started = Date.now()
    const firstResponse = await request(routes, '/api/multi-host-hub/transport/sessions', { method: 'GET' })
    const first = await firstResponse.json()
    const firstElapsed = Date.now() - started
    assert.ok(firstElapsed < 150, `the configured timeout bounds the first response (${firstElapsed}ms)`)
    const firstHost = first.hosts.find(host => host.id === hostId)
    assert.equal(firstHost.error.code, 'timeout')
    assert.deepEqual(firstHost.items, [], 'the first timed-out listing has no stale items yet')
    assert.equal(dsh.state.listCalls, 1)

    await new Promise(resolve => setTimeout(resolve, 250))
    const secondResponse = await request(routes, '/api/multi-host-hub/transport/sessions', { method: 'GET' })
    const second = await secondResponse.json()
    const secondHost = second.hosts.find(host => host.id === hostId)
    assert.equal(secondHost.error, null)
    assert.equal(secondHost.stale, undefined, 'the background success is fresh within the freshness window')
    assert.deepEqual(secondHost.items.map(item => item.sessionId), ['slow-1'], 'the background success is returned on the next request')
    assert.equal(dsh.state.listCalls, 1, 'fresh cached items do not start another background listing')

    assert.equal((await request(routes, '/api/multi-host-hub/transport/rpc', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ hostId, endpoint: 'session/prompt', args: {} }),
    })).status, 200)
    await new Promise(resolve => setTimeout(resolve, 250))
    const thirdResponse = await request(routes, '/api/multi-host-hub/transport/sessions', { method: 'GET' })
    const third = await thirdResponse.json()
    const thirdHost = third.hosts.find(host => host.id === hostId)
    assert.equal(thirdHost.error, null)
    assert.equal(thirdHost.stale, true, 'cached items become stale after the freshness window')
    assert.deepEqual(thirdHost.items.map(item => item.sessionId), ['slow-1'])
    await waitFor(() => dsh.state.listCalls >= 2, 'expired cached items start another listing')
  } finally {
    for (const dispose of disposers.reverse()) await dispose()
    await dsh.close()
  }
})

await test('Hub transport sessions return stale items immediately while a slow listing refreshes in the background', async () => {
  const dsh = await startFakeDsh({
    token: 'tokImmediate',
    sessions: [{ sessionId: 'immediate-1', updatedAt: 1000, running: false, blank: false, cwd: '/imm' }],
  })
  const credentials = createCredentials(new Map())
  const context = createHostContext(credentials)
  await applyPluginRows(context, { transportSessionsTimeoutMs: 300, transportSessionsFreshnessMs: 200 })
  const { routes, disposers } = context
  const sessions = () => request(routes, '/api/multi-host-hub/transport/sessions', { method: 'GET' })
  const postRpc = (body) => request(routes, '/api/multi-host-hub/transport/rpc', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  try {
    const saved = await postHosts(routes, { action: 'save', name: 'Immediate host', url: dsh.url, dshToken: 'tokImmediate' })
    const hostId = saved.data.host.id
    const first = await (await sessions()).json()
    const firstHost = first.hosts.find(host => host.id === hostId)
    assert.equal(firstHost.error, null)
    assert.equal(firstHost.stale, undefined, 'fresh responses omit the stale flag')
    assert.deepEqual(firstHost.items.map(item => item.sessionId), ['immediate-1'])

    dsh.state.sessionListDelayMs = 300
    dsh.state.sessions.push({ sessionId: 'immediate-2', updatedAt: 2000, running: false, blank: false, cwd: '/imm' })
    assert.equal((await postRpc({ hostId, endpoint: 'session/prompt', args: {} })).status, 200)
    await new Promise(resolve => setTimeout(resolve, 220))
    const started = Date.now()
    const second = await (await sessions()).json()
    const secondElapsed = Date.now() - started
    const secondHost = second.hosts.find(host => host.id === hostId)
    assert.ok(secondElapsed < 150, `stale items return before the slow listing finishes (${secondElapsed}ms)`)
    assert.equal(secondHost.error, null)
    assert.equal(secondHost.stale, true, 'immediate stale responses carry stale: true with error: null')
    assert.deepEqual(secondHost.items.map(item => item.sessionId), ['immediate-1'], 'the response returns the previous successful items')

    await new Promise(resolve => setTimeout(resolve, 350))
    const third = await (await sessions()).json()
    const thirdHost = third.hosts.find(host => host.id === hostId)
    assert.equal(thirdHost.error, null)
    assert.equal(thirdHost.stale, undefined, 'the background refresh is fresh within the freshness window')
    assert.deepEqual(thirdHost.items.map(item => item.sessionId), ['immediate-1', 'immediate-2'], 'the next request reflects the background refresh')
    assert.equal(dsh.state.listCalls, 2, 'fresh cached items do not start another background listing')
  } finally {
    for (const dispose of disposers.reverse()) await dispose()
    await dsh.close()
  }
})

await test('Host transport keeps one $events connection for concurrent duplicate opens', async () => {
  const dsh = await startFakeDsh({ token: 'tokRace', sessions: [], connectDelayMs: 80, statusError: true })
  const credentials = createCredentials(new Map())
  const context = createHostContext(credentials)
  await applyPluginRows(context)
  const { routes, disposers } = context
  const postStream = (body) => request(routes, '/api/multi-host-hub/transport/stream', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  try {
    const saved = await postHosts(routes, { action: 'save', name: 'Race host', url: dsh.url, dshToken: 'tokRace' })
    const hostId = saved.data.host.id
    const first = postStream({ hostId, endpoint: '$events', args: {}, connectionId: 'conn-race' })
    await new Promise(resolve => setTimeout(resolve, 15))
    const second = postStream({ hostId, endpoint: '$events', args: {}, connectionId: 'conn-race' })
    const [firstResponse, secondResponse] = await Promise.all([first, second])
    const statuses = [firstResponse.status, secondResponse.status].sort((left, right) => left - right)
    assert.deepEqual(statuses, [200, 400], 'the superseded concurrent open is rejected')
    for (const response of [firstResponse, secondResponse]) {
      if (response.status === 200) continue
      try { await response.body?.cancel() } catch {}
    }
    await waitFor(() => dsh.state.eventSockets.size === 1, 'only one remote events socket remains open')
    assert.equal(dsh.state.eventOpens.length, 2, 'both concurrent opens reached the remote host')
    const winner = firstResponse.status === 200 ? firstResponse : secondResponse
    try { await winner.body?.cancel() } catch {}
  } finally {
    for (const dispose of disposers.reverse()) await dispose()
    await dsh.close()
  }
})

await test('Host transport routes proxy remote $events streams and results', async () => {
  const dsh = await startFakeDsh({
    token: 'tokEvents',
    sessions: [],
    eventsFrames: [
      { type: 'emit', event: 'api-session/status', args: ['s1', true] },
      { type: 'waterfall', event: 'approval/request', eventId: 'evt-1', agentId: 's1', request: { toolName: 'bash' } },
      { type: 'cancel', eventId: 'evt-1' },
      { type: 'waterfall', event: 'user-questions/request', eventId: 'evt-2', agentId: 's2', request: { question: 'q?' } },
    ],
  })
  const credentials = createCredentials(new Map())
  const context = createHostContext(credentials)
  await applyPluginRows(context)
  const { routes, disposers } = context
  const postJson = async (path, body) => {
    const response = await request(routes, path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    let data = null
    try { data = await response.json() } catch {}
    return { status: response.status, data }
  }
  const postStream = async (body, init = {}) => request(routes, '/api/multi-host-hub/transport/stream', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    ...init,
  })
  try {
    const saved = await postHosts(routes, { action: 'save', name: 'Events host', url: dsh.url, dshToken: 'tokEvents' })
    const hostId = saved.data.host.id
    assert.equal((await postStream({ hostId, endpoint: '$events', args: {} })).status, 400, '$events requires a connectionId')
    assert.equal((await postStream({ hostId, endpoint: '$events', args: {}, connectionId: '' })).status, 400)
    assert.equal((await postStream({ hostId, endpoint: '$events', args: {}, connectionId: 'bad\nid' })).status, 400)
    assert.equal((await postStream({ hostId, endpoint: '$events', args: {}, connectionId: 'x'.repeat(201) })).status, 400)
    assert.equal((await postJson('/api/multi-host-hub/transport/rpc', { hostId, endpoint: '$events/result', args: {} })).status, 400)
    assert.equal((await postJson('/api/multi-host-hub/transport/rpc', { hostId, endpoint: '$events/result', args: {}, connectionId: 'bad\nid' })).status, 400)
    const unavailable = await postJson('/api/multi-host-hub/transport/rpc', { hostId, endpoint: '$events/result', args: {}, connectionId: 'missing' })
    assert.equal(unavailable.status, 200)
    assert.deepEqual(unavailable.data, {
      ok: false,
      error: { code: 'events/unavailable', message: 'events connection is not open', details: {} },
    })

    const streamResponse = await postStream({ hostId, endpoint: '$events', args: {}, connectionId: 'conn-1' })
    assert.equal(streamResponse.status, 200)
    assert.equal(streamResponse.headers.get('content-type'), 'application/x-ndjson; charset=utf-8')
    const reader = streamResponse.body.getReader()
    const decoder = new TextDecoder()
    const lines = []
    let buffer = ''
    const readMore = async () => {
      const chunk = await reader.read()
      if (chunk.done) return false
      buffer += decoder.decode(chunk.value, { stream: true })
      let newline = buffer.indexOf('\n')
      while (newline !== -1) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (line !== '') lines.push(JSON.parse(line))
        newline = buffer.indexOf('\n')
      }
      return true
    }
    while (lines.length < 5) {
      if (!(await readMore())) break
    }
    assert.equal(lines[0].type, 'item')
    assert.equal(lines[0].value.type, 'ready')
    assert.equal(typeof lines[0].value.clientId, 'string')
    assert.equal(lines[1].type, 'item')
    assert.equal(lines[1].value.type, 'emit')
    assert.deepEqual(lines[1].value.args, ['s1', true])
    assert.equal(lines[2].value.type, 'waterfall')
    assert.equal(lines[2].value.eventId, 'evt-1')
    assert.equal(lines[3].value.type, 'cancel')
    assert.equal(lines[3].value.eventId, 'evt-1')
    assert.equal(lines[4].value.type, 'waterfall')
    assert.equal(lines[4].value.eventId, 'evt-2')
    const eventOpen = dsh.state.eventOpens.at(-1)
    assert.equal(eventOpen.endpoint, '$events')
    assert.deepEqual(eventOpen.args, {})
    assert.equal(dsh.state.connects, 0, 'events use the browser-session cookie instead of /connect')
    assert.ok(dsh.state.browserSessions.has(eventOpen.peerId), 'events open runs as the browser session peer')
    const clientId = eventOpen.clientId

    const acceptedArgs = { clientId, eventId: 'evt-2', outcome: { kind: 'result', value: 'allowed-once' } }
    const accepted = await postJson('/api/multi-host-hub/transport/rpc', {
      hostId,
      endpoint: '$events/result',
      args: acceptedArgs,
      connectionId: 'conn-1',
    })
    assert.equal(accepted.status, 200)
    assert.equal(accepted.data.ok, true)
    assert.equal(dsh.state.eventResults.length, 1)
    assert.deepEqual(dsh.state.eventResults[0].args, acceptedArgs)
    assert.equal(dsh.state.eventResults[0].peerId, eventOpen.peerId, 'result reuses the events connection cookie peer')
    const resultAction = [...dsh.state.sessionActions].reverse().find(entry => entry.endpoint === '$events/result')
    assert.equal(resultAction.cookie, eventOpen.peerId, 'events result travels on the events peer cookie')

    const wrongClient = await postJson('/api/multi-host-hub/transport/rpc', {
      hostId,
      endpoint: '$events/result',
      args: { clientId: 'other', eventId: 'evt-2', outcome: { kind: 'next' } },
      connectionId: 'conn-1',
    })
    assert.equal(wrongClient.status, 200)
    assert.equal(wrongClient.data.ok, false)
    assert.equal(wrongClient.data.error.code, 'gateway/interactions-forbidden')
    const unknownEvent = await postJson('/api/multi-host-hub/transport/rpc', {
      hostId,
      endpoint: '$events/result',
      args: { clientId, eventId: 'evt-1', outcome: { kind: 'next' } },
      connectionId: 'conn-1',
    })
    assert.equal(unknownEvent.status, 200)
    assert.equal(unknownEvent.data.ok, false)
    assert.equal(unknownEvent.data.error.code, 'gateway/internal')
    const otherConnection = await postJson('/api/multi-host-hub/transport/rpc', {
      hostId,
      endpoint: '$events/result',
      args: acceptedArgs,
      connectionId: 'conn-2',
    })
    assert.equal(otherConnection.status, 200)
    assert.equal(otherConnection.data.error.code, 'events/unavailable')

    await reader.cancel()
    await waitFor(async () => {
      const probe = await postJson('/api/multi-host-hub/transport/rpc', {
        hostId,
        endpoint: '$events/result',
        args: acceptedArgs,
        connectionId: 'conn-1',
      })
      return probe.status === 200 && probe.data?.error?.code === 'events/unavailable'
    }, 'events connection is cleaned up after the stream ends')

    const dupFirst = await postStream({ hostId, endpoint: '$events', args: {}, connectionId: 'conn-dup' })
    const dupFirstReader = dupFirst.body.getReader()
    const dupFirstChunk = await dupFirstReader.read()
    assert.ok(!dupFirstChunk.done && new TextDecoder().decode(dupFirstChunk.value).includes('"ready"'))
    const dupFirstClosed = (async () => {
      for (;;) {
        const chunk = await dupFirstReader.read()
        if (chunk.done) return true
      }
    })()
    const dupSecond = await postStream({ hostId, endpoint: '$events', args: {}, connectionId: 'conn-dup' })
    const dupSecondReader = dupSecond.body.getReader()
    const dupSecondChunk = await dupSecondReader.read()
    assert.ok(!dupSecondChunk.done && new TextDecoder().decode(dupSecondChunk.value).includes('"ready"'))
    const dupClosed = await Promise.race([
      dupFirstClosed,
      new Promise(resolve => setTimeout(() => resolve(false), 2000)),
    ])
    assert.equal(dupClosed, true, 'opening the same events connection id cancels the previous stream')
    await dupSecondReader.cancel()
    await waitFor(async () => {
      const probe = await postJson('/api/multi-host-hub/transport/rpc', {
        hostId,
        endpoint: '$events/result',
        args: acceptedArgs,
        connectionId: 'conn-dup',
      })
      return probe.status === 200 && probe.data?.error?.code === 'events/unavailable'
    }, 'replaced events connection is cleaned up')

    dsh.state.eventsEnd = true
    const endResponse = await postStream({ hostId, endpoint: '$events', args: {}, connectionId: 'conn-end' })
    const endText = await endResponse.text()
    const endLines = endText.trim().split('\n').filter(line => line !== '').map(line => JSON.parse(line))
    assert.equal(endLines[endLines.length - 1].type, 'end')
    const afterEnd = await postJson('/api/multi-host-hub/transport/rpc', {
      hostId,
      endpoint: '$events/result',
      args: acceptedArgs,
      connectionId: 'conn-end',
    })
    assert.equal(afterEnd.status, 200)
    assert.equal(afterEnd.data.error.code, 'events/unavailable')
    dsh.state.eventsEnd = false

    const remote = await import(pathToFileURL(join(pkgDir, 'lib', 'remote-host', 'api.js')).href)
    const noneConnection = await remote.connectApi(dsh.url, { dshToken: 'tokEvents' }, undefined, fetch, 'none')
    const noneStream = await remote.followStream(dsh.url, { dshToken: 'tokEvents' }, noneConnection.cookie, '$events', {}, undefined)
    const denied = await new Promise((resolve) => noneStream.on('error', resolve))
    noneStream.cancel()
    assert.equal(denied.remote.code, 'gateway/interactions-forbidden', 'a none-interactions peer cannot open $events')
  } finally {
    for (const dispose of disposers.reverse()) await dispose()
    await dsh.close()
  }
})

await test('Transport $events/result keeps the deleted-host and unopened-connection outcomes distinct', async () => {
  const dsh = await startFakeDsh({ token: 'tokGone', sessions: [] })
  const credentials = createCredentials(new Map())
  const context = createHostContext(credentials)
  await applyPluginRows(context)
  const { routes, disposers } = context
  const postJson = async (path, body) => {
    const response = await request(routes, path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    let data = null
    try { data = await response.json() } catch {}
    return { status: response.status, data }
  }
  const postStream = body => request(routes, '/api/multi-host-hub/transport/stream', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  try {
    const saved = await postHosts(routes, { action: 'save', name: 'Gone host', url: dsh.url, dshToken: 'tokGone' })
    const hostId = saved.data.host.id
    const streamResponse = await postStream({ hostId, endpoint: '$events', args: {}, connectionId: 'gone-1' })
    assert.equal(streamResponse.status, 200)
    const reader = streamResponse.body.getReader()
    const firstChunk = await reader.read()
    assert.ok(!firstChunk.done && new TextDecoder().decode(firstChunk.value).includes('"ready"'))

    const deleted = await postHosts(routes, { action: 'delete', id: hostId })
    assert.equal(deleted.status, 200)
    const withConnection = await postJson('/api/multi-host-hub/transport/rpc', {
      hostId,
      endpoint: '$events/result',
      args: {},
      connectionId: 'gone-1',
    })
    assert.equal(withConnection.status, 404)
    assert.equal(withConnection.data.error.code, 'not-found')
    const withoutConnection = await postJson('/api/multi-host-hub/transport/rpc', {
      hostId,
      endpoint: '$events/result',
      args: {},
      connectionId: 'never-opened',
    })
    assert.equal(withoutConnection.status, 200)
    assert.equal(withoutConnection.data.error.code, 'events/unavailable')

    await reader.cancel()
    await waitFor(async () => {
      const probe = await postJson('/api/multi-host-hub/transport/rpc', {
        hostId,
        endpoint: '$events/result',
        args: {},
        connectionId: 'gone-1',
      })
      return probe.status === 200 && probe.data?.error?.code === 'events/unavailable'
    }, 'events connection is cleaned up after the host is deleted')
  } finally {
    for (const dispose of disposers.reverse()) await dispose()
    await dsh.close()
  }
})

await test('Transport row registers relay routes, injects the owner script, and delegates to multiHostHub', async () => {
  const transportHost = await import(pathToFileURL(join(pkgDir, 'lib', 'transport-host.js')).href)
  assert.equal(transportHost.name, 'multi-host-hub-transport')
  assert.deepEqual(transportHost.inject, ['connection', 'multiHostHub'])
  assert.equal(typeof transportHost.apply, 'function')
  const hub = createFakeHubService({
    hosts: [{ id: 'host-a', name: 'Host A' }, { id: 'host-b', name: 'Host B' }],
    rows: {
      'host-a': [{ sessionId: 'a1' }, { sessionId: 'a2' }, { sessionId: 'a3' }],
      'host-b': [{ sessionId: 'b1' }],
    },
  })
  const context = await createTransportOnlyContext(hub.service, {
    transportSessionsMaxPerHost: 2,
    transportSessionsTimeoutMs: 500,
  })
  const { routes, disposers, listenerOptions, warnings } = context
  const postJson = async (path, body) => {
    const response = await request(routes, path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })
    let data = null
    try { data = await response.json() } catch {}
    return { status: response.status, data }
  }
  const postStream = (body) => request(routes, '/api/multi-host-hub/transport/stream', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  try {
    assert.equal(routes.size, 6, 'the transport row registers six routes')
    const expectedRoutes = {
      '/api/multi-host-hub/transport/sessions': { methods: ['GET'], requestBody: 'buffered' },
      '/api/multi-host-hub/transport/rpc': { methods: ['POST'], requestBody: 'buffered' },
      '/api/multi-host-hub/transport/stream': { methods: ['POST'], requestBody: 'buffered' },
      '/api/multi-host-hub/transport/stream/item': { methods: ['POST'], requestBody: 'buffered' },
      '/api/multi-host-hub/transport/stream/end': { methods: ['POST'], requestBody: 'buffered' },
      '/api/multi-host-hub/transport/upload': { methods: ['POST'], requestBody: 'streaming' },
    }
    for (const [path, spec] of Object.entries(expectedRoutes)) {
      const route = routes.get(path)
      assert.ok(route, `missing route ${path}`)
      assert.deepEqual(route.methods, spec.methods, `${path} methods`)
      assert.equal(route.requestBody, spec.requestBody, `${path} request body mode`)
    }
    assert.deepEqual(warnings, [], 'no transport script warnings')

    const injection = listenerOptions.find(entry => entry.event === 'webserver/index-inject')
    assert.ok(injection, 'webserver index injection is registered by the transport row')
    assert.equal(injection.options?.prepend, true, 'transport injection prepends to the head table')
    const scriptText = readFileSync(join(pkgDir, 'lib', 'transport-browser.js'), 'utf8')
    const ownerTable = []
    injection.handler(ownerTable, { principal: { kind: 'owner' } })
    assert.deepEqual(ownerTable, [{ kind: 'script', placement: 'head', text: scriptText }], 'the owner receives the built transport script')
    assert.ok(ownerTable[0].text.includes('__DSH_MULTI_HOST_TRANSPORT__'), 'the injected script sets the transport marker')
    for (const peer of [{ principal: { kind: 'guest' } }, { principal: { kind: 'anonymous' } }, {}]) {
      const table = []
      injection.handler(table, peer)
      assert.equal(table.length, 0, 'non-owner peers receive no transport script')
    }
    const removeProjectMerge = context.ctx.provide('multiHostProjectMerge', { enabled: true })
    const mergeTable = []
    injection.handler(mergeTable, { principal: { kind: 'owner' } })
    assert.deepEqual(
      mergeTable,
      [{ kind: 'script', placement: 'head', text: `globalThis["__DSH_MULTI_HOST_PROJECT_MERGE__"]=true;${scriptText}` }],
      'the project-merge marker is prepended only when the service is present and enabled',
    )
    removeProjectMerge()
    const plainTable = []
    injection.handler(plainTable, { principal: { kind: 'owner' } })
    assert.deepEqual(plainTable, [{ kind: 'script', placement: 'head', text: scriptText }], 'the transport script is injected unchanged without the project-merge service')

    const sessionsResponse = await request(routes, '/api/multi-host-hub/transport/sessions', { method: 'GET' })
    assert.equal(sessionsResponse.status, 200)
    const sessions = await sessionsResponse.json()
    assert.equal(hub.calls.refreshHosts, 1, 'the sessions route refreshes hosts')
    assert.deepEqual(sessions.hosts.map(host => host.id), ['host-a', 'host-b'])
    assert.deepEqual(sessions.hosts[0].items.map(item => item.sessionId), ['a1', 'a2'], 'the configured per-host cap is applied')
    assert.deepEqual(sessions.hosts[1].items.map(item => item.sessionId), ['b1'])
    assert.equal(sessions.hosts[0].error, null)

    assert.equal((await postJson('/api/multi-host-hub/transport/rpc', { hostId: 'host-a', endpoint: 'notallowed/run', args: {} })).status, 400)
    assert.equal(hub.calls.call.length, 0, 'disallowed rpc endpoints never reach the service')
    assert.equal((await postJson('/api/multi-host-hub/transport/rpc', { hostId: 'host-a', endpoint: 'session/../prompt', args: {} })).status, 400)
    assert.equal((await postJson('/api/multi-host-hub/transport/rpc', { hostId: 'host-a', endpoint: 'workspace/list', args: [] })).status, 400)
    assert.equal((await postJson('/api/multi-host-hub/transport/rpc', { hostId: 'host-a', endpoint: '$events/result', args: {} })).status, 400, '$events/result requires a connectionId')
    const allowed = await postJson('/api/multi-host-hub/transport/rpc', { hostId: 'host-a', endpoint: 'workspace/list', args: { request: {} } })
    assert.equal(allowed.status, 200)
    assert.deepEqual(allowed.data, { ok: true, value: { endpoint: 'workspace/list' } })
    assert.equal(hub.calls.call.length, 1)
    assert.equal((await postJson('/api/multi-host-hub/transport/rpc', { hostId: 'host-missing', endpoint: 'workspace/list', args: {} })).status, 404)
    const eventsResult = await postJson('/api/multi-host-hub/transport/rpc', {
      hostId: 'host-a',
      endpoint: '$events/result',
      args: { clientId: 'c1' },
      connectionId: 'ev-1',
    })
    assert.equal(eventsResult.status, 200)
    assert.deepEqual(eventsResult.data, { ok: true, value: { ok: true } })
    assert.equal(hub.calls.eventsResult.length, 1)

    assert.equal((await postStream({ hostId: 'host-a', endpoint: 'notallowed/follow', args: {} })).status, 400)
    assert.equal(hub.calls.openStream.length, 0, 'disallowed stream endpoints never reach the service')
    assert.equal((await postStream({ hostId: 'host-a', endpoint: '$events', args: {} })).status, 400, '$events requires a connectionId')
    assert.equal((await postStream({ hostId: 'host-missing', endpoint: 'session/follow', args: {} })).status, 404)
    const streamResponse = await postStream({ hostId: 'host-a', endpoint: 'session/follow', args: {} })
    assert.equal(streamResponse.status, 200)
    assert.equal(streamResponse.headers.get('content-type'), 'application/x-ndjson; charset=utf-8')
    assert.equal(hub.calls.openStream.length, 1)
    await streamResponse.body.cancel()
    const eventsResponse = await postStream({ hostId: 'host-a', endpoint: '$events', args: {}, connectionId: 'ev-1' })
    assert.equal(eventsResponse.status, 200)
    assert.equal(hub.calls.openEvents.length, 1)
    await eventsResponse.body.cancel()

    const uploadResponse = await requestUrl(
      routes,
      '/api/multi-host-hub/transport/upload?hostId=host-a&sessionId=s1&name=a.txt&mediaType=image%2Fpng',
      { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: 'upload-body' },
    )
    assert.equal(uploadResponse.status, 200)
    assert.equal((await uploadResponse.json()).ok, true)
    assert.equal(hub.calls.upload.length, 1)
    assert.equal(hub.calls.upload[0].sessionId, 's1')
    assert.deepEqual(hub.calls.upload[0].query, { name: 'a.txt', mediaType: 'image/png' })
    assert.equal(await hub.calls.upload[0].body.text(), 'upload-body', 'the upload body reaches the service as a Request')
    assert.equal((await requestUrl(routes, '/api/multi-host-hub/transport/upload?hostId=host-a&sessionId=s1', { method: 'GET' })).status, 405)
    assert.equal((await requestUrl(routes, '/api/multi-host-hub/transport/upload?hostId=host-a&sessionId=s1&name=bad%0Aname', { method: 'POST', body: 'x' })).status, 400)
    assert.equal((await requestUrl(routes, '/api/multi-host-hub/transport/upload?hostId=host-missing&sessionId=s1', { method: 'POST', body: 'x' })).status, 404)
  } finally {
    for (const dispose of disposers.reverse()) await dispose()
  }
})

await test('Transport row reads transport-browser.js at each index injection so a rebuilt script takes effect on the next page load', async () => {
  const tempDir = mkdtempSync(join(pkgDir, '.tmp-transport-'))
  const tempLib = join(tempDir, 'lib')
  cpSync(join(pkgDir, 'lib'), tempLib, { recursive: true })
  try {
    const tempTransport = await import(pathToFileURL(join(tempLib, 'transport-host.js')).href)
    const hub = createFakeHubService({ hosts: [] })
    const context = createHostContext(createCredentials(new Map()))
    context.ctx.provide('multiHostHub', hub.service)
    tempTransport.apply(context.ctx, {})
    try {
      const injection = context.listenerOptions.find(entry => entry.event === 'webserver/index-inject')
      assert.ok(injection, 'the transport row registers the index injection')
      const firstScript = 'globalThis.__DSH_MULTI_HOST_TRANSPORT__=true;globalThis.__FRESH_ONE__=1;'
      writeFileSync(join(tempLib, 'transport-browser.js'), firstScript)
      const firstTable = []
      injection.handler(firstTable, { principal: { kind: 'owner' } })
      assert.deepEqual(firstTable, [{ kind: 'script', placement: 'head', text: firstScript }], 'the first injection reads the current transport script')
      const secondScript = 'globalThis.__DSH_MULTI_HOST_TRANSPORT__=true;globalThis.__FRESH_TWO__=2;'
      writeFileSync(join(tempLib, 'transport-browser.js'), secondScript)
      const secondTable = []
      injection.handler(secondTable, { principal: { kind: 'owner' } })
      assert.deepEqual(secondTable, [{ kind: 'script', placement: 'head', text: secondScript }], 'a rebuilt script is injected on the next page load without re-applying the row')
      writeFileSync(join(tempLib, 'transport-browser.js'), '<script>globalThis.x=1</script>')
      const guardedTable = []
      injection.handler(guardedTable, { principal: { kind: 'owner' } })
      assert.equal(guardedTable.length, 0, 'a script containing a closing script tag is skipped')
      assert.ok(context.warnings.some(warning => warning.includes('contains </script')), 'the closing script tag warning is logged per event')
      rmSync(join(tempLib, 'transport-browser.js'))
      const missingTable = []
      injection.handler(missingTable, { principal: { kind: 'owner' } })
      assert.equal(missingTable.length, 0, 'a missing script pushes nothing')
      assert.ok(context.warnings.some(warning => warning.includes('could not read transport script')), 'a read failure logs the existing warning per event')
      assert.equal(context.listenerOptions.filter(entry => entry.event === 'webserver/index-inject').length, 1, 'the injection listener is registered once at activation')
    } finally {
      for (const dispose of context.disposers.reverse()) await dispose()
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
})

await test('Project-merge row provides the multiHostProjectMerge service', async () => {
  const projectMerge = await import(pathToFileURL(join(pkgDir, 'lib', 'project-merge.js')).href)
  assert.equal(projectMerge.name, 'multi-host-hub-project-merge')
  assert.deepEqual(projectMerge.inject, [])
  assert.equal(typeof projectMerge.apply, 'function')
  const context = createHostContext(createCredentials(new Map()))
  projectMerge.apply(context.ctx)
  assert.deepEqual(context.ctx.get('multiHostProjectMerge'), { enabled: true })
  for (const dispose of context.disposers.reverse()) await dispose()
  assert.equal(context.ctx.get('multiHostProjectMerge'), undefined, 'disposing the row removes the service')
})

await test('Transport row applies the configured session timeout without blocking other hosts', async () => {
  const hub = createFakeHubService({
    hosts: [{ id: 'host-fast', name: 'Fast host' }, { id: 'host-slow', name: 'Slow host' }],
    rows: { 'host-fast': [{ sessionId: 'fast-1' }] },
    remotes: {
      'host-slow': {
        listSessions: signal => new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
        }),
      },
    },
  })
  const context = await createTransportOnlyContext(hub.service, { transportSessionsTimeoutMs: 40 })
  const { routes, disposers } = context
  try {
    const started = Date.now()
    const response = await request(routes, '/api/multi-host-hub/transport/sessions', { method: 'GET' })
    const elapsed = Date.now() - started
    assert.equal(response.status, 200)
    const data = await response.json()
    const fastView = data.hosts.find(host => host.id === 'host-fast')
    const slowView = data.hosts.find(host => host.id === 'host-slow')
    assert.deepEqual(fastView.items.map(item => item.sessionId), ['fast-1'], 'fast host results survive a slow host')
    assert.equal(fastView.error, null)
    assert.equal(slowView.error.code, 'timeout', 'the slow host reports a timeout')
    assert.ok(elapsed < 500, `the configured timeout bounds the response (${elapsed}ms)`)
  } finally {
    for (const dispose of disposers.reverse()) await dispose()
  }
})

await test('Transport row caches sessions, clears the cache, and cancels relay streams on dispose', async () => {
  const hub = createFakeHubService({
    hosts: [{ id: 'host-a', name: 'Host A' }],
    rows: { 'host-a': [{ sessionId: 'a1' }] },
  })
  const context = await createTransportOnlyContext(hub.service, { transportSessionsFreshnessMs: 20 })
  const { routes, disposers } = context
  const postJson = async (path, body) => {
    const response = await request(routes, path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    let data = null
    try { data = await response.json() } catch {}
    return { status: response.status, data }
  }
  const postStream = body => request(routes, '/api/multi-host-hub/transport/stream', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const sessions = () => request(routes, '/api/multi-host-hub/transport/sessions', { method: 'GET' })
  try {
    await sessions()
    assert.equal(hub.calls.listSessions.length, 1)
    await sessions()
    assert.equal(hub.calls.listSessions.length, 1, 'a second sessions request is served from cache')

    assert.equal((await postJson('/api/multi-host-hub/transport/rpc', { hostId: 'host-a', endpoint: 'workspace/list', args: {} })).status, 200)
    await sessions()
    assert.equal(hub.calls.listSessions.length, 1, 'read-only calls keep the cache')

    assert.equal((await postJson('/api/multi-host-hub/transport/rpc', { hostId: 'host-a', endpoint: 'session/prompt', args: {} })).status, 200)
    await new Promise(resolve => setTimeout(resolve, 30))
    await sessions()
    assert.equal(hub.calls.listSessions.length, 2, 'mutating calls clear the sessions cache')

    assert.equal((await postJson('/api/multi-host-hub/transport/rpc', { hostId: 'host-a', endpoint: 'session/updateQueue', args: {} })).status, 200)
    await new Promise(resolve => setTimeout(resolve, 30))
    await sessions()
    assert.equal(hub.calls.listSessions.length, 3, 'queue updates clear the sessions cache')

    assert.equal((await postJson('/api/multi-host-hub/transport/rpc', { hostId: 'host-a', endpoint: 'session/resumeQueue', args: {} })).status, 200)
    await new Promise(resolve => setTimeout(resolve, 30))
    await sessions()
    assert.equal(hub.calls.listSessions.length, 4, 'queue resume clears the sessions cache')

    hub.invalidate()
    await new Promise(resolve => setTimeout(resolve, 30))
    await sessions()
    assert.equal(hub.calls.listSessions.length, 5, 'invalidation clears the sessions cache')

    const streamResponse = await postStream({ hostId: 'host-a', endpoint: 'terminal/attach', args: {}, connectionId: 'c1' })
    assert.equal(streamResponse.status, 200)
    const relayStream = hub.streams.at(-1)
    assert.equal(relayStream.cancelled, false)
    const item = await postJson('/api/multi-host-hub/transport/stream/item', { hostId: 'host-a', connectionId: 'c1', value: { type: 'write', data: 'x' } })
    assert.equal(item.status, 200)
    assert.deepEqual(relayStream.sentItems, [{ type: 'write', data: 'x' }], 'stream items reach the relayed stream')
    const end = await postJson('/api/multi-host-hub/transport/stream/end', { hostId: 'host-a', connectionId: 'c1' })
    assert.equal(end.status, 200)
    assert.equal(relayStream.sentEnds, 1, 'stream ends reach the relayed stream')

    const eventsResponse = await postStream({ hostId: 'host-a', endpoint: '$events', args: {}, connectionId: 'e1' })
    assert.equal(eventsResponse.status, 200)
    const eventsStream = hub.streams.at(-1)
    const eventsItem = await postJson('/api/multi-host-hub/transport/stream/item', { hostId: 'host-a', connectionId: 'e1', value: { type: 'ready' } })
    assert.equal(eventsItem.status, 200, '$events streams are tracked in the relay connection map')
    assert.deepEqual(eventsStream.sentItems, [{ type: 'ready' }])

    const duplicate = await postStream({ hostId: 'host-a', endpoint: 'terminal/attach', args: {}, connectionId: 'c1' })
    assert.equal(duplicate.status, 200)
    assert.equal(relayStream.cancelled, true, 'opening the same connection id cancels the previous stream')
    const duplicateStream = hub.streams.at(-1)

    const cancelled = await postStream({ hostId: 'host-a', endpoint: 'terminal/attach', args: {}, connectionId: 'c2' })
    assert.equal(cancelled.status, 200)
    await cancelled.body.cancel()
    await waitFor(async () => (await postJson('/api/multi-host-hub/transport/stream/item', {
      hostId: 'host-a',
      connectionId: 'c2',
      value: {},
    })).status === 404, 'cancelled relay streams leave the connection map')

    for (const dispose of disposers.reverse()) await dispose()
    assert.equal(eventsStream.cancelled, true, '$events streams are cancelled on dispose')
    assert.equal(duplicateStream.cancelled, true, 'open relay streams are cancelled on dispose')
    assert.equal(routes.size, 0, 'dispose unregisters relay routes')
    assert.equal(hub.listeners.size, 0, 'dispose unsubscribes from hub invalidation')
    hub.invalidate()
  } finally {
    for (const dispose of disposers.reverse()) await dispose()
  }
})

await test('Transport row updates cached session running from relayed status events', async () => {
  const hub = createFakeHubService({
    hosts: [{ id: 'host-a', name: 'Host A' }],
    rows: { 'host-a': [{ sessionId: 'a1', running: false }, { sessionId: 'a2', running: false }] },
  })
  const context = await createTransportOnlyContext(hub.service, { transportSessionsFreshnessMs: 60000 })
  const { routes, disposers } = context
  const sessions = () => request(routes, '/api/multi-host-hub/transport/sessions', { method: 'GET' })
  const postStream = body => request(routes, '/api/multi-host-hub/transport/stream', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  try {
    const initial = await (await sessions()).json()
    assert.equal(initial.hosts[0].items.find(item => item.sessionId === 'a1').running, false)
    assert.equal(hub.calls.listSessions.length, 1)

    const eventsResponse = await postStream({ hostId: 'host-a', endpoint: '$events', args: {}, connectionId: 'ev-status' })
    assert.equal(eventsResponse.status, 200)
    const eventsStream = hub.streams.at(-1)
    eventsStream.emit('item', { type: 'emit', event: 'api-session/status', args: ['a1', true] })
    const updated = await (await sessions()).json()
    assert.equal(updated.hosts[0].items.find(item => item.sessionId === 'a1').running, true, 'relayed status updates the cached running state')
    assert.equal(updated.hosts[0].items.find(item => item.sessionId === 'a2').running, false)
    assert.equal(hub.calls.listSessions.length, 1, 'the updated cache is served without a new host listing')

    eventsStream.emit('item', { type: 'emit', event: 'api-session/status', args: ['a1', true] })
    eventsStream.emit('item', { type: 'emit', event: 'api-session/status', args: ['a2', false] })
    eventsStream.emit('item', { type: 'emit', event: 'api-session/added', args: [{ sessionId: 'a1', running: false }] })
    const unchanged = await (await sessions()).json()
    assert.equal(unchanged.hosts[0].items.find(item => item.sessionId === 'a1').running, true, 'duplicate status events keep the cached running state')
    assert.equal(hub.calls.listSessions.length, 1, 'duplicate status events do not force a new host listing')
    await eventsResponse.body.cancel()
  } finally {
    for (const dispose of disposers.reverse()) await dispose()
  }
})

await test('Transport row preserves relayed running status over an in-flight host listing', async () => {
  let resolveListing
  let listCalls = 0
  const hub = createFakeHubService({
    hosts: [{ id: 'host-a', name: 'Host A' }],
    remotes: {
      'host-a': {
        listSessions: () => {
          listCalls += 1
          if (listCalls === 1) return Promise.resolve([{ sessionId: 'a1', running: false }])
          return new Promise((resolve) => { resolveListing = resolve })
        },
      },
    },
  })
  const context = await createTransportOnlyContext(hub.service, { transportSessionsFreshnessMs: 100 })
  const { routes, disposers } = context
  const sessions = () => request(routes, '/api/multi-host-hub/transport/sessions', { method: 'GET' })
  const postStream = body => request(routes, '/api/multi-host-hub/transport/stream', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  try {
    const first = await (await sessions()).json()
    assert.equal(first.hosts[0].items[0].running, false)
    assert.equal(listCalls, 1)
    const eventsResponse = await postStream({ hostId: 'host-a', endpoint: '$events', args: {}, connectionId: 'ev-race' })
    assert.equal(eventsResponse.status, 200)
    const eventsStream = hub.streams.at(-1)
    await new Promise(resolve => setTimeout(resolve, 130))
    hub.invalidate()
    const stale = await (await sessions()).json()
    assert.equal(stale.hosts[0].items[0].running, false)
    assert.ok(typeof resolveListing === 'function', 'the background listing is in flight')
    assert.equal(listCalls, 2)
    eventsStream.emit('item', { type: 'emit', event: 'api-session/status', args: ['a1', true] })
    resolveListing([{ sessionId: 'a1', running: false }])
    await new Promise(resolve => setTimeout(resolve, 20))
    const afterListing = await (await sessions()).json()
    assert.equal(afterListing.hosts[0].items[0].running, true, 'the in-flight listing does not overwrite the relayed status')
    assert.equal(listCalls, 2, 'the merged cache is served without another listing')
    await eventsResponse.body.cancel()
  } finally {
    for (const dispose of disposers.reverse()) await dispose()
  }
})
await test('Transport row cancels an in-flight stream open after dispose', async () => {
  let resolveOpen
  const opened = createFakeStatusStream()
  const hub = createFakeHubService({
    hosts: [{ id: 'host-a', name: 'Host A' }],
    remotes: {
      'host-a': {
        openStream: () => new Promise((resolve) => { resolveOpen = resolve }),
      },
    },
  })
  const context = await createTransportOnlyContext(hub.service)
  const { routes, disposers } = context
  try {
    const pending = request(routes, '/api/multi-host-hub/transport/stream', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ hostId: 'host-a', endpoint: 'terminal/attach', args: {}, connectionId: 'late' }),
    })
    await waitFor(() => typeof resolveOpen === 'function', 'stream open is pending')
    for (const dispose of disposers.reverse()) await dispose()
    resolveOpen(opened)
    const response = await pending
    assert.equal(response.status, 404)
    assert.equal(opened.cancelled, true, 'a stream opened after dispose is cancelled')
  } finally {
    for (const dispose of disposers.reverse()) await dispose()
  }
})

await test('Transport router composes session lists, routes virtual RPCs, and wraps remote mux streams', async () => {
  const transport = await import(pathToFileURL(join(pkgDir, 'lib', 'transport-router.js')).href)
  assert.equal(transport.virtualSessionId('host-1', 'session-1'), 'mhh:host-1:session-1')
  assert.deepEqual(transport.parseVirtualSessionId('mhh:host-1:session-1'), { hostId: 'host-1', sessionId: 'session-1' })
  assert.equal(transport.parseVirtualSessionId('session-1'), null)
  assert.equal(transport.parseVirtualSessionId('mhh::session-1'), null)
  assert.equal(transport.parseVirtualSessionId('mhh:host-1:'), null)
  assert.equal(transport.parseVirtualSessionId('mhh:host-1:a:b'), null)
  assert.equal(transport.virtualSessionId('', 'session-1'), '')
  assert.equal(transport.virtualSessionId('host-1', 'a:b'), '')
  assert.equal(transport.virtualSessionId('host 1', 'session-1'), '')
  assert.equal(transport.virtualSessionId('host-1', 'session 1'), '')
  assert.equal(transport.virtualSessionId('host-1', 'session\n1'), '')
  assert.equal(transport.virtualSessionId('host-1', 'session\t1'), '')
  assert.equal(transport.virtualSessionId('h'.repeat(201), 'session-1'), '')
  assert.equal(transport.virtualSessionId('host-1', 's'.repeat(257)), '')
  assert.equal(transport.parseVirtualSessionId('mhh:host 1:session-1'), null)
  assert.equal(transport.parseVirtualSessionId('mhh:host-1:session 1'), null)
  assert.equal(transport.parseVirtualSessionId('mhh:host-1:session\u00001'), null)
  assert.equal(transport.parseApiEndpoint('api/session/list'), 'session/list')
  assert.equal(transport.parseApiEndpoint('https://example.test/base/api/foo/bar'), 'foo/bar')
  assert.equal(transport.parseApiEndpoint('https://example.test/other'), null)

  const calls = []
  const encoder = new TextEncoder()
  let sessionsPayload = {
    hosts: [
      {
        id: 'host-1',
        name: 'Host one',
        error: null,
        items: [
          {
            sessionId: 's1',
            updatedAt: 100,
            blank: false,
            parentSessionId: 'p1',
            projections: { values: { title: 'Alpha', subagentCatalog: [{ id: 'child-1', mode: 'one-shot' }] } },
          },
          { sessionId: 's2', updatedAt: 300, blank: true },
          { sessionId: 's3', updatedAt: 200, origin: 'subagent' },
          { sessionId: 's4', updatedAt: 250, origin: 'side' },
          { sessionId: 's5', updatedAt: 50, blank: false },
        ],
      },
      {
        id: 'host-2',
        name: 'Host two',
        error: null,
        items: [{ sessionId: 't1', updatedAt: 400, blank: false }],
      },
    ],
  }
  let sessionsFail = false
  let hubHang = false
  let localListMode = 'ok'
  let localHandler = async (url, init) => {
    let body = null
    if (typeof init?.body === 'string') {
      try {
        body = JSON.parse(init.body)
      } catch {
        body = null
      }
    }
    if (body?.method === 'session/list') {
      if (localListMode === 'reject') throw new Error('local list down')
      if (localListMode === 'text-error') {
        return new Response(new ReadableStream({
          start(controller) {
            controller.error(new Error('local body failed'))
          },
        }), { status: 200 })
      }
      return new Response(JSON.stringify({
        type: 'server-response',
        rpcId: body.rpcId,
        result: { ok: true, value: { items: [{ sessionId: 'local-1', updatedAt: 5 }] } },
      }), { status: 200, headers: { 'content-type': 'application/json', 'x-local': 'kept' } })
    }
    return new Response(JSON.stringify({
      type: 'server-response',
      rpcId: body?.rpcId,
      result: { ok: true, value: { passthrough: true } },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  let hubRpcHandler = async (body) => new Response(JSON.stringify({ ok: true, value: {} }), { status: 200, headers: { 'content-type': 'application/json' } })
  let hubStreamHandler = async (body, init) => new Response('', { status: 200 })
  const fakeFetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    calls.push({ url, init })
    if (url.includes('/transport/sessions')) {
      if (hubHang) {
        return await new Promise((resolve, reject) => {
          const signal = init?.signal
          const abort = () => reject(new DOMException('aborted', 'AbortError'))
          if (signal !== undefined && signal !== null) {
            if (signal.aborted) abort()
            else signal.addEventListener('abort', abort, { once: true })
          }
        })
      }
      if (sessionsFail) return new Response('down', { status: 500 })
      return new Response(JSON.stringify(sessionsPayload), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('/transport/rpc')) return hubRpcHandler(JSON.parse(init.body), init)
    if (url.includes('/transport/stream')) return hubStreamHandler(JSON.parse(init.body), init)
    return localHandler(url, init)
  }
  const wsInstances = []
  class FakeWebSocket {
    constructor(url) {
      this.url = url
      this.readyState = 0
      this.sent = []
      this.listeners = { open: [], message: [], error: [], close: [] }
      this.closed = false
      wsInstances.push(this)
    }
    addEventListener(type, handler) {
      if (this.listeners[type] === undefined) this.listeners[type] = []
      this.listeners[type].push(handler)
    }
    removeEventListener(type, handler) {
      const list = this.listeners[type] ?? []
      const index = list.indexOf(handler)
      if (index !== -1) list.splice(index, 1)
    }
    send(data) { this.sent.push(data) }
    close(code, reason) {
      this.closed = true
      this.closeArgs = [code, reason]
      this.readyState = 3
      this.emit('close', {})
    }
    emit(type, event) {
      for (const handler of [...(this.listeners[type] ?? [])]) handler(event)
    }
  }
  const router = transport.createTransportRouter({ fetch: fakeFetch, WebSocket: FakeWebSocket, baseURI: 'http://local.test/' })

  const listRequest = (rpcId) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId, method: 'session/list', payload: { args: { _request: {} } } }),
  })
  const listResponse = await router.fetch('api/session/list', listRequest('r1'))
  assert.equal(listResponse.status, 200)
  assert.equal(listResponse.headers.get('x-local'), 'kept', 'local response headers survive composition')
  const listData = await listResponse.json()
  assert.equal(listData.rpcId, 'r1')
  const items = listData.result.value.items
  assert.equal(items[0].sessionId, 'local-1', 'local items come first')
  assert.equal(items[1].sessionId, 'mhh:host-2:t1', 'remote items sort by updatedAt across hosts')
  assert.equal(items[2].sessionId, 'mhh:host-1:s2', 'blank sessions are included')
  assert.equal(items[3].sessionId, 'mhh:host-1:s4', 'side sessions are included')
  assert.equal(items[4].sessionId, 'mhh:host-1:s3', 'subagent sessions are included')
  assert.equal(items[5].sessionId, 'mhh:host-1:s1')
  assert.equal(items[5].parentSessionId, 'mhh:host-1:p1', 'parentSessionId is virtualized')
  assert.equal(items[6].sessionId, 'mhh:host-1:s5')
  const alpha = items.find(item => item.sessionId === 'mhh:host-1:s1')
  assert.equal(alpha.projections.values.subagentCatalog[0].id, 'mhh:host-1:child-1', 'subagentCatalog entry ids are virtualized')
  assert.equal(alpha.projections.values.title, 'Alpha', 'other projections survive')

  sessionsFail = true
  const failedList = await router.fetch('api/session/list', listRequest('r2'))
  const failedData = await failedList.json()
  assert.equal(failedList.status, 200)
  assert.equal(failedList.headers.get('x-local'), 'kept')
  assert.deepEqual(failedData.result.value.items.map(item => item.sessionId), ['local-1'], 'hub failure keeps the local session list')
  sessionsFail = false

  const expectedRemoteIds = ['mhh:host-2:t1', 'mhh:host-1:s2', 'mhh:host-1:s4', 'mhh:host-1:s3', 'mhh:host-1:s1', 'mhh:host-1:s5']
  localListMode = 'reject'
  const remoteOnlyList = await router.fetch('api/session/list', listRequest('r-local-reject'))
  assert.equal(remoteOnlyList.status, 200)
  const remoteOnlyData = await remoteOnlyList.json()
  assert.equal(remoteOnlyData.rpcId, 'r-local-reject')
  assert.deepEqual(remoteOnlyData.result.value.items.map(item => item.sessionId), expectedRemoteIds, 'a rejected local fetch returns the remote sessions')
  sessionsFail = true
  await assert.rejects(router.fetch('api/session/list', listRequest('r-both-fail')), 'both local and hub failures reject')
  sessionsFail = false
  localListMode = 'text-error'
  const textErrorList = await router.fetch('api/session/list', listRequest('r-local-body'))
  assert.equal(textErrorList.status, 200)
  const textErrorData = await textErrorList.json()
  assert.deepEqual(textErrorData.result.value.items.map(item => item.sessionId), expectedRemoteIds, 'a local body failure does not return a broken response')
  sessionsFail = true
  await assert.rejects(router.fetch('api/session/list', listRequest('r-both-body-fail')), 'a local body failure and hub failure reject')
  sessionsFail = false
  localListMode = 'ok'
  hubHang = true
  const timeoutRouter = transport.createTransportRouter({
    fetch: fakeFetch,
    WebSocket: FakeWebSocket,
    baseURI: 'http://local.test/',
    sessionsTimeoutMs: 30,
  })
  const timeoutList = await timeoutRouter.fetch('api/session/list', listRequest('r-hub-timeout'))
  const timeoutData = await timeoutList.json()
  assert.equal(timeoutList.status, 200)
  assert.deepEqual(timeoutData.result.value.items.map(item => item.sessionId), ['local-1'], 'a hub timeout keeps the local session list')
  hubHang = false

  const many = Array.from({ length: 600 }, (_, index) => ({ sessionId: `m${index}`, updatedAt: index, blank: false }))
  sessionsPayload = { hosts: [{ id: 'host-1', name: 'Host one', error: null, items: many }] }
  const cappedList = await router.fetch('api/session/list', listRequest('r2b'))
  const cappedData = await cappedList.json()
  assert.equal(cappedData.result.value.items.length, 601, 'every remote session is included without a per-host cap')

  calls.length = 0
  const rpcRequest = (rpcId, method, args, extra = {}) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args }, ...extra }),
  })
  let rpcBodies = []
  hubRpcHandler = async (body) => {
    rpcBodies.push(body)
    return new Response(JSON.stringify({
      ok: true,
      value: {
        sessionId: 'new-raw',
        nested: { agentId: 'a1' },
        list: [{ childSessionId: 'c1' }],
        parentSession: 'p-raw',
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const routed = await router.fetch('api/session/fork', rpcRequest('r3', 'session/fork', {
    request: { sessionId: 'mhh:host-1:s1', parentSessionId: 'mhh:host-1:p1' },
  }))
  const routedData = await routed.json()
  assert.equal(routedData.rpcId, 'r3', 'rpcId is echoed')
  assert.equal(rpcBodies.length, 1)
  assert.equal(rpcBodies[0].hostId, 'host-1')
  assert.equal(rpcBodies[0].endpoint, 'session/fork')
  assert.deepEqual(rpcBodies[0].args, { request: { sessionId: 's1', parentSessionId: 'p1' } }, 'virtual ids become raw ids before leaving the browser')
  assert.equal(routedData.result.ok, true)
  assert.equal(routedData.result.value.sessionId, 'mhh:host-1:new-raw', 'new session ids are virtualized')
  assert.equal(routedData.result.value.nested.agentId, 'mhh:host-1:a1')
  assert.equal(routedData.result.value.list[0].childSessionId, 'mhh:host-1:c1')
  assert.equal(routedData.result.value.parentSession, 'mhh:host-1:p-raw')

  hubRpcHandler = async () => new Response(JSON.stringify({ ok: false, error: { code: 'denied', message: 'no', details: { x: 1 } } }), { status: 200 })
  const denied = await router.fetch('api/session/cancel', rpcRequest('r4', 'session/cancel', { request: { sessionId: 'mhh:host-1:s1' } }))
  const deniedData = await denied.json()
  assert.equal(denied.status, 200)
  assert.equal(deniedData.rpcId, 'r4')
  assert.deepEqual(deniedData.result, { ok: false, error: { code: 'denied', message: 'no', details: { x: 1 } } })

  hubRpcHandler = async () => new Response(JSON.stringify({
    ok: false,
    error: { code: 'denied', message: 'no', details: { sessionId: 's-raw', nested: { agentId: 'a-raw' } } },
  }), { status: 200 })
  const deniedIds = await router.fetch('api/session/fork', rpcRequest('r4b', 'session/fork', { request: { sessionId: 'mhh:host-1:s1' } }))
  const deniedIdsData = await deniedIds.json()
  assert.equal(deniedIdsData.result.error.details.sessionId, 'mhh:host-1:s-raw', 'error details session ids are virtualized')
  assert.equal(deniedIdsData.result.error.details.nested.agentId, 'mhh:host-1:a-raw', 'nested error detail ids are virtualized')

  hubRpcHandler = async () => new Response(JSON.stringify({ ok: false, error: { code: 'storage', detail: 'boom' } }), { status: 500 })
  const carrier = await router.fetch('api/session/cancel', rpcRequest('r5', 'session/cancel', { request: { sessionId: 'mhh:host-1:s1' } }))
  const carrierData = await carrier.json()
  assert.equal(carrierData.rpcId, 'r5')
  assert.equal(carrierData.result.ok, false)
  assert.equal(carrierData.result.error.code, 'storage', 'hub error codes are preserved')
  assert.deepEqual(carrierData.result.error.details, {})

  hubRpcHandler = async () => new Response(JSON.stringify({ ok: false, error: { code: 'auth-failed', detail: 'HTTP 401' } }), { status: 401 })
  const unauthorized = await router.fetch('api/session/cancel', rpcRequest('r5b', 'session/cancel', { request: { sessionId: 'mhh:host-1:s1' } }))
  const unauthorizedData = await unauthorized.json()
  assert.equal(unauthorizedData.result.ok, false)
  assert.equal(unauthorizedData.result.error.code, 'auth-failed', 'auth-failed is not collapsed to mhh/carrier')

  hubRpcHandler = async () => { throw new Error('network down') }
  const down = await router.fetch('api/session/cancel', rpcRequest('r6', 'session/cancel', { request: { sessionId: 'mhh:host-1:s1' } }))
  const downData = await down.json()
  assert.equal(downData.result.ok, false)
  assert.equal(downData.result.error.code, 'mhh/carrier')
  assert.match(downData.result.error.message, /network down/)

  calls.length = 0
  const mixed = await router.fetch('api/session/events', rpcRequest('r7', 'session/events', {
    request: { sessionId: 'mhh:host-1:s1', parentSessionId: 'mhh:host-2:p1' },
  }))
  const mixedData = await mixed.json()
  assert.equal(mixedData.result.ok, false)
  assert.equal(mixedData.result.error.code, 'mhh/mixed-hosts')
  assert.equal(calls.length, 0, 'mixed-host requests never reach the hub or local host')

  const markerKey = '__DSH_MULTI_HOST_PROJECT_MERGE__'
  const previousMarker = globalThis[markerKey]
  globalThis[markerKey] = true
  const mergeRouter = transport.createTransportRouter({ fetch: fakeFetch, WebSocket: FakeWebSocket, baseURI: 'http://local.test/' })
  try {
    rpcBodies = []
    calls.length = 0
    hubRpcHandler = async (body) => {
      rpcBodies.push(body)
      return new Response(JSON.stringify({ ok: true, value: { sessionId: 'created-raw' } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    const crossVirtual = await mergeRouter.fetch('api/session/create', rpcRequest('m1', 'session/create', {
      request: { workspaceId: 'mhh:host-1:w1', sessionId: 'mhh:host-2:s2' },
    }))
    const crossVirtualData = await crossVirtual.json()
    assert.equal(crossVirtualData.result.ok, true)
    assert.equal(rpcBodies.length, 1)
    assert.equal(rpcBodies[0].hostId, 'host-1', 'virtual workspace routes session/create to the workspace host')
    assert.equal(rpcBodies[0].endpoint, 'session/create')
    assert.deepEqual(rpcBodies[0].args, { request: { workspaceId: 'w1' } }, 'foreign-host sessionId is dropped and workspaceId is rewritten raw')
    assert.equal('sessionId' in rpcBodies[0].args.request, false)

    rpcBodies = []
    calls.length = 0
    hubRpcHandler = async (body) => {
      rpcBodies.push(body)
      return new Response(JSON.stringify({ ok: true, value: {} }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    const crossLocal = await mergeRouter.fetch('api/session/create', rpcRequest('m2', 'session/create', {
      request: { workspaceId: 'local-w', sessionId: 'mhh:host-2:s2' },
    }))
    const crossLocalData = await crossLocal.json()
    assert.equal(crossLocalData.result.ok, true)
    assert.equal(rpcBodies.length, 0, 'local raw workspace never reaches the hub')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, 'api/session/create')
    const localCreateBody = JSON.parse(calls[0].init.body)
    assert.equal(localCreateBody.type, 'client-request')
    assert.equal(localCreateBody.rpcId, 'm2')
    assert.equal(localCreateBody.method, 'session/create')
    assert.deepEqual(localCreateBody.payload.args, { request: { workspaceId: 'local-w' } }, 'local fetch body drops the foreign-host sessionId')
    assert.equal('sessionId' in localCreateBody.payload.args.request, false)

    rpcBodies = []
    calls.length = 0
    hubRpcHandler = async (body) => {
      rpcBodies.push(body)
      return new Response(JSON.stringify({ ok: true, value: { sessionId: 'created-raw' } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    const sameHost = await mergeRouter.fetch('api/session/create', rpcRequest('m3', 'session/create', {
      request: { workspaceId: 'mhh:host-1:w1', sessionId: 'mhh:host-1:s1' },
    }))
    const sameHostData = await sameHost.json()
    assert.equal(sameHostData.result.ok, true)
    assert.equal(rpcBodies.length, 1)
    assert.equal(rpcBodies[0].hostId, 'host-1')
    assert.deepEqual(rpcBodies[0].args, { request: { workspaceId: 'w1', sessionId: 's1' } }, 'same-host sessionId is preserved and rewritten raw')
  } finally {
    if (previousMarker === undefined) delete globalThis[markerKey]
    else globalThis[markerKey] = previousMarker
  }

  calls.length = 0
  const localUnary = await router.fetch('api/session/events', rpcRequest('r8', 'session/events', { request: { sessionId: 'local-1' } }))
  const localUnaryData = await localUnary.json()
  assert.equal(localUnaryData.result.value.passthrough, true)
  assert.equal(calls.length, 1, 'local unary calls pass straight through')
  assert.equal(calls[0].url, 'api/session/events')
  calls.length = 0
  const eventsResult = await router.fetch('api/$events/result', rpcRequest('r9', '$events/result', { clientId: 'c', eventId: 'e', outcome: { kind: 'next' } }))
  const eventsResultData = await eventsResult.json()
  assert.equal(eventsResultData.result.value.passthrough, true)
  assert.equal(calls.length, 1, '$events/result stays local')
  calls.length = 0
  const notEnvelope = await router.fetch('api/session/prompt', { method: 'POST', body: 'not json' })
  assert.equal(notEnvelope.status, 200)
  assert.equal(calls.length, 1, 'non client-request bodies pass straight through')

  hubRpcHandler = async () => new Response(JSON.stringify({ ok: true, value: { sessionId: 'mhh:host-1:already' } }), { status: 200 })
  const already = await router.fetch('api/session/events', rpcRequest('r10', 'session/events', { request: { sessionId: 'mhh:host-1:s1' } }))
  const alreadyData = await already.json()
  assert.equal(alreadyData.result.value.sessionId, 'mhh:host-1:already', 'already virtual ids are not prefixed twice')

  rpcBodies = []
  hubRpcHandler = async (body) => {
    rpcBodies.push(body)
    return new Response(JSON.stringify({
      ok: true,
      value: {
        workspaceFileScopeId: 'raw-scope',
        projections: { values: { title: 'Alpha', subagentCatalog: [{ id: 'child-1', mode: 'one-shot' }] } },
        records: [
          { type: 'event', event: { type: 'subagent/catalog', seq: 1, data: {} } },
          { type: 'event', event: { type: 'turn/end', seq: 2, data: {} } },
        ],
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const workspaceRead = await router.fetch('api/workspaceFiles/read', rpcRequest('r11', 'workspaceFiles/read', {
    workspaceFileScopeId: 'mhh:host-1:s1',
    path: 'a.txt',
  }))
  const workspaceData = await workspaceRead.json()
  assert.equal(rpcBodies.length, 1)
  assert.equal(rpcBodies[0].hostId, 'host-1')
  assert.equal(rpcBodies[0].endpoint, 'workspaceFiles/read')
  assert.deepEqual(rpcBodies[0].args, { workspaceFileScopeId: 's1', path: 'a.txt' }, 'workspaceFileScopeId is rewritten to the raw session id')
  assert.equal(workspaceData.result.value.workspaceFileScopeId, 'mhh:host-1:raw-scope', 'workspaceFileScopeId is virtualized in responses')
  assert.equal(workspaceData.result.value.projections.values.subagentCatalog[0].id, 'mhh:host-1:child-1', 'subagentCatalog entries are virtualized in projection responses')
  assert.equal(workspaceData.result.value.projections.values.title, 'Alpha')
  assert.deepEqual(workspaceData.result.value.records.map(record => record.event.type), ['subagent/catalog', 'turn/end'], 'subagent/catalog records are kept')

  hubRpcHandler = async () => new Response(JSON.stringify({
    ok: true,
    value: {
      records: [
        { type: 'event', event: { type: 'subagent/catalog', seq: 1, time: 1, data: { childId: 'child-1', label: 'mhh:host-2:keep' } } },
        { type: 'event', event: { type: 'turn/end', seq: 2, time: 2, data: { sessionId: 's1', jobId: 'job-1' } } },
      ],
      hasMore: false,
      cursor: 2,
    },
  }), { status: 200, headers: { 'content-type': 'application/json' } })
  const eventsRead = await router.fetch('api/session/events', rpcRequest('r12', 'session/events', {
    request: { sessionId: 'mhh:host-1:s1' },
  }))
  const eventsReadData = await eventsRead.json()
  assert.equal(eventsReadData.result.value.records[0].event.data.childId, 'mhh:host-1:child-1', 'subagent/catalog record child ids are virtualized')
  assert.equal(eventsReadData.result.value.records[0].event.data.label, 'mhh:host-2:keep', 'event content is not rewritten')
  assert.deepEqual(eventsReadData.result.value.records[1].event.data, { sessionId: 's1', jobId: 'job-1' }, 'other session event data is not rewritten')

  const plainSocket = router.createWebSocket('https://example.test/other')
  assert.equal(plainSocket, wsInstances[0], 'non-mux sockets are returned directly')
  const socket = router.createWebSocket('http://local.test/api/remote.mux')
  const real = wsInstances[1]
  const messages = []
  let opens = 0
  let errors = 0
  let closes = 0
  socket.addEventListener('message', event => messages.push(JSON.parse(event.data)))
  socket.addEventListener('open', () => { opens += 1 })
  socket.addEventListener('error', () => { errors += 1 })
  socket.addEventListener('close', () => { closes += 1 })
  real.emit('open', {})
  assert.equal(opens, 1, 'real open events are forwarded')
  real.emit('error', {})
  assert.equal(errors, 1, 'real error events are forwarded')

  const localOpen = JSON.stringify({ type: 'open', streamId: 'local-1', endpoint: '$events', payload: { args: {} } })
  const localItem = JSON.stringify({ type: 'item', streamId: 'local-1', value: { type: 'ready' } })
  const localEnd = JSON.stringify({ type: 'end', streamId: 'local-1' })
  const localCancel = JSON.stringify({ type: 'cancel', streamId: 'local-1' })
  for (const frame of [localOpen, localItem, localEnd, localCancel]) socket.send(frame)
  assert.deepEqual(real.sent, [localOpen, localItem, localEnd, localCancel], 'local mux frames pass through unchanged')

  const streamResponse = (parts) => new Response(new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(encoder.encode(part))
      controller.close()
    },
  }), { status: 200, headers: { 'content-type': 'application/x-ndjson' } })
  const snapshotLine = `${JSON.stringify({ type: 'item', value: { type: 'snapshot', header: { id: 's1', parentSession: 'p1' }, cursor: 0, records: [], hasMore: false, projections: {} } })}\n`
  const eventLine = `${JSON.stringify({ type: 'item', value: { type: 'event', event: { type: 'turn/end', seq: 1, time: 1, data: {} } } })}\n`
  const endLine = `${JSON.stringify({ type: 'end' })}\n`
  const full = snapshotLine + eventLine + endLine
  const hubStreamCalls = []
  hubStreamHandler = async (body, init) => {
    hubStreamCalls.push({ body, init })
    return streamResponse([full.slice(0, 17), full.slice(17, 73), full.slice(73, 140), full.slice(140)])
  }
  socket.send(JSON.stringify({
    type: 'open',
    streamId: 'rem-1',
    endpoint: 'session/follow',
    payload: { args: { request: { address: { kind: 'session', sessionId: 'mhh:host-1:s1' }, activate: true, assistantStream: true } } },
  }))
  await waitFor(() => messages.some(message => message.streamId === 'rem-1' && message.type === 'end'), 'remote stream end frame is synthesized')
  assert.equal(hubStreamCalls.length, 1)
  assert.match(hubStreamCalls[0].body.connectionId, /^mhh-stream-/)
  assert.deepEqual(hubStreamCalls[0].body, {
    hostId: 'host-1',
    endpoint: 'session/follow',
    args: { request: { address: { kind: 'session', sessionId: 's1' }, activate: true, assistantStream: true } },
    connectionId: hubStreamCalls[0].body.connectionId,
  })
  const remoteFrames = messages.filter(message => message.streamId === 'rem-1')
  assert.equal(remoteFrames[0].type, 'item')
  assert.equal(remoteFrames[0].value.type, 'snapshot')
  assert.equal(remoteFrames[0].value.header.id, 'mhh:host-1:s1', 'snapshot header id is virtualized')
  assert.equal(remoteFrames[0].value.header.parentSession, 'mhh:host-1:p1', 'snapshot parentSession is virtualized')
  assert.equal(remoteFrames[1].value.type, 'event')
  assert.equal(remoteFrames[2].type, 'end')
  assert.ok(!real.sent.some(frame => frame.includes('rem-1')), 'remote open frames never reach the real mux')
  const sentBeforeFinishedCancel = real.sent.length
  socket.send(JSON.stringify({ type: 'cancel', streamId: 'rem-1' }))
  assert.equal(real.sent.length, sentBeforeFinishedCancel + 1, 'finished remote streams release their stream id')

  hubStreamHandler = async (body, init) => {
    hubStreamCalls.push({ body, init })
    const catSnapshot = JSON.stringify({
      type: 'item',
      value: {
        type: 'snapshot',
        header: { id: 's1' },
        cursor: 0,
        records: [
          { type: 'event', event: { type: 'subagent/catalog', seq: 1, data: {} } },
          { type: 'event', event: { type: 'turn/end', seq: 2, data: {} } },
        ],
        hasMore: false,
        projections: { values: { title: 'Alpha', subagentCatalog: [{ id: 'child-1', mode: 'one-shot' }] } },
      },
    })
    return streamResponse([`${catSnapshot}\n`, endLine])
  }
  socket.send(JSON.stringify({
    type: 'open',
    streamId: 'rem-cat',
    endpoint: 'session/follow',
    payload: { args: { request: { address: { kind: 'session', sessionId: 'mhh:host-1:s1' } } } },
  }))
  await waitFor(() => messages.some(message => message.streamId === 'rem-cat' && message.type === 'end'), 'snapshot stripping stream ends')
  const catFrame = messages.find(message => message.streamId === 'rem-cat' && message.type === 'item')
  assert.equal(catFrame.value.projections.values.subagentCatalog[0].id, 'mhh:host-1:child-1', 'subagentCatalog entries are virtualized in follow snapshots')
  assert.equal(catFrame.value.projections.values.title, 'Alpha')
  assert.deepEqual(catFrame.value.records.map(record => record.event.type), ['subagent/catalog', 'turn/end'], 'subagent/catalog records are kept in follow snapshots')

  hubStreamHandler = async (body, init) => {
    hubStreamCalls.push({ body, init })
    const catalogEvent = JSON.stringify({
      type: 'item',
      value: { type: 'event', event: { type: 'subagent/catalog', seq: 1, time: 1, data: { childId: 'child-1', label: 'mhh:host-2:label' } } },
    })
    const turnEvent = JSON.stringify({
      type: 'item',
      value: {
        type: 'event',
        event: { type: 'turn/end', seq: 2, time: 2, data: { sessionId: 's1', subagentCatalog: [{ id: 'child-2' }] } },
      },
    })
    return streamResponse([`${catalogEvent}\n`, `${turnEvent}\n`, endLine])
  }
  socket.send(JSON.stringify({
    type: 'open',
    streamId: 'rem-event-cat',
    endpoint: 'session/follow',
    payload: { args: { request: { address: { kind: 'session', sessionId: 'mhh:host-1:s1' } } } },
  }))
  await waitFor(() => messages.some(message => message.streamId === 'rem-event-cat' && message.type === 'end'), 'event stripping stream ends')
  const eventCatFrames = messages.filter(message => message.streamId === 'rem-event-cat' && message.type === 'item')
  assert.equal(eventCatFrames.length, 2, 'subagent/catalog follow events are kept')
  assert.equal(eventCatFrames[0].value.type, 'event')
  assert.equal(eventCatFrames[0].value.event.type, 'subagent/catalog')
  assert.equal(eventCatFrames[0].value.event.data.childId, 'mhh:host-1:child-1', 'subagent/catalog childId is virtualized in live follow events')
  assert.equal(eventCatFrames[0].value.event.data.label, 'mhh:host-2:label', 'event content is not rewritten')
  assert.equal(eventCatFrames[1].value.event.type, 'turn/end')
  assert.deepEqual(
    eventCatFrames[1].value.event.data,
    { sessionId: 's1', subagentCatalog: [{ id: 'child-2' }] },
    'other event data is not rewritten',
  )

  hubStreamHandler = async (body, init) => {
    hubStreamCalls.push({ body, init })
    const errorFull = `${snapshotLine}${JSON.stringify({ type: 'error', error: { code: 'boom', message: 'bad stream', details: { reason: 'x', sessionId: 's-raw' } } })}\n`
    return streamResponse([errorFull.slice(0, 40), errorFull.slice(40)])
  }
  socket.send(JSON.stringify({
    type: 'open',
    streamId: 'rem-2',
    endpoint: 'session/follow',
    payload: { args: { request: { address: { kind: 'session', sessionId: 'mhh:host-1:s1' } } } },
  }))
  await waitFor(() => messages.some(message => message.streamId === 'rem-2' && message.type === 'error'), 'remote stream error frame is forwarded')
  const errorFrame = messages.find(message => message.streamId === 'rem-2' && message.type === 'error')
  assert.deepEqual(errorFrame.error, { code: 'boom', message: 'bad stream', details: { reason: 'x', sessionId: 'mhh:host-1:s-raw' } }, 'stream error details are virtualized')
  assert.ok(!messages.some(message => message.streamId === 'rem-2' && message.type === 'end'), 'an error frame is terminal')

  const beforeMixed = hubStreamCalls.length
  socket.send(JSON.stringify({
    type: 'open',
    streamId: 'rem-3',
    endpoint: 'session/follow',
    payload: { args: { request: { sessionId: 'mhh:host-1:s1', parentSessionId: 'mhh:host-2:p1' } } },
  }))
  await waitFor(() => messages.some(message => message.streamId === 'rem-3' && message.type === 'error'), 'mixed-host stream open fails')
  assert.equal(messages.find(message => message.streamId === 'rem-3').error.code, 'mhh/mixed-hosts')
  assert.equal(hubStreamCalls.length, beforeMixed, 'mixed-host stream opens do not reach the hub')

  const hangingStream = (init) => {
    let aborted = false
    const response = new Response(new ReadableStream({
      start(controller) {
        const signal = init?.signal
        if (signal !== undefined && signal !== null) {
          signal.addEventListener('abort', () => {
            aborted = true
            try { controller.error(new DOMException('aborted', 'AbortError')) } catch {}
          }, { once: true })
        }
      },
    }), { status: 200, headers: { 'content-type': 'application/x-ndjson' } })
    return { response, isAborted: () => aborted }
  }
  let hanging = null
  hubStreamHandler = async (body, init) => {
    hubStreamCalls.push({ body, init })
    hanging = hangingStream(init)
    return hanging.response
  }
  const sentBeforeRemoteUplink = real.sent.length
  socket.send(JSON.stringify({
    type: 'open',
    streamId: 'rem-4',
    endpoint: 'session/follow',
    payload: { args: { request: { address: { kind: 'session', sessionId: 'mhh:host-1:s1' } } } },
  }))
  await waitFor(() => hanging !== null, 'hanging remote stream opens')
  socket.send(JSON.stringify({ type: 'item', streamId: 'rem-4', value: { uplink: true } }))
  socket.send(JSON.stringify({ type: 'end', streamId: 'rem-4' }))
  assert.equal(real.sent.length, sentBeforeRemoteUplink, 'remote uplink frames are ignored')
  socket.send(JSON.stringify({ type: 'cancel', streamId: 'rem-4' }))
  await waitFor(() => hanging.isAborted(), 'remote stream cancel aborts the hub fetch')
  assert.equal(real.sent.length, sentBeforeRemoteUplink, 'remote cancel frames are not forwarded')

  hubStreamHandler = async () => new Response('down', { status: 503 })
  socket.send(JSON.stringify({
    type: 'open',
    streamId: 'rem-503',
    endpoint: 'session/follow',
    payload: { args: { request: { address: { kind: 'session', sessionId: 'mhh:host-1:s1' } } } },
  }))
  await waitFor(() => messages.some(message => message.streamId === 'rem-503' && message.type === 'end'), '5xx stream failures end for supervisor retry')
  assert.ok(!messages.some(message => message.streamId === 'rem-503' && message.type === 'error'), '5xx stream failures do not surface as errors')

  hubStreamHandler = async () => new Response(JSON.stringify({ error: { code: 'not-found', detail: 'no session' } }), {
    status: 404,
    headers: { 'content-type': 'application/json' },
  })
  socket.send(JSON.stringify({
    type: 'open',
    streamId: 'rem-404',
    endpoint: 'session/follow',
    payload: { args: { request: { address: { kind: 'session', sessionId: 'mhh:host-1:s1' } } } },
  }))
  await waitFor(() => messages.some(message => message.streamId === 'rem-404' && message.type === 'error'), '4xx stream failures surface as errors')
  const notFoundFrame = messages.find(message => message.streamId === 'rem-404' && message.type === 'error')
  assert.equal(notFoundFrame.error.code, 'not-found')
  assert.ok(!messages.some(message => message.streamId === 'rem-404' && message.type === 'end'), '4xx stream failures are terminal errors')

  hubStreamHandler = async () => { throw new Error('network down') }
  socket.send(JSON.stringify({
    type: 'open',
    streamId: 'rem-net',
    endpoint: 'session/follow',
    payload: { args: { request: { address: { kind: 'session', sessionId: 'mhh:host-1:s1' } } } },
  }))
  await waitFor(() => messages.some(message => message.streamId === 'rem-net' && message.type === 'end'), 'hub fetch failures end for supervisor retry')
  assert.ok(!messages.some(message => message.streamId === 'rem-net' && message.type === 'error'), 'hub fetch failures do not surface as errors')

  let hangingClose = null
  hubStreamHandler = async (body, init) => {
    hubStreamCalls.push({ body, init })
    hangingClose = hangingStream(init)
    return hangingClose.response
  }
  socket.send(JSON.stringify({
    type: 'open',
    streamId: 'rem-5',
    endpoint: 'session/follow',
    payload: { args: { request: { address: { kind: 'session', sessionId: 'mhh:host-1:s1' } } } },
  }))
  await waitFor(() => hangingClose !== null, 'second hanging remote stream opens')
  real.emit('close', {})
  await waitFor(() => hangingClose.isAborted(), 'real socket close aborts remote fetches')
  assert.equal(closes, 1, 'real close events are forwarded')

  const savedTransport = globalThis.__DSH_TRANSPORT__
  const savedTransportMarker = globalThis.__DSH_MULTI_HOST_TRANSPORT__
  const savedFileUpload = globalThis.__DSH_FILE_UPLOAD__
  try {
    delete globalThis.__DSH_TRANSPORT__
    delete globalThis.__DSH_MULTI_HOST_TRANSPORT__
    delete globalThis.__DSH_FILE_UPLOAD__
    const installed = transport.installTransport({ fetch: fakeFetch, WebSocket: FakeWebSocket, baseURI: 'http://local.test/' })
    assert.ok(installed !== null)
    assert.equal(typeof globalThis.__DSH_TRANSPORT__.fetch, 'function')
    assert.equal(typeof globalThis.__DSH_TRANSPORT__.createWebSocket, 'function')
    assert.equal(typeof globalThis.__DSH_FILE_UPLOAD__.fetch, 'function', 'installTransport installs the upload hook')
    assert.equal(globalThis.__DSH_MULTI_HOST_TRANSPORT__, true, 'installTransport marks the transport as installed')
    const first = globalThis.__DSH_TRANSPORT__
    const again = transport.installTransport({ fetch: fakeFetch, baseURI: 'http://local.test/' })
    assert.equal(again, null, 'installTransport is idempotent')
    assert.equal(globalThis.__DSH_TRANSPORT__, first, 'an existing transport is not replaced')
    delete globalThis.__DSH_TRANSPORT__
    delete globalThis.__DSH_MULTI_HOST_TRANSPORT__
    const existingUpload = { fetch: () => Promise.resolve(new Response('existing')) }
    globalThis.__DSH_FILE_UPLOAD__ = existingUpload
    const withExistingUpload = transport.installTransport({ fetch: fakeFetch, baseURI: 'http://local.test/' })
    assert.ok(withExistingUpload !== null)
    assert.equal(globalThis.__DSH_FILE_UPLOAD__, existingUpload, 'an existing upload hook is preserved')
    globalThis.__DSH_TRANSPORT__ = { marker: true }
    delete globalThis.__DSH_MULTI_HOST_TRANSPORT__
    const preserved = transport.installTransport({ fetch: fakeFetch })
    assert.equal(preserved, null)
    assert.deepEqual(globalThis.__DSH_TRANSPORT__, { marker: true }, 'existing transport objects are preserved')
    assert.equal(globalThis.__DSH_MULTI_HOST_TRANSPORT__, undefined, 'the marker is not set when another transport already exists')
  } finally {
    if (savedTransport === undefined) delete globalThis.__DSH_TRANSPORT__
    else globalThis.__DSH_TRANSPORT__ = savedTransport
    if (savedTransportMarker === undefined) delete globalThis.__DSH_MULTI_HOST_TRANSPORT__
    else globalThis.__DSH_MULTI_HOST_TRANSPORT__ = savedTransportMarker
    if (savedFileUpload === undefined) delete globalThis.__DSH_FILE_UPLOAD__
    else globalThis.__DSH_FILE_UPLOAD__ = savedFileUpload
  }

  const savedDocument = globalThis.document
  try {
    const dynamicUrls = []
    const dynamicFetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      dynamicUrls.push(url)
      let body = null
      if (typeof init?.body === 'string') {
        try { body = JSON.parse(init.body) } catch { body = null }
      }
      if (url.includes('/transport/sessions')) {
        return new Response(JSON.stringify({ hosts: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({
        type: 'server-response',
        rpcId: body?.rpcId,
        result: { ok: true, value: { items: [] } },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    globalThis.document = { baseURI: 'http://first.test/app/' }
    const dynamicRouter = transport.createTransportRouter({ fetch: dynamicFetch, WebSocket: FakeWebSocket })
    await dynamicRouter.fetch('api/session/list', listRequest('dyn1'))
    globalThis.document = { baseURI: 'http://second.test/sub/' }
    await dynamicRouter.fetch('api/session/list', listRequest('dyn2'))
    const hubUrls = dynamicUrls.filter(url => url.includes('/transport/sessions'))
    assert.deepEqual(hubUrls, [
      'http://first.test/api/multi-host-hub/transport/sessions',
      'http://second.test/api/multi-host-hub/transport/sessions',
    ], 'hub URLs follow the current document.baseURI')
    const plainRelative = dynamicRouter.createWebSocket('remote.mux')
    assert.equal(plainRelative, wsInstances.at(-1), 'a relative non-mux socket is returned as created')
    globalThis.document = { baseURI: 'http://second.test/api/' }
    const muxRelative = dynamicRouter.createWebSocket('remote.mux')
    assert.notEqual(muxRelative, wsInstances.at(-1), 'a relative mux socket is wrapped using the current document.baseURI')
    dynamicUrls.length = 0
    const optionRouter = transport.createTransportRouter({ fetch: dynamicFetch, WebSocket: FakeWebSocket, baseURI: 'http://option.test/' })
    await optionRouter.fetch('api/session/list', listRequest('dyn3'))
    assert.ok(dynamicUrls.some(url => url.startsWith('http://option.test/api/multi-host-hub/transport/sessions')), 'the baseURI option takes precedence over document.baseURI')
  } finally {
    if (savedDocument === undefined) delete globalThis.document
    else globalThis.document = savedDocument
  }

  const script = readFileSync(join(pkgDir, 'lib', 'transport-browser.js'), 'utf8')
  assert.ok(!script.includes('</script'), 'browser script contains no closing script tag')
  const sandbox = {
    window: {},
    document: { baseURI: 'https://example.test/' },
    console,
    URL,
    TextEncoder,
    TextDecoder,
    Response,
    Headers,
    Request,
    AbortController,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    fetch: fakeFetch,
    WebSocket: FakeWebSocket,
  }
  vm.runInNewContext(script, sandbox, { filename: 'transport-browser.js' })
  assert.ok(sandbox.__DSH_TRANSPORT__, 'browser script installs __DSH_TRANSPORT__')
  assert.equal(sandbox.__DSH_MULTI_HOST_TRANSPORT__, true, 'browser script sets the installed marker')
  assert.equal(typeof sandbox.__DSH_TRANSPORT__.fetch, 'function')
  assert.equal(typeof sandbox.__DSH_TRANSPORT__.createWebSocket, 'function')
  assert.equal(typeof sandbox.__DSH_FILE_UPLOAD__.fetch, 'function', 'browser script installs the upload hook')
})

await test('Transport router retries failed session lists and keeps remote sessions on local errors', async () => {
  const transport = await import(pathToFileURL(join(pkgDir, 'lib', 'transport-router.js')).href)
  let hubCalls = 0
  let hubHandler = async () => new Response('down', { status: 500 })
  let localMode = 'ok'
  const localItems = [{ sessionId: 'local-1', updatedAt: 5 }]
  const fakeFetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url.includes('/transport/sessions')) {
      hubCalls += 1
      return hubHandler()
    }
    if (url.includes('/api/multi-host-hub/')) {
      return new Response(JSON.stringify({ hosts: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null
    if (localMode === 'error') return new Response('local down', { status: 500 })
    return new Response(JSON.stringify({
      type: 'server-response',
      rpcId: body?.rpcId,
      result: { ok: true, value: { items: localItems } },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  class FakeWebSocket {
    constructor(url) {
      this.url = url
      this.readyState = 0
      this.sent = []
      this.listeners = { open: [], message: [], error: [], close: [] }
      this.closed = false
    }
    addEventListener(type, handler) {
      if (this.listeners[type] === undefined) this.listeners[type] = []
      this.listeners[type].push(handler)
    }
    removeEventListener(type, handler) {
      const list = this.listeners[type] ?? []
      const index = list.indexOf(handler)
      if (index !== -1) list.splice(index, 1)
    }
    send(data) { this.sent.push(data) }
    close() {
      this.closed = true
      this.readyState = 3
      this.emit('close', {})
    }
    emit(type, event) {
      for (const handler of [...(this.listeners[type] ?? [])]) handler(event)
    }
  }
  const router = transport.createTransportRouter({
    fetch: fakeFetch,
    WebSocket: FakeWebSocket,
    baseURI: 'http://local.test/',
    sessionsTimeoutMs: 400,
    eventsRetryMs: 20,
    eventsRetryMaxMs: 80,
  })
  const listRequest = (rpcId) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId, method: 'session/list', payload: { args: { _request: {} } } }),
  })
  const remoteHost = (items, error = null) => new Response(JSON.stringify({
    hosts: [{ id: 'host-1', name: 'Host 1', error, items }],
  }), { status: 200, headers: { 'content-type': 'application/json' } })
  const completeItems = [{ sessionId: 'r1', updatedAt: 100, blank: false, running: false, agentAvailable: true }]

  let failFirstHost = true
  hubHandler = async () => {
    if (failFirstHost) {
      failFirstHost = false
      return remoteHost([], { code: 'timeout', detail: '' })
    }
    return remoteHost(completeItems)
  }
  const retried = await router.fetch('api/session/list', listRequest('retry'))
  const retriedData = await retried.json()
  assert.equal(retried.status, 200)
  assert.deepEqual(retriedData.result.value.items.map(item => item.sessionId), ['local-1', 'mhh:host-1:r1'], 'a transient host failure is retried before the response')
  assert.ok(hubCalls >= 2, 'the failed host list was fetched again')

  localMode = 'error'
  hubHandler = async () => remoteHost(completeItems)
  const localFailed = await router.fetch('api/session/list', listRequest('local-error'))
  assert.equal(localFailed.status, 200)
  const localFailedData = await localFailed.json()
  assert.deepEqual(localFailedData.result.value.items.map(item => item.sessionId), ['mhh:host-1:r1'], 'a failed local list still returns remote sessions')

  localMode = 'ok'
  hubHandler = async () => remoteHost([{ sessionId: 'stale-1', updatedAt: 50 }], { code: 'timeout', detail: '' })
  const callsBeforeStale = hubCalls
  const stale = await router.fetch('api/session/list', listRequest('stale'))
  const staleData = await stale.json()
  assert.deepEqual(staleData.result.value.items.map(item => item.sessionId), ['local-1', 'mhh:host-1:stale-1'], 'host errors keep the items returned by the hub')
  assert.equal(hubCalls - callsBeforeStale, 1, 'stale items are returned immediately without retrying the hub')
})

await test('Transport router repairs missed remote sessions through synthetic api-session/added events', async () => {
  const transport = await import(pathToFileURL(join(pkgDir, 'lib', 'transport-router.js')).href)
  let hubHandler = async () => new Response('down', { status: 500 })
  const fakeFetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url.includes('/api/multi-host-hub/transport/sessions')) return hubHandler()
    if (url.includes('/api/multi-host-hub/hosts')) {
      return new Response(JSON.stringify({ hosts: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null
    return new Response(JSON.stringify({
      type: 'server-response',
      rpcId: body?.rpcId,
      result: { ok: true, value: { items: [{ sessionId: 'local-1', updatedAt: 5 }] } },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const wsInstances = []
  class FakeWebSocket {
    constructor(url) {
      this.url = url
      this.readyState = 0
      this.sent = []
      this.listeners = { open: [], message: [], error: [], close: [] }
      this.closed = false
      wsInstances.push(this)
    }
    addEventListener(type, handler) {
      if (this.listeners[type] === undefined) this.listeners[type] = []
      this.listeners[type].push(handler)
    }
    removeEventListener(type, handler) {
      const list = this.listeners[type] ?? []
      const index = list.indexOf(handler)
      if (index !== -1) list.splice(index, 1)
    }
    send(data) { this.sent.push(data) }
    close() {
      this.closed = true
      this.readyState = 3
      this.emit('close', {})
    }
    emit(type, event) {
      for (const handler of [...(this.listeners[type] ?? [])]) handler(event)
    }
  }
  const router = transport.createTransportRouter({
    fetch: fakeFetch,
    WebSocket: FakeWebSocket,
    baseURI: 'http://local.test/',
    sessionsTimeoutMs: 400,
    eventsRetryMs: 20,
    eventsRetryMaxMs: 80,
  })
  const mux = router.createWebSocket('http://local.test/api/remote.mux')
  const real = wsInstances.at(-1)
  const received = []
  mux.addEventListener('message', (event) => {
    try { received.push(JSON.parse(event.data)) } catch {}
  })
  mux.send(JSON.stringify({ type: 'open', streamId: 'events-local', endpoint: '$events', payload: { args: {} } }))
  real.emit('message', { data: JSON.stringify({ type: 'item', streamId: 'events-local', value: { type: 'ready', clientId: 'local-client', host: { home: '/home/local' } } }) })
  const listRequest = (rpcId) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId, method: 'session/list', payload: { args: { _request: {} } } }),
  })
  const remoteHost = (items, error = null) => new Response(JSON.stringify({
    hosts: [{ id: 'host-1', name: 'Host 1', error, items }],
  }), { status: 200, headers: { 'content-type': 'application/json' } })
  const syntheticIds = () => received
    .filter(frame => frame?.streamId === 'events-local' && frame?.value?.type === 'emit' && frame?.value?.event === 'api-session/added')
    .map(frame => frame.value.args[0].sessionId)
  try {
    hubHandler = async () => remoteHost([
      { sessionId: 's1', updatedAt: 100, blank: false, running: false, agentAvailable: true },
    ], { code: 'timeout', detail: '' })
    const first = await router.fetch('api/session/list', listRequest('stale'))
    const firstData = await first.json()
    assert.deepEqual(firstData.result.value.items.map(item => item.sessionId), ['local-1', 'mhh:host-1:s1'])
    hubHandler = async () => remoteHost([
      { sessionId: 's1', updatedAt: 100, blank: false, running: false, agentAvailable: true },
      { sessionId: 's2', updatedAt: 200, blank: false, running: false, agentAvailable: true, parentSessionId: 'p1' },
    ])
    const added = await waitFor(() => received
      .map(frame => frame?.value)
      .find(value => value?.type === 'emit' && value.event === 'api-session/added' && value.args?.[0]?.sessionId === 'mhh:host-1:s2'), 'synthetic api-session/added for the missed session')
    assert.equal(added.event, 'api-session/added')
    assert.deepEqual(added.args, [{
      sessionId: 'mhh:host-1:s2',
      updatedAt: 200,
      blank: false,
      running: false,
      agentAvailable: true,
      parentSessionId: 'mhh:host-1:p1',
    }], 'the synthetic summary is virtualized')
    assert.deepEqual(syntheticIds(), ['mhh:host-1:s2'], 'already delivered sessions are not re-emitted')
    const eventFrame = received.find(frame => frame?.streamId === 'events-local' && frame?.value?.event === 'api-session/added')
    assert.deepEqual(Object.keys(eventFrame.value).sort(), ['args', 'event', 'type'], 'the synthetic frame matches the DSH emit wire shape')

    const beforeFailure = syntheticIds().length
    hubHandler = async () => new Response('down', { status: 500 })
    const failed = await router.fetch('api/session/list', listRequest('down'))
    const failedData = await failed.json()
    assert.deepEqual(failedData.result.value.items.map(item => item.sessionId), ['local-1'], 'a failed hub fetch keeps the local list')
    hubHandler = async () => remoteHost([
      { sessionId: 's1', updatedAt: 100, blank: false, running: false, agentAvailable: true },
      { sessionId: 's2', updatedAt: 200, blank: false, running: false, agentAvailable: true, parentSessionId: 'p1' },
      { sessionId: 's3', updatedAt: 300, blank: false, running: false, agentAvailable: true },
    ])
    const repaired = await waitFor(() => received
      .map(frame => frame?.value)
      .find(value => value?.type === 'emit' && value.event === 'api-session/added' && value.args?.[0]?.sessionId === 'mhh:host-1:s3'), 'synthetic api-session/added after a failed hub fetch')
    assert.equal(repaired.event, 'api-session/added')
    assert.deepEqual(syntheticIds().slice(beforeFailure).sort(), ['mhh:host-1:s1', 'mhh:host-1:s2', 'mhh:host-1:s3'], 'the failed response is repaired with every missing remote session')
  } finally {
    mux.close()
  }
})

await test('Transport router repairs sessions from stale host responses with error null', async () => {
  const transport = await import(pathToFileURL(join(pkgDir, 'lib', 'transport-router.js')).href)
  let hubCalls = 0
  let hubHandler = async () => new Response('down', { status: 500 })
  const fakeFetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url.includes('/api/multi-host-hub/transport/sessions')) {
      hubCalls += 1
      return hubHandler()
    }
    if (url.includes('/api/multi-host-hub/hosts')) {
      return new Response(JSON.stringify({ hosts: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null
    return new Response(JSON.stringify({
      type: 'server-response',
      rpcId: body?.rpcId,
      result: { ok: true, value: { items: [{ sessionId: 'local-1', updatedAt: 5 }] } },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const wsInstances = []
  class FakeWebSocket {
    constructor(url) {
      this.url = url
      this.readyState = 0
      this.sent = []
      this.listeners = { open: [], message: [], error: [], close: [] }
      this.closed = false
      wsInstances.push(this)
    }
    addEventListener(type, handler) {
      if (this.listeners[type] === undefined) this.listeners[type] = []
      this.listeners[type].push(handler)
    }
    removeEventListener(type, handler) {
      const list = this.listeners[type] ?? []
      const index = list.indexOf(handler)
      if (index !== -1) list.splice(index, 1)
    }
    send(data) { this.sent.push(data) }
    close() {
      this.closed = true
      this.readyState = 3
      this.emit('close', {})
    }
    emit(type, event) {
      for (const handler of [...(this.listeners[type] ?? [])]) handler(event)
    }
  }
  const router = transport.createTransportRouter({
    fetch: fakeFetch,
    WebSocket: FakeWebSocket,
    baseURI: 'http://local.test/',
    sessionsTimeoutMs: 400,
    eventsRetryMs: 20,
    eventsRetryMaxMs: 80,
  })
  const mux = router.createWebSocket('http://local.test/api/remote.mux')
  const real = wsInstances.at(-1)
  const received = []
  mux.addEventListener('message', (event) => {
    try { received.push(JSON.parse(event.data)) } catch {}
  })
  mux.send(JSON.stringify({ type: 'open', streamId: 'events-stale', endpoint: '$events', payload: { args: {} } }))
  real.emit('message', { data: JSON.stringify({ type: 'item', streamId: 'events-stale', value: { type: 'ready', clientId: 'local-client', host: { home: '/home/local' } } }) })
  const listRequest = (rpcId) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId, method: 'session/list', payload: { args: { _request: {} } } }),
  })
  const remoteHost = (items, stale) => new Response(JSON.stringify({
    hosts: [{ id: 'host-1', name: 'Host 1', error: null, ...(stale ? { stale: true } : {}), items }],
  }), { status: 200, headers: { 'content-type': 'application/json' } })
  const syntheticIds = () => received
    .filter(frame => frame?.streamId === 'events-stale' && frame?.value?.type === 'emit' && frame?.value?.event === 'api-session/added')
    .map(frame => frame.value.args[0].sessionId)
  try {
    hubHandler = async () => remoteHost([
      { sessionId: 's1', updatedAt: 100, blank: false, running: false, agentAvailable: true },
    ], true)
    const first = await router.fetch('api/session/list', listRequest('stale'))
    const firstData = await first.json()
    assert.deepEqual(firstData.result.value.items.map(item => item.sessionId), ['local-1', 'mhh:host-1:s1'], 'stale host items are returned immediately')
    assert.equal(hubCalls, 1, 'stale host items are not retried in the same request')

    hubHandler = async () => remoteHost([
      { sessionId: 's1', updatedAt: 100, blank: false, running: false, agentAvailable: true },
      { sessionId: 's2', updatedAt: 200, blank: false, running: false, agentAvailable: true },
    ])
    const added = await waitFor(() => received
      .map(frame => frame?.value)
      .find(value => value?.type === 'emit' && value.event === 'api-session/added' && value.args?.[0]?.sessionId === 'mhh:host-1:s2'), 'stale host recovery emits the new session')
    assert.equal(added.event, 'api-session/added')
    assert.deepEqual(added.args[0], { sessionId: 'mhh:host-1:s2', updatedAt: 200, blank: false, running: false, agentAvailable: true })
    assert.deepEqual(syntheticIds(), ['mhh:host-1:s2'], 'already delivered sessions are not re-emitted')
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal(hubCalls, 2, 'fresh cached items complete recovery without further fetches')
  } finally {
    mux.close()
  }
})

await test('Transport router reconciles remote running state through synthetic api-session/status events', async () => {
  const transport = await import(pathToFileURL(join(pkgDir, 'lib', 'transport-router.js')).href)
  let hubHandler = async () => new Response('down', { status: 500 })
  const fakeFetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url.includes('/api/multi-host-hub/transport/sessions')) return hubHandler()
    if (url.includes('/api/multi-host-hub/hosts')) {
      return new Response(JSON.stringify({ hosts: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null
    return new Response(JSON.stringify({
      type: 'server-response',
      rpcId: body?.rpcId,
      result: { ok: true, value: { items: [{ sessionId: 'local-1', updatedAt: 5 }] } },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const wsInstances = []
  class FakeWebSocket {
    constructor(url) {
      this.url = url
      this.readyState = 0
      this.sent = []
      this.listeners = { open: [], message: [], error: [], close: [] }
      this.closed = false
      wsInstances.push(this)
    }
    addEventListener(type, handler) {
      if (this.listeners[type] === undefined) this.listeners[type] = []
      this.listeners[type].push(handler)
    }
    removeEventListener(type, handler) {
      const list = this.listeners[type] ?? []
      const index = list.indexOf(handler)
      if (index !== -1) list.splice(index, 1)
    }
    send(data) { this.sent.push(data) }
    close() {
      this.closed = true
      this.readyState = 3
      this.emit('close', {})
    }
    emit(type, event) {
      for (const handler of [...(this.listeners[type] ?? [])]) handler(event)
    }
  }
  const router = transport.createTransportRouter({
    fetch: fakeFetch,
    WebSocket: FakeWebSocket,
    baseURI: 'http://local.test/',
    sessionsTimeoutMs: 400,
    eventsRetryMs: 20,
    eventsRetryMaxMs: 80,
  })
  const mux = router.createWebSocket('http://local.test/api/remote.mux')
  const real = wsInstances.at(-1)
  const received = []
  mux.addEventListener('message', (event) => {
    try { received.push(JSON.parse(event.data)) } catch {}
  })
  mux.send(JSON.stringify({ type: 'open', streamId: 'events-running', endpoint: '$events', payload: { args: {} } }))
  real.emit('message', { data: JSON.stringify({ type: 'item', streamId: 'events-running', value: { type: 'ready', clientId: 'local-client', host: { home: '/home/local' } } }) })
  const listRequest = (rpcId) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId, method: 'session/list', payload: { args: { _request: {} } } }),
  })
  const remoteHost = (items, extra = {}) => new Response(JSON.stringify({
    hosts: [{ id: 'host-1', name: 'Host 1', error: null, ...extra, items }],
  }), { status: 200, headers: { 'content-type': 'application/json' } })
  const statusEvents = () => received
    .filter(frame => frame?.streamId === 'events-running' && frame?.value?.type === 'emit' && frame?.value?.event === 'api-session/status')
    .map(frame => frame.value.args)
  const addedIds = () => received
    .filter(frame => frame?.streamId === 'events-running' && frame?.value?.type === 'emit' && frame?.value?.event === 'api-session/added')
    .map(frame => frame.value.args[0].sessionId)
  try {
    hubHandler = async () => remoteHost([
      { sessionId: 's1', updatedAt: 100, blank: false, running: false, agentAvailable: true },
      { sessionId: 's2', updatedAt: 200, blank: false, running: false, agentAvailable: true },
    ])
    await (await router.fetch('api/session/list', listRequest('first'))).json()
    await new Promise(resolve => setTimeout(resolve, 60))
    assert.deepEqual(statusEvents(), [], 'the initial list does not emit status events')

    hubHandler = async () => remoteHost([
      { sessionId: 's1', updatedAt: 100, blank: false, running: true, agentAvailable: true },
      { sessionId: 's2', updatedAt: 200, blank: false, running: false, agentAvailable: true },
    ])
    await (await router.fetch('api/session/list', listRequest('second'))).json()
    await waitFor(() => statusEvents().some(args => args[0] === 'mhh:host-1:s1' && args[1] === true), 'a list change emits a synthetic status event')
    assert.deepEqual(statusEvents(), [['mhh:host-1:s1', true]], 'only the changed session emits status')
    await (await router.fetch('api/session/list', listRequest('third'))).json()
    await new Promise(resolve => setTimeout(resolve, 40))
    assert.deepEqual(statusEvents(), [['mhh:host-1:s1', true]], 'unchanged running does not emit duplicate status')

    hubHandler = async () => remoteHost([
      { sessionId: 's1', updatedAt: 100, blank: false, running: true, agentAvailable: true },
      { sessionId: 's2', updatedAt: 200, blank: false, running: false, agentAvailable: true },
    ], { stale: true })
    await (await router.fetch('api/session/list', listRequest('stale'))).json()
    hubHandler = async () => remoteHost([
      { sessionId: 's1', updatedAt: 100, blank: false, running: true, agentAvailable: true },
      { sessionId: 's2', updatedAt: 200, blank: false, running: true, agentAvailable: true },
      { sessionId: 's3', updatedAt: 300, blank: false, running: false, agentAvailable: true },
    ])
    await waitFor(() => statusEvents().some(args => args[0] === 'mhh:host-1:s2' && args[1] === true), 'recovery emits changed running for a known session')
    await waitFor(() => addedIds().includes('mhh:host-1:s3'), 'recovery adds the new session')
    assert.deepEqual(statusEvents().filter(args => args[0] === 'mhh:host-1:s1'), [['mhh:host-1:s1', true]], 'stale unchanged running emits no status')
    assert.deepEqual(statusEvents().filter(args => args[0] === 'mhh:host-1:s3'), [], 'a newly added session gets no status event')

    hubHandler = async () => new Response('down', { status: 500 })
    await (await router.fetch('api/session/list', listRequest('down'))).json()
    hubHandler = async () => remoteHost([
      { sessionId: 's1', updatedAt: 100, blank: false, running: false, agentAvailable: true },
      { sessionId: 's2', updatedAt: 200, blank: false, running: true, agentAvailable: true },
      { sessionId: 's3', updatedAt: 300, blank: false, running: false, agentAvailable: true },
    ])
    await waitFor(() => statusEvents().some(args => args[0] === 'mhh:host-1:s1' && args[1] === false), 're-added known sessions emit status for changed running')
    assert.ok(addedIds().includes('mhh:host-1:s1'), 'known sessions are re-added after a failed list')
  } finally {
    mux.close()
  }
})

await test('Transport router ignores stale running changes until a fresh recovery response arrives', async () => {
  const transport = await import(pathToFileURL(join(pkgDir, 'lib', 'transport-router.js')).href)
  let hubHandler = async () => new Response('down', { status: 500 })
  const fakeFetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url.includes('/api/multi-host-hub/transport/sessions')) return hubHandler()
    if (url.includes('/api/multi-host-hub/hosts')) {
      return new Response(JSON.stringify({ hosts: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null
    return new Response(JSON.stringify({
      type: 'server-response',
      rpcId: body?.rpcId,
      result: { ok: true, value: { items: [{ sessionId: 'local-1', updatedAt: 5 }] } },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const wsInstances = []
  class FakeWebSocket {
    constructor(url) {
      this.url = url
      this.readyState = 0
      this.sent = []
      this.listeners = { open: [], message: [], error: [], close: [] }
      this.closed = false
      wsInstances.push(this)
    }
    addEventListener(type, handler) {
      if (this.listeners[type] === undefined) this.listeners[type] = []
      this.listeners[type].push(handler)
    }
    removeEventListener(type, handler) {
      const list = this.listeners[type] ?? []
      const index = list.indexOf(handler)
      if (index !== -1) list.splice(index, 1)
    }
    send(data) { this.sent.push(data) }
    close() {
      this.closed = true
      this.readyState = 3
      this.emit('close', {})
    }
    emit(type, event) {
      for (const handler of [...(this.listeners[type] ?? [])]) handler(event)
    }
  }
  const router = transport.createTransportRouter({
    fetch: fakeFetch,
    WebSocket: FakeWebSocket,
    baseURI: 'http://local.test/',
    sessionsTimeoutMs: 400,
    eventsRetryMs: 50,
    eventsRetryMaxMs: 120,
  })
  const mux = router.createWebSocket('http://local.test/api/remote.mux')
  const real = wsInstances.at(-1)
  const received = []
  mux.addEventListener('message', (event) => {
    try { received.push(JSON.parse(event.data)) } catch {}
  })
  mux.send(JSON.stringify({ type: 'open', streamId: 'events-stale-running', endpoint: '$events', payload: { args: {} } }))
  real.emit('message', { data: JSON.stringify({ type: 'item', streamId: 'events-stale-running', value: { type: 'ready', clientId: 'local-client', host: { home: '/home/local' } } }) })
  const listRequest = (rpcId) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId, method: 'session/list', payload: { args: { _request: {} } } }),
  })
  const remoteHost = (items, extra = {}) => new Response(JSON.stringify({
    hosts: [{ id: 'host-1', name: 'Host 1', error: null, ...extra, items }],
  }), { status: 200, headers: { 'content-type': 'application/json' } })
  const statusEvents = () => received
    .filter(frame => frame?.streamId === 'events-stale-running' && frame?.value?.type === 'emit' && frame?.value?.event === 'api-session/status')
    .map(frame => frame.value.args)
  try {
    hubHandler = async () => remoteHost([
      { sessionId: 's1', updatedAt: 100, blank: false, running: true, agentAvailable: true },
    ])
    await (await router.fetch('api/session/list', listRequest('fresh'))).json()
    hubHandler = async () => remoteHost([
      { sessionId: 's1', updatedAt: 100, blank: false, running: false, agentAvailable: true },
      { sessionId: 's2', updatedAt: 200, blank: false, running: false, agentAvailable: true },
    ], { stale: true })
    const staleResponse = await router.fetch('api/session/list', listRequest('stale'))
    const staleData = await staleResponse.json()
    const staleItems = staleData.result.value.items
    assert.equal(staleItems.find(item => item.sessionId === 'mhh:host-1:s1').running, true, 'a stale response keeps the newer running value')
    assert.equal(staleItems.find(item => item.sessionId === 'mhh:host-1:s2').running, false, 'a first-time stale session keeps its listed running value')
    assert.deepEqual(statusEvents(), [], 'stale responses do not emit status events')
    hubHandler = async () => remoteHost([
      { sessionId: 's1', updatedAt: 100, blank: false, running: false, agentAvailable: true },
      { sessionId: 's2', updatedAt: 200, blank: false, running: true, agentAvailable: true },
    ])
    await waitFor(() => statusEvents().some(args => args[0] === 'mhh:host-1:s1' && args[1] === false), 'fresh recovery emits the changed running for the known session')
    await waitFor(() => statusEvents().some(args => args[0] === 'mhh:host-1:s2' && args[1] === true), 'fresh recovery emits the changed running for the stale-baselined session')
    assert.deepEqual(statusEvents().sort(), [['mhh:host-1:s1', false], ['mhh:host-1:s2', true]])
  } finally {
    mux.close()
  }
})
await test('Transport router retries synthetic running status until the events stream is ready', async () => {
  const transport = await import(pathToFileURL(join(pkgDir, 'lib', 'transport-router.js')).href)
  let hubHandler = async () => new Response('down', { status: 500 })
  const fakeFetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url.includes('/api/multi-host-hub/transport/sessions')) return hubHandler()
    if (url.includes('/api/multi-host-hub/hosts')) {
      return new Response(JSON.stringify({ hosts: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null
    return new Response(JSON.stringify({
      type: 'server-response',
      rpcId: body?.rpcId,
      result: { ok: true, value: { items: [{ sessionId: 'local-1', updatedAt: 5 }] } },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const wsInstances = []
  class FakeWebSocket {
    constructor(url) {
      this.url = url
      this.readyState = 0
      this.sent = []
      this.listeners = { open: [], message: [], error: [], close: [] }
      this.closed = false
      wsInstances.push(this)
    }
    addEventListener(type, handler) {
      if (this.listeners[type] === undefined) this.listeners[type] = []
      this.listeners[type].push(handler)
    }
    removeEventListener(type, handler) {
      const list = this.listeners[type] ?? []
      const index = list.indexOf(handler)
      if (index !== -1) list.splice(index, 1)
    }
    send(data) { this.sent.push(data) }
    close() {
      this.closed = true
      this.readyState = 3
      this.emit('close', {})
    }
    emit(type, event) {
      for (const handler of [...(this.listeners[type] ?? [])]) handler(event)
    }
  }
  const router = transport.createTransportRouter({
    fetch: fakeFetch,
    WebSocket: FakeWebSocket,
    baseURI: 'http://local.test/',
    sessionsTimeoutMs: 400,
    eventsRetryMs: 10,
    eventsRetryMaxMs: 40,
  })
  const mux = router.createWebSocket('http://local.test/api/remote.mux')
  const real = wsInstances.at(-1)
  const received = []
  mux.addEventListener('message', (event) => {
    try { received.push(JSON.parse(event.data)) } catch {}
  })
  mux.send(JSON.stringify({ type: 'open', streamId: 'events-pending', endpoint: '$events', payload: { args: {} } }))
  const listRequest = (rpcId) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId, method: 'session/list', payload: { args: { _request: {} } } }),
  })
  const remoteHost = (items, extra = {}) => new Response(JSON.stringify({
    hosts: [{ id: 'host-1', name: 'Host 1', error: null, ...extra, items }],
  }), { status: 200, headers: { 'content-type': 'application/json' } })
  const statusEvents = () => received
    .filter(frame => frame?.streamId === 'events-pending' && frame?.value?.type === 'emit' && frame?.value?.event === 'api-session/status')
    .map(frame => frame.value.args)
  try {
    hubHandler = async () => remoteHost([
      { sessionId: 's1', updatedAt: 100, blank: false, running: false, agentAvailable: true },
    ])
    await (await router.fetch('api/session/list', listRequest('initial'))).json()
    hubHandler = async () => remoteHost([
      { sessionId: 's1', updatedAt: 100, blank: false, running: false, agentAvailable: true },
    ], { stale: true })
    await (await router.fetch('api/session/list', listRequest('stale'))).json()
    hubHandler = async () => remoteHost([
      { sessionId: 's1', updatedAt: 100, blank: false, running: true, agentAvailable: true },
    ])
    await new Promise(resolve => setTimeout(resolve, 60))
    assert.deepEqual(statusEvents(), [], 'status frames are not queued before the events stream is ready')
    real.emit('message', { data: JSON.stringify({ type: 'item', streamId: 'events-pending', value: { type: 'ready', clientId: 'local-client', host: { home: '/home/local' } } }) })
    await waitFor(() => statusEvents().some(args => args[0] === 'mhh:host-1:s1' && args[1] === true), 'recovery emits the status after the events stream becomes ready')
    assert.deepEqual(statusEvents(), [['mhh:host-1:s1', true]])
  } finally {
    mux.close()
  }
})
await test('Transport router recovers missed sessions after a local failure and late $events readiness', async () => {
  const transport = await import(pathToFileURL(join(pkgDir, 'lib', 'transport-router.js')).href)
  let hubCalls = 0
  let hubHandler = async () => new Response('down', { status: 500 })
  const fakeFetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url.includes('/api/multi-host-hub/transport/sessions')) {
      hubCalls += 1
      return hubHandler()
    }
    if (url.includes('/api/multi-host-hub/hosts')) {
      return new Response(JSON.stringify({ hosts: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('session/list')) throw new Error('local list down')
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null
    return new Response(JSON.stringify({
      type: 'server-response',
      rpcId: body?.rpcId,
      result: { ok: true, value: { items: [] } },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const wsInstances = []
  class FakeWebSocket {
    constructor(url) {
      this.url = url
      this.readyState = 0
      this.sent = []
      this.listeners = { open: [], message: [], error: [], close: [] }
      this.closed = false
      wsInstances.push(this)
    }
    addEventListener(type, handler) {
      if (this.listeners[type] === undefined) this.listeners[type] = []
      this.listeners[type].push(handler)
    }
    removeEventListener(type, handler) {
      const list = this.listeners[type] ?? []
      const index = list.indexOf(handler)
      if (index !== -1) list.splice(index, 1)
    }
    send(data) { this.sent.push(data) }
    close() {
      this.closed = true
      this.readyState = 3
      this.emit('close', {})
    }
    emit(type, event) {
      for (const handler of [...(this.listeners[type] ?? [])]) handler(event)
    }
  }
  const router = transport.createTransportRouter({
    fetch: fakeFetch,
    WebSocket: FakeWebSocket,
    baseURI: 'http://local.test/',
    sessionsTimeoutMs: 400,
    eventsRetryMs: 5,
    eventsRetryMaxMs: 20,
  })
  const listRequest = (rpcId) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId, method: 'session/list', payload: { args: { _request: {} } } }),
  })
  const remoteHost = (items) => new Response(JSON.stringify({
    hosts: [{ id: 'host-1', name: 'Host 1', error: null, items }],
  }), { status: 200, headers: { 'content-type': 'application/json' } })
  let mux = null
  try {
    await assert.rejects(() => router.fetch('api/session/list', listRequest('both-fail')), 'local and hub failures reject')
    await new Promise(resolve => setTimeout(resolve, 40))
    const callsBefore = hubCalls
    hubHandler = async () => remoteHost([{ sessionId: 'late-1', updatedAt: 100, blank: false, running: false, agentAvailable: true }])
    mux = router.createWebSocket('http://local.test/api/remote.mux')
    const real = wsInstances.at(-1)
    const received = []
    mux.addEventListener('message', (event) => {
      try { received.push(JSON.parse(event.data)) } catch {}
    })
    mux.send(JSON.stringify({ type: 'open', streamId: 'events-late', endpoint: '$events', payload: { args: {} } }))
    real.emit('message', { data: JSON.stringify({ type: 'item', streamId: 'events-late', value: { type: 'ready', clientId: 'local-client', host: { home: '/home/local' } } }) })
    const added = await waitFor(() => received
      .map(frame => frame?.value)
      .find(value => value?.type === 'emit' && value.event === 'api-session/added' && value.args?.[0]?.sessionId === 'mhh:host-1:late-1'), 'late $events readiness triggers session recovery')
    assert.equal(added.event, 'api-session/added')
    assert.ok(hubCalls > callsBefore, 'emitter registration retries the hub session list')
  } finally {
    if (mux !== null) mux.close()
  }
})

await test('Transport router routes forgePanel session streams and RPCs to the remote host', async () => {
  const transport = await import(pathToFileURL(join(pkgDir, 'lib', 'transport-router.js')).href)
  const encoder = new TextEncoder()
  const streamBodies = []
  const rpcBodies = []
  const localBodies = []
  const streamResponse = (parts) => new Response(new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(encoder.encode(part))
      controller.close()
    },
  }), { status: 200, headers: { 'content-type': 'application/x-ndjson' } })
  const forgeState = {
    directory: '/work/a',
    checkout: { state: 'none' },
    repository: null,
    readiness: null,
    changeRequests: [],
    worktree: { created: null, missing: null, restoration: null },
    local: null,
  }
  const fakeFetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    let body = null
    if (typeof init?.body === 'string') {
      try { body = JSON.parse(init.body) } catch { body = null }
    }
    if (url.includes('/transport/stream')) {
      streamBodies.push(body)
      return streamResponse([
        `${JSON.stringify({ type: 'item', value: forgeState })}\n`,
        `${JSON.stringify({ type: 'end' })}\n`,
      ])
    }
    if (url.includes('/transport/rpc')) {
      rpcBodies.push(body)
      return new Response(JSON.stringify({ ok: true, value: { files: [] } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    localBodies.push({ url, body })
    return new Response(JSON.stringify({
      type: 'server-response',
      rpcId: body?.rpcId,
      result: { ok: true, value: { local: true } },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const wsInstances = []
  class FakeWebSocket {
    constructor(url) {
      this.url = url
      this.readyState = 0
      this.sent = []
      this.listeners = { open: [], message: [], error: [], close: [] }
      this.closed = false
      wsInstances.push(this)
    }
    addEventListener(type, handler) {
      if (this.listeners[type] === undefined) this.listeners[type] = []
      this.listeners[type].push(handler)
    }
    removeEventListener(type, handler) {
      const list = this.listeners[type] ?? []
      const index = list.indexOf(handler)
      if (index !== -1) list.splice(index, 1)
    }
    send(data) { this.sent.push(data) }
    close(code, reason) {
      this.closed = true
      this.closeArgs = [code, reason]
      this.readyState = 3
      this.emit('close', {})
    }
    emit(type, event) {
      for (const handler of [...(this.listeners[type] ?? [])]) handler(event)
    }
  }
  const router = transport.createTransportRouter({ fetch: fakeFetch, WebSocket: FakeWebSocket, baseURI: 'http://local.test/' })
  const socket = router.createWebSocket('http://local.test/api/remote.mux')
  const real = wsInstances[0]
  const messages = []
  socket.addEventListener('message', event => messages.push(JSON.parse(event.data)))

  socket.send(JSON.stringify({
    type: 'open',
    streamId: 'forge-1',
    endpoint: 'forgePanel/follow',
    payload: { args: { sessionId: 'mhh:host-1:s1' } },
  }))
  await waitFor(() => messages.some(message => message.streamId === 'forge-1' && message.type === 'end'), 'forgePanel/follow stream is forwarded')
  assert.equal(streamBodies.length, 1)
  assert.equal(streamBodies[0].hostId, 'host-1')
  assert.equal(streamBodies[0].endpoint, 'forgePanel/follow')
  assert.deepEqual(streamBodies[0].args, { sessionId: 's1' })
  const forgeFrame = messages.find(message => message.streamId === 'forge-1' && message.type === 'item')
  assert.deepEqual(forgeFrame.value, forgeState, 'ForgePanelState frames pass through unchanged')
  assert.ok(!real.sent.some(frame => frame.includes('forge-1')), 'remote forge stream opens never reach the local mux')

  const rpcRequest = (rpcId, method, args) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args } }),
  })
  const localDiff = await router.fetch('api/forgePanel/localDiff', rpcRequest('forge-rpc-1', 'forgePanel/localDiff', {
    sessionId: 'mhh:host-1:s1',
    scope: { kind: 'unstaged' },
  }))
  const localDiffData = await localDiff.json()
  assert.equal(rpcBodies.length, 1)
  assert.equal(rpcBodies[0].hostId, 'host-1')
  assert.equal(rpcBodies[0].endpoint, 'forgePanel/localDiff')
  assert.deepEqual(rpcBodies[0].args, { sessionId: 's1', scope: { kind: 'unstaged' } }, 'virtual session ids become raw ids in forge RPC args')
  assert.equal(localDiffData.rpcId, 'forge-rpc-1')
  assert.equal(localDiffData.result.ok, true)

  const changeRequestStates = await router.fetch('api/forgePanel/changeRequestStates', rpcRequest('forge-rpc-2', 'forgePanel/changeRequestStates', {}))
  const changeRequestStatesData = await changeRequestStates.json()
  assert.equal(localBodies.length, 1, 'host-wide forge endpoints without session ids stay on the local mux')
  assert.equal(changeRequestStatesData.result.value.local, true)
  assert.equal(rpcBodies.length, 1, 'host-wide forge endpoints do not reach the hub')
})

await test('Transport router merges remote $events frames and routes event results', async () => {
  const transport = await import(pathToFileURL(join(pkgDir, 'lib', 'transport-router.js')).href)
  const encoder = new TextEncoder()
  const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms))
  const controllable = (init) => {
    let controllerRef = null
    let aborted = false
    const response = new Response(new ReadableStream({
      start(controller) {
        controllerRef = controller
        const signal = init?.signal
        if (signal !== undefined && signal !== null) {
          const onAbort = () => {
            aborted = true
            try { controller.error(new DOMException('aborted', 'AbortError')) } catch {}
          }
          if (signal.aborted) onAbort()
          else signal.addEventListener('abort', onAbort, { once: true })
        }
      },
    }), { status: 200, headers: { 'content-type': 'application/x-ndjson' } })
    return {
      response,
      isAborted: () => aborted,
      push(value) {
        if (controllerRef === null) throw new Error('stream not started')
        controllerRef.enqueue(encoder.encode(`${JSON.stringify(value)}\n`))
      },
      pushRaw(text) {
        if (controllerRef === null) throw new Error('stream not started')
        controllerRef.enqueue(encoder.encode(text))
      },
      close() {
        if (controllerRef === null) return
        try { controllerRef.close() } catch {}
      },
    }
  }
  let hostsPayload = { hosts: [{ id: 'host-1' }, { id: 'host-2' }] }
  const streams = new Map()
  const streamCalls = []
  const rpcCalls = []
  const localCalls = []
  let rpcResponder = async () => new Response(JSON.stringify({ ok: true, value: undefined }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
  const fakeFetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    let body = null
    if (typeof init?.body === 'string') {
      try { body = JSON.parse(init.body) } catch { body = null }
    }
    if (url.includes('/api/multi-host-hub/hosts')) {
      return new Response(JSON.stringify(hostsPayload), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('/transport/stream')) {
      streamCalls.push(body)
      const stream = controllable(init)
      streams.set(body.hostId, stream)
      return stream.response
    }
    if (url.includes('/transport/rpc')) {
      rpcCalls.push(body)
      return rpcResponder(body)
    }
    localCalls.push({ url, init, body })
    return new Response(JSON.stringify({
      type: 'server-response',
      rpcId: body?.rpcId,
      result: { ok: true, value: { passthrough: true } },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const wsInstances = []
  class FakeWebSocket {
    constructor(url) {
      this.url = url
      this.readyState = 0
      this.sent = []
      this.listeners = { open: [], message: [], error: [], close: [] }
      this.closed = false
      wsInstances.push(this)
    }
    addEventListener(type, handler) {
      if (this.listeners[type] === undefined) this.listeners[type] = []
      this.listeners[type].push(handler)
    }
    removeEventListener(type, handler) {
      const list = this.listeners[type] ?? []
      const index = list.indexOf(handler)
      if (index !== -1) list.splice(index, 1)
    }
    send(data) { this.sent.push(data) }
    close(code, reason) {
      this.closed = true
      this.closeArgs = [code, reason]
      this.readyState = 3
      this.emit('close', {})
    }
    emit(type, event) {
      for (const handler of [...(this.listeners[type] ?? [])]) handler(event)
    }
  }
  const router = transport.createTransportRouter({
    fetch: fakeFetch,
    WebSocket: FakeWebSocket,
    baseURI: 'http://local.test/',
    eventsRefreshMs: 60000,
    eventsRetryMs: 60000,
  })
  const rpcRequest = (rpcId, method, args) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args } }),
  })
  const resultRequest = async (rpcId, eventId, outcome = { kind: 'next' }) => {
    const response = await router.fetch('api/$events/result', rpcRequest(rpcId, '$events/result', {
      clientId: 'local-client',
      eventId,
      outcome,
    }))
    return response.json()
  }
  const socket = router.createWebSocket('http://local.test/api/remote.mux')
  const real = wsInstances[0]
  const messages = []
  socket.addEventListener('message', event => messages.push(JSON.parse(event.data)))

  socket.send(JSON.stringify({ type: 'open', streamId: 'ev-1', endpoint: '$events', payload: { args: {} } }))
  assert.equal(real.sent.length, 1)
  assert.deepEqual(JSON.parse(real.sent[0]), {
    type: 'open',
    streamId: 'ev-1',
    endpoint: '$events',
    payload: { args: {} },
  }, '$events open is forwarded to the local mux')
  await waitFor(() => streams.size === 2, 'remote events streams open for every host')
  assert.equal(streamCalls.length, 2)
  assert.deepEqual(streamCalls.map(call => call.hostId).sort(), ['host-1', 'host-2'])
  for (const call of streamCalls) {
    assert.equal(call.endpoint, '$events')
    assert.deepEqual(call.args, {})
    assert.match(call.connectionId, /^mhh-events-/)
  }
  assert.notEqual(streamCalls[0].connectionId, streamCalls[1].connectionId)
  const connectionByHost = new Map(streamCalls.map(call => [call.hostId, call.connectionId]))

  const host1 = streams.get('host-1')
  const host2 = streams.get('host-2')
  host1.push({ type: 'item', value: { type: 'emit', event: 'api-session/activity', args: ['s-pre', 123] } })
  host1.push({ type: 'item', value: { type: 'ready', clientId: 'remote-c1', host: { home: '/home/1' } } })
  host2.push({ type: 'item', value: { type: 'ready', clientId: 'remote-c2', host: { home: '/home/2' } } })
  host1.push({ type: 'item', value: { type: 'emit', event: 'api-session/status', args: ['s1', true] } })
  host1.push({ type: 'item', value: { type: 'emit', event: 'agent-preset/selected', args: ['x'] } })
  host1.push({ type: 'item', value: { type: 'emit', event: 'api-session/added', args: [{ sessionId: 's-new', parentSessionId: 'p1', blank: false }] } })
  host1.push({ type: 'item', value: { type: 'emit', event: 'api-session/added', args: [{ sessionId: 's-blank', blank: true }] } })
  host1.push({ type: 'item', value: { type: 'emit', event: 'api-session/added', args: [{ sessionId: 's-sub', origin: 'subagent' }] } })
  host1.push({ type: 'item', value: { type: 'emit', event: 'api-session/added', args: [{ sessionId: 's-side', origin: 'side' }] } })
  host1.push({ type: 'item', value: { type: 'emit', event: 'api-session/removed', args: ['s-old'] } })
  host1.push({ type: 'item', value: { type: 'waterfall', event: 'approval/request', eventId: 'r1', agentId: 's1', request: { sessionId: 's1', toolName: 'bash' } } })
  host1.push({ type: 'item', value: { type: 'waterfall', event: 'other/event', eventId: 'r-other', agentId: 's1', request: {} } })
  host2.push({ type: 'item', value: { type: 'waterfall', event: 'user-questions/request', eventId: 'r2', agentId: 't1', request: { question: 'q?' } } })
  await delay(60)
  assert.equal(messages.length, 0, 'remote frames wait for the local $events ready frame')

  const localReady = { type: 'item', streamId: 'ev-1', value: { type: 'ready', clientId: 'local-c', host: { home: '/local' } } }
  real.emit('message', { data: JSON.stringify(localReady) })
  assert.deepEqual(messages[0], localReady, 'local ready is delivered first')
  await waitFor(() => messages.some(message => message.value?.type === 'waterfall' && message.value.eventId === 'mhh:host-2:r2'), 'buffered remote frames flush after local ready')
  await delay(40)
  assert.equal(messages.filter(message => message.value?.type === 'ready').length, 1, 'remote ready frames are not forwarded')
  assert.equal(messages.length, 10)
  assert.ok(messages.every(message => message.streamId === 'ev-1'))
  const values = messages.map(message => message.value)
  const activity = values.find(value => value.type === 'emit' && value.event === 'api-session/activity')
  assert.deepEqual(activity.args, ['mhh:host-1:s-pre', 123])
  const status = values.find(value => value.type === 'emit' && value.event === 'api-session/status')
  assert.deepEqual(status.args, ['mhh:host-1:s1', true])
  assert.ok(!values.some(value => value.type === 'emit' && value.event === 'agent-preset/selected'), 'unrelated remote emits are dropped')
  const added = values.filter(value => value.type === 'emit' && value.event === 'api-session/added')
  assert.equal(added.length, 4)
  assert.deepEqual(added[0].args, [{ sessionId: 'mhh:host-1:s-new', parentSessionId: 'mhh:host-1:p1', blank: false }])
  assert.deepEqual(added[1].args, [{ sessionId: 'mhh:host-1:s-blank', blank: true }])
  assert.deepEqual(added[2].args, [{ sessionId: 'mhh:host-1:s-sub', origin: 'subagent' }])
  assert.deepEqual(added[3].args, [{ sessionId: 'mhh:host-1:s-side', origin: 'side' }])
  const removed = values.find(value => value.type === 'emit' && value.event === 'api-session/removed')
  assert.deepEqual(removed.args, ['mhh:host-1:s-old'])
  const approval = values.find(value => value.type === 'waterfall' && value.eventId === 'mhh:host-1:r1')
  assert.deepEqual(approval, {
    type: 'waterfall',
    event: 'approval/request',
    eventId: 'mhh:host-1:r1',
    agentId: 'mhh:host-1:s1',
    request: { sessionId: 'mhh:host-1:s1', toolName: 'bash' },
  })
  assert.ok(!values.some(value => value.type === 'waterfall' && value.event === 'other/event'), 'other remote waterfalls are dropped')
  const question = values.find(value => value.type === 'waterfall' && value.eventId === 'mhh:host-2:r2')
  assert.deepEqual(question, {
    type: 'waterfall',
    event: 'user-questions/request',
    eventId: 'mhh:host-2:r2',
    agentId: 'mhh:host-2:t1',
    request: { question: 'q?' },
  })

  const rpcCountBefore = rpcCalls.length
  const routed = await resultRequest('er1', 'mhh:host-1:r1', { kind: 'result', value: 'allowed-once' })
  assert.equal(routed.rpcId, 'er1')
  assert.equal(routed.result.ok, true)
  assert.equal(rpcCalls.length, rpcCountBefore + 1)
  assert.deepEqual(rpcCalls.at(-1), {
    hostId: 'host-1',
    endpoint: '$events/result',
    args: { clientId: 'remote-c1', eventId: 'r1', outcome: { kind: 'result', value: 'allowed-once' } },
    connectionId: connectionByHost.get('host-1'),
  })
  const localCountBefore = localCalls.length
  const rpcCountBeforeRepeat = rpcCalls.length
  const repeated = await resultRequest('er2', 'mhh:host-1:r1')
  assert.equal(repeated.result.value.passthrough, true, 'a handled event result is not routed twice')
  assert.equal(rpcCalls.length, rpcCountBeforeRepeat)
  assert.equal(localCalls.length, localCountBefore + 1)
  const localResult = await resultRequest('er3', 'local-event')
  assert.equal(localResult.result.value.passthrough, true)
  assert.equal(rpcCalls.length, rpcCountBeforeRepeat, 'unknown event ids stay local')
  const routed2 = await resultRequest('er4', 'mhh:host-2:r2')
  assert.equal(routed2.result.ok, true)
  assert.deepEqual(rpcCalls.at(-1), {
    hostId: 'host-2',
    endpoint: '$events/result',
    args: { clientId: 'remote-c2', eventId: 'r2', outcome: { kind: 'next' } },
    connectionId: connectionByHost.get('host-2'),
  })

  host1.push({ type: 'item', value: { type: 'waterfall', event: 'approval/request', eventId: 'r3', agentId: 's1', request: { toolName: 'edit' } } })
  await waitFor(() => messages.some(message => message.value?.type === 'waterfall' && message.value.eventId === 'mhh:host-1:r3'), 'third waterfall arrives')
  rpcResponder = async () => new Response(JSON.stringify({
    ok: false,
    error: { code: 'gateway/interactions-forbidden', message: 'not allowed', details: { reason: 'x' } },
  }), { status: 200, headers: { 'content-type': 'application/json' } })
  const failed = await resultRequest('er5', 'mhh:host-1:r3')
  assert.deepEqual(failed.result, {
    ok: false,
    error: { code: 'gateway/interactions-forbidden', message: 'not allowed', details: { reason: 'x' } },
  })
  rpcResponder = async () => new Response(JSON.stringify({ ok: true, value: undefined }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
  const afterFailure = await resultRequest('er6', 'mhh:host-1:r3')
  assert.equal(afterFailure.result.value.passthrough, true, 'failed event results are also removed from the event map')

  host1.push({ type: 'item', value: { type: 'waterfall', event: 'approval/request', eventId: 'r4', agentId: 's1', request: {} } })
  await waitFor(() => messages.some(message => message.value?.type === 'waterfall' && message.value.eventId === 'mhh:host-1:r4'), 'fourth waterfall arrives')
  host1.push({ type: 'item', value: { type: 'cancel', eventId: 'r4' } })
  await waitFor(() => messages.some(message => message.value?.type === 'cancel' && message.value.eventId === 'mhh:host-1:r4'), 'remote cancel is forwarded')
  const rpcCountBeforeCancelResult = rpcCalls.length
  const afterCancel = await resultRequest('er7', 'mhh:host-1:r4')
  assert.equal(afterCancel.result.value.passthrough, true)
  assert.equal(rpcCalls.length, rpcCountBeforeCancelResult)

  host1.push({ type: 'item', value: { type: 'waterfall', event: 'approval/request', eventId: 'r5', agentId: 's1', request: {} } })
  await waitFor(() => messages.some(message => message.value?.type === 'waterfall' && message.value.eventId === 'mhh:host-1:r5'), 'fifth waterfall arrives')
  host1.close()
  await waitFor(() => messages.some(message => message.value?.type === 'cancel' && message.value.eventId === 'mhh:host-1:r5'), 'remote stream end cancels pending events')
  host2.push({ type: 'item', value: { type: 'emit', event: 'api-session/status', args: ['t2', false] } })
  await waitFor(() => messages.some(message => message.value?.type === 'emit' && message.value.event === 'api-session/status' && message.value.args[0] === 'mhh:host-2:t2'), 'other hosts keep streaming after one stream ends')
  assert.ok(!messages.some(message => message.streamId === 'ev-1' && (message.type === 'end' || message.type === 'error')), 'a remote stream end does not close local $events')
  host2.push({ type: 'item', value: { type: 'waterfall', event: 'user-questions/request', eventId: 'r6', agentId: 't1', request: {} } })
  await waitFor(() => messages.some(message => message.value?.type === 'waterfall' && message.value.eventId === 'mhh:host-2:r6'), 'sixth waterfall arrives')
  host2.push({ type: 'end' })
  await waitFor(() => messages.some(message => message.value?.type === 'cancel' && message.value.eventId === 'mhh:host-2:r6'), 'remote end frame cancels pending events')

  streams.clear()
  socket.send(JSON.stringify({ type: 'open', streamId: 'ev-2', endpoint: '$events', payload: { args: {} } }))
  await waitFor(() => streams.size === 2, 'remote events streams reopen for the next local generation')
  const host1Next = streams.get('host-1')
  const host2Next = streams.get('host-2')
  real.emit('message', { data: JSON.stringify({ type: 'item', streamId: 'ev-2', value: { type: 'ready', clientId: 'local-c2', host: { home: '/local' } } }) })
  host1Next.push({ type: 'item', value: { type: 'ready', clientId: 'remote-c1b', host: { home: '/home/1' } } })
  host2Next.push({ type: 'item', value: { type: 'ready', clientId: 'remote-c2b', host: { home: '/home/2' } } })
  host1Next.push({ type: 'item', value: { type: 'waterfall', event: 'approval/request', eventId: 'r7', agentId: 's1', request: {} } })
  await waitFor(() => messages.some(message => message.value?.type === 'waterfall' && message.value.eventId === 'mhh:host-1:r7'), 'waterfall for the second generation arrives')
  assert.equal(messages.filter(message => message.streamId === 'ev-2' && message.value?.type === 'ready').length, 1, 'each local generation receives only its own ready frame')
  const sentBeforeCancel = real.sent.length
  socket.send(JSON.stringify({ type: 'cancel', streamId: 'ev-2' }))
  await waitFor(() => host1Next.isAborted() && host2Next.isAborted(), 'local $events cancel aborts every remote events fetch')
  assert.equal(real.sent.length, sentBeforeCancel + 1)
  assert.deepEqual(JSON.parse(real.sent.at(-1)), { type: 'cancel', streamId: 'ev-2' })
  const rpcCountBeforeAbortResult = rpcCalls.length
  const afterAbort = await resultRequest('er8', 'mhh:host-1:r7')
  assert.equal(afterAbort.result.value.passthrough, true, 'event map is cleared when local $events is cancelled')
  assert.equal(rpcCalls.length, rpcCountBeforeAbortResult)

  streams.clear()
  socket.send(JSON.stringify({ type: 'open', streamId: 'ev-3', endpoint: '$events', payload: { args: {} } }))
  await waitFor(() => streams.size === 2, 'remote events streams open for the third generation')
  const host1Third = streams.get('host-1')
  const host2Third = streams.get('host-2')
  real.emit('close', {})
  await waitFor(() => host1Third.isAborted() && host2Third.isAborted(), 'real socket close aborts remote events fetches')
})

await test('Transport router follows host changes and reconnects remote $events streams', async () => {
  const transport = await import(pathToFileURL(join(pkgDir, 'lib', 'transport-router.js')).href)
  const encoder = new TextEncoder()
  const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms))
  const controllable = (init) => {
    let controllerRef = null
    let aborted = false
    const response = new Response(new ReadableStream({
      start(controller) {
        controllerRef = controller
        const signal = init?.signal
        if (signal !== undefined && signal !== null) {
          const onAbort = () => {
            aborted = true
            try { controller.error(new DOMException('aborted', 'AbortError')) } catch {}
          }
          if (signal.aborted) onAbort()
          else signal.addEventListener('abort', onAbort, { once: true })
        }
      },
    }), { status: 200, headers: { 'content-type': 'application/x-ndjson' } })
    return {
      response,
      isAborted: () => aborted,
      push(value) {
        if (controllerRef === null) throw new Error('stream not started')
        controllerRef.enqueue(encoder.encode(`${JSON.stringify(value)}\n`))
      },
    }
  }
  let hostsPayload = { hosts: [{ id: 'host-1' }] }
  const streamCalls = []
  const activeStreams = new Map()
  const fakeFetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    let body = null
    if (typeof init?.body === 'string') {
      try { body = JSON.parse(init.body) } catch { body = null }
    }
    if (url.includes('/api/multi-host-hub/hosts')) {
      return new Response(JSON.stringify(hostsPayload), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('/transport/stream')) {
      const stream = controllable(init)
      streamCalls.push({ body, stream })
      activeStreams.set(body.hostId, stream)
      return stream.response
    }
    if (url.includes('/transport/rpc')) {
      return new Response(JSON.stringify({ ok: true, value: undefined }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return new Response(JSON.stringify({ type: 'server-response', rpcId: body?.rpcId, result: { ok: true, value: {} } }), { status: 200 })
  }
  const wsInstances = []
  class FakeWebSocket {
    constructor(url) {
      this.url = url
      this.readyState = 0
      this.sent = []
      this.listeners = { open: [], message: [], error: [], close: [] }
      this.closed = false
      wsInstances.push(this)
    }
    addEventListener(type, handler) {
      if (this.listeners[type] === undefined) this.listeners[type] = []
      this.listeners[type].push(handler)
    }
    removeEventListener(type, handler) {
      const list = this.listeners[type] ?? []
      const index = list.indexOf(handler)
      if (index !== -1) list.splice(index, 1)
    }
    send(data) { this.sent.push(data) }
    close(code, reason) {
      this.closed = true
      this.closeArgs = [code, reason]
      this.readyState = 3
      this.emit('close', {})
    }
    emit(type, event) {
      for (const handler of [...(this.listeners[type] ?? [])]) handler(event)
    }
  }
  const router = transport.createTransportRouter({
    fetch: fakeFetch,
    WebSocket: FakeWebSocket,
    baseURI: 'http://local.test/',
    eventsRefreshMs: 25,
    eventsRetryMs: 25,
    eventsRetryMaxMs: 80,
  })
  const socket = router.createWebSocket('http://local.test/api/remote.mux')
  const real = wsInstances[0]
  const callsFor = hostId => streamCalls.filter(call => call.body.hostId === hostId)
  try {
    socket.send(JSON.stringify({ type: 'open', streamId: 'ev', endpoint: '$events', payload: { args: {} } }))
    await waitFor(() => callsFor('host-1').length === 1, 'initial host events stream opens')
    assert.match(callsFor('host-1')[0].body.connectionId, /^mhh-events-/)

    hostsPayload = { hosts: [{ id: 'host-1' }, { id: 'host-2' }] }
    await waitFor(() => callsFor('host-2').length === 1, 'added host starts an events stream')
    assert.equal(callsFor('host-1').length, 1, 'existing hosts are not connected twice')

    const host1Stream = activeStreams.get('host-1')
    const host2Stream = activeStreams.get('host-2')
    await delay(70)
    assert.equal(callsFor('host-2').length, 1, 'refresh cycles do not duplicate a host connection')

    hostsPayload = { hosts: [{ id: 'host-2' }] }
    await waitFor(() => host1Stream.isAborted(), 'removed host events stream is aborted')
    await delay(70)
    assert.equal(callsFor('host-1').length, 1, 'removed hosts are not reconnected')
    assert.equal(callsFor('host-2').length, 1, 'remaining hosts keep their connection')

    const host2FirstConnection = callsFor('host-2')[0].body.connectionId
    host2Stream.push({ type: 'end' })
    await waitFor(() => callsFor('host-2').length === 2, 'ended remote events stream reconnects')
    assert.notEqual(callsFor('host-2')[1].body.connectionId, host2FirstConnection, 'reconnect uses a new connection id')
    const host2Second = activeStreams.get('host-2')
    host2Second.push({ type: 'item', value: { type: 'ready', clientId: 'remote-c2', host: {} } })
    host2Second.push({ type: 'error', error: { code: 'boom', message: 'failed', details: {} } })
    await waitFor(() => callsFor('host-2').length === 3, 'failed remote events stream reconnects')
    assert.notEqual(callsFor('host-2')[2].body.connectionId, callsFor('host-2')[1].body.connectionId, 'each reconnect gets a fresh connection id')

    const callsBeforeClose = streamCalls.length
    real.emit('close', {})
    await delay(120)
    assert.equal(streamCalls.length, callsBeforeClose, 'socket close clears reconnect timers')
  } finally {
    real.emit('close', {})
  }
})

await test('Transport router bounds and aborts $events host refreshes', async () => {
  const transport = await import(pathToFileURL(join(pkgDir, 'lib', 'transport-router.js')).href)
  let hostsMode = 'hang'
  const hostsCalls = []
  const streamCalls = []
  const fakeFetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url.includes('/api/multi-host-hub/hosts')) {
      hostsCalls.push(init)
      if (hostsMode === 'hang') {
        return await new Promise((resolve, reject) => {
          const signal = init?.signal
          const abort = () => reject(new DOMException('aborted', 'AbortError'))
          if (signal !== undefined && signal !== null) {
            if (signal.aborted) abort()
            else signal.addEventListener('abort', abort, { once: true })
          }
        })
      }
      return new Response(JSON.stringify({ hosts: [{ id: 'host-1' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (url.includes('/transport/stream')) {
      streamCalls.push(JSON.parse(init.body))
      return new Response(new ReadableStream({
        start(controller) {
          const signal = init?.signal
          if (signal === undefined || signal === null) return
          const onAbort = () => {
            try { controller.error(new DOMException('aborted', 'AbortError')) } catch {}
          }
          if (signal.aborted) onAbort()
          else signal.addEventListener('abort', onAbort, { once: true })
        },
      }), { status: 200, headers: { 'content-type': 'application/x-ndjson' } })
    }
    return new Response(JSON.stringify({
      type: 'server-response',
      rpcId: null,
      result: { ok: true, value: {} },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const wsInstances = []
  class FakeWebSocket {
    constructor(url) {
      this.url = url
      this.readyState = 0
      this.sent = []
      this.listeners = { open: [], message: [], error: [], close: [] }
      this.closed = false
      wsInstances.push(this)
    }
    addEventListener(type, handler) {
      if (this.listeners[type] === undefined) this.listeners[type] = []
      this.listeners[type].push(handler)
    }
    removeEventListener(type, handler) {
      const list = this.listeners[type] ?? []
      const index = list.indexOf(handler)
      if (index !== -1) list.splice(index, 1)
    }
    send(data) { this.sent.push(data) }
    close(code, reason) {
      this.closed = true
      this.closeArgs = [code, reason]
      this.readyState = 3
      this.emit('close', {})
    }
    emit(type, event) {
      for (const handler of [...(this.listeners[type] ?? [])]) handler(event)
    }
  }
  const router = transport.createTransportRouter({
    fetch: fakeFetch,
    WebSocket: FakeWebSocket,
    baseURI: 'http://local.test/',
    eventsRefreshMs: 60000,
    eventsRetryMs: 60000,
  })
  const socket = router.createWebSocket('http://local.test/api/remote.mux')
  const real = wsInstances[0]
  try {
    socket.send(JSON.stringify({ type: 'open', streamId: 'ev-hang', endpoint: '$events', payload: { args: {} } }))
    await waitFor(() => hostsCalls.length === 1, 'the first $events host refresh starts')
    const firstSignal = hostsCalls[0]?.signal
    assert.ok(firstSignal, 'the hosts refresh carries an abort signal')
    socket.send(JSON.stringify({ type: 'cancel', streamId: 'ev-hang' }))
    await waitFor(() => firstSignal.aborted, 'local $events cancel aborts the hanging hosts request')

    hostsMode = 'ok'
    socket.send(JSON.stringify({ type: 'open', streamId: 'ev-next', endpoint: '$events', payload: { args: {} } }))
    await waitFor(() => hostsCalls.length === 2, 'the next $events stream refreshes hosts again')
    await waitFor(() => streamCalls.some(call => call.hostId === 'host-1'), 'host events streams open after the aborted refresh')
    socket.send(JSON.stringify({ type: 'cancel', streamId: 'ev-next' }))
  } finally {
    real.emit('close', {})
  }

  hostsMode = 'hang'
  hostsCalls.length = 0
  const timeoutRouter = transport.createTransportRouter({
    fetch: fakeFetch,
    WebSocket: FakeWebSocket,
    baseURI: 'http://local.test/',
    eventsRefreshMs: 60000,
    eventsRetryMs: 60000,
    eventsHostsTimeoutMs: 30,
  })
  const timeoutSocket = timeoutRouter.createWebSocket('http://local.test/api/remote.mux')
  const timeoutReal = wsInstances.at(-1)
  try {
    timeoutSocket.send(JSON.stringify({ type: 'open', streamId: 'ev-timeout', endpoint: '$events', payload: { args: {} } }))
    await waitFor(() => hostsCalls.length === 1, 'the timeout router host refresh starts')
    const signal = hostsCalls[0]?.signal
    assert.ok(signal, 'the timeout refresh carries a signal')
    await waitFor(() => signal.aborted, 'the hosts refresh times out')
  } finally {
    timeoutReal.emit('close', {})
  }
})

await test('Transport router composes host-wide streams and routes workspace calls', async () => {
  const transport = await import(pathToFileURL(join(pkgDir, 'lib', 'transport-router.js')).href)
  const encoder = new TextEncoder()
  const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms))
  const controllable = (init) => {
    let controllerRef = null
    let aborted = false
    const response = new Response(new ReadableStream({
      start(controller) {
        controllerRef = controller
        const signal = init?.signal
        if (signal !== undefined && signal !== null) {
          const onAbort = () => {
            aborted = true
            try { controller.error(new DOMException('aborted', 'AbortError')) } catch {}
          }
          if (signal.aborted) onAbort()
          else signal.addEventListener('abort', onAbort, { once: true })
        }
      },
    }), { status: 200, headers: { 'content-type': 'application/x-ndjson' } })
    return {
      response,
      isAborted: () => aborted,
      push(value) {
        if (controllerRef === null) throw new Error('stream not started')
        controllerRef.enqueue(encoder.encode(`${JSON.stringify(value)}\n`))
      },
      pushRaw(text) {
        if (controllerRef === null) throw new Error('stream not started')
        controllerRef.enqueue(encoder.encode(text))
      },
      close() {
        if (controllerRef === null) return
        try { controllerRef.close() } catch {}
      },
    }
  }
  let hostsPayload = { hosts: [{ id: 'host-1' }, { id: 'host-2' }] }
  const streamCalls = []
  const streamsByKey = new Map()
  const streamsForKey = (key) => streamCalls.filter(call => `${call.body.endpoint}:${call.body.hostId}` === key)
  const latestStream = (endpoint, hostId) => streamsByKey.get(`${endpoint}:${hostId}`)
  const rpcCalls = []
  const localCalls = []
  let rpcResponder = async () => new Response(JSON.stringify({ ok: true, value: {} }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
  const fakeFetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    let body = null
    if (typeof init?.body === 'string') {
      try { body = JSON.parse(init.body) } catch { body = null }
    }
    if (url.includes('/api/multi-host-hub/hosts')) {
      return new Response(JSON.stringify(hostsPayload), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('/transport/stream')) {
      const stream = controllable(init)
      streamCalls.push({ body, stream })
      streamsByKey.set(`${body.endpoint}:${body.hostId}`, stream)
      return stream.response
    }
    if (url.includes('/transport/rpc')) {
      rpcCalls.push(body)
      return rpcResponder(body)
    }
    localCalls.push({ url, init, body })
    return new Response(JSON.stringify({
      type: 'server-response',
      rpcId: body?.rpcId,
      result: { ok: true, value: { passthrough: true } },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const wsInstances = []
  class FakeWebSocket {
    constructor(url) {
      this.url = url
      this.readyState = 0
      this.sent = []
      this.listeners = { open: [], message: [], error: [], close: [] }
      this.closed = false
      wsInstances.push(this)
    }
    addEventListener(type, handler) {
      if (this.listeners[type] === undefined) this.listeners[type] = []
      this.listeners[type].push(handler)
    }
    removeEventListener(type, handler) {
      const list = this.listeners[type] ?? []
      const index = list.indexOf(handler)
      if (index !== -1) list.splice(index, 1)
    }
    send(data) { this.sent.push(data) }
    close(code, reason) {
      this.closed = true
      this.closeArgs = [code, reason]
      this.readyState = 3
      this.emit('close', {})
    }
    emit(type, event) {
      for (const handler of [...(this.listeners[type] ?? [])]) handler(event)
    }
  }
  const router = transport.createTransportRouter({
    fetch: fakeFetch,
    WebSocket: FakeWebSocket,
    baseURI: 'http://local.test/',
    eventsRefreshMs: 60000,
    eventsRetryMs: 20,
    eventsRetryMaxMs: 60,
    baselineTimeoutMs: 200,
  })
  const socket = router.createWebSocket('http://local.test/api/remote.mux')
  const real = wsInstances[0]
  const messages = []
  socket.addEventListener('message', event => messages.push(JSON.parse(event.data)))
  const openLocal = (streamId, endpoint, args = {}) => {
    socket.send(JSON.stringify({ type: 'open', streamId, endpoint, payload: { args } }))
  }
  const localFrame = (frame) => real.emit('message', { data: JSON.stringify(frame) })
  const localItem = (streamId, value) => localFrame({ type: 'item', streamId, value })
  const localEnd = (streamId) => localFrame({ type: 'end', streamId })
  const valuesFor = (streamId) => messages.filter(message => message.streamId === streamId && message.type === 'item').map(message => message.value)
  const rpcRequest = (rpcId, method, args) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args } }),
  })

  openLocal('c1', 'session/control')
  assert.deepEqual(JSON.parse(real.sent.at(-1)), { type: 'open', streamId: 'c1', endpoint: 'session/control', payload: { args: {} } }, 'control open is forwarded to the local mux')
  await waitFor(() => latestStream('session/control', 'host-1') && latestStream('session/control', 'host-2'), 'control streams open for every host')
  localItem('c1', { type: 'baseline', value: { projections: { 'local-s': { asOfSeq: 5, values: { title: 'Local' } } } } })
  latestStream('session/control', 'host-1').push({
    type: 'item',
    value: {
      type: 'baseline',
      value: {
        projections: {
          s1: { asOfSeq: 1, values: { title: 'R1', subagentCatalog: [{ id: 'child-1', mode: 'one-shot' }], inbox: { 'next-turn': [{ source: { kind: 'user', rpcId: 'rpc-1' } }], 'next-step': [] } } },
        },
      },
    },
  })
  latestStream('session/control', 'host-2').push({
    type: 'item',
    value: { type: 'baseline', value: { projections: { s2: { asOfSeq: 2, values: { title: 'R2' } } } } },
  })
  await waitFor(() => valuesFor('c1').some(value => value.type === 'baseline'), 'control baseline is synthesized')
  const controlBaselines = valuesFor('c1').filter(value => value.type === 'baseline')
  assert.equal(controlBaselines.length, 1, 'exactly one control baseline is delivered')
  const controlProjections = controlBaselines[0].value.projections
  assert.deepEqual(Object.keys(controlProjections).sort(), ['local-s', 'mhh:host-1:s1', 'mhh:host-2:s2'])
  assert.equal(controlProjections['mhh:host-1:s1'].values.title, 'R1')
  assert.equal(controlProjections['mhh:host-1:s1'].values.subagentCatalog[0].id, 'mhh:host-1:child-1', 'control baseline subagentCatalog ids are virtualized')
  assert.equal(controlProjections['mhh:host-1:s1'].values.inbox['next-turn'][0].source.rpcId, 'rpc-1', 'inbox rpcId is not virtualized')
  latestStream('session/control', 'host-1').push({
    type: 'item',
    value: {
      type: 'projection',
      sessionId: 's1',
      seq: 2,
      changes: [
        { key: 'title', val: 'R1b' },
        { key: 'subagentCatalog', val: [{ id: 'child-2', mode: 'one-shot' }] },
      ],
    },
  })
  await waitFor(() => valuesFor('c1').some(value => value.type === 'projection'), 'remote control projection arrives')
  const controlProjection = valuesFor('c1').find(value => value.type === 'projection')
  assert.equal(controlProjection.sessionId, 'mhh:host-1:s1')
  assert.equal(controlProjection.changes[1].val[0].id, 'mhh:host-1:child-2')
  localItem('c1', { type: 'projection', sessionId: 'local-s', seq: 6, changes: [{ key: 'title', val: 'Local2' }] })
  await waitFor(() => valuesFor('c1').some(value => value.type === 'projection' && value.sessionId === 'local-s'), 'local control projection passes through unchanged')

  openLocal('c2', 'session/control')
  await waitFor(() => streamsForKey('session/control:host-1').length === 2 && streamsForKey('session/control:host-2').length === 2, 'second control generation opens remote streams')
  const c2Host1 = streamsForKey('session/control:host-1').at(-1).stream
  const c2Host2 = streamsForKey('session/control:host-2').at(-1).stream
  localItem('c2', { type: 'baseline', value: { projections: {} } })
  c2Host1.push({ type: 'item', value: { type: 'baseline', value: { projections: { s1: { asOfSeq: 1, values: { title: 'Early' } } } } } })
  await waitFor(() => valuesFor('c2').some(value => value.type === 'baseline'), 'control baseline flushes after the timeout without the late host')
  assert.deepEqual(Object.keys(valuesFor('c2').find(value => value.type === 'baseline').value.projections), ['mhh:host-1:s1'])
  c2Host2.push({ type: 'item', value: { type: 'baseline', value: { projections: { s2: { asOfSeq: 3, values: { title: 'Late', subagentCatalog: [{ id: 'child-3', mode: 'one-shot' }] } } } } } })
  await waitFor(() => valuesFor('c2').some(value => value.type === 'projection' && value.sessionId === 'mhh:host-2:s2'), 'late control baseline becomes a projection frame')
  const lateProjection = valuesFor('c2').find(value => value.type === 'projection' && value.sessionId === 'mhh:host-2:s2')
  assert.equal(lateProjection.seq, 3)
  assert.equal(lateProjection.changes.find(change => change.key === 'subagentCatalog').val[0].id, 'mhh:host-2:child-3')

  openLocal('c3', 'session/control')
  await waitFor(() => streamsForKey('session/control:host-1').length === 3 && streamsForKey('session/control:host-2').length === 3, 'third control generation opens remote streams')
  for (let index = 0; index < 1200; index += 1) {
    localItem('c3', { type: 'projection', sessionId: 'local-s', seq: index, changes: [{ key: 'title', val: `T${index}` }] })
  }
  localItem('c3', { type: 'baseline', value: { projections: {} } })
  streamsForKey('session/control:host-1').at(-1).stream.push({ type: 'item', value: { type: 'baseline', value: { projections: {} } } })
  streamsForKey('session/control:host-2').at(-1).stream.push({ type: 'item', value: { type: 'baseline', value: { projections: {} } } })
  await waitFor(() => valuesFor('c3').some(value => value.type === 'baseline'), 'bounded control baseline flushes')
  assert.equal(valuesFor('c3').filter(value => value.type === 'projection').length, 1000, 'pending increments are capped at 1000')

  openLocal('c4', 'session/control')
  await waitFor(() => streamsForKey('session/control:host-1').length === 4 && streamsForKey('session/control:host-2').length === 4, 'fourth control generation opens remote streams')
  for (let index = 0; index < 50; index += 1) {
    localItem('c4', { type: 'projection', sessionId: 'local-s', seq: index, changes: [{ key: 'title', val: `D${index}` }] })
  }
  await delay(300)
  localItem('c4', { type: 'baseline', value: { projections: {} } })
  streamsForKey('session/control:host-1').at(-1).stream.push({ type: 'item', value: { type: 'baseline', value: { projections: {} } } })
  streamsForKey('session/control:host-2').at(-1).stream.push({ type: 'item', value: { type: 'baseline', value: { projections: {} } } })
  await waitFor(() => valuesFor('c4').some(value => value.type === 'baseline'), 'timed-out control baseline still flushes later')
  assert.equal(valuesFor('c4').filter(value => value.type === 'projection').length, 0, 'pending increments are discarded when the baseline times out')

  openLocal('st1', 'sessionStatus/follow')
  await waitFor(() => latestStream('sessionStatus/follow', 'host-1') && latestStream('sessionStatus/follow', 'host-2'), 'status streams open for every host')
  const statusItem = (sessionId, completedTurn) => ({ sessionId, completedTurn, failed: false, readTurn: completedTurn, manualUnread: false })
  localItem('st1', { type: 'baseline', items: [statusItem('local-s', 1)] })
  latestStream('sessionStatus/follow', 'host-1').push({ type: 'item', value: { type: 'baseline', items: [statusItem('s1', 2)] } })
  latestStream('sessionStatus/follow', 'host-2').push({ type: 'item', value: { type: 'baseline', items: [statusItem('s2', 3)] } })
  await waitFor(() => valuesFor('st1').some(value => value.type === 'baseline'), 'status baseline is synthesized')
  const statusBaselines = valuesFor('st1').filter(value => value.type === 'baseline')
  assert.equal(statusBaselines.length, 1, 'exactly one status baseline is delivered')
  assert.deepEqual(statusBaselines[0].items.map(item => item.sessionId), ['local-s', 'mhh:host-1:s1', 'mhh:host-2:s2'])
  latestStream('sessionStatus/follow', 'host-1').push({ type: 'item', value: { type: 'changed', state: statusItem('s1', 4) } })
  await waitFor(() => valuesFor('st1').some(value => value.type === 'changed'), 'remote status change arrives')
  assert.equal(valuesFor('st1').find(value => value.type === 'changed').state.sessionId, 'mhh:host-1:s1')
  localItem('st1', { type: 'changed', state: statusItem('local-s', 5) })
  await waitFor(() => valuesFor('st1').some(value => value.type === 'changed' && value.state.sessionId === 'local-s'), 'local status change passes through unchanged')

  openLocal('st2', 'sessionStatus/follow')
  await waitFor(() => streamsForKey('sessionStatus/follow:host-1').length === 2 && streamsForKey('sessionStatus/follow:host-2').length === 2, 'second status generation opens remote streams')
  const st2Host1 = streamsForKey('sessionStatus/follow:host-1').at(-1).stream
  const st2Host2 = streamsForKey('sessionStatus/follow:host-2').at(-1).stream
  localItem('st2', { type: 'baseline', items: [] })
  st2Host1.push({ type: 'item', value: { type: 'baseline', items: [statusItem('s1', 2)] } })
  await waitFor(() => valuesFor('st2').some(value => value.type === 'baseline'), 'status baseline flushes after the timeout')
  st2Host2.push({ type: 'item', value: { type: 'baseline', items: [statusItem('s2', 3), statusItem('s3', 4)] } })
  await waitFor(() => valuesFor('st2').filter(value => value.type === 'changed').length === 2, 'late status baseline becomes changed frames')
  assert.deepEqual(valuesFor('st2').filter(value => value.type === 'changed').map(value => value.state.sessionId), ['mhh:host-2:s2', 'mhh:host-2:s3'])

  openLocal('w1', 'workspace/follow')
  await waitFor(() => latestStream('workspace/follow', 'host-1') && latestStream('workspace/follow', 'host-2'), 'workspace streams open for every host')
  const workspaceView = (workspaceId, environmentId, path, title, sessionIds) => ({
    workspaceId, defaultEnvironmentId: environmentId, path, title, sessionIds,
  })
  localItem('w1', {
    type: 'baseline',
    value: {
      items: [workspaceView('lw1', 'le1', '/local/a', 'Local', ['ls1'])],
      environments: [{ environmentId: 'le1', resources: [{ path: '/local/a' }] }],
      archivedSessionIds: ['la'],
      pinnedSessionIds: ['lp'],
    },
  })
  latestStream('workspace/follow', 'host-1').push({
    type: 'item',
    value: {
      type: 'baseline',
      value: {
        items: [workspaceView('w1', 'e1', '/remote/a', 'RA', ['s1'])],
        environments: [{ environmentId: 'e1', resources: [{ path: '/remote/a' }] }],
        archivedSessionIds: ['s1'],
        pinnedSessionIds: ['s1'],
      },
    },
  })
  latestStream('workspace/follow', 'host-2').push({
    type: 'item',
    value: {
      type: 'baseline',
      value: {
        items: [workspaceView('w2', 'e2', '/remote/b', 'RB', ['t1'])],
        environments: [{ environmentId: 'e2', resources: [{ path: '/remote/b' }, { path: '/remote/a' }] }],
        archivedSessionIds: [],
        pinnedSessionIds: [],
      },
    },
  })
  await waitFor(() => valuesFor('w1').some(value => value.type === 'baseline'), 'workspace baseline is synthesized')
  const workspaceBaseline = valuesFor('w1').find(value => value.type === 'baseline')
  assert.equal(valuesFor('w1').filter(value => value.type === 'baseline').length, 1, 'exactly one workspace baseline is delivered')
  assert.deepEqual(workspaceBaseline.value.items.map(item => item.workspaceId), ['lw1', 'mhh:host-1:w1', 'mhh:host-2:w2'])
  assert.deepEqual(workspaceBaseline.value.environments.map(env => env.environmentId), ['le1', 'mhh:host-1:e1', 'mhh:host-2:e2'])
  assert.deepEqual(workspaceBaseline.value.archivedSessionIds, ['la', 'mhh:host-1:s1'])
  assert.deepEqual(workspaceBaseline.value.pinnedSessionIds, ['lp', 'mhh:host-1:s1'])
  assert.equal(workspaceBaseline.value.items[1].defaultEnvironmentId, 'mhh:host-1:e1')
  assert.deepEqual(workspaceBaseline.value.items[1].sessionIds, ['mhh:host-1:s1'])
  const host1Workspace = latestStream('workspace/follow', 'host-1')
  host1Workspace.push({
    type: 'item',
    value: {
      type: 'upsert',
      workspace: workspaceView('w3', 'e3', '/remote/c', 'RC', ['s4']),
    },
  })
  await waitFor(() => valuesFor('w1').some(value => value.type === 'upsert'), 'remote workspace upsert arrives')
  const upsert = valuesFor('w1').find(value => value.type === 'upsert')
  assert.equal(upsert.workspace.workspaceId, 'mhh:host-1:w3')
  assert.equal(upsert.workspace.defaultEnvironmentId, 'mhh:host-1:e3')
  assert.deepEqual(upsert.workspace.sessionIds, ['mhh:host-1:s4'])
  latestStream('workspace/follow', 'host-2').push({ type: 'item', value: { type: 'remove', workspaceId: 'w2' } })
  await waitFor(() => valuesFor('w1').some(value => value.type === 'remove'), 'remote workspace remove arrives')
  assert.equal(valuesFor('w1').find(value => value.type === 'remove').workspaceId, 'mhh:host-2:w2')
  host1Workspace.push({ type: 'item', value: { type: 'order', workspaceIds: ['w3', 'w1'] } })
  await waitFor(() => valuesFor('w1').some(value => value.type === 'order'), 'remote workspace order arrives')
  assert.deepEqual(valuesFor('w1').find(value => value.type === 'order').workspaceIds, ['lw1', 'mhh:host-1:w3', 'mhh:host-1:w1'])
  host1Workspace.push({ type: 'item', value: { type: 'archived', archivedSessionIds: ['s1', 's3'] } })
  await waitFor(() => valuesFor('w1').some(value => value.type === 'archived'), 'remote archived set arrives')
  assert.deepEqual(valuesFor('w1').find(value => value.type === 'archived').archivedSessionIds, ['la', 'mhh:host-1:s1', 'mhh:host-1:s3'])
  host1Workspace.push({ type: 'item', value: { type: 'pinned', pinnedSessionIds: ['s3'] } })
  await waitFor(() => valuesFor('w1').some(value => value.type === 'pinned'), 'remote pinned set arrives')
  assert.deepEqual(valuesFor('w1').find(value => value.type === 'pinned').pinnedSessionIds, ['lp', 'mhh:host-1:s3'])
  host1Workspace.push({ type: 'item', value: { type: 'environment', environment: { environmentId: 'e3', resources: [{ path: '/remote/c' }] } } })
  await waitFor(() => valuesFor('w1').some(value => value.type === 'environment'), 'remote environment arrives')
  assert.equal(valuesFor('w1').find(value => value.type === 'environment').environment.environmentId, 'mhh:host-1:e3')
  host1Workspace.push({ type: 'item', value: { type: 'environmentRemoved', environmentId: 'e3' } })
  await waitFor(() => valuesFor('w1').some(value => value.type === 'environmentRemoved'), 'remote environment removal arrives')
  assert.equal(valuesFor('w1').find(value => value.type === 'environmentRemoved').environmentId, 'mhh:host-1:e3')
  localItem('w1', { type: 'upsert', workspace: workspaceView('lw2', 'le2', '/local/b', 'Local2', ['ls2']) })
  await waitFor(() => valuesFor('w1').some(value => value.type === 'upsert' && value.workspace.workspaceId === 'lw2'), 'local workspace increment passes through unchanged')
  localItem('w1', { type: 'archived', archivedSessionIds: ['la', 'ls2'] })
  await waitFor(() => valuesFor('w1').filter(value => value.type === 'archived').length === 2, 'local archived set arrives')
  assert.deepEqual(valuesFor('w1').filter(value => value.type === 'archived').at(-1).archivedSessionIds, ['la', 'ls2', 'mhh:host-1:s1', 'mhh:host-1:s3'])
  localItem('w1', { type: 'pinned', pinnedSessionIds: ['lp2'] })
  await waitFor(() => valuesFor('w1').filter(value => value.type === 'pinned').length === 2, 'local pinned set arrives')
  assert.deepEqual(valuesFor('w1').filter(value => value.type === 'pinned').at(-1).pinnedSessionIds, ['lp2', 'mhh:host-1:s3'])
  localItem('w1', { type: 'order', workspaceIds: ['lw2', 'lw1'] })
  await waitFor(() => valuesFor('w1').some(value => value.type === 'order' && value.workspaceIds[0] === 'lw2'), 'local workspace order arrives')
  assert.deepEqual(valuesFor('w1').filter(value => value.type === 'order').at(-1).workspaceIds, ['lw2', 'lw1', 'mhh:host-1:w3', 'mhh:host-1:w1'])

  rpcResponder = async () => new Response(JSON.stringify({ ok: true, value: { unavailable: [] } }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
  const checkFor = async (path) => {
    const beforeRpc = rpcCalls.length
    const beforeLocal = localCalls.length
    await router.fetch('api/workspace/checkResources', rpcRequest('chk', 'workspace/checkResources', {
      request: { resources: [{ path }] },
    }))
    return { rpc: rpcCalls.slice(beforeRpc), local: localCalls.slice(beforeLocal) }
  }
  const checkA = await checkFor('/remote/a')
  assert.equal(checkA.rpc.length, 1)
  assert.equal(checkA.rpc[0].hostId, 'host-1', 'ambiguous workspace paths use the first host')
  assert.equal(checkA.rpc[0].endpoint, 'workspace/checkResources')
  assert.deepEqual(checkA.rpc[0].args, { request: { resources: [{ path: '/remote/a' }] } })
  const checkB = await checkFor('/remote/b')
  assert.equal(checkB.rpc[0].hostId, 'host-2')
  const checkLocal = await checkFor('/local/a')
  assert.equal(checkLocal.rpc.length, 0, 'local paths stay on the local host')
  assert.equal(checkLocal.local.length, 1)

  rpcResponder = async () => new Response(JSON.stringify({
    ok: true,
    value: {
      workspace: {
        workspaceId: 'w1',
        defaultEnvironmentId: 'e1',
        path: '/remote/a',
        title: 'Renamed',
        sessionIds: ['s1'],
      },
    },
  }), { status: 200, headers: { 'content-type': 'application/json' } })
  const renamed = await router.fetch('api/workspace/rename', rpcRequest('rn', 'workspace/rename', {
    request: { workspaceId: 'mhh:host-1:w1', title: 'Renamed' },
  }))
  const renamedData = await renamed.json()
  assert.equal(rpcCalls.at(-1).hostId, 'host-1')
  assert.deepEqual(rpcCalls.at(-1).args, { request: { workspaceId: 'w1', title: 'Renamed' } })
  assert.equal(renamedData.result.value.workspace.workspaceId, 'mhh:host-1:w1')
  assert.equal(renamedData.result.value.workspace.defaultEnvironmentId, 'mhh:host-1:e1')
  assert.deepEqual(renamedData.result.value.workspace.sessionIds, ['mhh:host-1:s1'])

  openLocal('w2', 'workspace/follow')
  await waitFor(() => streamsForKey('workspace/follow:host-1').length === 2 && streamsForKey('workspace/follow:host-2').length === 2, 'second workspace generation opens remote streams')
  const w2Host1 = streamsForKey('workspace/follow:host-1').at(-1).stream
  const w2Host2 = streamsForKey('workspace/follow:host-2').at(-1).stream
  localItem('w2', { type: 'baseline', value: { items: [], environments: [], archivedSessionIds: [], pinnedSessionIds: [] } })
  w2Host1.push({ type: 'item', value: { type: 'baseline', value: { items: [workspaceView('x1', 'xe1', '/x/a', 'X', [])], environments: [], archivedSessionIds: [], pinnedSessionIds: [] } } })
  await waitFor(() => valuesFor('w2').some(value => value.type === 'baseline'), 'workspace baseline flushes after the timeout')
  w2Host2.push({
    type: 'item',
    value: {
      type: 'baseline',
      value: {
        items: [workspaceView('y1', 'ye1', '/y/a', 'Y', ['ys1'])],
        environments: [{ environmentId: 'ye1', resources: [{ path: '/y/a' }] }],
        archivedSessionIds: ['ys1'],
        pinnedSessionIds: ['ys1'],
      },
    },
  })
  await waitFor(() => valuesFor('w2').some(value => value.type === 'replace'), 'late workspace baseline becomes a replace increment')
  const lateWorkspaceValues = valuesFor('w2')
  assert.equal(lateWorkspaceValues.filter(value => value.type === 'replace').length, 1, 'exactly one replace increment is emitted')
  assert.ok(!lateWorkspaceValues.some(value => ['upsert', 'environment', 'archived', 'pinned', 'remove', 'environmentRemoved'].includes(value.type)), 'late baselines do not emit individual increments')
  const lateReplace = lateWorkspaceValues.find(value => value.type === 'replace')
  assert.deepEqual(lateReplace.value.items.map(item => item.workspaceId), ['mhh:host-1:x1', 'mhh:host-2:y1'])
  assert.deepEqual(lateReplace.value.environments.map(environment => environment.environmentId), ['mhh:host-2:ye1'])
  assert.deepEqual(lateReplace.value.archivedSessionIds, ['mhh:host-2:ys1'])
  assert.deepEqual(lateReplace.value.pinnedSessionIds, ['mhh:host-2:ys1'])

  openLocal('q1', 'session/searchStream', {
    request: { query: 'needle', seen: ['mhh:host-1:s1', 'mhh:host-2:t1', 'local-seen'] },
  })
  await waitFor(() => latestStream('session/searchStream', 'host-1') && latestStream('session/searchStream', 'host-2'), 'search streams open for every host')
  const q1Host1 = latestStream('session/searchStream', 'host-1')
  const q1Host2 = latestStream('session/searchStream', 'host-2')
  const q1Calls = streamCalls.filter(call => call.body.endpoint === 'session/searchStream')
  assert.deepEqual(q1Calls.find(call => call.body.hostId === 'host-1').body.args, { request: { query: 'needle', seen: ['s1'] } })
  assert.deepEqual(q1Calls.find(call => call.body.hostId === 'host-2').body.args, { request: { query: 'needle', seen: ['t1'] } })
  const localSearchOpen = real.sent.map(line => JSON.parse(line)).find(frame => frame.type === 'open' && frame.streamId === 'q1')
  assert.deepEqual(localSearchOpen.payload.args, { request: { query: 'needle', seen: ['mhh:host-1:s1', 'mhh:host-2:t1', 'local-seen'] } }, 'local search keeps its original seen ids')
  const searchItem = (sessionId) => ({ sessionId, title: sessionId, field: 'title', snippet: 'needle', highlights: [] })
  localItem('q1', { type: 'matches', items: [searchItem('local-s')] })
  q1Host1.push({ type: 'item', value: { type: 'matches', items: [searchItem('s1')] } })
  await waitFor(() => valuesFor('q1').filter(value => value.type === 'matches').length === 2, 'local and remote matches arrive')
  assert.deepEqual(valuesFor('q1').filter(value => value.type === 'matches').map(value => value.items[0].sessionId), ['local-s', 'mhh:host-1:s1'])
  q1Host2.push({ type: 'item', value: { type: 'done', hasMore: true, available: true, complete: true } })
  localItem('q1', { type: 'done', hasMore: false, available: true, complete: true })
  localEnd('q1')
  await delay(30)
  assert.ok(!valuesFor('q1').some(value => value.type === 'done'), 'search waits for every source before done')
  assert.ok(!messages.some(message => message.streamId === 'q1' && message.type === 'end'), 'local search end is held until the composed done')
  q1Host1.push({ type: 'item', value: { type: 'done', hasMore: false, available: false, complete: false } })
  await waitFor(() => valuesFor('q1').some(value => value.type === 'done'), 'composed search done arrives')
  const searchDone = valuesFor('q1').find(value => value.type === 'done')
  assert.deepEqual(searchDone, { type: 'done', hasMore: true, available: true, complete: true }, 'unavailable sources do not fail or block the composed search')
  await waitFor(() => messages.some(message => message.streamId === 'q1' && message.type === 'end'), 'composed search end arrives')
  assert.equal(messages.filter(message => message.streamId === 'q1' && message.type === 'end').length, 1, 'only one search end is sent')
  assert.equal(valuesFor('q1').filter(value => value.type === 'done').length, 1, 'only one search done is sent')

  const searchCallsBefore = streamCalls.filter(call => call.body.endpoint === 'session/searchStream').length
  openLocal('q2', 'session/searchStream', { request: { query: 'other' } })
  await waitFor(() => streamCalls.filter(call => call.body.endpoint === 'session/searchStream').length === searchCallsBefore + 2, 'second search opens remote streams')
  const q2Calls = streamCalls.filter(call => call.body.endpoint === 'session/searchStream').slice(searchCallsBefore)
  const q2Host1 = q2Calls.find(call => call.body.hostId === 'host-1').stream
  const q2Host2 = q2Calls.find(call => call.body.hostId === 'host-2').stream
  localItem('q2', { type: 'done', hasMore: false, available: true, complete: true })
  q2Host1.push({ type: 'error', error: { code: 'boom', message: 'search failed', details: {} } })
  q2Host2.push({ type: 'item', value: { type: 'done', hasMore: false, available: true, complete: true } })
  await waitFor(() => valuesFor('q2').some(value => value.type === 'done'), 'failed remote search still completes')
  const q2Done = valuesFor('q2').find(value => value.type === 'done')
  assert.equal(q2Done.available, true, 'a failed remote search leaves the composed search available')
  assert.equal(q2Done.complete, true, 'a failed remote search counts as complete so the built-in search does not retry')
  await waitFor(() => messages.some(message => message.streamId === 'q2' && message.type === 'end'), 'failed remote search still ends')
  await delay(80)
  assert.equal(streamCalls.filter(call => call.body.endpoint === 'session/searchStream').length, searchCallsBefore + 2, 'failed search streams do not reconnect')

  openLocal('q3', 'session/searchStream', { request: { query: 'cancel' } })
  await waitFor(() => streamCalls.filter(call => call.body.endpoint === 'session/searchStream').length === searchCallsBefore + 4, 'third search opens remote streams')
  const q3Calls = streamCalls.filter(call => call.body.endpoint === 'session/searchStream').slice(searchCallsBefore + 2)
  socket.send(JSON.stringify({ type: 'cancel', streamId: 'q3' }))
  await waitFor(() => q3Calls.every(call => call.stream.isAborted()), 'search cancel aborts remote fetches')
  assert.deepEqual(JSON.parse(real.sent.at(-1)), { type: 'cancel', streamId: 'q3' })

  const q4Before = streamCalls.filter(call => call.body.endpoint === 'session/searchStream').length
  openLocal('q4', 'session/searchStream', { request: { query: 'chunked' } })
  await waitFor(() => streamCalls.filter(call => call.body.endpoint === 'session/searchStream').length === q4Before + 2, 'fourth search opens remote streams')
  const q4Calls = streamCalls.filter(call => call.body.endpoint === 'session/searchStream').slice(q4Before)
  const q4Host1 = q4Calls.find(call => call.body.hostId === 'host-1').stream
  const q4Host2 = q4Calls.find(call => call.body.hostId === 'host-2').stream
  localItem('q4', { type: 'done', hasMore: false, available: true, complete: false, progress: { state: 'building' } })
  localEnd('q4')
  q4Host1.pushRaw(`${JSON.stringify({ type: 'item', value: { type: 'matches', items: [searchItem('s4')] } })}\n${JSON.stringify({ type: 'item', value: { type: 'done', hasMore: false, available: true, complete: true } })}\n`)
  await waitFor(() => valuesFor('q4').some(value => value.type === 'matches' && value.items[0].sessionId === 'mhh:host-1:s4'), 'a chunk with matches and done processes both frames')
  q4Host1.pushRaw(`${JSON.stringify({ type: 'item', value: { type: 'matches', items: [searchItem('late')] } })}\n`)
  await delay(30)
  assert.ok(!valuesFor('q4').some(value => value.type === 'matches' && value.items.some(item => item.sessionId === 'mhh:host-1:late')), 'matches after a source done are ignored')
  q4Host2.push({ type: 'item', value: { type: 'done', hasMore: false, available: true, complete: true } })
  await waitFor(() => valuesFor('q4').some(value => value.type === 'done'), 'composed search done arrives after a chunked source')
  assert.deepEqual(
    valuesFor('q4').find(value => value.type === 'done'),
    { type: 'done', hasMore: false, available: true, complete: false, progress: { state: 'building' } },
    'progress is passed through from an available local source',
  )

  const followRouter = transport.createTransportRouter({
    fetch: fakeFetch,
    WebSocket: FakeWebSocket,
    baseURI: 'http://local.test/',
    eventsRefreshMs: 30,
    eventsRetryMs: 20,
    eventsRetryMaxMs: 60,
    baselineTimeoutMs: 1000,
  })
  hostsPayload = { hosts: [{ id: 'host-1' }] }
  const followSocket = followRouter.createWebSocket('http://local.test/api/remote.mux')
  const followReal = wsInstances.at(-1)
  const followMessages = []
  followSocket.addEventListener('message', event => followMessages.push(JSON.parse(event.data)))
  const followValues = (streamId) => followMessages.filter(message => message.streamId === streamId && message.type === 'item').map(message => message.value)
  try {
    const controlCallsBefore = streamsForKey('session/control:host-1').length
    followSocket.send(JSON.stringify({ type: 'open', streamId: 'f1', endpoint: 'session/control', payload: { args: {} } }))
    await waitFor(() => streamsForKey('session/control:host-1').length === controlCallsBefore + 1, 'follow control stream opens')
    followReal.emit('message', { data: JSON.stringify({ type: 'item', streamId: 'f1', value: { type: 'baseline', value: { projections: {} } } }) })
    streamsForKey('session/control:host-1').at(-1).stream.push({
      type: 'item',
      value: { type: 'baseline', value: { projections: { s1: { asOfSeq: 1, values: { title: 'One' } } } } },
    })
    await waitFor(() => followValues('f1').some(value => value.type === 'baseline'), 'follow control baseline arrives')
    streamsForKey('session/control:host-1').at(-1).stream.push({ type: 'end' })
    await waitFor(() => streamsForKey('session/control:host-1').length === controlCallsBefore + 2, 'ended control stream reconnects')
    streamsForKey('session/control:host-1').at(-1).stream.push({
      type: 'item',
      value: { type: 'baseline', value: { projections: { s1: { asOfSeq: 2, values: { title: 'Two' } } } } },
    })
    await waitFor(() => followValues('f1').some(value => value.type === 'projection' && value.sessionId === 'mhh:host-1:s1'), 'reconnect baseline becomes projections')
    const host2ControlCallsBefore = streamsForKey('session/control:host-2').length
    hostsPayload = { hosts: [{ id: 'host-1' }, { id: 'host-2' }] }
    await waitFor(() => streamsForKey('session/control:host-2').length === host2ControlCallsBefore + 1, 'added host opens a control stream')
    streamsForKey('session/control:host-2').at(-1).stream.push({
      type: 'item',
      value: { type: 'baseline', value: { projections: { t1: { asOfSeq: 1, values: { title: 'T' } } } } },
    })
    await waitFor(() => followValues('f1').some(value => value.type === 'projection' && value.sessionId === 'mhh:host-2:t1'), 'added host baseline becomes projections')

    const checkPath = async (path) => {
      const rpcBefore = rpcCalls.length
      const localBefore = localCalls.length
      await followRouter.fetch('api/workspace/checkResources', rpcRequest('chk-follow', 'workspace/checkResources', {
        request: { resources: [{ path }] },
      }))
      return {
        rpcDelta: rpcCalls.length - rpcBefore,
        localDelta: localCalls.length - localBefore,
        hostId: rpcCalls.length > rpcBefore ? rpcCalls.at(-1).hostId : null,
      }
    }
    const workspaceBaseline = (items) => ({
      type: 'baseline',
      value: { items, environments: [], archivedSessionIds: [], pinnedSessionIds: [] },
    })
    const fwHost1CallsBefore = streamsForKey('workspace/follow:host-1').length
    const fwHost2CallsBefore = streamsForKey('workspace/follow:host-2').length
    followSocket.send(JSON.stringify({ type: 'open', streamId: 'fw', endpoint: 'workspace/follow', payload: { args: {} } }))
    await waitFor(() => streamsForKey('workspace/follow:host-1').length === fwHost1CallsBefore + 1 && streamsForKey('workspace/follow:host-2').length === fwHost2CallsBefore + 1, 'follow workspace streams open')
    const fwHost1Stream = streamsForKey('workspace/follow:host-1').at(-1).stream
    const fwHost2Stream = streamsForKey('workspace/follow:host-2').at(-1).stream
    followReal.emit('message', { data: JSON.stringify({ type: 'item', streamId: 'fw', value: workspaceBaseline([workspaceView('lf1', 'lfe1', '/shared/follow', 'Local follow', [])]) }) })
    fwHost1Stream.push({
      type: 'item',
      value: workspaceBaseline([
        workspaceView('fw1', 'fe1', '/remote/follow', 'F', []),
        workspaceView('fw-collide', 'fe-collide', '/shared/follow', 'Collide', []),
      ]),
    })
    fwHost2Stream.push({
      type: 'item',
      value: workspaceBaseline([workspaceView('fw2', 'fe2', '/remote/follow2', 'F2', [])]),
    })
    await waitFor(() => followValues('fw').some(value => value.type === 'baseline'), 'follow workspace baseline arrives')
    const localPriority = await checkPath('/shared/follow')
    assert.equal(localPriority.rpcDelta, 0, 'a local workspace path wins over a colliding remote path')
    assert.equal(localPriority.localDelta, 1)
    const remotePath = await checkPath('/remote/follow')
    assert.equal(remotePath.hostId, 'host-1', 'remote workspace paths route to the owning host')

    const host1WorkspaceCalls = streamsForKey('workspace/follow:host-1').length
    fwHost1Stream.push({ type: 'end' })
    await waitFor(() => streamsForKey('workspace/follow:host-1').length === host1WorkspaceCalls + 1, 'ended workspace stream reconnects')
    const reconnectedHost1 = streamsForKey('workspace/follow:host-1').at(-1).stream
    reconnectedHost1.push({ type: 'item', value: workspaceBaseline([]) })
    await waitFor(
      () => followValues('fw').filter(value => value.type === 'replace').some(value => !value.value.items.some(item => item.workspaceId === 'mhh:host-1:fw1')),
      'reconnect baseline replaces the merged workspace state',
    )
    assert.ok(!followValues('fw').some(value => value.type === 'remove' || value.type === 'environmentRemoved'), 'reconnects do not emit individual remove increments')
    reconnectedHost1.push({
      type: 'item',
      value: workspaceBaseline([workspaceView('fw1', 'fe1', '/remote/follow', 'F', [])]),
    })
    await waitFor(
      () => followValues('fw').filter(value => value.type === 'replace').some(value => value.value.items.some(item => item.workspaceId === 'mhh:host-1:fw1')),
      'reconnect baseline restores the workspace',
    )

    hostsPayload = { hosts: [{ id: 'host-2' }] }
    await waitFor(() => reconnectedHost1.isAborted(), 'removed host workspace stream aborts')
    await waitFor(
      () => followValues('fw').at(-1).type === 'replace' && !followValues('fw').at(-1).value.items.some(item => item.workspaceId === 'mhh:host-1:fw1'),
      'host removal replaces the merged workspace state',
    )
    assert.ok(!followValues('fw').some(value => value.type === 'remove' || value.type === 'environmentRemoved'), 'host removal does not emit individual remove increments')
    const afterRemove = await checkPath('/remote/follow')
    assert.equal(afterRemove.rpcDelta, 0, 'removed host workspace paths leave the path map')
    assert.equal(afterRemove.localDelta, 1)

    const host1CallsBeforeReadd = streamsForKey('workspace/follow:host-1').length
    hostsPayload = { hosts: [{ id: 'host-1' }, { id: 'host-2' }] }
    await waitFor(() => streamsForKey('workspace/follow:host-1').length === host1CallsBeforeReadd + 1, 're-added host opens a workspace stream')
    streamsForKey('workspace/follow:host-1').at(-1).stream.push({
      type: 'item',
      value: workspaceBaseline([workspaceView('fw1', 'fe1', '/remote/follow', 'F', [])]),
    })
    await waitFor(
      () => followValues('fw').at(-1).type === 'replace' && followValues('fw').at(-1).value.items.some(item => item.workspaceId === 'mhh:host-1:fw1'),
      're-added host workspace is resurrected',
    )
    const afterReadd = await checkPath('/remote/follow')
    assert.equal(afterReadd.hostId, 'host-1', 're-added host paths route again')

    assert.equal((await checkPath('/remote/follow2')).hostId, 'host-2')
    followSocket.send(JSON.stringify({ type: 'cancel', streamId: 'fw' }))
    await waitFor(() => !followValues('fw') || JSON.parse(followReal.sent.at(-1)).streamId === 'fw', 'workspace cancel reaches the local mux')
    const afterCancel = await checkPath('/remote/follow2')
    assert.equal(afterCancel.rpcDelta, 0, 'cancelled stream paths are released')
    assert.equal(afterCancel.localDelta, 1)

    const host2CallsBeforeClose = streamsForKey('workspace/follow:host-2').length
    followSocket.send(JSON.stringify({ type: 'open', streamId: 'fw-close', endpoint: 'workspace/follow', payload: { args: {} } }))
    await waitFor(() => streamsForKey('workspace/follow:host-2').length === host2CallsBeforeClose + 1, 'close test workspace streams open')
    streamsForKey('workspace/follow:host-2').at(-1).stream.push({
      type: 'item',
      value: workspaceBaseline([workspaceView('fw2', 'fe2', '/remote/follow2', 'F2', [])]),
    })
    await waitFor(async () => (await checkPath('/remote/follow2')).hostId === 'host-2', 'close test workspace path routes')
    followReal.emit('close', {})
    const afterClose = await checkPath('/remote/follow2')
    assert.equal(afterClose.rpcDelta, 0, 'socket close releases composed stream paths')
    assert.equal(afterClose.localDelta, 1)
    followSocket.send(JSON.stringify({ type: 'cancel', streamId: 'f1' }))
    await waitFor(() => followValues('f1').length > 0 && JSON.parse(followReal.sent.at(-1)).streamId === 'f1', 'follow cancel reaches the local mux')
  } finally {
    followReal.emit('close', {})
  }

  real.emit('close', {})
})

await test('Transport router merges same-path workspaces across hosts when project merge is enabled', async () => {
  const transport = await import(pathToFileURL(join(pkgDir, 'lib', 'transport-router.js')).href)
  const workspaceMerge = await import(pathToFileURL(join(pkgDir, 'lib', 'protocol', 'workspace-merge.js')).href)
  const hostCountField = workspaceMerge.WORKSPACE_HOST_COUNT_FIELD
  const memberIdsField = workspaceMerge.WORKSPACE_MEMBER_IDS_FIELD
  const encoder = new TextEncoder()
  const savedMarker = globalThis.__DSH_MULTI_HOST_PROJECT_MERGE__
  const controllable = (init) => {
    let controllerRef = null
    const response = new Response(new ReadableStream({
      start(controller) {
        controllerRef = controller
        const signal = init?.signal
        if (signal !== undefined && signal !== null) {
          const onAbort = () => {
            try { controller.error(new DOMException('aborted', 'AbortError')) } catch {}
          }
          if (signal.aborted) onAbort()
          else signal.addEventListener('abort', onAbort, { once: true })
        }
      },
    }), { status: 200, headers: { 'content-type': 'application/x-ndjson' } })
    return {
      response,
      push(value) {
        if (controllerRef === null) throw new Error('stream not started')
        controllerRef.enqueue(encoder.encode(JSON.stringify(value) + '\n'))
      },
      close() {
        if (controllerRef === null) return
        try { controllerRef.close() } catch {}
      },
    }
  }
  const createHarness = () => {
    const streamsByKey = new Map()
    const fakeFetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      let body = null
      if (typeof init?.body === 'string') {
        try { body = JSON.parse(init.body) } catch { body = null }
      }
      if (url.includes('/api/multi-host-hub/hosts')) {
        return new Response(JSON.stringify({ hosts: [{ id: 'host-1' }, { id: 'host-2' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (url.includes('/transport/stream')) {
        const stream = controllable(init)
        streamsByKey.set(body.endpoint + ':' + body.hostId, stream)
        return stream.response
      }
      return new Response(JSON.stringify({
        type: 'server-response',
        rpcId: body?.rpcId,
        result: { ok: true, value: { passthrough: true } },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    const wsInstances = []
    class FakeWebSocket {
      constructor(url) {
        this.url = url
        this.readyState = 0
        this.sent = []
        this.listeners = { open: [], message: [], error: [], close: [] }
        this.closed = false
        wsInstances.push(this)
      }
      addEventListener(type, handler) {
        if (this.listeners[type] === undefined) this.listeners[type] = []
        this.listeners[type].push(handler)
      }
      removeEventListener(type, handler) {
        const list = this.listeners[type] ?? []
        const index = list.indexOf(handler)
        if (index !== -1) list.splice(index, 1)
      }
      send(data) { this.sent.push(data) }
      close(code, reason) {
        this.closed = true
        this.closeArgs = [code, reason]
        this.readyState = 3
        this.emit('close', {})
      }
      emit(type, event) {
        for (const handler of [...(this.listeners[type] ?? [])]) handler(event)
      }
    }
    const router = transport.createTransportRouter({
      fetch: fakeFetch,
      WebSocket: FakeWebSocket,
      baseURI: 'http://local.test/',
      eventsRefreshMs: 60000,
      eventsRetryMs: 20,
      eventsRetryMaxMs: 60,
      baselineTimeoutMs: 200,
    })
    const socket = router.createWebSocket('http://local.test/api/remote.mux')
    const real = wsInstances[0]
    const messages = []
    socket.addEventListener('message', event => messages.push(JSON.parse(event.data)))
    const openLocal = (streamId, endpoint, args = {}) => {
      socket.send(JSON.stringify({ type: 'open', streamId, endpoint, payload: { args } }))
    }
    const localItem = (streamId, value) => real.emit('message', { data: JSON.stringify({ type: 'item', streamId, value }) })
    const latestStream = (endpoint, hostId) => streamsByKey.get(endpoint + ':' + hostId)
    const valuesFor = (streamId) => messages.filter(message => message.streamId === streamId && message.type === 'item').map(message => message.value)
    return { socket, real, messages, openLocal, localItem, latestStream, valuesFor }
  }
  const view = (workspaceId, environmentId, path, title, sessionIds, createdAt, updatedAt) => ({
    workspaceId, defaultEnvironmentId: environmentId, path, title, sessionIds, createdAt, updatedAt,
  })
  const baseline = (items, environments = [], archivedSessionIds = [], pinnedSessionIds = []) => ({
    type: 'baseline',
    value: { items, environments, archivedSessionIds, pinnedSessionIds },
  })
  try {
    globalThis.__DSH_MULTI_HOST_PROJECT_MERGE__ = true
    const merged = createHarness()
    merged.openLocal('m1', 'workspace/follow')
    await waitFor(() => merged.latestStream('workspace/follow', 'host-1') && merged.latestStream('workspace/follow', 'host-2'), 'workspace streams open for project merge')
    merged.localItem('m1', baseline([
      view('lw1', 'le1', '/proj/a', 'Local A', ['ls1'], '2025-01-02T00:00:00.000Z', '2025-01-05T00:00:00.000Z'),
      view('lw2', 'le2', '/proj/b', 'Local B', ['ls2'], '2025-01-02T00:00:00.000Z', '2025-01-02T00:00:00.000Z'),
    ], [
      { environmentId: 'le1', resources: [{ path: '/proj/a' }] },
      { environmentId: 'le2', resources: [{ path: '/proj/b' }] },
    ], ['la'], ['lp']))
    merged.latestStream('workspace/follow', 'host-1').push({ type: 'item', value: baseline([
      view('w1', 'e1', '/proj/a', 'Remote A', ['s1', 's2'], '2025-01-01T00:00:00.000Z', '2025-01-10T00:00:00.000Z'),
      view('w3', 'e3', '/proj/c', 'Remote C', ['s3'], '2025-01-04T00:00:00.000Z', '2025-01-04T00:00:00.000Z'),
      view('w6', 'e6', '', 'Empty one', ['s6'], '2025-01-04T00:00:00.000Z', '2025-01-04T00:00:00.000Z'),
    ], [
      { environmentId: 'e1', resources: [{ path: '/proj/a' }] },
      { environmentId: 'e3', resources: [{ path: '/proj/c' }] },
    ], ['s1'], ['s1']) })
    merged.latestStream('workspace/follow', 'host-2').push({ type: 'item', value: baseline([
      view('w2', 'e2', '/proj/a', 'Host2 A', ['s2', 't1'], '2025-01-03T00:00:00.000Z', '2025-01-07T00:00:00.000Z'),
      view('w4', 'e4', '/proj/d', 'Host2 D', ['t4'], '2025-01-04T00:00:00.000Z', '2025-01-04T00:00:00.000Z'),
      view('w7', 'e7', '', 'Empty two', ['t7'], '2025-01-04T00:00:00.000Z', '2025-01-04T00:00:00.000Z'),
    ], [
      { environmentId: 'e2', resources: [{ path: '/proj/a' }] },
      { environmentId: 'e4', resources: [{ path: '/proj/d' }] },
    ], ['t1'], ['t1']) })
    await waitFor(() => merged.valuesFor('m1').some(value => value.type === 'baseline'), 'merged workspace baseline is synthesized')
    const baselineFrames = merged.valuesFor('m1').filter(value => value.type === 'baseline')
    assert.equal(baselineFrames.length, 1, 'one merged baseline is delivered')
    const items = baselineFrames[0].value.items
    assert.deepEqual(items.map(item => item.workspaceId), ['lw1', 'lw2', 'mhh:host-1:w3', 'mhh:host-1:w6', 'mhh:host-2:w4', 'mhh:host-2:w7'])
    const mergedA = items.find(item => item.workspaceId === 'lw1')
    assert.equal(mergedA.defaultEnvironmentId, 'le1')
    assert.equal(mergedA.title, 'Local A')
    assert.equal(mergedA.path, '/proj/a')
    assert.deepEqual(mergedA.sessionIds, ['ls1', 'mhh:host-1:s1', 'mhh:host-1:s2', 'mhh:host-2:s2', 'mhh:host-2:t1'])
    assert.equal(mergedA.createdAt, '2025-01-01T00:00:00.000Z')
    assert.equal(mergedA.updatedAt, '2025-01-10T00:00:00.000Z')
    assert.equal(workspaceMerge.workspaceHostCount(mergedA), 3, 'a local and two remote hosts count as three hosts')
    assert.equal(mergedA[hostCountField], 3, 'the merged view records the distinct host count')
    assert.deepEqual(
      workspaceMerge.workspaceMemberIds(mergedA),
      ['lw1', 'mhh:host-1:w1', 'mhh:host-2:w2'],
      'the merged view records its member workspace ids with the representative first',
    )
    assert.deepEqual(mergedA[memberIdsField], ['lw1', 'mhh:host-1:w1', 'mhh:host-2:w2'], 'member ids carry the virtual ids of remote members')
    assert.equal(items.find(item => item.workspaceId === 'mhh:host-1:w3')[hostCountField], undefined, 'single-host remote workspaces carry no host count')
    assert.equal(items.find(item => item.workspaceId === 'mhh:host-2:w4')[hostCountField], undefined, 'other single-host remote workspaces carry no host count')
    assert.equal(items.find(item => item.workspaceId === 'lw2')[hostCountField], undefined, 'unmerged local workspaces carry no host count')
    assert.equal(items.find(item => item.workspaceId === 'mhh:host-1:w6')[hostCountField], undefined, 'empty-path workspaces carry no host count')
    assert.equal(items.find(item => item.workspaceId === 'mhh:host-1:w3')[memberIdsField], undefined, 'single-host workspaces carry no member ids')
    assert.equal(items.find(item => item.workspaceId === 'lw2')[memberIdsField], undefined, 'unmerged local workspaces carry no member ids')
    assert.ok(!items.some(item => item.workspaceId === 'mhh:host-1:w1' || item.workspaceId === 'mhh:host-2:w2'), 'merged members are not separate rows')
    assert.ok(items.some(item => item.workspaceId === 'mhh:host-1:w6') && items.some(item => item.workspaceId === 'mhh:host-2:w7'), 'empty paths stay separate')
    assert.deepEqual(baselineFrames[0].value.environments.map(env => env.environmentId), ['le1', 'le2', 'mhh:host-1:e1', 'mhh:host-1:e3', 'mhh:host-2:e2', 'mhh:host-2:e4'])
    assert.deepEqual(baselineFrames[0].value.archivedSessionIds, ['la', 'mhh:host-1:s1', 'mhh:host-2:t1'])
    assert.deepEqual(baselineFrames[0].value.pinnedSessionIds, ['lp', 'mhh:host-1:s1', 'mhh:host-2:t1'])

    merged.latestStream('workspace/follow', 'host-1').push({ type: 'item', value: { type: 'order', workspaceIds: ['w3', 'w1', 'w6'] } })
    await waitFor(() => merged.valuesFor('m1').some(value => value.type === 'order'), 'merged order frame arrives')
    assert.deepEqual(
      merged.valuesFor('m1').find(value => value.type === 'order').workspaceIds,
      ['lw1', 'lw2', 'mhh:host-1:w3', 'mhh:host-1:w6', 'mhh:host-2:w4', 'mhh:host-2:w7'],
      'order uses only representative workspace ids',
    )

    merged.latestStream('workspace/follow', 'host-2').push({
      type: 'item',
      value: { type: 'upsert', workspace: view('w2', 'e2', '/proj/a', 'Host2 A2', ['s2', 't1', 't2'], '2025-01-03T00:00:00.000Z', '2025-01-11T00:00:00.000Z') },
    })
    await waitFor(() => merged.valuesFor('m1').some(value => value.type === 'replace'), 'remote workspace upsert emits a merged replace')
    const replace1 = merged.valuesFor('m1').find(value => value.type === 'replace')
    assert.ok(!merged.valuesFor('m1').some(value => value.type === 'upsert'), 'merged upsert is not emitted raw')
    const repA1 = replace1.value.items.find(item => item.workspaceId === 'lw1')
    assert.deepEqual(repA1.sessionIds, ['ls1', 'mhh:host-1:s1', 'mhh:host-1:s2', 'mhh:host-2:s2', 'mhh:host-2:t1', 'mhh:host-2:t2'])
    assert.equal(repA1.updatedAt, '2025-01-11T00:00:00.000Z')
    assert.equal(repA1[hostCountField], 3, 'merged replaces keep the three-host count')

    merged.localItem('m1', { type: 'remove', workspaceId: 'lw1' })
    await waitFor(() => merged.valuesFor('m1').filter(value => value.type === 'replace').length === 2, 'local remove emits a merged replace')
    const replace2 = merged.valuesFor('m1').filter(value => value.type === 'replace')[1]
    assert.ok(!merged.valuesFor('m1').some(value => value.type === 'remove'), 'merged remove is not emitted raw')
    const repA2 = replace2.value.items.find(item => item.path === '/proj/a')
    assert.equal(repA2.workspaceId, 'mhh:host-1:w1', 'representative falls through to the next host')
    assert.equal(repA2.defaultEnvironmentId, 'mhh:host-1:e1')
    assert.deepEqual(repA2.sessionIds, ['mhh:host-1:s1', 'mhh:host-1:s2', 'mhh:host-2:s2', 'mhh:host-2:t1', 'mhh:host-2:t2'])
    assert.equal(repA2[hostCountField], 2, 'removing the local host reduces the merged host count')
    assert.deepEqual(repA2[memberIdsField], ['mhh:host-1:w1', 'mhh:host-2:w2'], 'merged replaces keep the remaining member workspace ids')
    assert.ok(!replace2.value.items.some(item => item.workspaceId === 'lw1'))

    merged.localItem('m1', { type: 'upsert', workspace: view('lw4', 'le4', '/proj/c', 'Local C', ['ls4'], '2025-01-02T00:00:00.000Z', '2025-01-03T00:00:00.000Z') })
    await waitFor(() => merged.valuesFor('m1').filter(value => value.type === 'replace').length === 3, 'local upsert emits a merged replace')
    const replace3 = merged.valuesFor('m1').filter(value => value.type === 'replace')[2]
    const repC = replace3.value.items.find(item => item.path === '/proj/c')
    assert.equal(repC.workspaceId, 'lw4', 'local workspace wins as representative')
    assert.deepEqual(repC.sessionIds, ['ls4', 'mhh:host-1:s3'])
    assert.equal(repC.createdAt, '2025-01-02T00:00:00.000Z')
    assert.equal(repC.updatedAt, '2025-01-04T00:00:00.000Z')
    assert.equal(repC[hostCountField], 2, 'a local and one remote host count as two hosts')
    assert.ok(!replace3.value.items.some(item => item.workspaceId === 'mhh:host-1:w3'), 'merged remote member is not a separate row')
    const beforeM2Host1 = merged.latestStream('workspace/follow', 'host-1')
    const beforeM2Host2 = merged.latestStream('workspace/follow', 'host-2')
    merged.openLocal('m2', 'workspace/follow')
    await waitFor(() => merged.latestStream('workspace/follow', 'host-1') !== beforeM2Host1 && merged.latestStream('workspace/follow', 'host-2') !== beforeM2Host2, 'second merge workspace generation opens streams')
    const m2Host1 = merged.latestStream('workspace/follow', 'host-1')
    const m2Host2 = merged.latestStream('workspace/follow', 'host-2')
    merged.localItem('m2', baseline([
      view('lw1', 'le1', '/proj/a', 'Local A', ['ls1'], '2025-01-02T00:00:00.000Z', '2025-01-05T00:00:00.000Z'),
    ]))
    m2Host1.push({ type: 'item', value: baseline([
      view('w1', 'e1', '/proj/a', 'Remote A', ['s1'], '2025-01-01T00:00:00.000Z', '2025-01-10T00:00:00.000Z'),
    ]) })
    m2Host1.push({
      type: 'item',
      value: { type: 'upsert', workspace: view('w9', 'e9', '/proj/e', 'Pending E', ['s9'], '2025-01-02T00:00:00.000Z', '2025-01-02T00:00:00.000Z') },
    })
    await new Promise(resolve => setTimeout(resolve, 30))
    assert.ok(!merged.valuesFor('m2').some(value => value.type === 'baseline'), 'baseline waits for the slow host')
    m2Host2.push({ type: 'item', value: baseline([
      view('w2', 'e2', '/proj/f', 'Host2 F', ['t2'], '2025-01-03T00:00:00.000Z', '2025-01-03T00:00:00.000Z'),
    ]) })
    await waitFor(() => merged.valuesFor('m2').some(value => value.type === 'replace'), 'pending merged replace resolves after the late baseline')
    const m2Replace = merged.valuesFor('m2').find(value => value.type === 'replace')
    assert.ok(m2Replace.value.items.some(item => item.workspaceId === 'mhh:host-2:w2'), 'pending replace includes the late host workspace')
    assert.ok(m2Replace.value.items.some(item => item.workspaceId === 'mhh:host-1:w9'), 'pending replace includes the upserted workspace')
    m2Host1.push({ type: 'item', value: { type: 'remove', workspaceId: 'w1' } })
    await waitFor(() => merged.valuesFor('m2').filter(value => value.type === 'replace').length === 2, 'shrinking a merged group emits a merged replace')
    const m2Shrunk = merged.valuesFor('m2').filter(value => value.type === 'replace')[1]
    const m2ShrunkA = m2Shrunk.value.items.find(item => item.workspaceId === 'lw1')
    assert.ok(m2ShrunkA, 'the remaining host keeps the representative workspace')
    assert.equal(m2ShrunkA[hostCountField], undefined, 'a group that shrinks to one host loses its host count')
    assert.ok(!m2Shrunk.value.items.some(item => item.workspaceId === 'mhh:host-1:w1'), 'the removed merged member is no longer listed')

    const beforeM3Host1 = merged.latestStream('workspace/follow', 'host-1')
    const beforeM3Host2 = merged.latestStream('workspace/follow', 'host-2')
    merged.openLocal('m3', 'workspace/follow')
    await waitFor(() => merged.latestStream('workspace/follow', 'host-1') !== beforeM3Host1 && merged.latestStream('workspace/follow', 'host-2') !== beforeM3Host2, 'third merge workspace generation opens streams')
    const m3Host1 = merged.latestStream('workspace/follow', 'host-1')
    const m3Host2 = merged.latestStream('workspace/follow', 'host-2')
    merged.localItem('m3', baseline([
      view('lw1', 'le1', '/dup/a', 'Local Dup', ['ls1'], '2025-01-02T00:00:00.000Z', '2025-01-02T00:00:00.000Z'),
      view('lw2', 'le2', '/proj/a', 'Local Unique', ['ls2'], '2025-01-02T00:00:00.000Z', '2025-01-02T00:00:00.000Z'),
    ]))
    m3Host1.push({ type: 'item', value: baseline([
      view('w1', 'e1', '/dup/a', 'Host1 Dup 1', ['s1'], '2025-01-02T00:00:00.000Z', '2025-01-02T00:00:00.000Z'),
      view('w2', 'e2', '/dup/a', 'Host1 Dup 2', ['s2'], '2025-01-02T00:00:00.000Z', '2025-01-02T00:00:00.000Z'),
      view('w3', 'e3', '/proj/a', 'Host1 Unique', ['s3'], '2025-01-02T00:00:00.000Z', '2025-01-02T00:00:00.000Z'),
    ]) })
    m3Host2.push({ type: 'item', value: baseline([
      view('w4', 'e4', '/dup/a', 'Host2 Dup', ['t4'], '2025-01-02T00:00:00.000Z', '2025-01-02T00:00:00.000Z'),
    ]) })
    await waitFor(() => merged.valuesFor('m3').some(value => value.type === 'baseline'), 'duplicate-path baseline is synthesized')
    const m3Baseline = merged.valuesFor('m3').find(value => value.type === 'baseline')
    assert.deepEqual(
      m3Baseline.value.items.map(item => item.workspaceId),
      ['lw1', 'lw2', 'mhh:host-1:w1', 'mhh:host-1:w2', 'mhh:host-2:w4'],
      'same-host duplicate paths stay separate and do not collapse other hosts',
    )
    const m3Item = id => m3Baseline.value.items.find(item => item.workspaceId === id)
    assert.deepEqual(m3Item('lw1').sessionIds, ['ls1'])
    assert.deepEqual(m3Item('mhh:host-1:w1').sessionIds, ['mhh:host-1:s1'])
    assert.deepEqual(m3Item('mhh:host-1:w2').sessionIds, ['mhh:host-1:s2'])
    assert.deepEqual(m3Item('mhh:host-2:w4').sessionIds, ['mhh:host-2:t4'])
    assert.deepEqual(m3Item('lw2').sessionIds, ['ls2', 'mhh:host-1:s3'], 'unique paths still merge across hosts')
    assert.equal(m3Item('lw2')[hostCountField], 2, 'unique paths merged across two hosts carry a two-host count')
    assert.equal(m3Item('lw1')[hostCountField], undefined, 'duplicate-path workspaces carry no host count')

    merged.real.emit('close', {})

    delete globalThis.__DSH_MULTI_HOST_PROJECT_MERGE__
    const separate = createHarness()
    separate.openLocal('s1', 'workspace/follow')
    await waitFor(() => separate.latestStream('workspace/follow', 'host-1') && separate.latestStream('workspace/follow', 'host-2'), 'disabled workspace streams open')
    separate.localItem('s1', baseline([
      view('lw1', 'le1', '/proj/a', 'Local A', ['ls1'], '2025-01-02T00:00:00.000Z', '2025-01-05T00:00:00.000Z'),
    ]))
    separate.latestStream('workspace/follow', 'host-1').push({ type: 'item', value: baseline([
      view('w1', 'e1', '/proj/a', 'Remote A', ['s1'], '2025-01-01T00:00:00.000Z', '2025-01-10T00:00:00.000Z'),
    ]) })
    separate.latestStream('workspace/follow', 'host-2').push({ type: 'item', value: baseline([]) })
    await waitFor(() => separate.valuesFor('s1').some(value => value.type === 'baseline'), 'disabled workspace baseline is synthesized')
    const separateBaseline = separate.valuesFor('s1').find(value => value.type === 'baseline')
    assert.deepEqual(separateBaseline.value.items.map(item => item.workspaceId), ['lw1', 'mhh:host-1:w1'], 'disabled marker keeps same-path workspaces separate')
    assert.deepEqual(separateBaseline.value.items[0].sessionIds, ['ls1'])
    assert.deepEqual(separateBaseline.value.items[1].sessionIds, ['mhh:host-1:s1'])
    assert.equal(separateBaseline.value.items[0][hostCountField], undefined, 'disabled project merge leaves no host count on local workspaces')
    assert.equal(separateBaseline.value.items[1][hostCountField], undefined, 'disabled project merge leaves no host count on remote workspaces')
    separate.latestStream('workspace/follow', 'host-1').push({
      type: 'item',
      value: { type: 'upsert', workspace: view('w3', 'e3', '/proj/c', 'Remote C', ['s3'], '2025-01-04T00:00:00.000Z', '2025-01-04T00:00:00.000Z') },
    })
    await waitFor(() => separate.valuesFor('s1').some(value => value.type === 'upsert'), 'disabled marker keeps raw workspace upserts')
    assert.equal(separate.valuesFor('s1').find(value => value.type === 'upsert').workspace.workspaceId, 'mhh:host-1:w3')
    separate.latestStream('workspace/follow', 'host-2').push({ type: 'item', value: { type: 'remove', workspaceId: 'w2' } })
    await waitFor(() => separate.valuesFor('s1').some(value => value.type === 'remove'), 'disabled marker keeps raw workspace removals')
    assert.equal(separate.valuesFor('s1').find(value => value.type === 'remove').workspaceId, 'mhh:host-2:w2')
    assert.ok(!separate.valuesFor('s1').some(value => value.type === 'replace'), 'disabled marker emits no merged replace increments')
    separate.real.emit('close', {})
  } finally {
    if (savedMarker === undefined) delete globalThis.__DSH_MULTI_HOST_PROJECT_MERGE__
    else globalThis.__DSH_MULTI_HOST_PROJECT_MERGE__ = savedMarker
  }
})

await test('Transport router forwards remote stream uplinks and routes subagent, job, tool, and feedback calls', async () => {
  const transport = await import(pathToFileURL(join(pkgDir, 'lib', 'transport-router.js')).href)
  const encoder = new TextEncoder()
  const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms))
  const controllable = (init) => {
    let controllerRef = null
    let aborted = false
    const response = new Response(new ReadableStream({
      start(controller) {
        controllerRef = controller
        const signal = init?.signal
        if (signal !== undefined && signal !== null) {
          const onAbort = () => {
            aborted = true
            try { controller.error(new DOMException('aborted', 'AbortError')) } catch {}
          }
          if (signal.aborted) onAbort()
          else signal.addEventListener('abort', onAbort, { once: true })
        }
      },
    }), { status: 200, headers: { 'content-type': 'application/x-ndjson' } })
    return {
      response,
      isAborted: () => aborted,
      push(value) {
        if (controllerRef === null) throw new Error('stream not started')
        controllerRef.enqueue(encoder.encode(`${JSON.stringify(value)}\n`))
      },
      close() {
        if (controllerRef === null) return
        try { controllerRef.close() } catch {}
      },
    }
  }
  const hostsPayload = { hosts: [{ id: 'host-1' }, { id: 'host-2' }] }
  const streamCalls = []
  const streamsByKey = new Map()
  const streamsForKey = (key) => streamCalls.filter(call => `${call.body.endpoint}:${call.body.hostId}` === key)
  const latestStream = (endpoint, hostId) => streamsByKey.get(`${endpoint}:${hostId}`)
  const uplinkCalls = []
  const rpcCalls = []
  const localCalls = []
  let releaseFirstUplink = null
  let rpcResponder = async () => new Response(JSON.stringify({ ok: true, value: {} }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
  const fakeFetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    let body = null
    if (typeof init?.body === 'string') {
      try { body = JSON.parse(init.body) } catch { body = null }
    }
    if (url.includes('/api/multi-host-hub/hosts')) {
      return new Response(JSON.stringify(hostsPayload), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('/transport/stream/item')) {
      uplinkCalls.push({ path: url, body })
      if (body?.value?.sequence === 1 && releaseFirstUplink === null) {
        await new Promise((resolve) => { releaseFirstUplink = resolve })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('/transport/stream/end')) {
      uplinkCalls.push({ path: url, body })
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('/transport/stream')) {
      const stream = controllable(init)
      streamCalls.push({ body, stream })
      streamsByKey.set(`${body.endpoint}:${body.hostId}`, stream)
      return stream.response
    }
    if (url.includes('/transport/rpc')) {
      rpcCalls.push(body)
      return rpcResponder(body)
    }
    localCalls.push({ url, init, body })
    return new Response(JSON.stringify({
      type: 'server-response',
      rpcId: body?.rpcId,
      result: { ok: true, value: { passthrough: true } },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const wsInstances = []
  class FakeWebSocket {
    constructor(url) {
      this.url = url
      this.readyState = 0
      this.sent = []
      this.listeners = { open: [], message: [], error: [], close: [] }
      this.closed = false
      wsInstances.push(this)
    }
    addEventListener(type, handler) {
      if (this.listeners[type] === undefined) this.listeners[type] = []
      this.listeners[type].push(handler)
    }
    removeEventListener(type, handler) {
      const list = this.listeners[type] ?? []
      const index = list.indexOf(handler)
      if (index !== -1) list.splice(index, 1)
    }
    send(data) { this.sent.push(data) }
    close(code, reason) {
      this.closed = true
      this.closeArgs = [code, reason]
      this.readyState = 3
      this.emit('close', {})
    }
    emit(type, event) {
      for (const handler of [...(this.listeners[type] ?? [])]) handler(event)
    }
  }
  const router = transport.createTransportRouter({
    fetch: fakeFetch,
    WebSocket: FakeWebSocket,
    baseURI: 'http://local.test/',
    eventsRefreshMs: 60000,
    eventsRetryMs: 60000,
    baselineTimeoutMs: 200,
  })
  const socket = router.createWebSocket('http://local.test/api/remote.mux')
  const real = wsInstances[0]
  const messages = []
  socket.addEventListener('message', event => messages.push(JSON.parse(event.data)))
  const openLocal = (streamId, endpoint, args = {}) => {
    socket.send(JSON.stringify({ type: 'open', streamId, endpoint, payload: { args } }))
  }
  const valuesFor = (streamId) => messages.filter(message => message.streamId === streamId && message.type === 'item').map(message => message.value)
  const rpcRequest = (rpcId, method, args) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args } }),
  })

  openLocal('term-1', 'terminal/attach', { agentId: 'mhh:host-1:s1', id: 't1' })
  await waitFor(() => latestStream('terminal/attach', 'host-1') !== undefined, 'terminal attach stream opens')
  const termCall = streamCalls.find(call => call.body.endpoint === 'terminal/attach')
  assert.equal(termCall.body.hostId, 'host-1')
  assert.deepEqual(termCall.body.args, { agentId: 's1', id: 't1' })
  assert.match(termCall.body.connectionId, /^mhh-stream-/)
  latestStream('terminal/attach', 'host-1').push({
    type: 'item',
    value: { type: 'snapshot', sequence: 0, screen: '', info: { id: 't1' }, writable: true },
  })
  await waitFor(() => valuesFor('term-1').length === 1, 'terminal snapshot arrives')
  assert.equal(valuesFor('term-1')[0].type, 'snapshot')
  socket.send(JSON.stringify({ type: 'item', streamId: 'term-1', value: { type: 'write', sequence: 1, data: 'a' } }))
  socket.send(JSON.stringify({ type: 'item', streamId: 'term-1', value: { type: 'write', sequence: 2, data: 'b' } }))
  socket.send(JSON.stringify({ type: 'end', streamId: 'term-1' }))
  await waitFor(() => uplinkCalls.length === 1, 'the first uplink reaches the hub')
  await delay(30)
  assert.equal(uplinkCalls.length, 1, 'uplink calls are serialized per stream')
  assert.equal(uplinkCalls[0].path, 'http://local.test/api/multi-host-hub/transport/stream/item')
  assert.equal(uplinkCalls[0].body.hostId, 'host-1')
  assert.equal(uplinkCalls[0].body.connectionId, termCall.body.connectionId)
  assert.deepEqual(uplinkCalls[0].body.value, { type: 'write', sequence: 1, data: 'a' })
  releaseFirstUplink()
  await waitFor(() => uplinkCalls.length === 3, 'all terminal uplink frames reach the hub')
  assert.deepEqual(uplinkCalls.map(call => call.path), [
    'http://local.test/api/multi-host-hub/transport/stream/item',
    'http://local.test/api/multi-host-hub/transport/stream/item',
    'http://local.test/api/multi-host-hub/transport/stream/end',
  ])
  assert.deepEqual(uplinkCalls[1].body.value, { type: 'write', sequence: 2, data: 'b' })
  assert.deepEqual(uplinkCalls[2].body, { hostId: 'host-1', connectionId: termCall.body.connectionId })
  assert.ok(!real.sent.some(frame => frame.includes('term-1')), 'remote stream opens and uplinks do not reach the real mux')

  openLocal('term-2', 'terminal/attach', { agentId: 'mhh:host-1:s1', id: 't2' })
  await waitFor(() => streamsForKey('terminal/attach:host-1').length === 2, 'the second terminal attach stream opens')
  const term2Call = streamsForKey('terminal/attach:host-1').at(-1)
  socket.send(JSON.stringify({ type: 'item', streamId: 'term-2', value: { type: 'write', sequence: 3, data: 'c' } }))
  socket.send(JSON.stringify({ type: 'cancel', streamId: 'term-2' }))
  await delay(50)
  assert.equal(uplinkCalls.some(call => call.body.connectionId === term2Call.body.connectionId), false, 'cancelled streams drop pending uplinks')
  assert.ok(term2Call.stream.isAborted(), 'cancelled terminal streams abort their remote fetch')

  rpcResponder = async (body) => new Response(JSON.stringify({
    ok: true,
    value: body.endpoint === 'subagents/prompt'
      ? { childSessionId: 'child-1', subagentCatalog: [{ id: 'child-1', mode: 'continuable' }] }
      : {},
  }), { status: 200, headers: { 'content-type': 'application/json' } })
  const promptResponse = await router.fetch('api/subagents/prompt', rpcRequest('sp1', 'subagents/prompt', {
    request: {
      requestId: 'req-1',
      childSessionId: 'mhh:host-1:child-1',
      delivery: 'queue',
      content: [{ type: 'text', text: 'go' }],
    },
  }))
  const promptData = await promptResponse.json()
  assert.equal(promptData.result.ok, true)
  assert.equal(rpcCalls.at(-1).hostId, 'host-1')
  assert.equal(rpcCalls.at(-1).endpoint, 'subagents/prompt')
  assert.equal(rpcCalls.at(-1).args.request.childSessionId, 'child-1')
  assert.equal(promptData.result.value.childSessionId, 'mhh:host-1:child-1')
  assert.equal(promptData.result.value.subagentCatalog[0].id, 'mhh:host-1:child-1', 'subagentCatalog entry ids are virtualized in subagent responses')
  await router.fetch('api/subagents/interruptByUser', rpcRequest('si1', 'subagents/interruptByUser', {
    childSessionId: 'mhh:host-1:child-1',
  }))
  assert.equal(rpcCalls.at(-1).args.childSessionId, 'child-1')
  await router.fetch('api/subagents/selectModelByUser', rpcRequest('sm1', 'subagents/selectModelByUser', {
    request: { childSessionId: 'mhh:host-1:child-1', provider: 'p', model: 'm' },
  }))
  assert.equal(rpcCalls.at(-1).args.request.childSessionId, 'child-1')

  openLocal('sub-follow', 'session/follow', {
    request: {
      address: { kind: 'subagent', parentSessionId: 'mhh:host-1:parent-1', childSessionId: 'mhh:host-1:child-1' },
      activate: true,
      assistantStream: true,
    },
  })
  await waitFor(() => latestStream('session/follow', 'host-1') !== undefined, 'subagent follow stream opens')
  const subCall = streamCalls.find(call => call.body.endpoint === 'session/follow')
  assert.equal(subCall.body.args.request.address.kind, 'subagent')
  assert.equal(subCall.body.args.request.address.parentSessionId, 'parent-1')
  assert.equal(subCall.body.args.request.address.childSessionId, 'child-1')
  latestStream('session/follow', 'host-1').push({
    type: 'item',
    value: {
      type: 'snapshot',
      header: { id: 'child-1', parentSessionId: 'parent-1', childSessionId: 'child-1' },
      cursor: 0,
      records: [],
      hasMore: false,
      projections: {},
    },
  })
  await waitFor(() => valuesFor('sub-follow').length === 1, 'subagent snapshot arrives')
  const subSnapshot = valuesFor('sub-follow')[0]
  assert.equal(subSnapshot.header.id, 'mhh:host-1:child-1')
  assert.equal(subSnapshot.header.parentSessionId, 'mhh:host-1:parent-1')
  assert.equal(subSnapshot.header.childSessionId, 'mhh:host-1:child-1')

  openLocal('job-list', 'job/list', { request: { sessionId: 'mhh:host-1:s1' } })
  await waitFor(() => latestStream('job/list', 'host-1') !== undefined, 'job list stream opens')
  assert.equal(streamCalls.find(call => call.body.endpoint === 'job/list').body.args.request.sessionId, 's1')
  latestStream('job/list', 'host-1').push({
    type: 'item',
    value: { type: 'rows', jobs: [{ id: 'job-1', owner: 's1', kind: 'bash', label: 'build', status: 'running', startedAt: 1, output: { total: 0, earliest: 0 } }] },
  })
  await waitFor(() => valuesFor('job-list').length === 1, 'job list frame arrives')
  assert.equal(valuesFor('job-list')[0].jobs[0].id, 'mhh:host-1:job-1', 'job list ids are virtualized')
  assert.equal(valuesFor('job-list')[0].jobs[0].owner, 'mhh:host-1:s1', 'job list owners are virtualized')

  openLocal('job-follow', 'job/follow', { request: { sessionId: 'mhh:host-1:s1', jobId: 'job-1' } })
  await waitFor(() => latestStream('job/follow', 'host-1') !== undefined, 'job follow stream opens')
  assert.equal(streamCalls.find(call => call.body.endpoint === 'job/follow').body.args.request.sessionId, 's1')
  latestStream('job/follow', 'host-1').push({ type: 'item', value: { type: 'status', job: { id: 'job-1' } } })
  await waitFor(() => valuesFor('job-follow').length === 1, 'job follow frame arrives')

  const realSentBefore = real.sent.length
  openLocal('job-local', 'job/follow', { request: { jobId: 'unowned-job' } })
  await waitFor(() => real.sent.length > realSentBefore, 'job follow without a session stays local')
  assert.ok(real.sent.at(-1).includes('job-local'))

  openLocal('job-follow-virtual', 'job/follow', { request: { jobId: 'mhh:host-1:job-1' } })
  await waitFor(() => streamsForKey('job/follow:host-1').length === 2, 'job follow with a virtual job id opens')
  const virtualJobCall = streamsForKey('job/follow:host-1').at(-1)
  assert.equal(virtualJobCall.body.hostId, 'host-1')
  assert.deepEqual(virtualJobCall.body.args, { request: { jobId: 'job-1' } }, 'a virtual job id routes without a session id')
  virtualJobCall.stream.push({ type: 'item', value: { type: 'status', job: { id: 'job-1', owner: 's1' } } })
  await waitFor(() => valuesFor('job-follow-virtual').length === 1, 'virtual job follow frame arrives')
  assert.equal(valuesFor('job-follow-virtual')[0].job.id, 'mhh:host-1:job-1', 'job follow ids are virtualized')
  assert.equal(valuesFor('job-follow-virtual')[0].job.owner, 'mhh:host-1:s1', 'job follow owners are virtualized')

  await router.fetch('api/job/kill', rpcRequest('jk1', 'job/kill', {
    request: { sessionId: 'mhh:host-1:s1', jobId: 'mhh:host-1:job-1' },
  }))
  assert.equal(rpcCalls.at(-1).hostId, 'host-1')
  assert.deepEqual(rpcCalls.at(-1).args, { request: { sessionId: 's1', jobId: 'job-1' } }, 'job kill rewrites virtual session and job ids')
  await router.fetch('api/job/kill', rpcRequest('jk2', 'job/kill', { request: { jobId: 'mhh:host-1:job-1' } }))
  assert.equal(rpcCalls.at(-1).hostId, 'host-1')
  assert.deepEqual(rpcCalls.at(-1).args, { request: { jobId: 'job-1' } }, 'job kill routes by a virtual job id alone')

  openLocal('tool-watch', 'toolResults/watch', { request: { sessionId: 'mhh:host-1:s1', seq: 3 } })
  await waitFor(() => latestStream('toolResults/watch', 'host-1') !== undefined, 'tool results stream opens')
  assert.equal(streamCalls.find(call => call.body.endpoint === 'toolResults/watch').body.args.request.sessionId, 's1')
  latestStream('toolResults/watch', 'host-1').push({
    type: 'item',
    value: { available: true, value: { sessionId: 'literal-value', jobId: 'literal-job', nested: [{ sessionId: 'nested-s' }] } },
  })
  await waitFor(() => valuesFor('tool-watch').length === 1, 'tool results frame arrives')
  assert.deepEqual(
    valuesFor('tool-watch')[0],
    { available: true, value: { sessionId: 'literal-value', jobId: 'literal-job', nested: [{ sessionId: 'nested-s' }] } },
    'tool result JSON payload ids are not rewritten',
  )

  await router.fetch('api/messageFeedback/list', rpcRequest('mf1', 'messageFeedback/list', {
    request: { sessionId: 'mhh:host-1:s1' },
  }))
  assert.equal(rpcCalls.at(-1).hostId, 'host-1')
  assert.equal(rpcCalls.at(-1).args.request.sessionId, 's1')
  await router.fetch('api/sessionFeedback/record', rpcRequest('sf1', 'sessionFeedback/record', {
    request: { sessionId: 'mhh:host-1:s1', text: 'note' },
  }))
  assert.equal(rpcCalls.at(-1).args.request.sessionId, 's1')
  await router.fetch('api/fileUploads/upload', rpcRequest('fu1', 'fileUploads/upload', {
    agentId: 'mhh:host-1:s1',
    request: { data: 'aGk=', name: 'a.txt' },
  }))
  assert.equal(rpcCalls.at(-1).hostId, 'host-1')
  assert.equal(rpcCalls.at(-1).args.agentId, 's1')
  await router.fetch('api/session/attachment', rpcRequest('sa1', 'session/attachment', {
    request: { sessionId: 'mhh:host-1:s1', attachmentId: 'att-1' },
  }))
  assert.equal(rpcCalls.at(-1).hostId, 'host-1')
  assert.equal(rpcCalls.at(-1).args.request.sessionId, 's1')
  assert.equal(localCalls.length, 0, 'routed calls never reach the local host')

  const localBeforeContent = localCalls.length
  const rpcBeforeContent = rpcCalls.length
  await router.fetch('api/session/custom', rpcRequest('foo1', 'session/custom', { foo: 'mhh:host-1:s1' }))
  assert.equal(rpcCalls.length, rpcBeforeContent, 'unknown argument keys with virtual-looking strings do not route')
  assert.equal(localCalls.length, localBeforeContent + 1, 'unknown argument keys stay local')
  const contentRoute = await router.fetch('api/session/prompt', rpcRequest('foo2', 'session/prompt', {
    request: {
      sessionId: 'mhh:host-1:s1',
      mode: 'queue',
      content: [{ type: 'text', text: 'mhh:host-2:other-host-content' }],
    },
  }))
  assert.equal(contentRoute.status, 200)
  assert.equal(rpcCalls.at(-1).hostId, 'host-1')
  assert.equal(rpcCalls.at(-1).args.request.sessionId, 's1')
  assert.deepEqual(rpcCalls.at(-1).args.request.content, [{ type: 'text', text: 'mhh:host-2:other-host-content' }], 'prompt content is not rewritten or used for host selection')
  const mixedContent = await router.fetch('api/session/prompt', rpcRequest('foo3', 'session/prompt', {
    request: {
      sessionId: 'mhh:host-1:s1',
      mode: 'queue',
      content: [{ type: 'text', text: 'mentions mhh:host-2:s2 in the body' }],
    },
  }))
  const mixedContentData = await mixedContent.json()
  assert.equal(mixedContentData.result.ok, true, 'another host in prompt content does not trigger mixed-host rejection')
  assert.equal(rpcCalls.at(-1).hostId, 'host-1')

  rpcResponder = async () => new Response(JSON.stringify({ ok: true, value: null }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
  const decideResponse = await router.fetch('api/sessionAutoResume/decide', rpcRequest('ar1', 'sessionAutoResume/decide', {
    decision: {
      resume: ['mhh:host-1:s1', 'local-s'],
      dismiss: ['mhh:host-2:s2'],
      acknowledge: ['mhh:host-1:run-1'],
    },
  }))
  const decideData = await decideResponse.json()
  assert.equal(decideData.rpcId, 'ar1')
  assert.equal(decideData.result.ok, true)
  const host1Decide = rpcCalls.find(call => call.endpoint === 'sessionAutoResume/decide' && call.hostId === 'host-1')
  const host2Decide = rpcCalls.find(call => call.endpoint === 'sessionAutoResume/decide' && call.hostId === 'host-2')
  assert.ok(host1Decide && host2Decide, 'decide reaches each host with virtual ids')
  assert.deepEqual(host1Decide.args, { decision: { resume: ['s1'], dismiss: [], acknowledge: ['run-1'] } })
  assert.deepEqual(host2Decide.args, { decision: { resume: [], dismiss: ['s2'], acknowledge: [] } })
  const localDecide = localCalls.at(-1)
  assert.equal(localDecide.body.method, 'sessionAutoResume/decide')
  assert.deepEqual(localDecide.body.payload.args, { decision: { resume: ['local-s'], dismiss: [], acknowledge: [] } })

  rpcResponder = async (body) => {
    if (body.hostId === 'host-2') {
      return new Response(JSON.stringify({
        ok: false,
        error: { code: 'job/not-found', message: 'missing', details: { sessionId: 's2', jobId: 'job-1' } },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return new Response(JSON.stringify({ ok: true, value: null }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  const decideFailResponse = await router.fetch('api/sessionAutoResume/decide', rpcRequest('ar2', 'sessionAutoResume/decide', {
    resume: ['mhh:host-1:s1'],
    dismiss: ['mhh:host-2:s2'],
  }))
  const decideFailData = await decideFailResponse.json()
  assert.equal(decideFailData.rpcId, 'ar2')
  assert.equal(decideFailData.result.ok, false, 'a failed host decide fails the combined call')
  assert.equal(decideFailData.result.error.code, 'job/not-found')
  assert.equal(decideFailData.result.error.details.sessionId, 'mhh:host-2:s2', 'decide error details are virtualized')
  assert.equal(decideFailData.result.error.details.jobId, 'mhh:host-2:job-1')

  socket.close()
})

await test('Transport router proxies uploads and composes office preview events', async () => {
  const transport = await import(pathToFileURL(join(pkgDir, 'lib', 'transport-router.js')).href)
  const encoder = new TextEncoder()
  const controllable = (init) => {
    let controllerRef = null
    let aborted = false
    const response = new Response(new ReadableStream({
      start(controller) {
        controllerRef = controller
        const signal = init?.signal
        if (signal !== undefined && signal !== null) {
          const onAbort = () => {
            aborted = true
            try { controller.error(new DOMException('aborted', 'AbortError')) } catch {}
          }
          if (signal.aborted) onAbort()
          else signal.addEventListener('abort', onAbort, { once: true })
        }
      },
    }), { status: 200, headers: { 'content-type': 'application/x-ndjson' } })
    return {
      response,
      isAborted: () => aborted,
      push(value) {
        if (controllerRef === null) throw new Error('stream not started')
        controllerRef.enqueue(encoder.encode(`${JSON.stringify(value)}\n`))
      },
      close() {
        if (controllerRef === null) return
        try { controllerRef.close() } catch {}
      },
    }
  }
  let hostsPayload = { hosts: [{ id: 'host-1' }, { id: 'host-2' }] }
  const streamCalls = []
  const streamsByKey = new Map()
  const latestStream = (endpoint, hostId) => streamsByKey.get(`${endpoint}:${hostId}`)
  const rpcCalls = []
  const localCalls = []
  const uploadCalls = []
  let localAvailability = false
  let hostsFail = false
  let rpcResponder = async () => new Response(JSON.stringify({ ok: true, value: {} }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
  const fakeFetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    let body = null
    if (typeof init?.body === 'string') {
      try { body = JSON.parse(init.body) } catch { body = null }
    }
    if (url.includes('/api/multi-host-hub/hosts')) {
      if (hostsFail) return new Response('down', { status: 503 })
      return new Response(JSON.stringify(hostsPayload), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('/transport/upload')) {
      uploadCalls.push({ url, init })
      return new Response(JSON.stringify({
        ok: true,
        value: { receiptId: 'receipt-u', file: { attachmentId: 'att-u', name: 'a.txt', bytes: 3 } },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('/transport/stream')) {
      const stream = controllable(init)
      streamCalls.push({ body, stream })
      streamsByKey.set(`${body.endpoint}:${body.hostId}`, stream)
      return stream.response
    }
    if (url.includes('/transport/rpc')) {
      rpcCalls.push(body)
      return rpcResponder(body)
    }
    localCalls.push({ url, init, body })
    return new Response(JSON.stringify({
      type: 'server-response',
      rpcId: body?.rpcId,
      result: { ok: true, value: body?.method === 'officePreview/availability' ? { local: localAvailability } : { passthrough: true } },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const wsInstances = []
  class FakeWebSocket {
    constructor(url) {
      this.url = url
      this.readyState = 0
      this.sent = []
      this.listeners = { open: [], message: [], error: [], close: [] }
      this.closed = false
      wsInstances.push(this)
    }
    addEventListener(type, handler) {
      if (this.listeners[type] === undefined) this.listeners[type] = []
      this.listeners[type].push(handler)
    }
    removeEventListener(type, handler) {
      const list = this.listeners[type] ?? []
      const index = list.indexOf(handler)
      if (index !== -1) list.splice(index, 1)
    }
    send(data) { this.sent.push(data) }
    close(code, reason) {
      this.closed = true
      this.closeArgs = [code, reason]
      this.readyState = 3
      this.emit('close', {})
    }
    emit(type, event) {
      for (const handler of [...(this.listeners[type] ?? [])]) handler(event)
    }
  }
  const router = transport.createTransportRouter({
    fetch: fakeFetch,
    WebSocket: FakeWebSocket,
    baseURI: 'http://local.test/',
    eventsRefreshMs: 20,
    eventsRetryMs: 20,
    eventsRetryMaxMs: 60,
    baselineTimeoutMs: 200,
  })
  const socket = router.createWebSocket('http://local.test/api/remote.mux')
  const real = wsInstances[0]
  const messages = []
  socket.addEventListener('message', event => messages.push(JSON.parse(event.data)))
  const openLocal = (streamId, endpoint, args = {}) => {
    socket.send(JSON.stringify({ type: 'open', streamId, endpoint, payload: { args } }))
  }
  const localItem = (streamId, value) => real.emit('message', { data: JSON.stringify({ type: 'item', streamId, value }) })
  const valuesFor = (streamId) => messages.filter(message => message.streamId === streamId && message.type === 'item').map(message => message.value)
  const rpcRequest = (rpcId, method, args) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args } }),
  })

  openLocal('op-events', 'officePreview/events')
  assert.deepEqual(JSON.parse(real.sent.at(-1)), {
    type: 'open',
    streamId: 'op-events',
    endpoint: 'officePreview/events',
    payload: { args: {} },
  }, 'office events open is forwarded to the local mux')
  await waitFor(
    () => latestStream('officePreview/events', 'host-1') !== undefined && latestStream('officePreview/events', 'host-2') !== undefined,
    'office events streams open for every host',
  )
  const host1EventsCall = streamCalls.find(call => call.body.endpoint === 'officePreview/events' && call.body.hostId === 'host-1')
  const host2EventsCall = streamCalls.find(call => call.body.endpoint === 'officePreview/events' && call.body.hostId === 'host-2')
  assert.match(host1EventsCall.body.connectionId, /^mhh-stream-/)
  assert.match(host2EventsCall.body.connectionId, /^mhh-stream-/)
  assert.notEqual(host1EventsCall.body.connectionId, host2EventsCall.body.connectionId)
  assert.deepEqual(host1EventsCall.body.args, {})
  latestStream('officePreview/events', 'host-1').push({
    type: 'item',
    value: { documentId: 'doc-1', event: { kind: 'callback', type: 1, payload: 'a' } },
  })
  latestStream('officePreview/events', 'host-2').push({
    type: 'item',
    value: { documentId: 'doc-2', event: { kind: 'callback', type: 2, payload: 'b' } },
  })
  localItem('op-events', { documentId: 'local-doc', event: { kind: 'callback', type: 3, payload: 'l' } })
  await waitFor(() => valuesFor('op-events').length === 3, 'office events from every source arrive')
  const eventValues = valuesFor('op-events')
  assert.ok(!eventValues.some(value => value.type === 'baseline'), 'office events deliver no baseline')
  assert.deepEqual(eventValues.map(value => value.documentId).sort(), ['local-doc', 'mhh:host-1:doc-1', 'mhh:host-2:doc-2'])

  const host1EventCallsBefore = streamCalls.filter(call => call.body.endpoint === 'officePreview/events' && call.body.hostId === 'host-1').length
  latestStream('officePreview/events', 'host-1').push({ type: 'end' })
  await waitFor(
    () => streamCalls.filter(call => call.body.endpoint === 'officePreview/events' && call.body.hostId === 'host-1').length === host1EventCallsBefore + 1,
    'an ended office events stream reconnects',
  )
  const reconnectedCall = streamCalls.filter(call => call.body.endpoint === 'officePreview/events' && call.body.hostId === 'host-1').at(-1)
  assert.notEqual(reconnectedCall.body.connectionId, host1EventsCall.body.connectionId)

  hostsPayload = { hosts: [{ id: 'host-1' }] }
  await waitFor(() => latestStream('officePreview/events', 'host-2').isAborted(), 'a removed host office events stream aborts')

  hostsPayload = { hosts: [{ id: 'host-1' }, { id: 'host-2' }] }
  openLocal('auto-watch', 'sessionAutoResume/watch')
  assert.deepEqual(JSON.parse(real.sent.at(-1)), {
    type: 'open',
    streamId: 'auto-watch',
    endpoint: 'sessionAutoResume/watch',
    payload: { args: {} },
  }, 'auto-resume open is forwarded to the local mux')
  await waitFor(
    () => latestStream('sessionAutoResume/watch', 'host-1') !== undefined && latestStream('sessionAutoResume/watch', 'host-2') !== undefined,
    'auto-resume streams open for every host',
  )
  const host1AutoCall = streamCalls.find(call => call.body.endpoint === 'sessionAutoResume/watch' && call.body.hostId === 'host-1')
  assert.deepEqual(host1AutoCall.body.args, {}, 'auto-resume streams open without arguments')
  localItem('auto-watch', {
    previousRun: 'settled',
    selectionLimit: 4,
    items: [{ sessionId: 'local-s', status: 'awaiting-decision' }],
    earlierRuns: [{ runId: 'local-run', startedAt: 5, items: [{ sessionId: 'local-earlier', status: 'resumed' }] }],
  })
  latestStream('sessionAutoResume/watch', 'host-1').push({
    type: 'item',
    value: {
      previousRun: 'settled',
      selectionLimit: 5,
      items: [{ sessionId: 's1', status: 'awaiting-decision' }],
      earlierRuns: [{ runId: 'run-1', startedAt: 1, items: [{ sessionId: 's2', status: 'resumed' }] }],
    },
  })
  latestStream('sessionAutoResume/watch', 'host-2').push({
    type: 'item',
    value: {
      previousRun: 'unsettled',
      selectionLimit: 9,
      items: [{ sessionId: 's3', status: 'failed' }],
      earlierRuns: [{ runId: 'run-2', startedAt: 3, items: [{ sessionId: 's4', status: 'resumed' }] }],
    },
  })
  await waitFor(() => valuesFor('auto-watch').length === 3, 'each view change emits a composed auto-resume view')
  const autoValues = valuesFor('auto-watch')
  assert.ok(!autoValues.some(value => value.type === 'baseline'), 'auto-resume composes no baseline')
  const lastAuto = autoValues.at(-1)
  assert.equal(lastAuto.previousRun, 'settled', 'the local view supplies previousRun')
  assert.equal(lastAuto.selectionLimit, 4, 'the local view supplies selectionLimit')
  assert.deepEqual(
    lastAuto.items.map(item => item.sessionId).sort(),
    ['local-s', 'mhh:host-1:s1', 'mhh:host-2:s3'],
    'auto-resume items are merged and virtualized',
  )
  assert.deepEqual(
    lastAuto.earlierRuns.map(run => run.runId),
    ['mhh:host-1:run-1', 'mhh:host-2:run-2', 'local-run'],
    'earlier runs are sorted oldest first by startedAt and virtualized',
  )
  assert.equal(lastAuto.earlierRuns[0].items[0].sessionId, 'mhh:host-1:s2', 'earlier run session ids are virtualized')
  assert.equal(lastAuto.earlierRuns[1].items[0].sessionId, 'mhh:host-2:s4')
  assert.equal(lastAuto.earlierRuns[2].items[0].sessionId, 'local-earlier')
  hostsPayload = { hosts: [{ id: 'host-1' }] }
  await waitFor(() => latestStream('sessionAutoResume/watch', 'host-2').isAborted(), 'a removed host auto-resume stream aborts')
  await waitFor(
    () => valuesFor('auto-watch').at(-1).items.every(item => !String(item.sessionId).startsWith('mhh:host-2:')),
    'removing a host drops its auto-resume items',
  )

  openLocal('op-open', 'officePreview/open', {
    workspaceFileScopeId: 'mhh:host-1:s1',
    request: { address: 'addr', owner: 'tab', revision: 1, path: 'doc.docx' },
  })
  await waitFor(() => latestStream('officePreview/open', 'host-1') !== undefined, 'office open stream opens')
  const openCall = streamCalls.find(call => call.body.endpoint === 'officePreview/open')
  assert.equal(openCall.body.hostId, 'host-1')
  assert.equal(openCall.body.args.workspaceFileScopeId, 's1')
  assert.equal(openCall.body.args.request.path, 'doc.docx')
  latestStream('officePreview/open', 'host-1').push({ type: 'item', value: { kind: 'stage', stage: 'document' } })
  latestStream('officePreview/open', 'host-1').push({
    type: 'item',
    value: { kind: 'opened', document: { documentId: 'doc-1', info: {}, format: 'docx', version: '1', rendering: {} } },
  })
  await waitFor(() => valuesFor('op-open').length === 2, 'office open frames arrive')
  assert.equal(valuesFor('op-open')[0].kind, 'stage')
  assert.equal(valuesFor('op-open')[1].document.documentId, 'mhh:host-1:doc-1')

  rpcResponder = async () => new Response(JSON.stringify({ ok: true, value: { documentId: 'doc-1' } }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
  const commandResponse = await router.fetch('api/officePreview/command', rpcRequest('op-cmd', 'officePreview/command', {
    documentId: 'mhh:host-1:doc-1',
    request: { op: 'mouse', type: 0, x: 1, y: 2, count: 1, buttons: 0, modifiers: 0 },
  }))
  const commandData = await commandResponse.json()
  assert.equal(rpcCalls.at(-1).hostId, 'host-1')
  assert.equal(rpcCalls.at(-1).endpoint, 'officePreview/command')
  assert.equal(rpcCalls.at(-1).args.documentId, 'doc-1')
  assert.equal(commandData.result.value.documentId, 'mhh:host-1:doc-1')

  hostsPayload = { hosts: [{ id: 'host-1' }, { id: 'host-2' }] }
  localAvailability = false
  rpcResponder = async (body) => new Response(JSON.stringify({
    ok: true,
    value: body.endpoint === 'officePreview/availability' ? { local: body.hostId === 'host-1' } : {},
  }), { status: 200, headers: { 'content-type': 'application/json' } })
  const availabilityLocalBefore = localCalls.length
  const availabilityRpcBefore = rpcCalls.length
  const availabilityResponse = await router.fetch('api/officePreview/availability', rpcRequest('op-avail', 'officePreview/availability', {}))
  const availabilityData = await availabilityResponse.json()
  assert.equal(availabilityData.rpcId, 'op-avail', 'availability echoes the rpc id')
  assert.equal(availabilityData.result.ok, true)
  assert.equal(availabilityData.result.value.local, true, 'a remote host enables availability')
  assert.equal(localCalls.length, availabilityLocalBefore + 1, 'availability asks the local host')
  const availabilityCalls = rpcCalls.slice(availabilityRpcBefore)
  assert.deepEqual(availabilityCalls.map(call => call.endpoint), ['officePreview/availability', 'officePreview/availability'])
  assert.deepEqual(availabilityCalls.map(call => call.hostId).sort(), ['host-1', 'host-2'])
  assert.ok(availabilityCalls.every(call => Object.keys(call.args).length === 0), 'availability remote calls have no args')

  localAvailability = false
  rpcResponder = async () => new Response(JSON.stringify({ ok: true, value: { local: false } }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
  const unavailableData = await (await router.fetch('api/officePreview/availability', rpcRequest('op-avail-2', 'officePreview/availability', {}))).json()
  assert.equal(unavailableData.rpcId, 'op-avail-2')
  assert.equal(unavailableData.result.value.local, false, 'availability stays false when every host answers false')

  localAvailability = true
  const localAvailableData = await (await router.fetch('api/officePreview/availability', rpcRequest('op-avail-3', 'officePreview/availability', {}))).json()
  assert.equal(localAvailableData.result.value.local, true, 'the local answer alone enables availability')

  localAvailability = false
  hostsFail = true
  const rpcBeforeHostFailure = rpcCalls.length
  const localBeforeHostFailure = localCalls.length
  const hostFailureData = await (await router.fetch('api/officePreview/availability', rpcRequest('op-avail-4', 'officePreview/availability', {}))).json()
  assert.equal(hostFailureData.rpcId, 'op-avail-4')
  assert.equal(hostFailureData.result.value.local, false, 'a failed host list falls back to the local answer')
  assert.equal(localCalls.length, localBeforeHostFailure + 1)
  assert.equal(rpcCalls.length, rpcBeforeHostFailure, 'a failed host list makes no remote availability calls')
  hostsFail = false

  const uploadSignal = new AbortController().signal
  const uploadInit = {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: 'raw-bytes',
    signal: uploadSignal,
    duplex: 'half',
  }
  const uploadResponse = await router.uploadFetch(
    'api/session/uploadFileBinary?sessionId=mhh:host-1:s1&name=a.txt&mediaType=image%2Fpng',
    uploadInit,
  )
  assert.equal(uploadResponse.status, 200)
  assert.equal(uploadCalls.length, 1)
  const uploaded = uploadCalls[0]
  const uploadedUrl = new URL(uploaded.url)
  assert.equal(uploadedUrl.pathname, '/api/multi-host-hub/transport/upload')
  assert.equal(uploadedUrl.searchParams.get('hostId'), 'host-1')
  assert.equal(uploadedUrl.searchParams.get('sessionId'), 's1')
  assert.equal(uploadedUrl.searchParams.get('name'), 'a.txt')
  assert.equal(uploadedUrl.searchParams.get('mediaType'), 'image/png')
  assert.equal(uploaded.init.method, 'POST')
  assert.equal(uploaded.init.headers, uploadInit.headers, 'upload headers and content type are preserved')
  assert.equal(uploaded.init.body, 'raw-bytes')
  assert.equal(uploaded.init.signal, uploadSignal, 'upload cancellation is preserved')
  assert.equal(uploaded.init.duplex, 'half', 'the streaming duplex option is preserved')

  const localUploadBefore = localCalls.length
  const localUploadInit = {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: 'local-bytes',
  }
  await router.uploadFetch('api/session/uploadFileBinary?sessionId=local-1&name=l.txt', localUploadInit)
  assert.equal(localCalls.length, localUploadBefore + 1, 'local uploads pass through to the local host')
  const localUpload = localCalls.at(-1)
  assert.equal(localUpload.url, 'api/session/uploadFileBinary?sessionId=local-1&name=l.txt')
  assert.equal(localUpload.init, localUploadInit, 'local upload init is passed through unchanged')
  assert.equal(uploadCalls.length, 1, 'local uploads never reach the hub')

  const streamBody = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('stream-bytes'))
      controller.close()
    },
  })
  await router.uploadFetch('api/session/uploadFileBinary?sessionId=mhh:host-1:s1&name=b.bin', {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: streamBody,
  })
  assert.equal(uploadCalls.length, 2)
  assert.equal(uploadCalls[1].init.duplex, 'half', 'a streaming upload body gets duplex half when omitted')

  socket.close()
})

await test('Transport router composes forge change-request states across hosts', async () => {
  const transport = await import(pathToFileURL(join(pkgDir, 'lib', 'transport-router.js')).href)
  const encoder = new TextEncoder()
  const controllable = (init) => {
    let controllerRef = null
    let aborted = false
    const response = new Response(new ReadableStream({
      start(controller) {
        controllerRef = controller
        const signal = init?.signal
        if (signal !== undefined && signal !== null) {
          const onAbort = () => {
            aborted = true
            try { controller.error(new DOMException('aborted', 'AbortError')) } catch {}
          }
          if (signal.aborted) onAbort()
          else signal.addEventListener('abort', onAbort, { once: true })
        }
      },
    }), { status: 200, headers: { 'content-type': 'application/x-ndjson' } })
    return {
      response,
      isAborted: () => aborted,
      push(value) {
        if (controllerRef === null) throw new Error('stream not started')
        controllerRef.enqueue(encoder.encode(`${JSON.stringify(value)}\n`))
      },
      close() {
        if (controllerRef === null) return
        try { controllerRef.close() } catch {}
      },
    }
  }
  let hostsPayload = { hosts: [{ id: 'host-1' }, { id: 'host-2' }] }
  const streamCalls = []
  const streamsByKey = new Map()
  const latestStream = (endpoint, hostId) => streamsByKey.get(`${endpoint}:${hostId}`)
  const fakeFetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    let body = null
    if (typeof init?.body === 'string') {
      try { body = JSON.parse(init.body) } catch { body = null }
    }
    if (url.includes('/api/multi-host-hub/hosts')) {
      return new Response(JSON.stringify(hostsPayload), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('/transport/stream')) {
      const stream = controllable(init)
      streamCalls.push({ body, stream })
      streamsByKey.set(`${body.endpoint}:${body.hostId}`, stream)
      return stream.response
    }
    return new Response(JSON.stringify({
      type: 'server-response',
      rpcId: body?.rpcId,
      result: { ok: true, value: {} },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const wsInstances = []
  class FakeWebSocket {
    constructor(url) {
      this.url = url
      this.readyState = 0
      this.sent = []
      this.listeners = { open: [], message: [], error: [], close: [] }
      this.closed = false
      wsInstances.push(this)
    }
    addEventListener(type, handler) {
      if (this.listeners[type] === undefined) this.listeners[type] = []
      this.listeners[type].push(handler)
    }
    removeEventListener(type, handler) {
      const list = this.listeners[type] ?? []
      const index = list.indexOf(handler)
      if (index !== -1) list.splice(index, 1)
    }
    send(data) { this.sent.push(data) }
    close(code, reason) {
      this.closed = true
      this.closeArgs = [code, reason]
      this.readyState = 3
      this.emit('close', {})
    }
    emit(type, event) {
      for (const handler of [...(this.listeners[type] ?? [])]) handler(event)
    }
  }
  const router = transport.createTransportRouter({
    fetch: fakeFetch,
    WebSocket: FakeWebSocket,
    baseURI: 'http://local.test/',
    eventsRefreshMs: 20,
    eventsRetryMs: 20,
    eventsRetryMaxMs: 60,
    baselineTimeoutMs: 200,
  })
  const socket = router.createWebSocket('http://local.test/api/remote.mux')
  const real = wsInstances[0]
  const messages = []
  socket.addEventListener('message', event => messages.push(JSON.parse(event.data)))
  const openLocal = (streamId, endpoint, args = {}) => {
    socket.send(JSON.stringify({ type: 'open', streamId, endpoint, payload: { args } }))
  }
  const localItem = (streamId, value) => real.emit('message', { data: JSON.stringify({ type: 'item', streamId, value }) })
  const valuesFor = (streamId) => messages.filter(message => message.streamId === streamId && message.type === 'item').map(message => message.value)
  const changeState = (url, number) => ({
    url,
    number,
    title: `pr-${number}`,
    state: 'open',
    draft: false,
    checksRollup: 'success',
    reviewDecision: 'approved',
    mergeability: 'mergeable',
  })
  const localState = changeState('https://github.com/o/r/pull/1', 1)
  const host1State = changeState('https://github.com/o/r/pull/2', 2)
  const host2State = changeState('https://github.com/o/r/pull/3', 3)

  openLocal('forge-states', 'forgePanel/changeRequestStates')
  assert.deepEqual(JSON.parse(real.sent.at(-1)), {
    type: 'open',
    streamId: 'forge-states',
    endpoint: 'forgePanel/changeRequestStates',
    payload: { args: {} },
  }, 'change-request state stream open is forwarded to the local mux')
  await waitFor(
    () => latestStream('forgePanel/changeRequestStates', 'host-1') !== undefined && latestStream('forgePanel/changeRequestStates', 'host-2') !== undefined,
    'change-request state streams open for every host',
  )
  assert.equal(streamCalls.length, 2)
  assert.deepEqual(streamCalls.map(call => call.body.endpoint), ['forgePanel/changeRequestStates', 'forgePanel/changeRequestStates'])
  assert.deepEqual(streamCalls.map(call => call.body.hostId).sort(), ['host-1', 'host-2'])
  assert.ok(streamCalls.every(call => JSON.stringify(call.body.args) === '{}'), 'change-request state streams open without arguments')

  localItem('forge-states', { type: 'baseline', states: [localState] })
  latestStream('forgePanel/changeRequestStates', 'host-1').push({ type: 'item', value: { type: 'baseline', states: [host1State] } })
  const earlyLocal = changeState('https://github.com/o/r/pull/8', 8)
  localItem('forge-states', { type: 'changed', states: [earlyLocal] })
  latestStream('forgePanel/changeRequestStates', 'host-2').push({ type: 'item', value: { type: 'baseline', states: [host2State] } })
  await waitFor(() => valuesFor('forge-states').some(value => value.type === 'baseline'), 'a merged baseline arrives')
  const baselines = valuesFor('forge-states').filter(value => value.type === 'baseline')
  assert.equal(baselines.length, 1, 'only one merged baseline is emitted')
  assert.deepEqual(baselines[0].states, [localState, earlyLocal, host1State, host2State], 'the merged baseline carries folded changes and every host state with urls unchanged')
  await waitFor(() => valuesFor('forge-states').length === 2, 'a changed frame queued before the baseline flush is forwarded')
  assert.deepEqual(valuesFor('forge-states')[1], { type: 'changed', states: [earlyLocal] })

  const localChanged = changeState('https://github.com/o/r/pull/4', 4)
  const hostChanged = changeState('https://github.com/o/r/pull/5', 5)
  localItem('forge-states', { type: 'changed', states: [localChanged] })
  latestStream('forgePanel/changeRequestStates', 'host-1').push({ type: 'item', value: { type: 'changed', states: [hostChanged] } })
  await waitFor(() => valuesFor('forge-states').length === 4, 'local and remote changed frames are forwarded')
  assert.deepEqual(valuesFor('forge-states')[2], { type: 'changed', states: [localChanged] })
  assert.deepEqual(valuesFor('forge-states')[3], { type: 'changed', states: [hostChanged] })

  const host1CallsBefore = streamCalls.filter(call => call.body.endpoint === 'forgePanel/changeRequestStates' && call.body.hostId === 'host-1').length
  latestStream('forgePanel/changeRequestStates', 'host-1').push({ type: 'end' })
  await waitFor(
    () => streamCalls.filter(call => call.body.endpoint === 'forgePanel/changeRequestStates' && call.body.hostId === 'host-1').length === host1CallsBefore + 1,
    'an ended change-request state stream reconnects',
  )
  const host1Reconnected = changeState('https://github.com/o/r/pull/6', 6)
  latestStream('forgePanel/changeRequestStates', 'host-1').push({ type: 'item', value: { type: 'baseline', states: [host1Reconnected] } })
  await waitFor(() => valuesFor('forge-states').length === 5, 'a reconnected host baseline arrives')
  assert.deepEqual(valuesFor('forge-states')[4], {
    type: 'baseline',
    states: [localState, earlyLocal, localChanged, host1Reconnected, host2State],
  }, 'a reconnected host baseline is folded into a composed baseline that prunes the stale host urls')

  hostsPayload = { hosts: [{ id: 'host-1' }] }
  await waitFor(() => latestStream('forgePanel/changeRequestStates', 'host-2').isAborted(), 'a removed host change-request state stream aborts')
  await waitFor(() => valuesFor('forge-states').length === 6, 'removing a host emits a pruned composed baseline')
  assert.deepEqual(valuesFor('forge-states')[5], {
    type: 'baseline',
    states: [localState, earlyLocal, localChanged, host1Reconnected],
  }, 'the post-removal baseline excludes the removed host states')
  const localAfterRemoval = changeState('https://github.com/o/r/pull/7', 7)
  localItem('forge-states', { type: 'changed', states: [localAfterRemoval] })
  await waitFor(() => valuesFor('forge-states').length === 7, 'the composed stream keeps forwarding after a host removal')
  assert.deepEqual(valuesFor('forge-states')[6], { type: 'changed', states: [localAfterRemoval] })
  assert.ok(!messages.some(message => message.streamId === 'forge-states' && message.type === 'end'), 'removing a host does not end the composed stream')

  socket.close()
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
    assert.equal(updated.payload.dshCookie, undefined, 'a URL change discards the stored DSH session cookie')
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
  assert.deepEqual(plugin.inject, ['slots', 'locale', 'layout', 'uiWorkspace', 'workspaces', 'uiSession', 'uiSession:sessionStatus', 'sessions'])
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
      register(ns, locale, dictionary) {
        const registration = localeRegistrations.find(entry => entry.ns === ns)
        if (registration === undefined) localeRegistrations.push({ ns, dicts: { [locale]: dictionary } })
        else registration.dicts[locale] = dictionary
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
  const { en, ja } = localeRegistrations[0].dicts
  const enKeys = Object.keys(en).sort()
  assert.deepEqual(Object.keys(ja).sort(), enKeys, 'Japanese dictionary key parity')
  for (const key of enKeys) {
    assert.ok(typeof en[key] === 'string' && en[key].length > 0, `en.${key} is text`)
    assert.ok(typeof ja[key] === 'string' && ja[key].length > 0, `ja.${key} is text`)
    assert.equal((en[key].match(/\{(\w+)\}/g) ?? []).sort().join(','), (ja[key].match(/\{(\w+)\}/g) ?? []).sort().join(','), `placeholder parity for ${key}`)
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
  assert.ok(!remotePanelText.includes('Open on host'), 'session panel has no Open on host link')
  assert.equal(findOne(remoteExpanded, node => node.type === 'a'), undefined, 'session panel renders no links')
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

  const railExpanded = expandTree(workspacesSidebar.component(makeSidebarProps({ wide: false })))
  assert.equal(findAll(railExpanded, node => node.props && node.props['data-sidebar-list-area'] !== undefined).length, 0, 'rail mode omits the workspace list area')
  assert.ok(findOne(railExpanded, node => node.type === 'button' && node.props['aria-label'] === 'Add workspace'), 'rail mode keeps the add workspace button')
  assert.ok(findOne(railExpanded, node => node.type === 'button' && node.props['aria-label'] === 'Refresh'), 'rail mode keeps the refresh button')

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

await test('Client sidebar opens remote sessions in the built-in conversation UI', async () => {
  const plugin = loadedClientPlugin
  assert.ok(plugin, 'client plugin is loaded')
  const registrations = []
  const selected = []
  const refreshCalls = []
  const openCalls = []
  let openThrows = false
  let enDict = null
  const ctx = {
    effect(fn) {
      const disposer = fn()
      return typeof disposer === 'function' ? disposer : () => {}
    },
    locale: {
      register(ns, locale, dictionary) {
        if (locale === 'en') enDict = dictionary
        return () => {}
      },
      bind(ns) {
        return (key, params) => makeT(enDict)(key, params)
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
      entries() {
        return []
      },
      subscribe() {
        return () => {}
      },
    },
    layout: {
      panelInfo: { getSnapshot: () => ({ activePanelId: null }) },
      selectPanel(id) {
        selected.push(id)
      },
    },
    uiWorkspace: {
      openSession(id) {
        openCalls.push(id)
        if (openThrows) throw new Error('built-in conversation unavailable')
      },
    },
    sessions: {
      async refresh() {
        refreshCalls.push(1)
        return true
      },
    },
  }
  plugin.apply(ctx)
  const sidebarRegistration = registrations.find(registration => registration.options.name === 'sidebar.workspaces')
  assert.ok(sidebarRegistration, 'sidebar workspace list is registered')
  const injected = sidebarRegistration.options.inject()
  assert.equal(typeof injected.refreshSessions, 'function', 'sidebar can refresh the session catalog')
  assert.equal(typeof injected.refreshSessions(), 'object', 'refreshSessions returns the catalog refresh promise')
  refreshCalls.length = 0
  const savedTransportMarker = globalThis.__DSH_MULTI_HOST_TRANSPORT__
  delete globalThis.__DSH_MULTI_HOST_TRANSPORT__

  await injected.openRemoteSession('host-1', 'session-no-transport')
  assert.deepEqual(openCalls, [], 'without an installed transport the built-in open is skipped')
  assert.deepEqual(refreshCalls, [], 'the fallback skips the catalog refresh')
  assert.deepEqual(selected, ['multi-host-hub-session'], 'the missing transport falls back to the custom session panel')
  assert.deepEqual(injected.hubStore.getSnapshot().remoteSession, { hostId: 'host-1', sessionId: 'session-no-transport' })
  injected.hubStore.closeRemoteSession()
  selected.length = 0
  globalThis.__DSH_MULTI_HOST_TRANSPORT__ = true

  await injected.openRemoteSession('host-1', 'session-1')
  assert.deepEqual(refreshCalls, [1], 'opening a remote session refreshes the session catalog')
  assert.deepEqual(openCalls, ['mhh:host-1:session-1'], 'opening a remote session opens its virtual session id')
  assert.deepEqual(selected, [], 'built-in conversation open does not select the custom panel')
  assert.equal(injected.hubStore.getSnapshot().remoteSession, null, 'built-in conversation open does not set the custom panel target')

  openThrows = true
  selected.length = 0
  await injected.openRemoteSession('host-1', 'session-2')
  assert.deepEqual(openCalls.at(-1), 'mhh:host-1:session-2')
  assert.deepEqual(selected, ['multi-host-hub-session'], 'openSession failure falls back to the custom session panel')
  assert.deepEqual(injected.hubStore.getSnapshot().remoteSession, { hostId: 'host-1', sessionId: 'session-2' })

  openThrows = false
  openCalls.length = 0
  selected.length = 0
  ctx.sessions.refresh = async () => {
    refreshCalls.push(2)
    throw new Error('catalog unavailable')
  }
  await injected.openRemoteSession('host-1', 'session-3')
  assert.deepEqual(openCalls, ['mhh:host-1:session-3'], 'a catalog refresh failure still opens the virtual session')
  assert.deepEqual(selected, [])

  const virtualId = 'mhh:host-1:session-1'
  const sessionsSnapshot = {
    ids: [virtualId],
    byId: {
      [virtualId]: {
        id: virtualId,
        title: 'Remote one',
        displayTitle: 'Remote one',
        cwd: '/remote/project',
        running: false,
        blank: false,
        updatedAt: 4000,
        retainedBy: { mainView: 1 },
      },
    },
    phase: 'ready',
  }
  const workspacesSnapshot = {
    items: [],
    archivedSessionIds: [],
    pinnedSessionIds: [],
    state: 'idle',
    phase: 'ready',
    error: null,
  }
  const hubSnapshot = {
    hosts: [{ id: 'host-1', name: 'Host one', url: 'https://host.example', oauth: { connected: false, expiresAt: null } }],
    hostsLoaded: true,
    aggregate: {
      fetchedAt: 1234,
      hosts: [{ id: 'host-1', name: 'Host one', url: 'https://host.example', status: 'ok', notifications: 'ok' }],
      sessions: [{
        hostId: 'host-1',
        sessionId: 'session-1',
        title: 'Remote one',
        cwd: '/remote/project',
        updatedAt: 4000,
        running: false,
        unread: false,
        failed: false,
        hostName: 'Host one',
        hostUrl: 'https://host.example',
      }],
      notifications: [],
    },
    loading: false,
    refreshing: false,
    loadError: null,
    remoteSession: null,
  }
  const tree = sidebarRegistration.component({
    t: makeT(enDict),
    wide: true,
    collapsed: false,
    expandSidebar: () => {},
    useSessions: selector => selector(sessionsSnapshot),
    useWorkspaces: selector => selector(workspacesSnapshot),
    useSessionStatus: selector => selector(new Map()),
    usePanelInfo: selector => selector({ activePanelId: null }),
    useWorkspaceAccess: () => true,
    useSessionAccess: () => true,
    useSectionScroller: () => ({ bindScrollerRef: () => {} }),
    useDirectoryFlowAvailable: selector => selector(true),
    renderFactorySlot: () => null,
    ...injected,
    hubStore: {
      getSnapshot: () => hubSnapshot,
      subscribe: () => () => {},
      refresh: async () => true,
    },
  })
  const expanded = expandTree(tree)
  const remoteRows = findAll(expanded, node => hasClass(node, 'mhs-session-row') && hasClass(node, 'mhs-remote-session'))
  assert.equal(remoteRows.length, 1, 'the virtual current session expands its remote group')
  assert.ok(hasClass(remoteRows[0], 'mhs-selected'), 'the virtual current session highlights its remote row')
  const localRows = findAll(expanded, node => hasClass(node, 'mhs-session-row') && !hasClass(node, 'mhs-remote-session'))
  assert.equal(localRows.length, 0, 'virtual sessions are not rendered as local session rows')
  if (savedTransportMarker === undefined) delete globalThis.__DSH_MULTI_HOST_TRANSPORT__
  else globalThis.__DSH_MULTI_HOST_TRANSPORT__ = savedTransportMarker
})

await test('Client uses the built-in sidebar when the transport router is installed', async () => {
  const plugin = loadedClientPlugin
  assert.ok(plugin, 'client plugin is loaded')
  const savedTransportMarker = globalThis.__DSH_MULTI_HOST_TRANSPORT__
  const registrations = []
  const ctx = {
    effect(fn) {
      const disposer = fn()
      return typeof disposer === 'function' ? disposer : () => {}
    },
    locale: {
      register() {
        return () => {}
      },
      bind() {
        return () => ''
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
    uiWorkspace: {},
    workspaces: {},
    sessions: {},
  }
  try {
    globalThis.__DSH_MULTI_HOST_TRANSPORT__ = true
    plugin.apply(ctx)
    assert.ok(!registrations.some(registration => registration.options.name === 'sidebar.workspaces'), 'the built-in sidebar is not replaced when the transport router is installed')
    assert.ok(registrations.some(registration => registration.options.name === 'main' && registration.options.key === 'multi-host-hub'), 'the hub main panel remains registered')
    assert.ok(registrations.some(registration => registration.options.name === 'main' && registration.options.key === 'multi-host-hub-session'), 'the fallback remote panel remains registered')
    assert.ok(registrations.some(registration => registration.options.name === 'sidebar.panellist' && registration.options.id === 'multi-host-hub'), 'the hub sidebar entry remains registered')
    assert.ok(registrations.some(registration => registration.options.name === 'conversation.hero.options' && registration.options.id === 'multi-host-hub.host'), 'the new-session host picker is registered when the transport router is installed')
    registrations.length = 0
    delete globalThis.__DSH_MULTI_HOST_TRANSPORT__
    plugin.apply(ctx)
    assert.ok(registrations.some(registration => registration.options.name === 'sidebar.workspaces'), 'the custom sidebar is the fallback without the transport marker')
    assert.ok(!registrations.some(registration => registration.options.name === 'conversation.hero.options'), 'the new-session host picker is not registered without the transport marker')
  } finally {
    if (savedTransportMarker === undefined) delete globalThis.__DSH_MULTI_HOST_TRANSPORT__
    else globalThis.__DSH_MULTI_HOST_TRANSPORT__ = savedTransportMarker
  }
})

function createHostPickerReact(options = {}) {
  const effectsEnabled = options.effects === true
  const state = { values: [], cursor: 0, effectCursor: 0, effects: [], pending: [] }
  const clearEffects = () => {
    for (const effect of state.effects) {
      if (effect !== undefined && typeof effect.cleanup === 'function') {
        try { effect.cleanup() } catch {}
      }
    }
    state.effects = []
    state.pending = []
  }
  const runEffects = () => {
    if (!effectsEnabled) return
    const pending = state.pending
    state.pending = []
    for (const { index, fn } of pending) {
      let cleanup
      try { cleanup = fn() } catch { cleanup = undefined }
      const entry = state.effects[index]
      if (entry !== undefined) entry.cleanup = typeof cleanup === 'function' ? cleanup : undefined
    }
  }
  const React = {
    Fragment: 'Fragment',
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children: children.flat() }
    },
    useState(initial) {
      const values = state.values
      const index = state.cursor++
      if (index >= values.length) values[index] = typeof initial === 'function' ? initial() : initial
      return [values[index], (next) => {
        values[index] = typeof next === 'function' ? next(values[index]) : next
      }]
    },
    useEffect(fn, deps) {
      if (!effectsEnabled) return
      const index = state.effectCursor++
      const previous = state.effects[index]
      const nextDeps = Array.isArray(deps) ? deps : undefined
      let changed = previous === undefined
      if (!changed && previous !== undefined) {
        if (nextDeps === undefined || previous.deps === undefined) changed = true
        else if (nextDeps.length !== previous.deps.length) changed = true
        else if (nextDeps.some((dep, i) => !Object.is(dep, previous.deps[i]))) changed = true
      }
      if (!changed) return
      if (previous !== undefined && typeof previous.cleanup === 'function') {
        try { previous.cleanup() } catch {}
      }
      state.effects[index] = { deps: nextDeps, cleanup: undefined }
      state.pending.push({ index, fn })
    },
    useCallback(fn) { return fn },
    useMemo(fn) { return fn() },
    useRef(value) { return { current: value } },
  }
  return {
    React,
    beginRender() {
      clearEffects()
      state.values = []
      state.cursor = 0
      state.effectCursor = 0
    },
    rerender() { state.cursor = 0; state.effectCursor = 0 },
    finishRender() { runEffects() },
    unmount() { clearEffects() },
  }
}

function loadClientPluginWithReact(ReactImpl) {
  let entry
  const source = readFileSync(join(pkgDir, 'lib', 'client.js'), 'utf8')
  const loader = new Function('window', source)
  loader({ __ModuleLoader__: { load(value) { entry = value } } })
  return entry.factory((id) => {
    if (id === 'react') return ReactImpl
    throw new Error(`unexpected require ${id}`)
  })
}

function createHostPickerHarness(options = {}) {
  const savedTransportMarker = globalThis.__DSH_MULTI_HOST_TRANSPORT__
  const registrations = []
  const dicts = []
  const openCalls = []
  const openedSessions = []
  const createdSessions = []
  const refreshCalls = []
  const fetchCalls = []
  const moved = []
  const rebindCalls = []
  const retainCalls = []
  const releaseCalls = []
  const draftSnapshot = {
    text: 'hello',
    references: [{ source: 'file', ref: 'r1', offset: 0, length: 5 }],
    quotes: [],
  }
  const fromInput = {
    state: { getSnapshot: () => ({ draft: 'hello', attachmentIds: ['a1'], phase: 'plain' }) },
    get draftSnapshot() {
      return draftSnapshot
    },
    setDraft(text) { moved.push(['from.setDraft', text]) },
    removeAttachment(id) { moved.push(['from.removeAttachment', id]) },
  }
  const toInput = {
    addAttachments(ids) { moved.push(['to.addAttachments', ids]); return true },
    setDraft(text) { moved.push(['to.setDraft', text]) },
    removeAttachment() {},
  }
  const conversation = {
    input: {
      for(scope) {
        if (scope === 'scope:from') return fromInput
        if (scope === 'scope:to') return toInput
        return undefined
      },
    },
    rebindDraftFiles(toSessionId, ids, ordinary) {
      rebindCalls.push({ toSessionId, ids, ordinary })
    },
  }
  const workspaceItems = options.workspaceItems ?? []
  const archivedSessionIds = options.archivedSessionIds ?? []
  const sessionId = options.sessionId ?? 's-blank'
  const sessionsById = options.sessionsById ?? {}
  const toScopeIds = options.toScopeIds ?? ['s-target']
  const sessionList = { ids: Object.keys(sessionsById), byId: { ...sessionsById } }
  const baselineList = { ids: [...sessionList.ids], byId: { ...sessionList.byId } }
  let sourceHolds = 1
  let mainReleased = false
  let createError = options.createError ?? null
  let navigationCalls = 0
  const workspaceList = {
    getSnapshot: () => ({ items: workspaceItems, archivedSessionIds, pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null }),
    subscribe: () => () => {},
  }
  const ctx = {
    effect(fn) {
      const disposer = fn()
      return typeof disposer === 'function' ? disposer : () => {}
    },
    locale: {
      register(ns, locale, dictionary) {
        const target = dicts[0] ?? {}
        target[locale] = dictionary
        if (dicts.length === 0) dicts.push(target)
        return () => {}
      },
      bind() {
        return (key, params) => makeT(dicts[0].en)(key, params)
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
      beginNavigation() {
        navigationCalls += 1
        if (typeof options.beginNavigation === 'function') return options.beginNavigation()
        return new AbortController().signal
      },
    },
    uiWorkspace: {
      openWorkspace(workspaceId, beforeOpen) {
        openCalls.push(workspaceId)
        if (typeof beforeOpen === 'function') beforeOpen('s-target')
        return Promise.resolve()
      },
      openSession(toSessionId) {
        if (!sessionList.ids.includes(toSessionId)) throw new Error(`sessions.retain: unknown session ${toSessionId}`)
        openedSessions.push(toSessionId)
        // The built-in replaceMain releases the previous main reference after switching.
        if (!mainReleased) {
          mainReleased = true
          sourceHolds -= 1
        }
      },
    },
    workspaces: {
      list: workspaceList,
      initializeDefault: async () => ({ workspaceId: 'w-local-default' }),
    },
    sessions: {
      list: { getSnapshot: () => ({ ids: sessionList.ids, byId: sessionList.byId }) },
      scope(id) {
        if (id === sessionId) return sourceHolds > 0 ? 'scope:from' : undefined
        if (toScopeIds.includes(id)) return 'scope:to'
        return undefined
      },
      retain(target, retainOptions) {
        retainCalls.push({
          target,
          source: retainOptions === undefined ? undefined : retainOptions.source,
          connection: retainOptions === undefined ? undefined : retainOptions.connection,
        })
        const held = target === sessionId
        if (held) sourceHolds += 1
        let released = false
        return {
          sessionId: target,
          release() {
            if (released) return
            released = true
            releaseCalls.push(target)
            if (held) sourceHolds -= 1
          },
        }
      },
      binding(id) {
        return id === 's-target' ? { session: { getSnapshot: () => ({ subagent: null }) } } : undefined
      },
      async refresh() {
        refreshCalls.push(true)
        // The hub baseline does not include a session created after it was fetched.
        sessionList.ids = [...baselineList.ids]
        sessionList.byId = { ...baselineList.byId }
        return true
      },
      async create(request) {
        createdSessions.push(request)
        if (createError !== null) throw createError
        const created = typeof request.sessionId === 'string' && request.sessionId !== ''
          ? request.sessionId
          : options.createdSessionId ?? 'mhh:host-1:created'
        // sessions.create publishes the created placeholder row before resolving.
        if (!sessionList.ids.includes(created)) {
          sessionList.ids = [...sessionList.ids, created]
          sessionList.byId = {
            ...sessionList.byId,
            [created]: { sessionId: created, blank: true, cwd: options.createdCwd ?? '/proj', running: false, updatedAt: 5 },
          }
        }
        return created
      },
    },
    get(name) {
      return name === 'conversation' ? conversation : undefined
    },
  }
  const react = createHostPickerReact({ effects: options.effects === true })
  const plugin = loadClientPluginWithReact(react.React)
  globalThis.__DSH_MULTI_HOST_TRANSPORT__ = true
  plugin.apply(ctx)
  const hostRegistration = registrations.find(registration => registration.options.name === 'conversation.hero.options' && registration.options.id === 'multi-host-hub.host')
  assert.ok(hostRegistration, 'host picker is registered in the new-session options row')
  const injected = hostRegistration.options.inject()
  const hubSnapshot = {
    hosts: [
      { id: 'host-1', name: 'Work desktop', url: 'https://work.example', oauth: { connected: false, expiresAt: null } },
      { id: 'host-2', name: 'Home server', url: 'https://home.example', oauth: { connected: false, expiresAt: null } },
      { id: 'host-3', name: 'Empty host', url: 'https://empty.example', oauth: { connected: false, expiresAt: null } },
    ],
    hostsLoaded: true,
    aggregate: null,
    loading: false,
    refreshing: false,
    loadError: null,
    remoteSession: null,
    transportStale: false,
  }
  const hubStore = {
    getSnapshot: () => hubSnapshot,
    subscribe: () => () => {},
    refresh: async () => true,
  }
  let lastProps = null
  const render = (overrides = {}) => {
    react.beginRender()
    lastProps = {
      t: makeT(dicts[0].en),
      sessionId,
      useSessionRetainInfo: selector => selector({ retainedBy: { mainView: 1 } }),
      useWorkspaces: selector => selector({ items: workspaceItems }),
      ...injected,
      hubStore,
      ...overrides,
    }
    const tree = hostRegistration.component(lastProps)
    react.finishRender()
    return tree
  }
  const rerender = (overrides = {}) => {
    lastProps = { ...lastProps, ...overrides }
    react.rerender()
    const tree = hostRegistration.component(lastProps)
    react.finishRender()
    return tree
  }
  return {
    hostRegistration,
    injected,
    hubSnapshot,
    hubStore,
    workspaceItems,
    sessionsById,
    archivedSessionIds,
    openCalls,
    openedSessions,
    createdSessions,
    refreshCalls,
    fetchCalls,
    moved,
    rebindCalls,
    retainCalls,
    releaseCalls,
    render,
    rerender,
    setCreateError(error) { createError = error },
    navigationCalls: () => navigationCalls,
    sourceHolds: () => sourceHolds,
    dispose() {
      react.unmount()
      if (savedTransportMarker === undefined) delete globalThis.__DSH_MULTI_HOST_TRANSPORT__
      else globalThis.__DSH_MULTI_HOST_TRANSPORT__ = savedTransportMarker
    },
  }
}

await test('Client new-session host picker selects host workspaces, moves the draft, and creates a default workspace', async () => {
  const plugin = loadedClientPlugin
  assert.ok(plugin, 'client plugin is loaded')
  const savedFetch = globalThis.fetch
  const workspaceItems = [
    { workspaceId: 'w-blank', defaultEnvironmentId: 'e-blank', path: '', title: 'default-workspace', sessionIds: ['s-blank'], createdAt: '', updatedAt: '' },
    { workspaceId: 'w-local', defaultEnvironmentId: 'e-local', path: '/local/project', title: 'Local project', sessionIds: ['s-local'], createdAt: '', updatedAt: '' },
    { workspaceId: 'mhh:host-1:w1', defaultEnvironmentId: 'mhh:host-1:e1', path: '/remote/one', title: 'Remote one', sessionIds: [], createdAt: '', updatedAt: '' },
    { workspaceId: 'mhh:host-1:w2', defaultEnvironmentId: 'mhh:host-1:e2', path: '/remote/two', title: 'Remote two', sessionIds: [], createdAt: '', updatedAt: '' },
    { workspaceId: 'mhh:host-2:w3', defaultEnvironmentId: 'mhh:host-2:e3', path: '/home/three', title: 'Home three', sessionIds: [], createdAt: '', updatedAt: '' },
  ]
  const harness = createHostPickerHarness({ workspaceItems, sessionId: 's-blank' })
  const { hostRegistration, injected, hubSnapshot, hubStore, render, openCalls, moved, rebindCalls, fetchCalls } = harness
  try {
    assert.equal(hostRegistration.options.locale, 'multi-host-hub')
    assert.equal(hostRegistration.options.order, 100)
    assert.ok(hostRegistration.options.children === undefined, 'host picker declares no children')
    assert.equal(typeof injected.openWorkspaceOnHost, 'function', 'host picker can open a host workspace')
    assert.equal(typeof injected.initializeHostWorkspace, 'function', 'host picker can initialize a default workspace')
    const tree = expandTree(render())
    const trigger = findOne(tree, node => hasClass(node, 'mhp-trigger'))
    assert.ok(trigger, 'host picker renders a trigger chip')
    assert.equal(trigger.props['aria-label'], 'Host: Local', 'trigger names the current host')
    assert.equal(trigger.props['aria-expanded'], false)
    assert.ok(treeText(trigger).includes('Local'))
    const hostRows = findAll(tree, node => hasClass(node, 'mhp-host-row'))
    const hostName = row => treeText(findOne([row], node => hasClass(node, 'mhp-host-name')))
    assert.deepEqual(hostRows.map(hostName), ['Local', 'Work desktop', 'Home server', 'Empty host'], 'the menu lists the local host and every registered remote host')
    const workspaceRows = findAll(tree, node => hasClass(node, 'mhp-workspace-row'))
    assert.equal(workspaceRows.length, 5, 'each workspace is listed under its host')
    const remoteTwo = workspaceRows.find(row => treeText(row).includes('Remote two'))
    assert.ok(remoteTwo, 'remote workspaces are listed')
    remoteTwo.props.onClick()
    await waitFor(() => openCalls.length === 1, 'selecting a workspace opens it on its host')
    assert.equal(openCalls[0], 'mhh:host-1:w2')
    assert.deepEqual(moved, [
      ['to.addAttachments', ['a1']],
      ['to.setDraft', { text: 'hello', references: [{ source: 'file', ref: 'r1', offset: 0, length: 5 }], quotes: [] }],
      ['from.setDraft', ''],
      ['from.removeAttachment', 'a1'],
    ], 'the semantic draft and attachments move to the selected host session')
    assert.deepEqual(rebindCalls, [{ toSessionId: 's-target', ids: ['a1'], ordinary: true }], 'draft attachments rebind to the target session')
    moved.length = 0
    rebindCalls.length = 0
    openCalls.length = 0
    const localRow = workspaceRows.find(row => treeText(row).includes('Local project'))
    assert.ok(localRow, 'local workspaces are listed')
    localRow.props.onClick()
    await waitFor(() => openCalls.length === 1, 'selecting a local workspace opens it')
    assert.equal(openCalls[0], 'w-local')
    assert.ok(moved.some(entry => entry[0] === 'to.setDraft'), 'switching to the local host also carries the draft')
    openCalls.length = 0
    const homeRow = hostRows.find(row => hostName(row) === 'Home server')
    homeRow.props.onClick()
    await waitFor(() => openCalls.length === 1, 'a host with one workspace opens it directly')
    assert.equal(openCalls[0], 'mhh:host-2:w3')
    openCalls.length = 0
    const workRow = hostRows.find(row => hostName(row) === 'Work desktop')
    workRow.props.onClick()
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(openCalls.length, 0, 'a host with several workspaces expands its workspace list instead of guessing')
    const emptyHostRow = hostRows.find(row => hostName(row) === 'Empty host')
    emptyHostRow.props.onClick()
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(openCalls.length, 0, 'a host without workspaces expands its empty state instead of opening')
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url
      fetchCalls.push({ url, init })
      return new Response(JSON.stringify({
        ok: true,
        workspace: { workspaceId: 'w-new', defaultEnvironmentId: 'e-new', path: '/new', title: 'New', sessionIds: [], createdAt: '', updatedAt: '' },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    workspaceItems.push({ workspaceId: 'mhh:host-3:w-new', defaultEnvironmentId: 'mhh:host-3:e-new', path: '/new', title: 'New', sessionIds: [], createdAt: '', updatedAt: '' })
    const emptyButton = findAll(tree, node => hasClass(node, 'mhp-action')).find(button => treeText(button).includes('Create default workspace'))
    assert.ok(emptyButton, 'a host without workspaces offers to create its default workspace')
    openCalls.length = 0
    emptyButton.props.onClick()
    await waitFor(() => openCalls.length === 1, 'creating a default workspace opens it')
    assert.equal(openCalls[0], 'mhh:host-3:w-new')
    assert.equal(fetchCalls.length, 1, 'the default workspace is initialized through the hub workspace route')
    assert.ok(fetchCalls[0].url.endsWith('/api/multi-host-hub/workspace'))
    assert.deepEqual(JSON.parse(fetchCalls[0].init.body), { hostId: 'host-3' })
    assert.equal(await injected.initializeHostWorkspace(null), 'w-local-default', 'the local host initializes its default workspace locally')
    assert.equal(render({ useSessionRetainInfo: selector => selector({ retainedBy: {} }) }), null, 'the host picker stays out of non-main conversations')
    const pendingTree = expandTree(render({ useWorkspaces: selector => selector({ items: [], phase: 'pending' }) }))
    assert.ok(treeText(pendingTree).includes('Loading…'), 'hosts show a loading state while workspaces are pending')
    assert.ok(!treeText(pendingTree).includes('Create default workspace'), 'pending workspaces do not offer default workspace creation')
    const remoteSessionItems = workspaceItems.map(workspace => workspace.workspaceId === 'mhh:host-2:w3'
      ? { ...workspace, sessionIds: ['mhh:host-2:s-remote'] }
      : workspace)
    const remoteTree = expandTree(render({
      sessionId: 'mhh:host-2:s-remote',
      useWorkspaces: selector => selector({ items: remoteSessionItems, phase: 'ready' }),
    }))
    const remoteTrigger = findOne(remoteTree, node => hasClass(node, 'mhp-trigger'))
    assert.equal(remoteTrigger.props['aria-label'], 'Host: Home server', 'the trigger names the current remote host')
    const noHosts = {
      ...hubStore,
      getSnapshot: () => ({ ...hubSnapshot, hosts: [] }),
    }
    assert.equal(render({ hubStore: noHosts }), null, 'the host picker hides itself when no remote hosts are registered')
    const staleHub = {
      ...hubStore,
      getSnapshot: () => ({ ...hubSnapshot, transportStale: true }),
    }
    assert.equal(render({ hubStore: staleHub }), null, 'the host picker hides itself when the transport is stale')
  } finally {
    globalThis.fetch = savedFetch
    harness.dispose()
  }
})

await test('Client new-session host picker lists hosts for the selected project and opens a merged member workspace', async () => {
  const mergedWorkspace = {
    workspaceId: 'w-local',
    defaultEnvironmentId: 'e-local',
    path: '/proj',
    title: 'Project',
    sessionIds: ['s-local'],
    createdAt: '',
    updatedAt: '',
    multiHostHubHostCount: 2,
    multiHostHubWorkspaceIds: ['w-local', 'mhh:host-1:p1'],
  }
  const sessionsById = {
    'mhh:host-1:s-blank': { sessionId: 'mhh:host-1:s-blank', blank: true, cwd: '/proj', running: false, updatedAt: 1 },
    'mhh:host-1:s-used': { sessionId: 'mhh:host-1:s-used', blank: false, cwd: '/proj', running: false, updatedAt: 2 },
    'mhh:host-2:s-blank': { sessionId: 'mhh:host-2:s-blank', blank: true, cwd: '/proj', running: false, updatedAt: 3 },
    'mhh:host-1:s-other': { sessionId: 'mhh:host-1:s-other', blank: true, cwd: '/elsewhere', running: false, updatedAt: 4 },
  }
  const harness = createHostPickerHarness({
    workspaceItems: [mergedWorkspace],
    sessionId: 's-local',
    sessionsById,
    toScopeIds: ['mhh:host-1:s-blank', 'mhh:host-1:created'],
  })
  const { render, openCalls, openedSessions, createdSessions, refreshCalls, moved, rebindCalls, retainCalls, releaseCalls, sourceHolds, archivedSessionIds } = harness
  try {
    const tree = expandTree(render())
    const hostRows = findAll(tree, node => hasClass(node, 'mhp-host-row'))
    const hostName = row => treeText(findOne([row], node => hasClass(node, 'mhp-host-name')))
    const byName = name => hostRows.find(row => hostName(row) === name)
    assert.deepEqual(hostRows.map(hostName), ['Local', 'Work desktop', 'Home server', 'Empty host'], 'the menu lists every host for the selected project')
    assert.equal(findAll(tree, node => hasClass(node, 'mhp-host-count')).length, 0, 'project mode lists no workspace counts')
    assert.equal(findAll(tree, node => hasClass(node, 'mhp-action')).length, 0, 'project mode offers no default workspace creation')
    assert.equal(findAll(tree, node => hasClass(node, 'mhp-workspace-row')).length, 0, 'project mode lists no workspace rows for a host with a single match')
    assert.equal(byName('Local').props.disabled, true, 'the current host row is disabled')
    assert.ok(hasClass(byName('Local'), 'mhp-current'), 'the current host row stays marked')
    assert.equal(byName('Work desktop').props.disabled, false, 'the host holding the project is enabled')
    assert.equal(byName('Work desktop').props.title, undefined, 'an enabled host carries no explanation')
    assert.equal(byName('Home server').props.disabled, true, 'a host without the project is disabled')
    assert.equal(byName('Home server').props.title, 'This project is not on this host', 'a host without the project explains why')
    assert.equal(byName('Empty host').props.disabled, true, 'every host without the project is disabled')
    byName('Home server').props.onClick()
    byName('Empty host').props.onClick()
    byName('Local').props.onClick()
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(openCalls.length, 0, 'a host without the project opens nothing through the workspace list')
    assert.equal(openedSessions.length, 0, 'a host without the project opens no session')
    assert.equal(createdSessions.length, 0, 'a host without the project creates no session')
    byName('Work desktop').props.onClick()
    await waitFor(() => openedSessions.length === 1, 'the member workspace opens on its host')
    assert.deepEqual(createdSessions, [{ workspaceId: 'mhh:host-1:p1', sessionId: 'mhh:host-1:s-blank' }], 'the listed blank session on that host is reused')
    assert.equal(openCalls.length, 0, 'a merged member workspace is not opened through the workspace list')
    assert.equal(refreshCalls.length, 0, 'opening the created session does not refresh the session list')
    assert.equal(openedSessions[0], 'mhh:host-1:s-blank', 'the reused blank session is opened')
    assert.deepEqual(retainCalls, [{ target: 's-local', source: 'multiHostHubTransfer', connection: false }], 'the source session is retained across the switch')
    assert.deepEqual(moved, [
      ['to.addAttachments', ['a1']],
      ['to.setDraft', { text: 'hello', references: [{ source: 'file', ref: 'r1', offset: 0, length: 5 }], quotes: [] }],
      ['from.setDraft', ''],
      ['from.removeAttachment', 'a1'],
    ], 'the draft and attachments move while the source scope is still alive')
    assert.deepEqual(rebindCalls, [{ toSessionId: 'mhh:host-1:s-blank', ids: ['a1'], ordinary: true }], 'draft attachments rebind to the member host session')
    assert.deepEqual(releaseCalls, ['s-local'], 'the retained source reference is released after the switch')
    assert.equal(sourceHolds(), 0, 'the picker no longer retains the source session after the switch')
    archivedSessionIds.push('mhh:host-1:s-blank')
    createdSessions.length = 0
    openedSessions.length = 0
    moved.length = 0
    byName('Work desktop').props.onClick()
    await waitFor(() => openedSessions.length === 1, 'a fresh session opens when no blank session is reusable')
    assert.deepEqual(createdSessions, [{ workspaceId: 'mhh:host-1:p1' }], 'an archived or foreign blank session is not reused')
    assert.equal(openedSessions[0], 'mhh:host-1:created', 'the newly created session is opened')
    assert.equal(refreshCalls.length, 0, 'the created placeholder opens without a session-list refresh')
    const pendingProjectTree = expandTree(render({
      useWorkspaces: selector => selector({ items: [mergedWorkspace], phase: 'pending' }),
    }))
    const pendingProjectRows = findAll(pendingProjectTree, node => hasClass(node, 'mhp-host-row'))
    const pendingProjectByName = name => pendingProjectRows.find(row => hostName(row) === name)
    assert.equal(pendingProjectByName('Home server').props.disabled, true, 'hosts without the project stay disabled while the workspace list is pending')
    assert.equal(pendingProjectByName('Home server').props.title, 'Loading…', 'a host without a match shows the loading text while the workspace list is pending')
    const remoteOnlyItems = [
      { workspaceId: 'mhh:host-1:p1', defaultEnvironmentId: 'mhh:host-1:e1', path: '/proj', title: 'Project', sessionIds: ['mhh:host-1:s-local'], createdAt: '', updatedAt: '' },
      { workspaceId: 'mhh:host-2:p2', defaultEnvironmentId: 'mhh:host-2:e2', path: '/proj', title: 'Project', sessionIds: [], createdAt: '', updatedAt: '' },
    ]
    const remoteOnlyTree = expandTree(render({
      sessionId: 'mhh:host-1:s-local',
      useWorkspaces: selector => selector({ items: remoteOnlyItems }),
    }))
    const remoteOnlyRows = findAll(remoteOnlyTree, node => hasClass(node, 'mhp-host-row'))
    const remoteOnlyByName = name => remoteOnlyRows.find(row => hostName(row) === name)
    assert.equal(remoteOnlyByName('Local').props.disabled, true, 'the local host is disabled when it does not have the selected project')
    assert.equal(remoteOnlyByName('Local').props.title, 'This project is not on this host', 'the local host without the project explains why')
    assert.equal(remoteOnlyByName('Work desktop').props.disabled, true, 'the current remote host row is disabled')
    assert.equal(remoteOnlyByName('Home server').props.disabled, false, 'a remote host holding the project stays enabled')
    const remoteMergedItems = [{ ...mergedWorkspace, sessionIds: ['s-local', 'mhh:host-1:s-local'] }]
    const remoteTree = expandTree(render({
      sessionId: 'mhh:host-1:s-local',
      useWorkspaces: selector => selector({ items: remoteMergedItems }),
    }))
    const remoteTrigger = findOne(remoteTree, node => hasClass(node, 'mhp-trigger'))
    assert.equal(remoteTrigger.props['aria-label'], 'Host: Work desktop', 'the trigger names the session host, not the merged representative host')
    const remoteRows = findAll(remoteTree, node => hasClass(node, 'mhp-host-row'))
    const remoteByName = name => remoteRows.find(row => hostName(row) === name)
    assert.equal(remoteByName('Work desktop').props.disabled, true, 'the remote current host row is disabled')
    assert.ok(hasClass(remoteByName('Work desktop'), 'mhp-current'), 'the remote current host row is marked')
    assert.equal(remoteByName('Local').props.disabled, false, 'the local host holding the project is enabled')
    openCalls.length = 0
    remoteByName('Local').props.onClick()
    await waitFor(() => openCalls.length === 1, 'the local member workspace opens through the workspace list')
    assert.equal(openCalls[0], 'w-local', 'a listed member workspace keeps using the workspace opener')
  } finally {
    harness.dispose()
  }
})

await test('Client new-session host picker reports a failed member-host switch and keeps the menu usable', async () => {
  const mergedWorkspace = {
    workspaceId: 'w-local',
    defaultEnvironmentId: 'e-local',
    path: '/proj',
    title: 'Project',
    sessionIds: ['s-local'],
    createdAt: '',
    updatedAt: '',
    multiHostHubHostCount: 2,
    multiHostHubWorkspaceIds: ['w-local', 'mhh:host-1:p1'],
  }
  const harness = createHostPickerHarness({
    workspaceItems: [mergedWorkspace],
    sessionId: 's-local',
    toScopeIds: ['mhh:host-1:created'],
  })
  const { render, rerender, setCreateError, openCalls, openedSessions, moved } = harness
  const savedWarn = console.warn
  console.warn = () => {}
  try {
    setCreateError(new Error('remote host refused'))
    const tree = expandTree(render())
    const trigger = findOne(tree, node => hasClass(node, 'mhp-trigger'))
    trigger.props.onClick()
    const openedTree = expandTree(rerender())
    assert.equal(findOne(openedTree, node => hasClass(node, 'mhp-menu')).props.hidden, false, 'the menu opens before the switch')
    const workRow = findOne(openedTree, node => hasClass(node, 'mhp-host-row') && treeText(node).includes('Work desktop'))
    assert.ok(workRow, 'the host holding the project is listed')
    workRow.props.onClick()
    await waitFor(() => findOne(expandTree(rerender()), node => hasClass(node, 'mhp-error')) !== undefined, 'the picker surfaces the failed switch')
    const failedTree = expandTree(rerender())
    const errorNode = findOne(failedTree, node => hasClass(node, 'mhp-error'))
    assert.equal(errorNode.props.role, 'alert')
    assert.equal(treeText(errorNode), 'Could not switch to this host.', 'the picker shows its localized switch error')
    assert.equal(findOne(failedTree, node => hasClass(node, 'mhp-menu')).props.hidden, false, 'the menu stays open after a failed switch')
    assert.equal(openCalls.length, 0, 'a failed switch does not fall back to the workspace list')
    assert.equal(openedSessions.length, 0, 'a failed switch opens no session')
    assert.deepEqual(moved, [], 'a failed switch moves no draft')
    const retryRow = findOne(failedTree, node => hasClass(node, 'mhp-host-row') && treeText(node).includes('Work desktop'))
    assert.equal(retryRow.props.disabled, false, 'the host row is usable again after the failure')
    setCreateError(null)
    retryRow.props.onClick()
    await waitFor(() => openedSessions.length === 1, 'the picker can retry the switch')
    assert.equal(openedSessions[0], 'mhh:host-1:created', 'the retried switch opens the created member session')
    const recoveredTree = expandTree(rerender())
    assert.equal(findOne(recoveredTree, node => hasClass(node, 'mhp-error')), undefined, 'a successful retry clears the error')
    assert.equal(findOne(recoveredTree, node => hasClass(node, 'mhp-menu')).props.hidden, true, 'a successful switch closes the menu')
  } finally {
    console.warn = savedWarn
    harness.dispose()
  }
})

await test('Client new-session host picker skips a member-host switch superseded by another navigation', async () => {
  const controller = new AbortController()
  controller.abort()
  const mergedWorkspace = {
    workspaceId: 'w-local',
    defaultEnvironmentId: 'e-local',
    path: '/proj',
    title: 'Project',
    sessionIds: ['s-local'],
    createdAt: '',
    updatedAt: '',
    multiHostHubHostCount: 2,
    multiHostHubWorkspaceIds: ['w-local', 'mhh:host-1:p1'],
  }
  const harness = createHostPickerHarness({
    workspaceItems: [mergedWorkspace],
    sessionId: 's-local',
    toScopeIds: ['mhh:host-1:created'],
    beginNavigation: () => controller.signal,
  })
  const { render, openedSessions, createdSessions, moved, retainCalls, releaseCalls, sourceHolds, navigationCalls } = harness
  try {
    const tree = expandTree(render())
    const workRow = findOne(tree, node => hasClass(node, 'mhp-host-row') && treeText(node).includes('Work desktop'))
    workRow.props.onClick()
    await waitFor(() => createdSessions.length === 1, 'the member host session is created before the switch')
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(navigationCalls(), 1, 'the switch starts a navigation before creating the session')
    assert.equal(openedSessions.length, 0, 'a superseded navigation does not open the created session')
    assert.deepEqual(moved, [], 'a superseded navigation does not move the draft')
    assert.deepEqual(retainCalls.map(call => call.target), ['s-local'], 'the source session is retained before the switch')
    assert.deepEqual(releaseCalls, ['s-local'], 'the retained source reference is released after the superseded switch')
    assert.equal(sourceHolds(), 1, 'the picker no longer retains the source session after the superseded switch')
  } finally {
    harness.dispose()
  }
})

await test('Client new-session host picker matches the selected project by path when workspaces are not merged', async () => {
  const workspaceItems = [
    { workspaceId: 'w-local', defaultEnvironmentId: 'e-local', path: '/proj', title: 'Project', sessionIds: ['s-local'], createdAt: '', updatedAt: '' },
    { workspaceId: 'mhh:host-1:p1', defaultEnvironmentId: 'mhh:host-1:e1', path: '/proj', title: 'Project', sessionIds: [], createdAt: '', updatedAt: '' },
    { workspaceId: 'mhh:host-2:p1', defaultEnvironmentId: 'mhh:host-2:e1', path: '/proj', title: 'Project one', sessionIds: [], createdAt: '', updatedAt: '' },
    { workspaceId: 'mhh:host-2:p2', defaultEnvironmentId: 'mhh:host-2:e2', path: '/proj', title: 'Project two', sessionIds: [], createdAt: '', updatedAt: '' },
    { workspaceId: 'mhh:host-3:other', defaultEnvironmentId: 'mhh:host-3:e1', path: '/other', title: 'Other', sessionIds: [], createdAt: '', updatedAt: '' },
  ]
  const harness = createHostPickerHarness({ workspaceItems, sessionId: 's-local' })
  const { render, openCalls, moved } = harness
  try {
    const tree = expandTree(render())
    const hostRows = findAll(tree, node => hasClass(node, 'mhp-host-row'))
    const hostName = row => treeText(findOne([row], node => hasClass(node, 'mhp-host-name')))
    const byName = name => hostRows.find(row => hostName(row) === name)
    assert.equal(byName('Local').props.disabled, true, 'the current host row is disabled')
    assert.equal(byName('Work desktop').props.disabled, false, 'a host with one same-path workspace is enabled')
    assert.equal(byName('Home server').props.disabled, false, 'a host with several same-path workspaces is enabled')
    assert.equal(byName('Empty host').props.disabled, true, 'a host without the path is disabled')
    assert.equal(byName('Empty host').props.title, 'This project is not on this host', 'a host without the path explains why')
    assert.equal(findAll(tree, node => hasClass(node, 'mhp-host-count')).length, 0, 'project mode lists no workspace counts')
    assert.equal(findAll(tree, node => hasClass(node, 'mhp-action')).length, 0, 'project mode offers no default workspace creation')
    byName('Home server').props.onClick()
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(openCalls.length, 0, 'a host with several same-path workspaces expands instead of guessing')
    const workspaceRows = findAll(tree, node => hasClass(node, 'mhp-workspace-row'))
    const workspaceTitle = row => treeText(findOne([row], node => hasClass(node, 'mhp-workspace-title')))
    assert.deepEqual(workspaceRows.map(workspaceTitle), ['Project one', 'Project two'], 'only the host with several matches lists its matching workspaces')
    byName('Work desktop').props.onClick()
    await waitFor(() => openCalls.length === 1, 'a host with a single matching workspace opens it directly')
    assert.equal(openCalls[0], 'mhh:host-1:p1')
    assert.ok(moved.some(entry => entry[0] === 'to.setDraft'), 'switching hosts carries the draft')
    openCalls.length = 0
    workspaceRows[0].props.onClick()
    await waitFor(() => openCalls.length === 1, 'an expanded same-path workspace opens on its host')
    assert.equal(openCalls[0], 'mhh:host-2:p1')
  } finally {
    harness.dispose()
  }
})

await test('Client new-session host picker resolves the selected project per host through workspace/follow when member ids are missing', async () => {
  const mergedWorkspace = {
    workspaceId: 'w-local',
    defaultEnvironmentId: 'e-local',
    path: '/project',
    title: 'Project',
    sessionIds: ['s-local'],
    createdAt: '',
    updatedAt: '',
    multiHostHubHostCount: 2,
  }
  const sessionsById = {
    'mhh:host-1:s-blank': { sessionId: 'mhh:host-1:s-blank', blank: true, cwd: '/project', running: false, updatedAt: 1 },
  }
  const harness = createHostPickerHarness({
    workspaceItems: [mergedWorkspace],
    sessionId: 's-local',
    sessionsById,
    toScopeIds: ['mhh:host-1:s-blank', 'mhh:host-1:created'],
    effects: true,
  })
  const { render, rerender, openCalls, openedSessions, createdSessions, moved, rebindCalls } = harness
  const savedFetch = globalThis.fetch
  const streamRequests = []
  try {
    globalThis.fetch = async (input, init = {}) => {
      const url = typeof input === 'string' ? input : input.url
      if (!url.includes('/api/multi-host-hub/transport/stream')) return new Response('{}', { status: 404 })
      const body = JSON.parse(init.body)
      streamRequests.push({
        url,
        method: init.method,
        headers: init.headers,
        cache: init.cache,
        hasSignal: init.signal !== undefined && init.signal !== null,
        body,
      })
      if (body.hostId === 'host-1') {
        return new Response(
          '{"type":"item","value":{"type":"baseline","value":{"items":[{"workspaceId":"raw-1","path":"/project"}],"environments":[],"archivedSessionIds":[],"pinnedSessionIds":[]}}}\n',
          { status: 200, headers: { 'content-type': 'application/x-ndjson' } },
        )
      }
      return new Response(
        '{"type":"item","value":{"type":"baseline","value":{"items":[{"workspaceId":"raw-2","path":"/other"}],"environments":[],"archivedSessionIds":[],"pinnedSessionIds":[]}}}\n',
        { status: 200, headers: { 'content-type': 'application/x-ndjson' } },
      )
    }
    render()
    const loadingTree = expandTree(rerender())
    const loadingRows = findAll(loadingTree, node => hasClass(node, 'mhp-host-row'))
    const loadingByName = name => loadingRows.find(row => treeText(row).includes(name))
    assert.equal(loadingByName('Home server').props.disabled, true, 'hosts without a match stay disabled while the fallback lookup runs')
    assert.equal(loadingByName('Home server').props.title, 'Loading…', 'hosts without a match show the loading text while the fallback lookup runs')
    await waitFor(() => streamRequests.length === 3, 'every registered host is looked up through the transport relay')
    assert.deepEqual(
      streamRequests.map(entry => entry.body),
      [
        { hostId: 'host-1', endpoint: 'workspace/follow', args: {} },
        { hostId: 'host-2', endpoint: 'workspace/follow', args: {} },
        { hostId: 'host-3', endpoint: 'workspace/follow', args: {} },
      ],
      'each host lookup uses the workspace/follow stream endpoint',
    )
    for (const entry of streamRequests) {
      assert.ok(entry.url.endsWith('/api/multi-host-hub/transport/stream'), 'the fallback uses the transport stream route')
      assert.equal(entry.method, 'POST', 'the fallback posts to the transport stream route')
      assert.equal(entry.headers['content-type'], 'application/json', 'the fallback sends a JSON content type')
      assert.equal(entry.headers.accept, 'application/json', 'the fallback accepts JSON')
      assert.equal(entry.cache, 'no-store', 'the fallback bypasses the response cache')
      assert.equal(entry.hasSignal, true, 'the fallback passes an abort signal')
    }
    await waitFor(() => {
      const tree = expandTree(rerender())
      const workRow = findOne(tree, node => hasClass(node, 'mhp-host-row') && treeText(node).includes('Work desktop'))
      return workRow !== undefined && workRow.props.disabled === false
    }, 'the host whose baseline contains the project becomes enabled')
    const tree = expandTree(rerender())
    const hostRows = findAll(tree, node => hasClass(node, 'mhp-host-row'))
    const hostName = row => treeText(findOne([row], node => hasClass(node, 'mhp-host-name')))
    const byName = name => hostRows.find(row => hostName(row) === name)
    assert.equal(byName('Local').props.disabled, true, 'the current host row stays disabled')
    assert.equal(byName('Work desktop').props.disabled, false, 'the matching host row is enabled')
    assert.equal(byName('Work desktop').props.title, undefined, 'the matching host row carries no explanation')
    assert.equal(byName('Home server').props.disabled, true, 'a host without the project stays disabled')
    assert.equal(byName('Home server').props.title, 'This project is not on this host', 'a host without the project explains why after resolution')
    assert.equal(byName('Empty host').props.disabled, true, 'every host without the project stays disabled')
    assert.equal(byName('Empty host').props.title, 'This project is not on this host', 'every host without the project explains why after resolution')
    byName('Home server').props.onClick()
    byName('Empty host').props.onClick()
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(openCalls.length, 0, 'a host without the project opens nothing')
    assert.equal(openedSessions.length, 0, 'a host without the project opens no session')
    assert.equal(createdSessions.length, 0, 'a host without the project creates no session')
    byName('Work desktop').props.onClick()
    await waitFor(() => openedSessions.length === 1, 'the resolved member workspace opens on its host')
    assert.deepEqual(createdSessions, [{ workspaceId: 'mhh:host-1:raw-1', sessionId: 'mhh:host-1:s-blank' }], 'the resolved virtual workspace id reuses the host blank session')
    assert.equal(openedSessions[0], 'mhh:host-1:s-blank', 'the reused blank session is opened')
    assert.deepEqual(rebindCalls, [{ toSessionId: 'mhh:host-1:s-blank', ids: ['a1'], ordinary: true }], 'draft attachments rebind to the resolved host session')
    assert.ok(moved.some(entry => entry[0] === 'to.setDraft'), 'the draft moves to the resolved host session')
  } finally {
    globalThis.fetch = savedFetch
    harness.dispose()
  }
})

await test('Client new-session host picker leaves hosts disabled without throwing when the fallback stream fails', async () => {
  const mergedWorkspace = {
    workspaceId: 'w-local',
    defaultEnvironmentId: 'e-local',
    path: '/project',
    title: 'Project',
    sessionIds: ['s-local'],
    createdAt: '',
    updatedAt: '',
    multiHostHubHostCount: 2,
  }
  const harness = createHostPickerHarness({
    workspaceItems: [mergedWorkspace],
    sessionId: 's-local',
    effects: true,
  })
  const { render, rerender, openCalls, createdSessions } = harness
  const savedFetch = globalThis.fetch
  const streamRequests = []
  try {
    globalThis.fetch = async (input, init = {}) => {
      const url = typeof input === 'string' ? input : input.url
      if (!url.includes('/api/multi-host-hub/transport/stream')) return new Response('{}', { status: 404 })
      const body = JSON.parse(init.body)
      streamRequests.push(body)
      if (body.hostId === 'host-1') return new Response('', { status: 500 })
      if (body.hostId === 'host-2') throw new Error('network down')
      return new Response('not json\n', { status: 200 })
    }
    render()
    await waitFor(() => {
      if (streamRequests.length !== 3) return false
      const tree = expandTree(rerender())
      const rows = findAll(tree, node => hasClass(node, 'mhp-host-row'))
      const workRow = rows.find(row => treeText(row).includes('Work desktop'))
      const homeRow = rows.find(row => treeText(row).includes('Home server'))
      const emptyRow = rows.find(row => treeText(row).includes('Empty host'))
      return workRow?.props.title === 'This project is not on this host'
        && homeRow?.props.title === 'This project is not on this host'
        && emptyRow?.props.title === 'This project is not on this host'
    }, 'failed lookups settle back to the no-project title')
    const tree = expandTree(rerender())
    const hostRows = findAll(tree, node => hasClass(node, 'mhp-host-row'))
    const hostName = row => treeText(findOne([row], node => hasClass(node, 'mhp-host-name')))
    const byName = name => hostRows.find(row => hostName(row) === name)
    assert.equal(byName('Work desktop').props.disabled, true, 'a failed stream leaves its host disabled')
    assert.equal(byName('Home server').props.disabled, true, 'a rejected fetch leaves its host disabled')
    assert.equal(byName('Empty host').props.disabled, true, 'an unparseable stream leaves its host disabled')
    assert.equal(byName('Empty host').props.title, 'This project is not on this host', 'a failed lookup shows the no-project title')
    byName('Work desktop').props.onClick()
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(openCalls.length, 0, 'a failed lookup opens nothing')
    assert.equal(createdSessions.length, 0, 'a failed lookup creates no session')
  } finally {
    globalThis.fetch = savedFetch
    harness.dispose()
  }
})

await test('Client new-session host picker ignores a resolved match from a previous project after switching projects', async () => {
  const workspaceA = {
    workspaceId: 'w-local-a',
    defaultEnvironmentId: 'e-local-a',
    path: '/project-a',
    title: 'Project A',
    sessionIds: ['s-a'],
    createdAt: '',
    updatedAt: '',
    multiHostHubHostCount: 2,
  }
  const workspaceB = {
    workspaceId: 'w-local-b',
    defaultEnvironmentId: 'e-local-b',
    path: '/project-b',
    title: 'Project B',
    sessionIds: ['s-b'],
    createdAt: '',
    updatedAt: '',
    multiHostHubHostCount: 2,
  }
  const sessionsById = {
    'mhh:host-1:s-b': { sessionId: 'mhh:host-1:s-b', blank: true, cwd: '/project-b', running: false, updatedAt: 1 },
  }
  const harness = createHostPickerHarness({
    workspaceItems: [workspaceA],
    sessionId: 's-a',
    sessionsById,
    toScopeIds: ['mhh:host-1:s-b', 'mhh:host-1:created'],
    effects: true,
  })
  const { render, rerender, openCalls, openedSessions, createdSessions } = harness
  const savedFetch = globalThis.fetch
  let phase = 'A'
  try {
    globalThis.fetch = async (input, init = {}) => {
      const url = typeof input === 'string' ? input : input.url
      if (!url.includes('/api/multi-host-hub/transport/stream')) return new Response('{}', { status: 404 })
      const body = JSON.parse(init.body)
      if (phase === 'A') {
        if (body.hostId === 'host-1') {
          return new Response(
            '{"type":"item","value":{"type":"baseline","value":{"items":[{"workspaceId":"raw-a","path":"/project-a"}],"environments":[],"archivedSessionIds":[],"pinnedSessionIds":[]}}}\n',
            { status: 200, headers: { 'content-type': 'application/x-ndjson' } },
          )
        }
        return new Response(
          '{"type":"item","value":{"type":"baseline","value":{"items":[],"environments":[],"archivedSessionIds":[],"pinnedSessionIds":[]}}}\n',
          { status: 200, headers: { 'content-type': 'application/x-ndjson' } },
        )
      }
      return await new Promise((resolve, reject) => {
        const signal = init.signal
        if (signal === undefined || signal === null) return
        if (signal.aborted) reject(new Error('aborted'))
        else signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      })
    }
    render()
    const hostRow = tree => findOne(tree, node => hasClass(node, 'mhp-host-row') && treeText(node).includes('Work desktop'))
    await waitFor(() => {
      const row = hostRow(expandTree(rerender()))
      return row !== undefined && row.props.disabled === false
    }, 'the previous project resolves its host match')
    phase = 'B'
    const selectB = selector => selector({ items: [workspaceB] })
    const switchedTree = expandTree(rerender({ sessionId: 's-b', useWorkspaces: selectB }))
    const switchedRow = hostRow(switchedTree)
    assert.equal(switchedRow.props.disabled, true, 'the previous project match does not enable a host for the new project')
    assert.equal(switchedRow.props.title, 'Loading…', 'the new project shows its own pending lookup')
    switchedRow.props.onClick()
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(openCalls.length, 0, 'clicking the stale host row does not open the previous project workspace')
    assert.equal(openedSessions.length, 0, 'no session opens from a stale host match')
    assert.equal(createdSessions.length, 0, 'no session is created from a stale host match')
    const settledTree = expandTree(rerender())
    const settledRow = hostRow(settledTree)
    assert.equal(settledRow.props.disabled, true, 'the host stays disabled while the new project lookup is pending')
    assert.equal(settledRow.props.title, 'Loading…', 'the new project keeps its loading title until its own lookup settles')
  } finally {
    globalThis.fetch = savedFetch
    harness.dispose()
  }
})

await test('Client new-session host picker enables each host as soon as its own project lookup resolves', async () => {
  const mergedWorkspace = {
    workspaceId: 'w-local',
    defaultEnvironmentId: 'e-local',
    path: '/project',
    title: 'Project',
    sessionIds: ['s-local'],
    createdAt: '',
    updatedAt: '',
    multiHostHubHostCount: 2,
  }
  const harness = createHostPickerHarness({
    workspaceItems: [mergedWorkspace],
    sessionId: 's-local',
    effects: true,
  })
  const { render, rerender, hubSnapshot } = harness
  const twoHostSnapshot = { ...hubSnapshot, hosts: hubSnapshot.hosts.slice(0, 2) }
  const twoHostStore = {
    getSnapshot: () => twoHostSnapshot,
    subscribe: () => () => {},
    refresh: async () => true,
  }
  const savedFetch = globalThis.fetch
  const streamRequests = []
  let releaseSlow = null
  const slowGate = new Promise(resolve => { releaseSlow = resolve })
  const baseline = items => `{"type":"item","value":{"type":"baseline","value":{"items":${JSON.stringify(items)},"environments":[],"archivedSessionIds":[],"pinnedSessionIds":[]}}}\n`
  try {
    globalThis.fetch = async (input, init = {}) => {
      const url = typeof input === 'string' ? input : input.url
      if (!url.includes('/api/multi-host-hub/transport/stream')) return new Response('{}', { status: 404 })
      const body = JSON.parse(init.body)
      streamRequests.push(body.hostId)
      if (body.hostId === 'host-1') {
        return new Response(baseline([{ workspaceId: 'raw-1', path: '/project' }]), {
          status: 200,
          headers: { 'content-type': 'application/x-ndjson' },
        })
      }
      return await Promise.race([
        slowGate,
        new Promise((resolve, reject) => {
          const signal = init.signal
          if (signal === undefined || signal === null) return
          if (signal.aborted) reject(new Error('aborted'))
          else signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        }),
      ])
    }
    render({ hubStore: twoHostStore })
    const hostRow = (tree, name) => findOne(tree, node => hasClass(node, 'mhp-host-row') && treeText(node).includes(name))
    await waitFor(() => {
      const fastRow = hostRow(expandTree(rerender()), 'Work desktop')
      return fastRow !== undefined && fastRow.props.disabled === false
    }, 'the fast host becomes enabled before the slow host resolves')
    const pendingTree = expandTree(rerender())
    const fastRow = hostRow(pendingTree, 'Work desktop')
    const slowRow = hostRow(pendingTree, 'Home server')
    assert.equal(fastRow.props.disabled, false, 'the fast host row is enabled')
    assert.equal(fastRow.props.title, undefined, 'the fast host row carries no loading title')
    assert.equal(slowRow.props.disabled, true, 'the slow host stays disabled while its lookup is pending')
    assert.equal(slowRow.props.title, 'Loading…', 'the slow host keeps its loading title')
    assert.deepEqual(streamRequests, ['host-1', 'host-2'], 'only the two registered hosts are looked up')
    releaseSlow(new Response(baseline([{ workspaceId: 'raw-2', path: '/project' }]), {
      status: 200,
      headers: { 'content-type': 'application/x-ndjson' },
    }))
    await waitFor(() => {
      const row = hostRow(expandTree(rerender()), 'Home server')
      return row !== undefined && row.props.disabled === false
    }, 'the slow host settles once its lookup resolves')
    const settledTree = expandTree(rerender())
    const settledSlowRow = hostRow(settledTree, 'Home server')
    assert.equal(settledSlowRow.props.disabled, false, 'the slow host becomes enabled after resolution')
    assert.equal(settledSlowRow.props.title, undefined, 'the slow host drops its loading title after resolution')
  } finally {
    globalThis.fetch = savedFetch
    harness.dispose()
  }
})

await test('Client probes the transport relay when the marker is present and prompts a reload on 404', async () => {
  const plugin = loadedClientPlugin
  assert.ok(plugin, 'client plugin is loaded')
  const savedFetch = globalThis.fetch
  const savedMarker = globalThis.__DSH_MULTI_HOST_TRANSPORT__
  const makeCtx = (registrations, dicts) => ({
    effect(fn) {
      const disposer = fn()
      return typeof disposer === 'function' ? disposer : () => {}
    },
    locale: {
      register(ns, locale, dictionary) {
        const target = dicts[0] ?? {}
        target[locale] = dictionary
        if (dicts.length === 0) dicts.push(target)
        return () => {}
      },
      bind() {
        return (key, params) => makeT(dicts[0].en)(key, params)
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
    uiWorkspace: {},
    workspaces: {},
    sessions: {},
  })
  try {
    const calls = []
    globalThis.fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      calls.push(url)
      if (url.endsWith('/api/multi-host-hub/transport/sessions')) {
        return new Response(JSON.stringify({ error: { code: 'not-found' } }), { status: 404, headers: { 'content-type': 'application/json' } })
      }
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
    }
    globalThis.__DSH_MULTI_HOST_TRANSPORT__ = true
    const registrations = []
    const dicts = []
    plugin.apply(makeCtx(registrations, dicts))
    await waitFor(() => calls.some(url => url.endsWith('/api/multi-host-hub/transport/sessions')), 'the marker triggers a transport probe')
    assert.equal(calls.filter(url => url.endsWith('/api/multi-host-hub/transport/sessions')).length, 1, 'the transport relay is probed once at startup')
    const main = registrations.find(entry => entry.options.name === 'main' && entry.options.key === 'multi-host-hub')
    assert.ok(main, 'the hub main panel is registered')
    const injected = main.options.inject()
    await waitFor(() => injected.hubStore.getSnapshot().transportStale === true, 'a 404 marks the transport stale')
    assert.ok(!registrations.some(entry => entry.options.name === 'sidebar.workspaces'), 'a stale transport does not switch to the fallback sidebar')
    const tree = main.component({ t: makeT(dicts[0].en), ...injected })
    assert.ok(treeText(expandTree(tree)).includes(dicts[0].en['transport.stale']), 'the hub page shows the reload prompt')

    delete globalThis.__DSH_MULTI_HOST_TRANSPORT__
    calls.length = 0
    const fallbackRegistrations = []
    const fallbackDicts = []
    plugin.apply(makeCtx(fallbackRegistrations, fallbackDicts))
    await new Promise(resolve => setTimeout(resolve, 30))
    assert.equal(calls.length, 0, 'without the marker the transport relay is not probed')
    assert.ok(fallbackRegistrations.some(entry => entry.options.name === 'sidebar.workspaces'), 'without the marker the fallback sidebar is registered')

    globalThis.fetch = async () => { throw new Error('offline') }
    globalThis.__DSH_MULTI_HOST_TRANSPORT__ = true
    const failingRegistrations = []
    const failingDicts = []
    plugin.apply(makeCtx(failingRegistrations, failingDicts))
    const failingMain = failingRegistrations.find(entry => entry.options.name === 'main' && entry.options.key === 'multi-host-hub')
    await new Promise(resolve => setTimeout(resolve, 30))
    assert.equal(failingMain.options.inject().hubStore.getSnapshot().transportStale, false, 'a non-404 failure does not mark the transport stale')
  } finally {
    globalThis.fetch = savedFetch
    if (savedMarker === undefined) delete globalThis.__DSH_MULTI_HOST_TRANSPORT__
    else globalThis.__DSH_MULTI_HOST_TRANSPORT__ = savedMarker
  }
})

await test('Transport row is required for relay routes and script injection, and the fallback UI stays available', async () => {
  const credentials = createCredentials(new Map())
  const context = createHostContext(credentials)
  const index = await import(pathToFileURL(join(pkgDir, 'lib', 'index.js')).href)
  await index.apply(context.ctx)
  const { routes, disposers, listenerOptions, services } = context
  const savedMarker = globalThis.__DSH_MULTI_HOST_TRANSPORT__
  try {
    assert.equal(routes.size, 6, 'without the transport row only the core routes are registered')
    assert.ok(services.get('multiHostHub'), 'the core service is still provided')
    assert.ok(!listenerOptions.some(entry => entry.event === 'webserver/index-inject'), 'no transport script is injected without the transport row')
    for (const path of [
      '/api/multi-host-hub/transport/sessions',
      '/api/multi-host-hub/transport/rpc',
      '/api/multi-host-hub/transport/stream',
      '/api/multi-host-hub/transport/stream/item',
      '/api/multi-host-hub/transport/stream/end',
      '/api/multi-host-hub/transport/upload',
    ]) {
      assert.ok(!routes.has(path), `relay route ${path} is absent while the transport row is disabled`)
    }

    const plugin = loadedClientPlugin
    const applyClient = (registrations) => {
      const ctx = {
        effect(fn) {
          const disposer = fn()
          return typeof disposer === 'function' ? disposer : () => {}
        },
        locale: {
          register() {
            return () => {}
          },
          bind() {
            return () => ''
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
        uiWorkspace: {},
        workspaces: {},
        sessions: {},
      }
      plugin.apply(ctx)
    }

    delete globalThis.__DSH_MULTI_HOST_TRANSPORT__
    const fallbackRegistrations = []
    applyClient(fallbackRegistrations)
    assert.ok(fallbackRegistrations.some(entry => entry.options.name === 'sidebar.workspaces'), 'without the marker the fallback sidebar is registered')
    assert.ok(fallbackRegistrations.some(entry => entry.options.name === 'main' && entry.options.key === 'multi-host-hub-session'), 'the fallback remote session panel is registered')

    globalThis.__DSH_MULTI_HOST_TRANSPORT__ = true
    const markerRegistrations = []
    applyClient(markerRegistrations)
    assert.ok(!markerRegistrations.some(entry => entry.options.name === 'sidebar.workspaces'), 'an existing page with the marker keeps the built-in sidebar')
    assert.ok(markerRegistrations.some(entry => entry.options.name === 'main' && entry.options.key === 'multi-host-hub'), 'the hub main panel remains registered')
    assert.ok(!routes.has('/api/multi-host-hub/transport/sessions'), 'the sessions probe route stays absent without the transport row')
    assert.equal(routes.size, 6)
  } finally {
    if (savedMarker === undefined) delete globalThis.__DSH_MULTI_HOST_TRANSPORT__
    else globalThis.__DSH_MULTI_HOST_TRANSPORT__ = savedMarker
    for (const dispose of disposers.reverse()) await dispose()
  }
})

await test('Client marks remote sessions read when opened or shown unread', async () => {
  const savedFetch = globalThis.fetch
  const savedTransportMarker = globalThis.__DSH_MULTI_HOST_TRANSPORT__
  const fetchCalls = []
  let markReadGate = null
  let markReadCompletions = 0
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    let body = null
    if (typeof init?.body === 'string') {
      try { body = JSON.parse(init.body) } catch { body = null }
    }
    fetchCalls.push({ url, body })
    if (url.endsWith('/api/multi-host-hub/session')) {
      if (markReadGate !== null) await markReadGate
      if (body?.action === 'markRead') markReadCompletions += 1
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.endsWith('/api/multi-host-hub/hosts')) {
      return new Response(JSON.stringify({ hosts: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.endsWith('/api/multi-host-hub/aggregate')) {
      return new Response(JSON.stringify({ fetchedAt: 1, hosts: [], sessions: [], notifications: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return new Response('{}', { status: 200 })
  }
  const loadPluginWithReact = async (ReactImpl) => {
    let entry
    const source = readFileSync(join(pkgDir, 'lib', 'client.js'), 'utf8')
    const loader = new Function('window', source)
    loader({ __ModuleLoader__: { load(value) { entry = value } } })
    return entry.factory((id) => {
      if (id === 'react') return ReactImpl
      throw new Error(`unexpected require ${id}`)
    })
  }
  try {
    delete globalThis.__DSH_MULTI_HOST_TRANSPORT__
    const plugin = loadedClientPlugin
    const registrations = []
    const openCalls = []
    const refreshCalls = []
    let enDict = null
    const ctx = {
      effect(fn) {
        const disposer = fn()
        return typeof disposer === 'function' ? disposer : () => {}
      },
      locale: {
        register(ns, locale, dictionary) {
          if (locale === 'en') enDict = dictionary
          return () => {}
        },
        bind() {
          return (key, params) => makeT(enDict)(key, params)
        },
      },
      slots: {
        inject(slot, callback) { return callback() },
        register(options, component) {
          registrations.push({ options, component })
          return () => {}
        },
        entries() { return [] },
        subscribe() { return () => {} },
      },
      layout: {
        panelInfo: { getSnapshot: () => ({ activePanelId: null }) },
        selectPanel() {},
      },
      uiWorkspace: {
        openSession(id) { openCalls.push(id) },
      },
      sessions: {
        async refresh() {
          refreshCalls.push(1)
          return true
        },
      },
    }
    plugin.apply(ctx)
    const sidebarRegistration = registrations.find(registration => registration.options.name === 'sidebar.workspaces')
    assert.ok(sidebarRegistration, 'sidebar workspace list is registered')
    const injected = sidebarRegistration.options.inject()
    globalThis.__DSH_MULTI_HOST_TRANSPORT__ = true
    assert.equal(typeof injected.markRemoteRead, 'function', 'sidebar receives markRemoteRead')
    const quietRefreshes = []
    injected.hubStore.refresh = async (quiet) => {
      quietRefreshes.push(quiet)
      return true
    }

    await injected.openRemoteSession('host-1', 'session-1')
    await waitFor(() => fetchCalls.some(call => call.body?.action === 'markRead'), 'opening a remote session marks it read')
    const markCall = fetchCalls.find(call => call.body?.action === 'markRead')
    assert.deepEqual(markCall.body, { hostId: 'host-1', sessionId: 'session-1', action: 'markRead' })
    await waitFor(() => quietRefreshes.includes(true), 'a successful markRead refreshes the aggregate quietly')

    const virtualId = 'mhh:host-1:session-1'
    ctx.sessions.list = { getSnapshot: () => ({ ids: [virtualId], byId: { [virtualId]: { id: virtualId } } }) }
    refreshCalls.length = 0
    openCalls.length = 0
    await injected.openRemoteSession('host-1', 'session-1')
    assert.deepEqual(openCalls, [virtualId])
    assert.deepEqual(refreshCalls, [], 'an already listed virtual session skips the catalog refresh')

    const markReadCount = () => fetchCalls.filter(call => call.body?.action === 'markRead').length
    const beforeRetry = markReadCount()
    quietRefreshes.length = 0
    injected.markRemoteRead('host-1', 'session-2', false, 'host-1:session-2:1234')
    await waitFor(() => markReadCount() === beforeRetry + 1, 'the sidebar retry sends markRead')
    injected.markRemoteRead('host-1', 'session-2', false, 'host-1:session-2:1234')
    await new Promise(resolve => setTimeout(resolve, 50))
    assert.equal(markReadCount(), beforeRetry + 1, 'the same aggregate attempt key sends markRead once')
    assert.deepEqual(quietRefreshes, [], 'the sidebar retry does not refresh the aggregate')
    injected.markRemoteRead('host-1', 'session-2', false, 'host-1:session-2:5678')
    await waitFor(() => markReadCount() === beforeRetry + 2, 'a new aggregate fetchedAt retries markRead')
    await new Promise(resolve => setTimeout(resolve, 50))
    assert.deepEqual(quietRefreshes, [], 'later sidebar retries still do not refresh the aggregate')

    let releaseGate = () => {}
    markReadGate = new Promise((resolve) => { releaseGate = resolve })
    const beforeInFlight = markReadCount()
    const completionsBefore = markReadCompletions
    injected.markRemoteRead('host-1', 'session-3', false, 'k1')
    injected.markRemoteRead('host-1', 'session-3', false, 'k2')
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(markReadCount(), beforeInFlight + 1, 'concurrent markRead for one session is sent once')
    markReadGate = null
    releaseGate()
    await waitFor(() => markReadCompletions === completionsBefore + 1, 'the gated markRead completes')
    injected.markRemoteRead('host-1', 'session-3', false, 'k2')
    await waitFor(() => markReadCount() === beforeInFlight + 2, 'a new attempt key is sent after the in-flight request finishes')

    quietRefreshes.length = 0
    const beforeOpenAttempt = markReadCount()
    injected.markRemoteRead('host-1', 'session-4', true, 'host-1:session-4:9999')
    await waitFor(() => markReadCount() === beforeOpenAttempt + 1 && quietRefreshes.includes(true), 'an explicit open attempt marks read and refreshes the aggregate')
    quietRefreshes.length = 0
    injected.markRemoteRead('host-1', 'session-4', true, 'host-1:session-4:9999')
    await waitFor(() => quietRefreshes.includes(true), 'a duplicate open attempt still refreshes the aggregate')
    assert.equal(markReadCount(), beforeOpenAttempt + 1, 'a duplicate open attempt does not resend markRead')

    const effectCleanups = []
    const ReactImpl = {
      ...createFakeReact(),
      useEffect(fn) {
        const cleanup = fn()
        if (typeof cleanup === 'function') effectCleanups.push(cleanup)
      },
    }
    const plugin2 = await loadPluginWithReact(ReactImpl)
    const registrations2 = []
    let enDict2 = null
    const ctx2 = {
      effect(fn) {
        const disposer = fn()
        return typeof disposer === 'function' ? disposer : () => {}
      },
      locale: {
        register(ns, locale, dictionary) {
          if (locale === 'en') enDict2 = dictionary
          return () => {}
        },
        bind() {
          return (key, params) => makeT(enDict2)(key, params)
        },
      },
      slots: {
        inject(slot, callback) { return callback() },
        register(options, component) {
          registrations2.push({ options, component })
          return () => {}
        },
        entries() { return [] },
        subscribe() { return () => {} },
      },
      layout: {
        panelInfo: { getSnapshot: () => ({ activePanelId: null }) },
        selectPanel() {},
      },
      uiWorkspace: { openSession() {} },
      sessions: { async refresh() { return true } },
    }
    delete globalThis.__DSH_MULTI_HOST_TRANSPORT__
    plugin2.apply(ctx2)
    const sidebar2 = registrations2.find(registration => registration.options.name === 'sidebar.workspaces')
    const injected2 = sidebar2.options.inject()
    const markCalls = []
    const sessionsSnapshot = {
      ids: [virtualId],
      byId: {
        [virtualId]: {
          id: virtualId,
          title: 'Remote one',
          displayTitle: 'Remote one',
          cwd: '/remote/project',
          running: false,
          blank: false,
          updatedAt: 4000,
          retainedBy: { mainView: 1 },
        },
      },
      phase: 'ready',
    }
    const workspacesSnapshot = {
      items: [],
      archivedSessionIds: [],
      pinnedSessionIds: [],
      state: 'idle',
      phase: 'ready',
      error: null,
    }
    const unreadSnapshot = {
      hosts: [{ id: 'host-1', name: 'Host one', url: 'https://host.example', oauth: { connected: false, expiresAt: null } }],
      hostsLoaded: true,
      aggregate: {
        fetchedAt: 1234,
        hosts: [{ id: 'host-1', name: 'Host one', url: 'https://host.example', status: 'ok', notifications: 'ok' }],
        sessions: [{
          hostId: 'host-1',
          sessionId: 'session-1',
          title: 'Remote one',
          cwd: '/remote/project',
          updatedAt: 4000,
          running: false,
          unread: true,
          failed: false,
          hostName: 'Host one',
          hostUrl: 'https://host.example',
        }],
        notifications: [],
      },
      loading: false,
      refreshing: false,
      loadError: null,
      remoteSession: null,
    }
    const markArgs = []
    const baseSidebarProps = {
      t: makeT(enDict2),
      wide: true,
      collapsed: false,
      expandSidebar: () => {},
      useSessions: selector => selector(sessionsSnapshot),
      useWorkspaces: selector => selector(workspacesSnapshot),
      useSessionStatus: selector => selector(new Map()),
      usePanelInfo: selector => selector({ activePanelId: null }),
      useWorkspaceAccess: () => true,
      useSessionAccess: () => true,
      useSectionScroller: () => ({ bindScrollerRef: () => {} }),
      useDirectoryFlowAvailable: selector => selector(true),
      renderFactorySlot: () => null,
      ...injected2,
      markRemoteRead: (hostId, sessionId, refresh, attemptKey) => {
        markCalls.push([hostId, sessionId])
        markArgs.push({ refresh, attemptKey })
      },
      hubStore: {
        getSnapshot: () => unreadSnapshot,
        subscribe: () => () => {},
        refresh: async () => true,
      },
    }
    const tree = sidebar2.component(baseSidebarProps)
    assert.ok(tree, 'sidebar renders')
    assert.deepEqual(markCalls, [['host-1', 'session-1']], 'a shown unread remote session triggers markRead on aggregate update')
    assert.equal(markArgs[0].refresh, false, 'the sidebar retry never refreshes the aggregate')
    assert.equal(markArgs[0].attemptKey, 'host-1:session-1:1234', 'the sidebar retry keys attempts by aggregate fetchedAt')
    sidebar2.component({ ...baseSidebarProps, usePanelInfo: selector => selector({ activePanelId: 'multi-host-hub' }) })
    sidebar2.component({ ...baseSidebarProps, usePanelInfo: selector => selector({ activePanelId: 'multi-host-hub-session' }) })
    assert.equal(markCalls.length, 1, 'the sidebar retry is limited to the built-in conversation view')
    const localSnapshot = {
      ids: ['local-1'],
      byId: { 'local-1': { id: 'local-1', title: 'Local', retainedBy: { mainView: 1 } } },
      phase: 'ready',
    }
    sidebar2.component({ ...baseSidebarProps, useSessions: selector => selector(localSnapshot) })
    assert.equal(markCalls.length, 1, 'a local current session does not trigger remote markRead retries')
    const nextSnapshot = { ...unreadSnapshot, aggregate: { ...unreadSnapshot.aggregate, fetchedAt: 4321 } }
    sidebar2.component({
      ...baseSidebarProps,
      hubStore: { ...baseSidebarProps.hubStore, getSnapshot: () => nextSnapshot },
    })
    assert.equal(markArgs.length, 2, 'a new aggregate fetchedAt triggers a fresh retry attempt')
    assert.equal(markArgs[1].attemptKey, 'host-1:session-1:4321')
    for (const cleanup of effectCleanups.reverse()) cleanup()
  } finally {
    globalThis.fetch = savedFetch
    if (savedTransportMarker === undefined) delete globalThis.__DSH_MULTI_HOST_TRANSPORT__
    else globalThis.__DSH_MULTI_HOST_TRANSPORT__ = savedTransportMarker
  }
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
      register(ns, locale, dictionary) {
        dicts = { ...dicts, [locale]: dictionary }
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
  const hostPickerCss = extractCss('HOST_PICKER_CSS')
  for (const [name, text] of [['page', css], ['sidebar', sidebarCss], ['session', sessionCss], ['host picker', hostPickerCss]]) {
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
  assert.ok(hostPickerCss.includes('.mhp-trigger'))
  assert.ok(hostPickerCss.includes('.mhp-menu'))
  assert.ok(hostPickerCss.includes('var(--dsw-alias-bg-layer-1)'))
  assert.ok(hostPickerCss.includes('var(--dsw-alias-label-primary)'))
  assert.ok(hostPickerCss.includes('var(--dsw-alias-state-error-primary)'))
  assert.ok(hostPickerCss.includes('var(--dsw-focus-ring') || hostPickerCss.includes('outline'))
  assert.ok(/@media \(max-width: 600px\)\s*\{\s*\.mhp-trigger-label\s*\{[^}]*display:\s*none/.test(hostPickerCss), 'host picker hides its label on phone widths')
  assert.ok(!source.includes('@deepseek-ai/dsh-client-ui-primitives'), 'client bundle imports no Harness client package')
})

await test('Merged workspace badge CSS shows only the host count and escapes row keys', async () => {
  const workspaceMerge = await import(pathToFileURL(join(pkgDir, 'lib', 'protocol', 'workspace-merge.js')).href)
  assert.equal(workspaceMerge.workspaceHostCount({}), 1, 'views without a count are treated as one host')
  assert.equal(workspaceMerge.workspaceHostCount({ [workspaceMerge.WORKSPACE_HOST_COUNT_FIELD]: 1 }), 1, 'a count of one is not a badge')
  assert.equal(workspaceMerge.workspaceHostCount({ [workspaceMerge.WORKSPACE_HOST_COUNT_FIELD]: 3 }), 3, 'a host count above one is returned')
  assert.deepEqual(workspaceMerge.workspaceMemberIds({}), [], 'views without member ids have no members')
  assert.deepEqual(workspaceMerge.workspaceMemberIds(null), [], 'missing views have no members')
  assert.deepEqual(workspaceMerge.workspaceMemberIds({ [workspaceMerge.WORKSPACE_MEMBER_IDS_FIELD]: 'nope' }), [], 'a non-array member field has no members')
  assert.deepEqual(
    workspaceMerge.workspaceMemberIds({ [workspaceMerge.WORKSPACE_MEMBER_IDS_FIELD]: ['a', 'b', 'a', '', 3, null] }),
    ['a', 'b'],
    'member ids keep unique non-empty strings',
  )
  const plugin = loadedClientPlugin
  assert.equal(typeof plugin.mergedWorkspaceBadgeCss, 'function', 'client exports the badge CSS builder')
  assert.equal(typeof plugin.installMergedWorkspaceBadges, 'function', 'client exports the badge style installer')
  const countField = workspaceMerge.WORKSPACE_HOST_COUNT_FIELD
  const css = plugin.mergedWorkspaceBadgeCss({
    items: [
      { workspaceId: 'mhh:host-1:w1', [countField]: 2 },
      { workspaceId: 'mhh:host-2:w2', [countField]: 3 },
      { workspaceId: 'mhh:host-1:single', [countField]: 1 },
      { workspaceId: 'plain' },
      { workspaceId: 'mhh:host"1\\w', [countField]: 2 },
    ],
  })
  assert.ok(css.includes('[data-row-key="workspace:mhh:host-1:w1"] > span:nth-child(3)::after'), 'merged row badge targets the project text cell')
  assert.ok(css.includes('content: "2";'), 'two-host badge shows only the number')
  assert.ok(css.includes('content: "3";'), 'three-host badge shows only the number')
  assert.ok(!css.includes('×'), 'badge text has no multiplication prefix')
  assert.ok(!css.includes('workspace:mhh:host-1:single'), 'single-host rows have no badge rule')
  assert.ok(!css.includes('workspace:plain'), 'unmerged rows have no badge rule')
  assert.equal(plugin.escapeCssAttributeValue('mhh:host"1\\w'), 'mhh:host\\"1\\\\w', 'attribute values escape quotes and backslashes')
  assert.ok(css.includes('[data-row-key="workspace:mhh:host\\"1\\\\w"]'), 'escaped workspace ids stay inside the attribute selector')
  assert.ok(css.includes('var(--dsw-alias-bg-layer-2)'), 'badge background uses a host theme token')
  assert.ok(css.includes('var(--dsw-alias-label-tertiary)'), 'badge text uses a subdued host label token')
  assert.ok(css.includes('var(--dsw-alias-border-l3)'), 'badge border uses a host theme token')
  assert.deepEqual(css.match(/#[0-9a-fA-F]{3,8}\b|\brgba?\(/g) ?? [], [], 'badge styles use no literal colors')
  assert.equal(plugin.mergedWorkspaceBadgeCss({ items: [] }), '', 'no merged rows produce no badge CSS')
  assert.deepEqual(
    plugin.mergedWorkspaceBadgeEntries([
      { workspaceId: 'mhh:host-1:w1', [countField]: 2 },
      { workspaceId: 'mhh:host-2:single' },
    ]),
    [{ workspaceId: 'mhh:host-1:w1', hostCount: 2 }],
    'entries accept an array-shaped snapshot',
  )
  assert.equal(
    plugin.mergedWorkspaceBadgeCss([{ workspaceId: 'mhh:host-1:w1', [countField]: 2 }]),
    plugin.mergedWorkspaceBadgeCss({ items: [{ workspaceId: 'mhh:host-1:w1', [countField]: 2 }] }),
    'array-shaped and object-shaped snapshots produce the same CSS',
  )
  const savedForNoop = globalThis.document
  delete globalThis.document
  try {
    const noDocumentDispose = plugin.installMergedWorkspaceBadges({ list: { getSnapshot: () => ({ items: [] }) } })
    assert.equal(typeof noDocumentDispose, 'function', 'installer returns a disposer without a document')
    assert.doesNotThrow(() => noDocumentDispose())
    const missingListDispose = plugin.installMergedWorkspaceBadges({})
    assert.equal(typeof missingListDispose, 'function', 'installer returns a disposer without workspaces.list')
    assert.doesNotThrow(() => missingListDispose())
    const nullServiceDispose = plugin.installMergedWorkspaceBadges(null)
    assert.equal(typeof nullServiceDispose, 'function', 'installer returns a disposer for a missing workspaces service')
    assert.doesNotThrow(() => nullServiceDispose())
  } finally {
    if (savedForNoop === undefined) delete globalThis.document
    else globalThis.document = savedForNoop
  }
  const savedDocument = globalThis.document
  const created = []
  const parent = {
    children: [],
    appendChild(element) {
      this.children.push(element)
    },
  }
  globalThis.document = {
    head: parent,
    documentElement: parent,
    createElement(tag) {
      const element = {
        tagName: tag.toUpperCase(),
        attrs: {},
        textContent: '',
        removed: false,
        setAttribute(name, value) { this.attrs[name] = value },
        remove() { this.removed = true },
      }
      created.push(element)
      return element
    },
  }
  try {
    let listener = null
    let unsubscribed = false
    let snapshot = { items: [{ workspaceId: 'mhh:host-1:w1', [countField]: 2 }] }
    const list = {
      getSnapshot: () => snapshot,
      subscribe(fn) {
        listener = fn
        return () => { unsubscribed = true }
      },
    }
    const dispose = plugin.installMergedWorkspaceBadges({ list })
    assert.equal(created.length, 1, 'one badge style element is created')
    assert.equal(parent.children.length, 1, 'the badge style is attached to the document head')
    assert.equal(created[0].attrs['data-dsh-multi-host-hub-merged-badge'], '', 'the style element is marked as the badge style')
    assert.ok(created[0].textContent.includes('content: "2";'), 'the initial snapshot renders the badge')
    snapshot = { items: [{ workspaceId: 'mhh:host-1:w1', [countField]: 3 }] }
    listener()
    assert.ok(created[0].textContent.includes('content: "3";'), 'snapshot updates rewrite the badge CSS')
    snapshot = { items: [] }
    listener()
    assert.equal(created[0].textContent, '', 'snapshot updates remove stale badge rules')
    dispose()
    assert.equal(unsubscribed, true, 'disposing the effect unsubscribes from the workspace list')
    assert.equal(created[0].removed, true, 'disposing the effect removes the badge style element')
  } finally {
    if (savedDocument === undefined) delete globalThis.document
    else globalThis.document = savedDocument
  }
})

await test('Host provides the multiHostHub service with secret-free views and invalidation', async () => {
  const dsh = await startFakeDsh({
    token: 'tokSvc',
    sessions: [
      { sessionId: 'svc-1', updatedAt: 1000, running: false, blank: false, cwd: '/work/svc', projections: { values: { title: 'Service one' } } },
    ],
  })
  const credentials = createCredentials(new Map())
  const context = createHostContext(credentials)
  const index = await import(pathToFileURL(join(pkgDir, 'lib', 'index.js')).href)
  await index.apply(context.ctx)
  const { routes, disposers, services, listeners } = context
  try {
    const service = services.get('multiHostHub')
    assert.ok(service, 'multiHostHub service is provided')
    for (const name of ['hosts', 'refreshHosts', 'invalidateAggregate', 'onInvalidate', 'remote', 'hasEventConnection', 'hostFingerprint']) {
      assert.equal(typeof service[name], 'function', `service exposes ${name}`)
    }
    assert.deepEqual(service.hosts(), [], 'no hosts are visible before saving')

    const saved = await postHosts(routes, { action: 'save', name: 'Service host', url: dsh.url, dshToken: 'tokSvc' })
    assert.equal(saved.status, 200)
    const hostId = saved.data.host.id
    await service.refreshHosts()
    const views = service.hosts()
    assert.equal(views.length, 1)
    assert.equal(views[0].id, hostId)
    assert.equal(views[0].name, 'Service host')
    assert.equal(views[0].url, dsh.url)
    const serialized = JSON.stringify(views)
    assert.ok(!serialized.includes('tokSvc'), 'host views do not expose the DSH token')
    const fingerprint = service.hostFingerprint(hostId)
    assert.equal(typeof fingerprint, 'string')
    assert.ok(!fingerprint.includes('tokSvc'), 'host fingerprints do not expose the DSH token')
    assert.equal(service.hostFingerprint('host-missing'), null)
    for (const secretKey of ['dshToken', 'token', 'oauth', 'oauthPending', 'cookie', 'accessToken', 'refreshToken']) {
      assert.ok(!(secretKey in views[0]), `host views do not expose ${secretKey}`)
    }

    let invalidations = 0
    const unsubscribe = service.onInvalidate(() => { invalidations += 1 })
    const savedSecond = await postHosts(routes, { action: 'save', name: 'Second host', url: dsh.url, dshToken: 'tokSvc' })
    assert.equal(savedSecond.status, 200)
    assert.ok(invalidations >= 1, 'saving a host notifies invalidation listeners')
    const beforeInvalidate = invalidations
    service.invalidateAggregate()
    assert.equal(invalidations, beforeInvalidate + 1, 'invalidateAggregate notifies listeners')
    const beforeCredentials = invalidations
    for (const handler of listeners.get('credentials/record-updated') ?? []) handler('multi-host-hub/host-external')
    assert.ok(invalidations > beforeCredentials, 'credentials record updates notify listeners')
    const beforeDelete = invalidations
    const deleted = await postHosts(routes, { action: 'delete', id: savedSecond.data.host.id })
    assert.equal(deleted.status, 200)
    assert.ok(invalidations > beforeDelete, 'deleting a host notifies listeners')

    const remote = service.remote(hostId)
    assert.ok(remote, 'remote access is available for a known host')
    assert.equal(service.remote('host-missing'), null, 'unknown hosts have no remote access')
    assert.equal(service.hasEventConnection(hostId, 'missing'), false, 'unknown event connections are reported as absent')
    const beforeCall = invalidations
    const result = await remote.call('session/cancel', { request: { sessionId: 'svc-1' } })
    assert.equal(result.ok, true, 'an allowed unary call succeeds')
    assert.ok(invalidations > beforeCall, 'successful mutating calls notify listeners')
    const forgeResult = await remote.call('forgePanel/localDiff', { sessionId: 'svc-1', scope: { kind: 'unstaged' } })
    assert.equal(forgeResult.ok, true, 'forgePanel unary endpoints are allowed')
    const forgeStream = await remote.openStream('forgePanel/follow', { sessionId: 'svc-1' })
    assert.equal(typeof forgeStream.cancel, 'function', 'forgePanel stream endpoints are allowed')
    forgeStream.cancel()
    await assert.rejects(() => remote.call('notallowed/run', {}), error => error?.code === 'bad-request', 'call rejects disallowed endpoints')
    await assert.rejects(() => remote.call('$events/result', {}), error => error?.code === 'bad-request', 'call rejects the event result endpoint')
    await assert.rejects(() => remote.openStream('notallowed/run', {}), error => error?.code === 'bad-request', 'openStream rejects disallowed endpoints')
    await assert.rejects(() => remote.openStream('$events', {}), error => error?.code === 'bad-request', 'openStream rejects the event stream endpoint')
    await assert.rejects(() => remote.openEvents(''), error => error?.code === 'bad-request', 'openEvents rejects an empty connection id')
    await assert.rejects(() => remote.eventsResult('', {}), error => error?.code === 'bad-request', 'eventsResult rejects an empty connection id')
    await assert.rejects(
      () => remote.upload('svc-1', { name: 'a'.repeat(513), mediaType: null }, new Request('http://local.test/upload', { method: 'POST' })),
      error => error?.code === 'bad-request',
      'upload rejects an overlong name',
    )
    await assert.rejects(
      () => remote.upload('svc-1', { name: null, mediaType: 'a'.repeat(129) }, new Request('http://local.test/upload', { method: 'POST' })),
      error => error?.code === 'bad-request',
      'upload rejects an overlong media type',
    )
    unsubscribe()
    const afterUnsubscribe = invalidations
    service.invalidateAggregate()
    assert.equal(invalidations, afterUnsubscribe, 'unsubscribing stops invalidation notifications')
  } finally {
    for (const dispose of disposers.reverse()) await dispose()
    await dsh.close()
  }
})

await test('multiHostHub host views follow monitor notifications while aggregate follows session fetches', async () => {
  const dsh = await startFakeDsh({
    token: 'tokViews',
    statusError: true,
    sessions: [{ sessionId: 'v1', updatedAt: 1000, running: false, blank: false, cwd: '/work/v' }],
  })
  const credentials = createCredentials(new Map())
  const context = createHostContext(credentials)
  const index = await import(pathToFileURL(join(pkgDir, 'lib', 'index.js')).href)
  await index.apply(context.ctx)
  const { routes, disposers, services } = context
  try {
    const service = services.get('multiHostHub')
    const saved = await postHosts(routes, { action: 'save', name: 'Views host', url: dsh.url, dshToken: 'tokViews' })
    const hostId = saved.data.host.id
    await waitFor(() => service.hosts().find(host => host.id === hostId)?.notifications === 'error', 'status monitor reports an error')
    const serviceView = service.hosts().find(host => host.id === hostId)
    assert.equal(serviceView.status, 'error')
    assert.ok(serviceView.error !== null)
    assert.equal(serviceView.error.code, serviceView.notificationsError.code)

    const aggregate = await getAggregate(routes)
    assert.equal(aggregate.status, 200)
    const aggregateView = aggregate.data.hosts.find(host => host.id === hostId)
    assert.equal(aggregateView.status, 'ok')
    assert.equal(aggregateView.error, null)
    assert.equal(aggregateView.notifications, 'error')
    assert.ok(aggregateView.notificationsError !== null)
  } finally {
    for (const dispose of disposers.reverse()) await dispose()
    await dsh.close()
  }
})

await test('multiHostHub listSessions composes the caller signal and monitor.abort', async () => {
  const dsh = await startFakeDsh({
    token: 'tokAbort',
    sessions: [{ sessionId: 'slow-1', updatedAt: 1000, running: false, blank: false, cwd: '/slow' }],
    sessionListDelayMs: 1200,
  })
  const credentials = createCredentials(new Map())
  const context = createHostContext(credentials)
  const index = await import(pathToFileURL(join(pkgDir, 'lib', 'index.js')).href)
  await index.apply(context.ctx)
  const { routes, disposers, services } = context
  try {
    const service = services.get('multiHostHub')
    const saved = await postHosts(routes, { action: 'save', name: 'Slow host', url: dsh.url, dshToken: 'tokAbort' })
    const hostId = saved.data.host.id
    const remote = service.remote(hostId)
    assert.ok(remote)

    const controller = new AbortController()
    const started = Date.now()
    const byCaller = remote.listSessions(controller.signal)
    await new Promise(resolve => setTimeout(resolve, 40))
    controller.abort()
    await assert.rejects(() => byCaller, error => error?.code === 'timeout', 'the caller signal aborts listSessions')
    assert.ok(Date.now() - started < 800, 'the caller abort interrupts the session list')

    const monitorStarted = Date.now()
    const byMonitor = remote.listSessions()
    await new Promise(resolve => setTimeout(resolve, 40))
    const deleted = await postHosts(routes, { action: 'delete', id: hostId })
    assert.equal(deleted.status, 200)
    await assert.rejects(() => byMonitor, error => error?.code === 'timeout' || error?.code === 'not-found', 'removing the host aborts listSessions')
    assert.ok(Date.now() - monitorStarted < 800, 'the monitor abort interrupts the session list')
  } finally {
    for (const dispose of disposers.reverse()) await dispose()
    await dsh.close()
  }
})

if (fakeA) await fakeA.close()
if (fakeB) await fakeB.close()
if (fakeC) await fakeC.close()
if (fakeD) await fakeD.close()
if (fakeOAuth) await fakeOAuth.close()
console.log(`\n${passed} checks passed`)
