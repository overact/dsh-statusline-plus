import { createRequire } from 'node:module'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)

const LOOPBACK_NO_PROXY = ['localhost', '127.0.0.1', '::1', '[::1]']
const OCTET = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)'
const LOOPBACK_IPV4 = new RegExp(`^127\\.${OCTET}\\.${OCTET}\\.${OCTET}$`)
const kProxyAgent = Symbol('statusline.quotaProxyAgent')
const kCleanupWrapped = Symbol('statusline.quotaProxyCleanupWrapped')

let cachedHostProxyRouteFor = null
let hostProxyRoutePromise = null

function isLoopbackHost(hostname) {
  const host = String(hostname || '').replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  if (host === '::1' || host === '::' || host === '0.0.0.0') return true
  const mappedHigh = /^::ffff:([0-9a-f]{1,4}):[0-9a-f]{1,4}$/.exec(host)?.[1]
  if (mappedHigh !== undefined) return Number.parseInt(mappedHigh, 16) >>> 8 === 127
  return LOOPBACK_IPV4.test(host.startsWith('::ffff:') ? host.slice(7) : host)
}

function readProxyEnvUrl(env, lower) {
  for (const name of [lower, lower.toUpperCase()]) {
    const raw = typeof env?.[name] === 'string' ? env[name].trim() : ''
    if (!raw) continue
    try {
      const parsed = new URL(raw)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return raw
    } catch { /* ignore invalid proxy URL */ }
  }
  return undefined
}

function readNoProxyEnv(env) {
  for (const name of ['no_proxy', 'NO_PROXY']) {
    if (typeof env?.[name] === 'string') return env[name]
  }
  return ''
}

function mergeLoopbackNoProxy(noProxy) {
  const entries = String(noProxy || '').split(/[,\s]+/).map(entry => entry.trim()).filter(Boolean)
  if (entries.includes('*')) return '*'
  const present = new Set(entries.map(entry => entry.toLowerCase()))
  return [...entries, ...LOOPBACK_NO_PROXY.filter(entry => !present.has(entry))].join(',')
}

function resolveHostProxyEntry() {
  const origins = process.env.DSH_PACKAGE_DIR ? [join(process.env.DSH_PACKAGE_DIR, 'package.json')]
    : [process.argv[1] && resolve(process.argv[1])].filter(Boolean)
  if (!process.env.DSH_PACKAGE_DIR) {
    try { origins.push(fileURLToPath(import.meta.resolve('@deepseek-ai/dsh/package.json'))) } catch { /* not resolvable */ }
  }
  for (const origin of origins) {
    try {
      const host = createRequire(origin)
      try {
        return host.resolve('@deepseek-ai/dsh-http-proxy')
      } catch { /* try nested directory lookup */ }
      const root = (host.resolve.paths('@deepseek-ai/dsh-http-proxy') || [])
        .map(base => join(base, '@deepseek-ai/dsh-http-proxy'))
        .find(base => existsSync(join(base, 'package.json')))
      if (!root) continue
      const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
      const rel = manifest.exports?.['.']?.import || manifest.exports?.['.']?.default
        || (typeof manifest.exports?.['.'] === 'string' ? manifest.exports['.'] : null)
        || manifest.main || 'lib/index.js'
      const candidate = join(root, rel)
      if (existsSync(candidate)) return candidate
    } catch { /* continue to next origin */ }
  }
  return null
}

/**
 * Lazily resolve the Host's `@deepseek-ai/dsh-http-proxy` module from the
 * running DSH package tree (matching `loadPricingCatalog` origin precedence)
 * and cache its `proxyRouteFor` function. Returns `null` on older Hosts.
 */
function loadHostProxyRouteFor() {
  if (hostProxyRoutePromise) return hostProxyRoutePromise
  hostProxyRoutePromise = (async () => {
    try {
      const entry = resolveHostProxyEntry()
      if (!entry) return null
      const mod = await import(pathToFileURL(realpathSync(entry)).href)
      cachedHostProxyRouteFor = typeof mod?.proxyRouteFor === 'function' ? mod.proxyRouteFor : null
      return cachedHostProxyRouteFor
    } catch {
      cachedHostProxyRouteFor = null
      return null
    }
  })()
  return hostProxyRoutePromise
}

function attachProxyCleanup(directDispatcher) {
  if (directDispatcher[kCleanupWrapped]) return
  directDispatcher[kCleanupWrapped] = true
  for (const method of ['destroy', 'close']) {
    const original = directDispatcher[method]
    if (typeof original !== 'function') continue
    directDispatcher[method] = function (...args) {
      const proxyAgent = this[kProxyAgent]
      this[kProxyAgent] = undefined
      const hasCallback = typeof args[args.length - 1] === 'function'
      const shouldCleanProxy = proxyAgent && typeof proxyAgent[method] === 'function'
        && (method === 'destroy' ? !proxyAgent.destroyed : !proxyAgent.closed && !proxyAgent.destroyed)
      if (hasCallback) {
        const directResult = original.apply(this, args)
        if (shouldCleanProxy) Promise.resolve(proxyAgent[method]()).catch(() => {})
        return directResult
      }
      const directPromise = original.apply(this, args)
      if (shouldCleanProxy) {
        return Promise.all([directPromise, proxyAgent[method](...args)]).then(([result]) => result)
      }
      return directPromise
    }
  }
}

/**
 * Pick the dispatcher for one outbound quota request:
 * - Always bypass proxies for loopback hosts (e.g. local Magpie).
 * - Tier 1 (DSH 0.3.0+): defer to Host `proxyRouteFor(parsed)`. Never destroy
 *   the Host's shared dispatcher on plugin unload.
 * - Tier 2 (older DSH 0.2.x without `proxyRouteFor`): lazily attach one
 *   `EnvHttpProxyAgent` to `directDispatcher` when proxy env vars are set.
 * - Tier 3 (direct): return `directDispatcher`.
 */
function selectQuotaDispatcher(url, directDispatcher, options = {}) {
  if (!directDispatcher || directDispatcher.destroyed || directDispatcher.closed) return directDispatcher
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    return directDispatcher
  }
  if (isLoopbackHost(parsed.hostname)) return directDispatcher

  const routeFor = options.proxyRouteFor !== undefined ? options.proxyRouteFor : cachedHostProxyRouteFor
  if (typeof routeFor === 'function') {
    try {
      const route = routeFor(parsed)
      if (route?.proxied === true && route.dispatcher) return route.dispatcher
    } catch { /* fall through to direct */ }
    return directDispatcher
  }

  const env = options.env || process.env
  const httpProxy = readProxyEnvUrl(env, 'http_proxy')
  const httpsProxy = readProxyEnvUrl(env, 'https_proxy')
  if (!httpProxy && !httpsProxy) return directDispatcher

  if (!directDispatcher[kProxyAgent]) {
    const { EnvHttpProxyAgent } = require('undici')
    const agent = new EnvHttpProxyAgent({
      httpProxy: httpProxy || '',
      httpsProxy: httpsProxy || '',
      noProxy: mergeLoopbackNoProxy(readNoProxyEnv(env)),
      proxyTls: { timeout: 15000 },
      requestTls: {
        autoSelectFamily: true,
        autoSelectFamilyAttemptTimeout: 5000,
        timeout: 15000,
      },
      connect: {
        autoSelectFamily: true,
        autoSelectFamilyAttemptTimeout: 5000,
        timeout: 15000,
      },
    })
    directDispatcher[kProxyAgent] = agent
    attachProxyCleanup(directDispatcher)
  }
  return directDispatcher[kProxyAgent]
}

// Scope this to the plugin: never change Node defaults or the global dispatcher.
// The caller's AbortSignal still owns the complete request deadline.
function createQuotaDispatcher() {
  void loadHostProxyRouteFor()
  const { Agent } = require('undici')
  return new Agent({
    autoSelectFamily: true,
    autoSelectFamilyAttemptTimeout: 5000,
    connectTimeout: 15000,
  })
}

export { createQuotaDispatcher, loadHostProxyRouteFor, selectQuotaDispatcher, isLoopbackHost }
