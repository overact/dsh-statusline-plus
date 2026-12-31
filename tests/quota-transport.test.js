'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const net = require('node:net')
const http = require('node:http')
const { getGlobalDispatcher, EnvHttpProxyAgent } = require('undici')
const { createQuotaDispatcher, selectQuotaDispatcher } = require('../lib/quota-transport.js')

test('quota dispatcher applies its local connection window, reuses connections and honors cancellation', async t => {
  const defaults = [net.getDefaultAutoSelectFamily(), net.getDefaultAutoSelectFamilyAttemptTimeout(), getGlobalDispatcher()]
  const parallel = []
  const agent = createQuotaDispatcher(), server = http.createServer((req, res) => {
    if (req.url === '/parallel') {
      parallel.push(res)
      if (parallel.length === 3) parallel.forEach(response => response.end('{"ok":true}'))
    } else if (req.url !== '/pending') { res.setHeader('content-type', 'application/json'); res.end('{"ok":true}') }
  })
  const connections = [], originalConnect = net.connect
  t.mock.method(net, 'connect', function (options, ...args) {
    if (Number(options.port) === server.address()?.port) connections.push(options)
    return originalConnect.call(this, options, ...args)
  })
  t.after(async () => { await agent.destroy(); await new Promise(resolve => server.close(resolve)) })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = 'http://127.0.0.1:' + server.address().port
  for (let i = 0; i < 3; i++) {
    const response = await fetch(url, { dispatcher: agent })
    assert.deepEqual(await response.json(), { ok: true })
  }
  assert.ok(connections.length > 0 && connections.length < 3, 'three sequential requests reuse connections')
  assert.ok(connections.every(options => options.autoSelectFamily && options.autoSelectFamilyAttemptTimeout === 5000),
    'actual Node socket calls receive the plugin connection window')
  assert.deepEqual([net.getDefaultAutoSelectFamily(), net.getDefaultAutoSelectFamilyAttemptTimeout(), getGlobalDispatcher()], defaults,
    'the Host defaults and global dispatcher are untouched')
  const responses = await Promise.all(Array.from({ length: 3 }, () => fetch(url + '/parallel', {
    dispatcher: agent, signal: AbortSignal.timeout(1000),
  }).then(response => response.json())))
  assert.equal(responses.length, 3, 'the existing three-account fanout is not serialized by the connection pool')
  await assert.rejects(fetch(url + '/pending', { dispatcher: agent, signal: AbortSignal.timeout(30) }), { name: 'TimeoutError' })
  await agent.destroy()
  assert.equal(agent.destroyed, true)
  await assert.rejects(fetch(url, { dispatcher: agent }), 'a disposed plugin cannot open another connection')
})

test('fetchQuotaJson returns error bodies, reads non-JSON as null and keeps cancellation an error', async t => {
  const { fetchQuotaJson } = require('../lib/quota-http.js')
  const agent = createQuotaDispatcher()
  const server = http.createServer((req, res) => {
    if (req.url === '/hang') return
    if (req.url === '/text') { res.statusCode = 200; return res.end('not json') }
    res.statusCode = 401; res.setHeader('content-type', 'application/json'); res.end('{"error":"expired"}')
  })
  t.after(async () => { await agent.destroy(); await new Promise(resolve => server.close(resolve)) })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = 'http://127.0.0.1:' + server.address().port
  t.mock.method(console, 'warn', () => {})
  const options = { source: 'test', dispatcher: agent, timeoutMs: 2000 }
  assert.deepEqual(await fetchQuotaJson(url + '/denied', options), { status: 401, ok: false, json: { error: 'expired' } },
    'an error status is read too, so its body never waits for GC')
  assert.deepEqual(await fetchQuotaJson(url + '/text', options), { status: 200, ok: true, json: null })
  const controller = new AbortController()
  const pending = fetchQuotaJson(url + '/hang', { ...options, signal: controller.signal })
  setTimeout(() => controller.abort(new Error('request-cancelled')), 20)
  await assert.rejects(pending, /request-cancelled/, 'cancellation is never mistaken for a bad body')
  await assert.rejects(fetchQuotaJson(url + '/hang', { ...options, timeoutMs: 30 }), err => err.code === 'timeout' && err.message === 'timeout')
})

test('selectQuotaDispatcher defers to Host proxyRouteFor without owning its dispatcher', async t => {
  const direct = createQuotaDispatcher()
  let hostDestroyed = false
  const hostDispatcher = {
    destroyed: false,
    destroy() { hostDestroyed = true },
    close() { hostDestroyed = true },
  }
  const seen = []
  const proxyRouteFor = url => {
    seen.push(url.href)
    return { proxied: true, proxy: 'http://127.0.0.1:7890', dispatcher: hostDispatcher }
  }
  assert.equal(selectQuotaDispatcher('https://api.example.com/usage', direct, { proxyRouteFor }), hostDispatcher)
  assert.deepEqual(seen, ['https://api.example.com/usage'])
  assert.equal(selectQuotaDispatcher('https://api.example.com/direct', direct, {
    proxyRouteFor: () => ({ proxied: false }),
    env: { HTTPS_PROXY: 'http://127.0.0.1:7890' },
  }), direct, 'Host direct decision is authoritative over env fallback')
  assert.equal(selectQuotaDispatcher('not a url', direct, { proxyRouteFor }), direct)
  await direct.destroy()
  assert.equal(direct.destroyed, true)
  assert.equal(hostDestroyed, false, 'disposing the plugin never destroys the Host shared dispatcher')
})

test('selectQuotaDispatcher bypasses proxies for loopback hosts', async t => {
  const direct = createQuotaDispatcher()
  t.after(() => direct.destroy())
  const hostDispatcher = { proxied: true }
  const proxyRouteFor = () => { throw new Error('proxyRouteFor must not be called for loopback') }
  const env = { HTTP_PROXY: 'http://127.0.0.1:7890', HTTPS_PROXY: 'http://127.0.0.1:7890' }
  for (const url of [
    'http://127.0.0.1:3425/v1/usage',
    'http://localhost:3425/v1/usage',
    'http://[::1]:3425/v1/usage',
    'http://127.0.0.2:3425/v1/usage',
  ]) {
    assert.equal(selectQuotaDispatcher(url, direct, { proxyRouteFor, env }), direct, url)
  }
  // Confirm non-loopback still picks the Host dispatcher.
  assert.equal(
    selectQuotaDispatcher('https://api.openai.com/v1/usage', direct, {
      proxyRouteFor: () => ({ proxied: true, dispatcher: hostDispatcher }),
      env,
    }),
    hostDispatcher,
  )
})

test('selectQuotaDispatcher falls back to EnvHttpProxyAgent when proxyRouteFor is absent and destroys it on teardown', async t => {
  const direct = createQuotaDispatcher()
  const env = { HTTPS_PROXY: 'http://127.0.0.1:7890' }
  const first = selectQuotaDispatcher('https://api.example.com/a', direct, { proxyRouteFor: null, env })
  const second = selectQuotaDispatcher('https://api.example.com/b', direct, { proxyRouteFor: null, env })
  assert.ok(first instanceof EnvHttpProxyAgent, 'returns an EnvHttpProxyAgent for proxied HTTPS requests')
  assert.equal(first, second, 'reuses one cached EnvHttpProxyAgent per direct dispatcher')
  assert.equal(first.destroyed, false)
  assert.equal(selectQuotaDispatcher('https://api.example.com/c', direct, {
    proxyRouteFor: null,
    env: { HTTPS_PROXY: 'socks5://127.0.0.1:1080' },
  }), direct, 'unsupported proxy schemes fall back to direct instead of a stale agent')

  const socksDirect = createQuotaDispatcher()
  t.after(() => socksDirect.destroy())
  assert.equal(selectQuotaDispatcher('https://api.example.com/d', socksDirect, {
    proxyRouteFor: null,
    env: { HTTPS_PROXY: 'socks5://127.0.0.1:1080' },
  }), socksDirect, 'unsupported proxy schemes stay direct')

  await direct.destroy()
  assert.equal(direct.destroyed, true)
  assert.equal(first.destroyed, true, 'destroying direct dispatcher also destroys the fallback proxy agent')
})
