'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createRequire } = require('node:module')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')
const { installSessionServices, createSession } = require('./native-session-store.cjs')
const { EventEmitter } = require('node:events')
const { hostPiVersion } = require('./native-pricing-fixture.cjs')
process.env.SLP_TEST = '1'
const plugin = require('../lib/index')
const __test = require('./test-api.js')
const fromDsh = createRequire(process.env.DSH_PACKAGE_DIR ? join(process.env.DSH_PACKAGE_DIR, 'package.json') : require.resolve('@deepseek-ai/dsh/package.json'))
const dsh = name => import(pathToFileURL(fromDsh.resolve('@deepseek-ai/' + name)).href)

async function fixture(options) {
  const [{ Context }, { SessionProjectionRegistry }, { SettingsProvider }] = await Promise.all([
    dsh('cordis'), dsh('dsh-session-projection'), dsh('dsh-settings'),
  ])
  const ctx = new Context(), routes = new Map()
  let admitted = 0
  await installSessionServices(ctx, dsh); new SessionProjectionRegistry(ctx)
  const { installSettings } = await import('./native-settings-fixture.mjs')
  const attach = await installSettings(ctx, dsh)
  ctx.provide('webServer', { register(spec) { routes.set(spec.path, spec.handler); return () => routes.delete(spec.path) } })
  ctx.provide('connection', { admit(req) {
    admitted++
    return req.headers['x-fixture-auth'] === 'denied' ? { rejection: 401 }
      : req.headers['x-fixture-auth'] === 'forbidden' ? { rejection: 403 } : { peer: {} }
  } })
  ctx.provide('subprocess', {})
  ctx.provide('credentials', { resolve: async () => ({ value: 'fixture-key-not-real' }) })
  const fiber = options === undefined ? ctx.plugin(plugin) : ctx.plugin(plugin, options)
  await fiber.await()
  attach('statusline-plus', fiber)
  return { ctx, fiber, routes, entries: attach.entries, admissions: () => admitted, close: () => ctx.fiber.dispose() }
}
async function call(route, body = {}, method = 'POST', peer, url) {
  const req = new EventEmitter(), res = new EventEmitter()
  Object.assign(req, { method, ...(url ? { url } : {}), headers: { host: 'localhost', origin: 'http://localhost', 'content-type': 'application/json' } })
  Object.assign(res, { setHeader() {}, writeHead(status) { this.status = status }, end(text) { this.value = JSON.parse(text); this.writableEnded = true } })
  const pending = peer === undefined ? route(req, res) : route(req, res, peer)
  req.emit('data', JSON.stringify(body)); req.emit('end')
  await pending
  return res
}

test('the Git route answers with a stable code, never a raw exception', async t => {
  const f = await fixture(); t.after(f.close)
  // The fixture's subprocess service has no spawn, so the host hits a real TypeError.
  const response = await call(f.routes.get('/statusline/api/git'), { cwd: '/tmp', sessionId: 's1' })
  assert.deepEqual(response.value, { ok: false, error: 'git-failed' })
})

test('a Host that admits a route itself does not re-run the plugin admission', async t => {
  const f = await fixture(); t.after(f.close)
  const route = f.routes.get('/statusline/api/peak-schedule')
  const before = f.admissions()
  // DSH 0.2.3-alpha admits the route and passes the Peer as the third argument.
  const admitted = await call(route, {}, 'GET', { id: 'peer-fixture' })
  assert.equal(admitted.status, 200)
  assert.equal(f.admissions(), before, 'a supplied Peer replaces the plugin admission')
  // Older Hosts pass only (req, res), so the plugin's own fence still runs.
  const legacy = await call(route, {}, 'GET')
  assert.equal(legacy.status, 200)
  assert.equal(f.admissions(), before + 1, 'older Hosts still admit in the plugin')
})

test('quota network diagnostics identify transport failures without leaking exception text', async t => {
  const secret = 'fixture-secret-must-not-appear'
  const error = new TypeError('fetch failed ' + secret, { cause: new AggregateError([
    Object.assign(new Error('https://user:' + secret + '@private.example'), { code: 'ETIMEDOUT' }),
    Object.assign(new Error(secret), { code: 'ENETUNREACH' }),
    Object.assign(new Error(secret), { code: secret }),
  ]) })
  const detail = __test.quotaNetworkDetails(error)
  assert.deepEqual(detail, { reason: 'timeout', codes: ['ETIMEDOUT', 'ENETUNREACH'] })
  assert.equal(__test.quotaNetworkDetails({ cause: { code: 'ENOTFOUND' } }).reason, 'dns')
  assert.equal(__test.quotaNetworkDetails({ cause: { code: 'ECONNREFUSED' } }).reason, 'connection-refused')
  assert.equal(__test.quotaNetworkDetails({ cause: { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' } }).reason, 'tls')
  const warnings = [], warn = console.warn, originalFetch = global.fetch
  console.warn = (...args) => warnings.push(args.join(' '))
  global.fetch = async () => { throw error }
  t.after(() => { console.warn = warn; global.fetch = originalFetch })
  const f = await fixture(); t.after(f.close)
  const response = await call(f.routes.get('/statusline/api/usage'))
  assert.equal(response.value.error, 'network', 'public error contract stays stable')
  assert.ok(warnings.some(line => line.includes('ETIMEDOUT') && line.includes('opencode')))
  assert.ok(warnings.every(line => !line.includes(secret) && !line.includes('private.example')))
})

test('every independent plugin route enforces Connection admission before handling a request', async t => {
  const f = await fixture(); t.after(f.close)
  for (const [path, handler] of f.routes) {
    for (const [auth, expected] of [['denied', 401], ['forbidden', 403]]) {
      const req = new EventEmitter(), res = new EventEmitter()
      Object.assign(req, { method: 'GET', headers: { host: 'localhost', 'x-fixture-auth': auth } })
      Object.assign(res, { writeHead(status) { this.status = status }, end(body) { this.value = JSON.parse(body); this.writableEnded = true } })
      await handler(req, res)
      assert.equal(res.status, expected, path)
      assert.equal(res.value.ok, false, path)
      assert.equal(req.listenerCount('aborted'), 0, 'rejection starts no request lifecycle')
    }
  }
})

test('quota routes share a plugin-owned dispatcher and release it on unmount', async t => {
  const requests = [], previous = global.fetch
  t.after(() => { global.fetch = previous })
  global.fetch = async (url, options) => { requests.push(options); throw new Error('fixture-network') }
  const f = await fixture(); t.after(f.close)
  const warn = console.warn; console.warn = () => {}; t.after(() => { console.warn = warn })
  await call(f.routes.get('/statusline/api/usage'))
  await call(f.routes.get('/statusline/api/provider-quota'), { id: 'openrouter' })
  const dispatcher = requests[0].dispatcher
  assert.ok(dispatcher && requests.every(request => request.dispatcher === dispatcher), 'quota sources reuse one scoped dispatcher')
  assert.ok(requests.every(request => request.signal instanceof AbortSignal), 'each request retains its own cancellation deadline')
  await f.close()
  assert.equal(dispatcher.destroyed, true, 'scope disposal releases the connection pool')
  const next = await fixture(); t.after(next.close)
  await call(next.routes.get('/statusline/api/usage'))
  assert.notEqual(requests.at(-1).dispatcher, dispatcher, 'remount gets a new dispatcher')
  assert.equal(requests.at(-1).dispatcher.destroyed, false)
})

test('DeepSeek account models read the signed-in Platform wallets through the account service', async t => {
  const f = await fixture(); t.after(f.close)
  const seen = []
  let outcome = {
    status: 'ready',
    value: [{ currency: 'CNY', balance: '57.93' }],
    bonusWallets: [{ currency: 'CNY', balance: '2.00' }],
  }
  f.ctx.provide('deepseekAccount', { getBalance: async client => { seen.push(client); return outcome } })
  const metadata = { version: '0.2.1-rc.2', locale: 'zh-CN', timezoneOffsetSeconds: 36000 }
  const response = await call(f.routes.get('/statusline/api/provider-quota'), { id: 'deepseek', provider: 'deepseek-account', account: metadata })
  assert.equal(response.value.ok, true)
  assert.deepEqual(response.value.data.balances, [{ currency: 'CNY', remaining: 59.93, toppedUp: 57.93, granted: 2 }])
  assert.ok(Number.isFinite(response.value.data.fetchedAt), 'the balance carries a fetch time for the details footer')
  assert.ok(Number.isFinite(response.value.serverNow), 'the response carries the Host clock for client normalisation')
  assert.deepEqual(seen, [metadata], 'the client identity reaches the account provider unchanged')
  outcome = null
  const signedOut = await call(f.routes.get('/statusline/api/provider-quota'), { id: 'deepseek', provider: 'deepseek-account', force: true })
  assert.deepEqual(signedOut.value, { ok: false, error: 'signed-out' })
})

test('DeepSeek account models report an absent account service without asking for an API key', async t => {
  const f = await fixture(); t.after(f.close)
  const response = await call(f.routes.get('/statusline/api/provider-quota'), { id: 'deepseek', provider: 'deepseek-account' })
  assert.deepEqual(response.value, { ok: false, error: 'no-account' })
})

test('one invalid stored provider is skipped with a warning instead of failing the whole plugin', async t => {
  const warnings = []
  const original = console.warn
  console.warn = (...args) => warnings.push(args.join(' '))
  t.after(() => { console.warn = original })
  // A hand-edited profile that replaces endpoints without carrying a usable parse
  // block. The plugin must still load and every other provider must keep working.
  // The id is unique to this test so the once-per-message warning cannot be masked
  // by another mount in the same process.
  const f = await fixture({ providers: [{ id: 'broken-source', endpoints: [{ url: 'https://api.deepseek.com/user/balance' }] }] })
  t.after(f.close)
  assert.ok(f.routes.size > 0, 'the plugin still loads with a malformed stored provider')
  const ids = f.ctx.settings.describe().find(s => s.ns === 'statusline-plus').value.providers.map(provider => provider.id)
  assert.ok(ids.includes('openrouter') && ids.includes('kimi-code'), 'the other providers keep working: ' + ids.join(','))
  assert.ok(warnings.some(line => line.includes('broken-source')), 'and skipping it is warned about: ' + JSON.stringify(warnings))
  // A malformed builtin override falls back to the built-in default in one pass; an unknown
  // id is dropped. Both must be stable, because apply() normalises repeatedly
  // (Config -> SettingsSchema -> sanitizeConfig) and a second pass used to resurrect the
  // builtin it had just dropped.
  const builtinFallback = __test.sanitizeConfig({ providers: [{ id: 'deepseek', endpoints: [{ url: 'https://api.deepseek.com/user/balance' }] }] })
  const deepseek = builtinFallback.providers.find(provider => provider.id === 'deepseek')
  assert.ok(deepseek, 'a malformed builtin override falls back to its default')
  assert.ok(deepseek.endpoints.length > 0, 'and the fallback carries usable endpoints')
  assert.deepEqual(__test.sanitizeConfig({ providers: builtinFallback.providers }).providers, builtinFallback.providers,
    'sanitizeConfig is idempotent')
  const custom = __test.sanitizeConfig({ providers: [{ id: 'broken-source', endpoints: [{ url: 'https://api.deepseek.com/user/balance' }] }] })
  assert.ok(!custom.providers.some(provider => provider.id === 'broken-source'), 'an unknown malformed id is dropped')
  // A JSON-valued id such as {toString:1} makes String()/join() throw; the tolerant read
  // path must not be defeated by its own warning.
  assert.doesNotThrow(() => __test.SettingsSchema({ providers: [{ id: { toString: 1 } }] }),
    'a JSON-valued provider id must not defeat the tolerant read path')
  // Every stored string field is coerced with the same safe helper: String(value) throws
  // for {toString:1} and for null-prototype objects, and that crash would land inside
  // apply() once the schema stops rejecting those values.
  for (const key of ['apiKeyEnv', 'usageUrl', 'gitCwd', 'codexAccount', 'antigravityAccount']) {
    for (const value of [{ toString: 1 }, Object.create(null)]) {
      assert.doesNotThrow(() => __test.sanitizeConfig({ [key]: value }), key + ' must survive an unstringifiable stored value')
    }
  }
  // Numeric fields coerce through a guarded reader too: Number({toString:1}) throws.
  for (const key of ['cacheTtlMs', 'fetchTimeoutMs']) {
    assert.doesNotThrow(() => __test.sanitizeConfig({ [key]: { toString: 1 } }), key + ' must survive an unstringifiable stored value')
  }
  assert.doesNotThrow(() => __test.sanitizeConfig({ providers: [{ id: 'zai', redBelow: { toString: 1 }, endpoints: [{ url: { toString: 1 }, parse: { mode: 'zai-quota' } }] }] }),
    'provider overrides must survive unstringifiable stored values')
})

test('provider endpoints reject internal hosts in their fully-qualified and mapped spellings', () => {
  const guard = __test.sanitizeProviderEndpointUrl
  for (const url of [
    'https://169.254.169.254/x', 'https://localhost/x', 'https://localhost./x', 'https://svc.local./x',
    'https://[::ffff:169.254.169.254]/x', 'https://[::ffff:a9fe:a9fe]/x', 'https://[fd00::1]/x', 'https://10.0.0.5/x',
  ]) {
    assert.equal(guard(url), null, url + ' must be blocked')
  }
  assert.ok(guard('https://example.com./x'), 'a public host still works even when fully qualified')
})

test('the raw pre-persistence validator covers every declared field', async t => {
  const f = await fixture(); t.after(f.close)
  const rejected = [
    { showGit: 'yes' }, { quotaOnStep: 1 },
    { cacheTtlMs: 999 }, { fetchTimeoutMs: 60001 }, { quotaPercentMode: 'weird' },
    { componentOrder: 'nope' }, { componentOrder: ['git', 'bogus'] },
    { apiKeyEnv: 'sk-literal-secret' }, { usageUrl: 'https://example.invalid/usage' },
    { gitCwd: 42 }, { codexAccount: 'a/b' }, { antigravityAccount: 7 },
    { providers: 'bad' }, { providers: [{}] },
    { providers: [{ id: 'zai', endpoints: [{ url: 'http://localhost/', parse: { mode: 'zai-quota' } }] }] },
  ]
  for (const patch of rejected) {
    await assert.rejects(f.ctx.settings.update('statusline-plus', patch), 'must reject ' + JSON.stringify(patch).slice(0, 70))
  }
  // Nothing a rejected edit carried may reach the stored profile: the real editor validates
  // the waterfall output but persists the original raw value, so this is the real invariant.
  assert.equal(JSON.stringify(f.entries[0].options.config), '{}', 'no rejected edit reaches the stored profile')
  // Valid values still pass, including the documented legacy token id.
  await f.ctx.settings.update('statusline-plus', { componentOrder: ['git', 'tokens'], quotaPercentMode: 'left' })
  assert.ok(JSON.stringify(f.entries[0].options.config).includes('left'), 'a valid edit is still accepted')
})

test('native DSH settings drive the plugin, reject stale edits, and clean up on unload', async t => {
  const f = await fixture(); t.after(f.close)
  const initial = f.ctx.settings.describe().find(s => s.ns === 'statusline-plus')
  assert.ok(initial)
  assert.ok(initial.value.providers.find(provider => provider.id === 'deepseek'))
  assert.equal(initial.value.showDeepseekPeak, true)
  assert.equal(initial.value.deepseekPeakCountdown, true)
  assert.equal(initial.value.showActivity, true)
  assert.equal(initial.value.showCost, true)
  assert.equal(initial.value.hideBottomOnNarrow, false)
  await f.ctx.settings.update('statusline-plus', { hideBottomOnNarrow: true })
  assert.equal(f.ctx.settings.describe().find(s => s.ns === 'statusline-plus').value.hideBottomOnNarrow, true)
  assert.throws(() => __test.SettingsSchema({ hideBottomOnNarrow: 'yes' }))
  assert.equal(initial.value.compactLayout, undefined)
  assert.equal(initial.value.showTokens, undefined)
  assert.equal(initial.value.showOpenCodeQuota, true)
  assert.equal(initial.value.showContext, true)
  assert.equal(initial.value.quotaOnStep, undefined)
  await f.ctx.settings.update('statusline-plus', { quotaOnStep: false })
  assert.equal(f.ctx.settings.describe().find(s => s.ns === 'statusline-plus').value.quotaOnStep, false)
  assert.equal(__test.SettingsSchema({}).providers.find(provider => provider.id === 'zai').apiKeyEnv, 'ZAI_API_KEY')
  assert.equal(__test.SettingsSchema({}).usageUrl, 'https://opencode.ai/zen/go/v1/usage',
    'the documented usageUrl default must survive the hostValidated wrapper')
  assert.throws(() => __test.assertRawConfig({ ...initial.value, showGit: 'yes' }), /showGit|invalid|boolean/i, 'an invalid value must not reach the profile')
  await f.ctx.settings.update('statusline-plus', { enabled: false })
  await Promise.resolve()
  const reply = await call(f.routes.get('/statusline/api/usage'))
  assert.equal(reply.value.error, 'disabled')
  await f.fiber.dispose()
  assert.equal(f.routes.size, 0)
  assert.equal(f.ctx.settings.describe().find(s => s.ns === 'statusline-plus')?.value, undefined)
})

test('the internal/config validator accepts both the old fiber-as-this and new fiber-first waterfall shapes', async t => {
  const f = await fixture(); t.after(f.close)
  const bad = { providers: [{}] }
  // DSH 0.3+ `fiber.resolveConfig(config)` is `waterfall("internal/config", fiber, () => config)`.
  // Call the waterfall directly so the test also runs on the 0.2.1-rc.2 devDependency,
  // whose Fiber has no resolveConfig method.
  assert.throws(() => f.fiber.ctx.waterfall('internal/config', f.fiber, () => bad), /Invalid configuration/,
    'the DSH 0.3+ fiber-first shape runs assertRawConfig')
  assert.throws(() => f.fiber.ctx.waterfall(f.fiber, 'internal/config', bad, () => bad), /Invalid configuration/,
    'the older fiber-as-this shape still runs assertRawConfig')
  const good = { showGit: false }
  assert.doesNotThrow(() => f.fiber.ctx.waterfall('internal/config', f.fiber, () => good), 'the new shape accepts a valid candidate')
  assert.doesNotThrow(() => f.fiber.ctx.waterfall(f.fiber, 'internal/config', good, () => good), 'the old shape accepts a valid candidate')
  // The hook is scoped by fiber uid, so another plugin's config is never validated here.
  const foreign = { uid: 'not-this-plugin' }
  assert.equal(f.fiber.ctx.waterfall('internal/config', foreign, () => bad), bad, 'the new shape ignores another fiber')
  assert.equal(f.fiber.ctx.waterfall(foreign, 'internal/config', bad, () => bad), bad, 'the old shape ignores another fiber')
  if (typeof f.fiber.resolveConfig === 'function') {
    assert.throws(() => f.fiber.resolveConfig(bad), /Invalid configuration/, 'fiber.resolveConfig reaches the validator')
    assert.doesNotThrow(() => f.fiber.resolveConfig(good))
  }
})

test('real live Session supplies the current model without disk decoding', async t => {
  const f = await fixture(); t.after(f.close)
  const session = await createSession(f.ctx, '12345678-1234-1234-1234-123456789abc', { meta: { cwd: '/tmp/fixture-project' } })
  const setModel = model => session.append('request/header', { reason: 'initial', header: { config: { provider: 'openrouter', model } } })
  setModel('gpt-5.6')
  assert.equal((await call(f.routes.get('/statusline/api/session-model'), { sessionId: session.id })).value.data.model, 'gpt-5.6')
  setModel('different-model')
  assert.equal((await call(f.routes.get('/statusline/api/session-model'), { sessionId: session.id })).value.data.model, 'different-model')
  assert.equal(session.events, undefined)
  assert.equal((await call(f.routes.get('/statusline/api/session-model'), { sessionId: 'missing' })).value.ok, false)
})

test('mounted plugin publishes native offline subscription prices through the actual Session registry', async t => {
  const f = await fixture(); t.after(f.close)
  const { createAssistantMessage } = await dsh('dsh-llm')
  const route = { provider: 'codex', model: 'gpt-6-astra' }, usage = { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 100 }
  const time = Date.now()
  const session = await createSession(f.ctx, 'session-42345678-1234-4234-8234-123456789abc', { seed: [
    { type: 'turn/start', seq: 0, time, data: { turn: 1 } },
    { type: 'step/start', seq: 1, time, data: { turn: 1, step: 1 } },
    { type: 'request/header', seq: 2, time, data: { reason: 'initial', header: { config: route } } },
    { type: 'assistant/message', seq: 3, time: time + 1, surfaceOp: 'append', data: { turn: 1, step: 1, usage,
      message: createAssistantMessage({ content: [], source: route }), stream: [{ type: 'chunk', time: time + 1, chunk: { type: 'usage', usage } }] } },
  ] })
  const view = f.ctx.sessionProjections.snapshot(session, ['statuslineMetrics']).values.statuslineMetrics
  assert.equal(view.session.amountUsd, 0.0201)
  assert.equal(view.session.amountCny, null)
  assert.equal(view.session.sources.official, 1)
  assert.equal(view.session.breakdown.input.amountUsd, 0.01)
  assert.equal(view.session.breakdown.cache.amountUsd, 0.0001)
  assert.equal(view.session.breakdown.output.amountUsd, 0.01)
  assert.equal(view.session.breakdown.input.tokensUsd, 1000)
  assert.equal(view.session.breakdown.cache.tokensUsd, 100)
  assert.equal(view.session.breakdown.output.tokensUsd, 200)
  assert.equal(view.catalog.version, hostPiVersion())
  assert.equal(view.billingVerified, false)
  await f.fiber.dispose()
  assert.equal(f.ctx.sessionProjections.snapshot(session, ['statuslineMetrics']).values.statuslineMetrics, undefined)
})

test('native settings round-trip component order and reject unknown widgets without touching accounts', async t => {
  const f = await fixture(); t.after(f.close)
  const value = () => f.ctx.settings.describe().find(s => s.ns === 'statusline-plus').value
  const accounts = JSON.stringify(value().providers)
  assert.equal(value().showTools, false)
  assert.deepEqual(value().componentOrder, ['git', 'context', 'tps', 'cost', 'activity', 'tools'])
  await f.ctx.settings.update('statusline-plus', { componentOrder: ['tools', 'activity', 'tools'], showTools: false })
  assert.deepEqual(value().componentOrder, ['tools', 'activity', 'git', 'context', 'tps', 'cost'])
  assert.equal(value().showTools, false)
  assert.equal(JSON.stringify(value().providers), accounts)
  await assert.rejects(f.ctx.settings.update('statusline-plus', { componentOrder: ['invented-widget'] }))
  // Other plugins' namespaced dock items keep their place; their switches live in hiddenComponents.
  await f.ctx.settings.update('statusline-plus', { componentOrder: ['my-ci.status', 'tools'], hiddenComponents: ['my-ci.status', 'my-ci.status'] })
  assert.deepEqual(value().componentOrder.slice(0, 2), ['my-ci.status', 'tools'])
  assert.deepEqual(value().hiddenComponents, ['my-ci.status'])
  await assert.rejects(f.ctx.settings.update('statusline-plus', { hiddenComponents: ['git'] }))
  await f.ctx.settings.update('statusline-plus', { componentOrder: ['tools', 'activity'], hiddenComponents: [] })
  assert.equal(value().componentOrder[0], 'tools')
  await f.ctx.settings.update('statusline-plus', { componentOrder: ['tokens', 'context', 'tools', 'tokens'] })
  assert.deepEqual(value().componentOrder, ['context', 'tools', 'git', 'tps', 'cost', 'activity'])
  assert.equal(JSON.stringify(value().providers), accounts)
})

test('native OpenCode source toggle prevents requests while preserving credentials and other sources', async t => {
  const f = await fixture(); t.after(f.close)
  const value = () => f.ctx.settings.describe().find(s => s.ns === 'statusline-plus').value
  const before = value(), previous = global.fetch; t.after(() => { global.fetch = previous })
  let requests = 0
  global.fetch = async url => {
    // Magpie comes first in the order; these tests count the provider's own requests.
    if (String(url).includes('/v1/magpie/')) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
    requests++
    return new Response(JSON.stringify({ usage: { rolling: { percent: 20 } } }))
  }
  await f.ctx.settings.update('statusline-plus', { showOpenCodeQuota: false })
  const route = f.routes.get('/statusline/api/usage')
  assert.equal((await call(route, { force: true })).value.error, 'disabled')
  assert.equal(requests, 0)
  assert.equal(value().apiKeyEnv, before.apiKeyEnv)
  assert.equal(value().showCodexQuota, before.showCodexQuota)
  await f.ctx.settings.update('statusline-plus', { showOpenCodeQuota: true })
  assert.equal((await call(route)).value.ok, true)
  assert.equal(requests, 1)
})

test('Host-only validation serializes stable declarative schemas with volatile field metadata intact', () => {
  const first = JSON.stringify(plugin.Config), second = JSON.stringify(plugin.Config)
  assert.equal(first, second, 'wire schema identity remains stable across descriptions')
  const wire = JSON.parse(first), root = wire.refs[wire.uid]
  for (const field of ['componentOrder', 'providers', 'usageUrl']) {
    assert.equal(wire.refs[root.dict[field]].meta.volatile, true, field + ' remains editable without remount')
  }
  assert.ok(Object.values(wire.refs).every(node => !node.callback), 'no Host closures are transported')
})

test('quota payload readers reject oversized actual Response streams', async () => {
  const response = new Response('x'.repeat(1024 * 1024 + 1))
  await assert.rejects(__test.readQuotaJson(response), /invalid-response/)
})

test('native settings reject account paths rather than silently choosing another account', async t => {
  const f = await fixture(); t.after(f.close)
  await assert.rejects(f.ctx.settings.update('statusline-plus', { codexAccount: '../other.json' }))
  assert.equal(f.ctx.settings.describe().find(s => s.ns === 'statusline-plus')?.value.codexAccount, '')
})

test('display-only settings keep quota cache while request settings invalidate it', async t => {
  const f = await fixture(); t.after(f.close)
  await f.ctx.settings.update('statusline-plus', { enabled: true, showQuota: true })
  const previous = global.fetch; t.after(() => { global.fetch = previous })
  let requests = 0
  global.fetch = async url => {
    // Magpie comes first in the order; these tests count the provider's own requests.
    if (String(url).includes('/v1/magpie/')) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
    requests++
    return new Response(JSON.stringify({ usage: { rolling: { percent: 20 } } }))
  }
  const route = f.routes.get('/statusline/api/usage')
  assert.equal((await call(route)).value.ok, true)
  assert.equal(requests, 1)
  const config = f.ctx.settings.describe().find(s => s.ns === 'statusline-plus')?.value
  await f.ctx.settings.update('statusline-plus', { showCwd: !config.showCwd })
  assert.equal((await call(route)).value.ok, true)
  assert.equal(requests, 1)
  await f.ctx.settings.update('statusline-plus', { showDeepseekPeak: false, deepseekPeakCountdown: false, showActivity: false, showCost: false })
  assert.equal(f.ctx.settings.describe().find(item => item.ns === 'statusline-plus').value.showDeepseekPeak, false)
  assert.equal((await call(route)).value.ok, true)
  assert.equal(requests, 1)
  await f.ctx.settings.update('statusline-plus', { cacheTtlMs: config.cacheTtlMs === 30000 ? 60000 : 30000 })
  assert.equal((await call(route)).value.ok, true)
  assert.equal(requests, 2)
})

test('native DSH stream events reach SSE live, then real Session settlement replaces estimates', async t => {
  const f = await fixture(); t.after(f.close)
  await f.ctx.settings.update('statusline-plus', { enabled: true, showTps: true })
  const { AssistantStreamAccumulator, createAssistantMessage, assistantStreamFirstTokenTime } = await dsh('dsh-llm')
  const session = await createSession(f.ctx, 'session-b2345678-1234-1234-1234-123456789abc', { meta: { cwd: '/tmp' } })
  const publicSessionId = session.id.replace(/^session-/, '')
  const req = new EventEmitter(), res = new EventEmitter(), frames = []
  Object.assign(req, { method: 'GET', url: '/statusline/api/tps?sessionId=' + publicSessionId, headers: { host: 'localhost' } })
  Object.assign(res, { writeHead(status) { this.status = status }, write(text) { frames.push(JSON.parse(text.slice(6))); return true }, end() { this.writableEnded = true } })
  const pending = f.routes.get('/statusline/api/tps')(req, res)
  t.after(async () => { res.emit('close'); await pending })
  assert.equal(res.status, 200)
  const { agentEvents } = await dsh('dsh-agent')
  const dispatcher = agentEvents(f.ctx, { session })
  const emit = frame => dispatcher.emit('agent/assistant-stream', { frame })
  session.append('step/start', { turn: 1, step: 1 })
  emit({ type: 'start', attemptId: 'native-attempt', revision: 1, turn: 1, step: 1 })
  const stream = new AssistantStreamAccumulator(), first = Date.now() - 2000
  for (const [index, time, text] of [[0, first, 'a'.repeat(350)], [1, first + 500, 'b'.repeat(175)]]) {
    const chunk = { type: 'text-delta', index: 0, text }
    stream.push({ time, chunk })
    emit({ type: 'chunk', attemptId: 'native-attempt', revision: index + 2, index, time, chunk })
  }
  assert.equal(frames.at(-1).tokensPerSecond, 100)
  assert.equal(frames.at(-1).phase, 'streaming')
  const settled = session.append('assistant/message', { turn: 1, step: 1,
    message: createAssistantMessage({ content: [{ type: 'text', text: 'fixture' }], source: { provider: 'fixture', model: 'fixture' } }),
    usage: { outputTokens: 40 }, stream: [...stream.snapshot()],
  }, { surfaceOp: 'append' })
  assert.equal(frames.at(-1).estimated, false)
  assert.equal(frames.at(-1).phase, 'completed')
  assert.equal(frames.at(-1).tokensPerSecond, Math.round(40 * 1000 / (settled.time - assistantStreamFirstTokenTime(stream.snapshot())) * 10) / 10)
  await f.ctx.settings.update('statusline-plus', { showTps: false })
  assert.equal(res.writableEnded, true)
  await pending
})

test('TPS SSE flushes a real HTTP response and disconnects cleanly', async t => {
  const { createServer } = require('node:http')
  const f = await fixture(); t.after(f.close)
  await f.ctx.settings.update('statusline-plus', { enabled: true, showTps: true })
  const handler = f.routes.get('/statusline/api/tps')
  const server = createServer((req, res) => { void handler(req, res).catch(() => { res.destroy() }) })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }))
  const abort = new AbortController(); t.after(() => abort.abort())
  const response = await fetch('http://127.0.0.1:' + server.address().port + '/statusline/api/tps?sessionId=fixture', { signal: abort.signal })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'text/event-stream')
  const reader = response.body.getReader()
  const first = await reader.read()
  assert.equal(JSON.parse(new TextDecoder().decode(first.value).slice(6)).phase, 'idle')
  abort.abort()
})

test('native config forms retain credential and quota endpoint validation', async t => {
  const f = await fixture(); t.after(f.close)
  await assert.rejects(f.ctx.settings.update('statusline-plus', { apiKeyEnv: 'invalid-name' }))
  await assert.rejects(f.ctx.settings.update('statusline-plus', { usageUrl: 'https://example.invalid/usage' }))
  await assert.rejects(f.ctx.settings.update('statusline-plus', { providers: [{}] }))
})

test('native provider defaults upgrade old profiles and DeepSeek returns only normalized balances', async t => {
  const f = await fixture(); t.after(f.close)
  await f.ctx.settings.update('statusline-plus', { providers: [{ id: 'openrouter', enabled: false }, { id: 'deepseek', redBelow: 5 }] })
  const snapshot = f.ctx.settings.describe().find(item => item.ns === 'statusline-plus').value
  const deepseek = snapshot.providers.find(provider => provider.id === 'deepseek')
  assert.equal(deepseek.apiKeyEnv, 'DEEPSEEK_API_KEY')
  assert.deepEqual(deepseek.match.providerExact, ['deepseek-official', 'deepseek', 'deepseek-account'])
  assert.ok(snapshot.providers.find(provider => provider.id === 'kimi-code'))
  assert.equal(snapshot.providers.find(provider => provider.id === 'openrouter').enabled, false)
  const previous = global.fetch; t.after(() => { global.fetch = previous })
  let requests = 0
  global.fetch = async (url, options) => {
    requests++
    assert.equal(url, 'https://api.deepseek.com/user/balance')
    assert.equal(options.headers.authorization, 'Bearer fixture-key-not-real')
    assert.equal(options.redirect, 'manual')
    return new Response(JSON.stringify({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '12.34', granted_balance: '2.34', topped_up_balance: '10' }], secret: 'never-return-upstream-extras' }))
  }
  const route = f.routes.get('/statusline/api/provider-quota')
  const reply = (await call(route, { id: 'deepseek' })).value
  assert.equal(reply.ok, true)
  assert.equal(reply.data.currency, 'CNY')
  assert.equal(reply.data.remaining, 12.34)
  assert.equal(reply.data.redBelow, 5)
  assert.equal(reply.data.balances[0].granted, 2.34)
  assert.equal(reply.data.used, undefined)
  assert.equal(reply.data.limit, undefined)
  assert.ok(!JSON.stringify(reply).includes('fixture-key-not-real'))
  assert.ok(!JSON.stringify(reply).includes('never-return-upstream-extras'))
  assert.equal((await call(route, { id: 'deepseek' })).value.ok, true)
  assert.equal(requests, 1)
  assert.equal((await call(route, { id: 'deepseek', force: true })).value.ok, true)
  assert.equal(requests, 2)
  await f.ctx.settings.update('statusline-plus', { providers: [{ id: 'deepseek', enabled: false }] })
  assert.equal((await call(route, { id: 'deepseek' })).value.error, 'not-found')
  assert.equal(requests, 2)
})

test('native Coding Plan routes use provider auth and reject business failures and missing quota', async t => {
  const f = await fixture(); t.after(f.close)
  const previous = global.fetch; t.after(() => { global.fetch = previous })
  let response = { usages: { limit_5h: { used_ratio: 0.25 }, limit_7d: { used_ratio: 0.8 } } }
  global.fetch = async (url, options) => {
    const kimi = url.includes('kimi.com')
    assert.equal(options.headers.authorization, kimi ? 'Bearer fixture-key-not-real' : 'fixture-key-not-real')
    assert.equal(options.redirect, 'manual')
    return new Response(JSON.stringify(response))
  }
  const route = f.routes.get('/statusline/api/provider-quota')
  const kimi = (await call(route, { id: 'kimi-code' })).value
  assert.equal(kimi.data.windows[0].usedPercent, 25)
  response = { code: 200, success: true, data: { limits: [{ type: 'CREDIT_LIMIT', unit: 3, number: 5, percentage: 42 }] } }
  assert.equal((await call(route, { id: 'zai' })).value.data.windows[0].usedPercent, 42)
  assert.equal((await call(route, { id: 'zhipu' })).value.data.windows[0].label, '5h')
  response = { code: 401, success: false, msg: 'private-upstream-error' }
  assert.deepEqual((await call(route, { id: 'zai', force: true })).value, { ok: false, error: 'auth' })
  response = { usages: { limit_5h: { reset_time: '2026-10-02T00:00:00Z' } } }
  assert.equal((await call(route, { id: 'kimi-code', force: true })).value.error, 'invalid-response')
  await assert.rejects(f.ctx.settings.update('statusline-plus', { providers: [{ id: 'deepseek', apiKeyEnv: 'sk-literal-secret' }] }))
  assert.ok(!JSON.stringify(f.entries[0].options.config).includes('sk-literal-secret'),
    'a rejected edit leaves no literal secret in the stored profile')
})

test('native settings JSON is accepted by the installed browser schema validator', async t => {
  const f = await fixture(); t.after(f.close)
  const fs = require('node:fs'), vm = require('node:vm')
  const clientPath = fromDsh.resolve('@deepseek-ai/dsh-client-ui-settings/client')
  // Expose the real bundled validator only inside an isolated test VM.
  const source = fs.readFileSync(clientPath, 'utf8').replace(/exports\.apply\s*=\s*apply;/, 'exports.auditSchema = Schema; exports.apply = apply;')
  if (!source.includes('exports.auditSchema')) throw new Error('Settings client bundle did not expose its schema validator; update the test adapter')
  let entry
  vm.runInNewContext(source, { window: { __ModuleLoader__: { load(value) { entry = value } } } })
  const browser = entry.factory(name => name === '@deepseek-ai/cordis' ? { Service: class {} } : {})
  const view = JSON.parse(JSON.stringify(f.ctx.settings.describe().find(item => item.ns === 'statusline-plus')))
  const schema = new browser.auditSchema(view.schema)
  assert.doesNotThrow(() => schema(view.value))
  assert.equal(schema(view.value).enabled, true)
  assert.equal(JSON.stringify(view.schema).includes('"transform"'), false)
  const revision = view.revision
  await assert.rejects(f.ctx.settings.update('statusline-plus', { providers: [{ id: 'bad', apiKeyEnv: 'TEST_KEY', endpoints: [{ url: 'http://localhost/', parse: { remainingPath: 'x' } }] }] }))
  const unchanged = f.ctx.settings.describe().find(item => item.ns === 'statusline-plus')
  assert.equal(unchanged.revision, revision)
  assert.deepEqual(unchanged.value.providers, view.value.providers)
  assert.ok(!JSON.stringify(f.entries[0].options.config).includes('localhost'),
    'a rejected edit leaves no internal endpoint in the stored profile')
  // One valid endpoint plus one blocked endpoint still sanitizes to a non-null provider, so
  // the gate must inspect every endpoint instead of trusting the sanitizer's return value.
  await assert.rejects(f.ctx.settings.update('statusline-plus', { providers: [{ id: 'zai', apiKeyEnv: 'ZAI_API_KEY', endpoints: [{ url: 'https://api.z.ai/api/paas/v4', parse: { mode: 'zai-quota' } }, { url: 'http://169.254.169.254/' }] }] }))
  assert.ok(!JSON.stringify(f.entries[0].options.config).includes('169.254.169.254'),
    'a blocked endpoint is not persisted even alongside a valid one')
})

test('account quota routes keep their stable error codes and Codex result shape', async t => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = require('node:fs')
  const { tmpdir } = require('node:os')
  const home = mkdtempSync(join(tmpdir(), 'slp-home-')), previousHome = process.env.HOME, previousFetch = global.fetch
  const warn = console.warn
  console.warn = () => {}
  process.env.HOME = home
  t.after(() => { process.env.HOME = previousHome; global.fetch = previousFetch; console.warn = warn; rmSync(home, { recursive: true, force: true }) })
  global.fetch = async () => { throw new Error('no request expected without credentials') }

  const empty = await fixture(); t.after(empty.close)
  assert.deepEqual((await call(empty.routes.get('/statusline/api/codex-quota'))).value, { ok: false, error: 'no-credential' })
  assert.deepEqual((await call(empty.routes.get('/statusline/api/antigravity-quota'))).value, { ok: false, error: 'no-credential' })
  assert.deepEqual((await call(empty.routes.get('/statusline/api/provider-quota'), {})).value, { ok: false, error: 'not-found' })
  assert.deepEqual((await call(empty.routes.get('/statusline/api/provider-quota'), { id: '   ' })).value, { ok: false, error: 'not-found' })
  assert.deepEqual((await call(empty.routes.get('/statusline/api/provider-quota'), { id: 'no-such-source' })).value, { ok: false, error: 'not-found' })

  mkdirSync(join(home, '.cli-proxy-api'))
  writeFileSync(join(home, '.cli-proxy-api', 'codex-fixture.json'), JSON.stringify({ access_token: 'not.a-real.token' }))
  const requests = []
  global.fetch = async (url, options) => {
    requests.push({ url, auth: options.headers.Authorization })
    if (String(url).includes('/v1/magpie/quotas')) return new Response(JSON.stringify({ data: [] }), { status: 200 })
    return new Response(JSON.stringify({ plan_type: 'plus', active_limit: 'none', rate_limit: {
      primary_window: { used_percent: 12.5, limit_window_seconds: 18000, reset_after_seconds: '600', reset_at: 1790000000 },
      secondary_window: { used_percent: '40', limit_window_seconds: 604800, reset_after_seconds: null } },
    credits: { has_credits: 'True', balance: '3.5', unlimited: 0 } }))
  }
  const codex = await fixture(); t.after(codex.close)
  const reply = (await call(codex.routes.get('/statusline/api/codex-quota'))).value
  const whamRequests = requests.filter(request => request.url === 'https://chatgpt.com/backend-api/wham/usage')
  assert.equal(whamRequests[0].auth, 'Bearer not.a-real.token')
  assert.ok(requests.some(request => String(request.url).includes('/v1/magpie/quotas')))
  assert.equal(reply.ok, true)
  assert.equal(typeof reply.data.fetchedAt, 'number')
  delete reply.data.fetchedAt
  assert.deepEqual(reply.data, { source: 'cpa', style: 'windows', plan: 'plus', activeLimit: 'none',
    windows: [
      { id: 'primary', minutes: 300, usedPercent: 13, remainingPercent: 87, resetInSec: 600 },
      { id: 'secondary', minutes: 10080, usedPercent: 40, remainingPercent: 60, resetInSec: 0 },
    ],
    credits: { hasCredits: true, balance: 3.5, unlimited: false } })
  // A selected account must name an existing file of that prefix; there is no fallback.
  await codex.ctx.settings.update('statusline-plus', { codexAccount: 'codex-other.json' })
  assert.deepEqual((await call(codex.routes.get('/statusline/api/codex-quota'))).value, { ok: false, error: 'no-credential' })
  await codex.ctx.settings.update('statusline-plus', { codexAccount: 'codex-fixture.json' })
  assert.equal((await call(codex.routes.get('/statusline/api/codex-quota'))).value.ok, true)
  assert.equal(requests.filter(request => request.url === 'https://chatgpt.com/backend-api/wham/usage').length, 2)

  global.fetch = async () => { throw new Error('fixture transport failure') }
  const failing = await fixture(); t.after(failing.close)
  assert.deepEqual((await call(failing.routes.get('/statusline/api/codex-quota'))).value, { ok: false, error: 'network' },
    'an unexpected error message never reaches the browser')
})

test('/statusline/api/mcp-status handles absent service, disabled setting, errors, and redacts lastError', async t => {
  const f = await fixture(); t.after(f.close)
  const route = f.routes.get('/statusline/api/mcp-status')
  assert.deepEqual((await call(route, {}, 'GET')).value, { ok: true, data: { supported: false, total: 0, unhealthy: [] } })

  const secret = 'sk-secret-url-token-must-never-leak'
  let mode = 'list'
  f.ctx.provide('mcpManager', {
    async list() {
      if (mode === 'throw') throw new Error('boom ' + secret)
      return [
        { name: 'ok-connected', configured: true, status: { state: 'connected' } },
        { name: 'ok-disabled', configured: true, status: { state: 'disabled' } },
        { name: 'ok-connecting', configured: true, status: { state: 'connecting' } },
        { name: 'unconfigured', configured: false, status: { state: 'error', reason: 'ignored' } },
        { name: 'broken-srv', configured: true, status: { state: 'error', reason: 'timeout', lastError: 'https://secret.example?token=' + secret } },
      ]
    },
  })
  const ok = (await call(route, {}, 'GET')).value
  assert.deepEqual(ok, {
    ok: true,
    data: {
      supported: true,
      total: 4,
      unhealthy: [{ name: 'broken-srv', state: 'error', reason: 'timeout' }],
    },
  })
  assert.ok(!JSON.stringify(ok).includes(secret), 'lastError must never leak to the browser')
  assert.ok(!JSON.stringify(ok).includes('lastError'))

  mode = 'throw'
  assert.deepEqual((await call(route, {}, 'GET')).value, {
    ok: true,
    data: { supported: true, total: 0, unhealthy: [], error: 'unavailable' },
  })

  await f.ctx.settings.update('statusline-plus', { showMcpAlert: false })
  assert.deepEqual((await call(route, {}, 'GET')).value, { ok: false, error: 'disabled' })
})

test('/statusline/api/today-spend?days=7 returns 7-day history cached independently of days=1', async t => {
  const f = await fixture(); t.after(f.close)
  const id = '77777777-7777-4777-8777-777777777777'
  let filterCalls = 0
  f.ctx.provide('sessionQuery', {
    async filterSessions() {
      filterCalls++
      return [{ header: { id: 'session-' + id, createdAt: Date.now() }, live: true }]
    },
    async readSession(requested) {
      if (requested !== 'session-' + id) throw new Error('not found')
      return {
        inheritedEventCount: 0,
        events: [
          { type: 'assistant/message', seq: 1, time: Date.now(), data: { turn: 1, step: 1, message: { source: { provider: 'deepseek', model: 'deepseek-flash' } }, usage: { inputTokens: 1000, outputTokens: 1000, cacheReadTokens: 0 } } },
        ],
      }
    },
  })
  const route = f.routes.get('/statusline/api/today-spend')
  const seven = (await call(route, {}, 'GET', undefined, '/statusline/api/today-spend?days=7')).value
  assert.equal(seven.ok, true)
  assert.equal(seven.data.supported, true)
  assert.equal(seven.data.history.length, 7)
  assert.equal(seven.data.counted, 1)
  assert.equal(filterCalls, 1)

  // Cached hit for days=7 does not re-query.
  const sevenAgain = (await call(route, {}, 'GET', undefined, '/statusline/api/today-spend?days=7')).value
  assert.equal(sevenAgain.data.history.length, 7)
  assert.equal(filterCalls, 1)

  // days=1 uses its own cache slot and omits history.
  const one = (await call(route, {}, 'GET', undefined, '/statusline/api/today-spend')).value
  assert.equal(one.ok, true)
  assert.equal('history' in one.data, false)
  assert.equal(filterCalls, 2)
})

test('/statusline/api/session-model falls back to sessionQuery.readSession for cold SQLite sessions', async t => {
  const f = await fixture(); t.after(f.close)
  const id = '88888888-8888-4888-8888-888888888888'
  f.ctx.provide('sessionQuery', {
    async readSession(requested) {
      if (requested === 'session-' + id) {
        return {
          events: [
            { type: 'request/header', data: { header: { config: { provider: 'deepseek', model: 'deepseek-v4-pro' } } } },
          ],
        }
      }
      throw new Error('not found')
    },
  })
  const res = await call(f.routes.get('/statusline/api/session-model'), { sessionId: id })
  assert.deepEqual(res.value, { ok: true, data: { provider: 'deepseek', model: 'deepseek-v4-pro' } })
})

test('POST /statusline/api/antigravity-quota with force=true bypasses magpiePool 3s cache', async t => {
  const previousFetch = global.fetch
  const warn = console.warn
  console.warn = () => {}
  let magpieCalls = 0
  global.fetch = async url => {
    if (String(url).includes('/v1/magpie/quotas')) {
      magpieCalls++
      const used = magpieCalls === 1 ? 10 : 55
      return new Response(JSON.stringify({
        data: [{
          provider: 'agy-cli',
          user: 'a@example.invalid',
          windows: [{ name: 'Gemini · 7 days', used, resetsAt: '2026-12-30T00:00:00Z' }],
        }],
      }), { status: 200 })
    }
    throw new Error('unexpected url: ' + url)
  }
  t.after(() => { global.fetch = previousFetch; console.warn = warn })

  const f = await fixture(); t.after(f.close)
  const route = f.routes.get('/statusline/api/antigravity-quota')
  const first = (await call(route, {})).value
  assert.equal(first.ok, true)
  assert.equal(first.data.windows[0].usedPercent, 10)
  assert.equal(magpieCalls, 1)

  const cached = (await call(route, {})).value
  assert.equal(cached.data.windows[0].usedPercent, 10)
  assert.equal(magpieCalls, 1)

  const forced = (await call(route, { force: true })).value
  assert.equal(forced.ok, true)
  assert.equal(forced.data.windows[0].usedPercent, 55)
  assert.equal(magpieCalls, 2)
})
