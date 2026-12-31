'use strict'
/** Declarative quota sources (providers[]) and the OpenCode Go usage endpoint. */
import { parseDeepSeekBalance, parseKimiWindows, parseZaiWindows } from './provider-presets.js'
import { toFiniteNumber } from './config.js'
import { fetchQuotaJson, providerError, providerErrorCode, readUsageKey } from './quota-http.js'
import { magpieTier, pickMagpieSubscription } from './quota-magpie.js'
import { quotaPinOf, readInOrder } from './quota-order.js'
import { fetchDeepseekAccountBalance } from './quota-deepseek-account.js'
import { quotaWindow, secondsUntil } from './quota-window.js'

function pickPath(value, dottedPath) {
  if (typeof dottedPath !== 'string' || dottedPath.length === 0) return undefined
  let cursor = value
  for (const segment of dottedPath.split('.')) {
    if (cursor === null || typeof cursor !== 'object' || !Object.hasOwn(cursor, segment)) return undefined
    cursor = cursor[segment]
  }
  return cursor
}

// 纯函数：按端点的 parse 声明把 JSON 响应归一化成 balance 视图。
// remaining/limit/used 三者缺其一时按剩余两个推导；全缺则 null（交给下一个端点）。
function providerBalanceFromParse(json, parse) {
  const p = parse && typeof parse === 'object' ? parse : {}
  if (p.mode === 'deepseek-balance') return parseDeepSeekBalance(json)
  if (p.mode === 'openrouter-credits') {
    // 预充值钱包语义：total_credits 是累计充值而非"上限"，remaining 即钱包余额。
    // 不把累计充值伪装成 limit，避免客户端画出误导性的比例条。
    const total = toFiniteNumber(pickPath(json, 'data.total_credits'))
    const used = toFiniteNumber(pickPath(json, 'data.total_usage'))
    if (total === undefined || used === undefined) return null
    return { currency: 'USD', remaining: total - used, limit: undefined, used }
  }
  const remainingRaw = toFiniteNumber(pickPath(json, p.remainingPath))
  const limit = toFiniteNumber(pickPath(json, p.limitPath))
  let used = toFiniteNumber(pickPath(json, p.usedPath))
  if (used === undefined && limit !== undefined && remainingRaw !== undefined) used = limit - remainingRaw
  let remaining = remainingRaw
  if (remaining === undefined && limit !== undefined && used !== undefined) remaining = limit - used
  if (remaining === undefined && used === undefined) return null
  return {
    currency: typeof p.currency === 'string' && p.currency ? p.currency : null,
    remaining,
    limit,
    used,
  }
}

function providerWindowsFromParse(json, windows) {
  if (!Array.isArray(windows) || !windows.length) return null
  const out = []
  for (const win of windows) {
    const usedPercent = toFiniteNumber(pickPath(json, win.usedPercentPath))
    if (usedPercent === undefined || usedPercent < 0 || usedPercent > 100) continue
    const item = { label: win.label, usedPercent }
    const resetInSec = win.resetInSecPath ? toFiniteNumber(pickPath(json, win.resetInSecPath)) : undefined
    if (resetInSec !== undefined) item.resetInSec = Math.max(0, Math.round(resetInSec))
    out.push(item)
  }
  return out.length ? out : null
}

// `options.modelProvider` is the live session's billing provider. DeepSeek models
// served by the signed-in Platform account (`deepseek-account`) have no API key;
// they read the Host account service instead of `/user/balance`, so the two
// billing route types never borrow each other's credential or balance.
async function fetchProviderQuota(credentials, config, id, signal, dispatcher, options = {}) {
  const def = (config.providers || []).find(p => p.id === id && p.enabled !== false)
  if (!def) throw providerError('not-found')
  if (def.id === 'deepseek' && options.modelProvider === 'deepseek-account') {
    const balance = await fetchDeepseekAccountBalance(options.account, options.client)
    return {
      ...balance,
      label: def.label,
      ...(def.redBelow !== undefined ? { redBelow: def.redBelow } : {}),
      fetchedAt: Date.now(),
    }
  }
  // A subscription follows the shared order; a wallet balance has only its own API.
  const direct = () => fetchProviderDirect(credentials, config, def, signal, dispatcher)
  if (def.style !== 'windows') return direct()
  return readInOrder([
    magpieTier(config, pickMagpieSubscription([def.id, ...(def.match?.providerExact || [])]), signal, dispatcher),
    { id: 'direct', read: direct },
  ], quotaPinOf(config, def.id), signal)
}

async function fetchProviderDirect(credentials, config, def, signal, dispatcher) {
  const key = await readUsageKey(credentials, def.apiKeyEnv)
  if (!key) throw providerError('no-credential')
  // 逐端点回退：2xx 即解析返回；401/403/429/5xx 或解析失败都换下一个端点。
  // 最终返回最相关的错误码（rate-limit > auth > invalid-response > network），
  // 与 codex/antigravity 路由相同的稳定短码约定。
  let lastError = 'network'
  let sawAuth = false
  let sawInvalid = false
  for (const endpoint of def.endpoints) {
    try {
      const { ok, status, json } = await fetchQuotaJson(endpoint.url, {
        headers: { authorization: endpoint.auth === 'raw' ? key : 'Bearer ' + key, accept: 'application/json' },
        // 禁止跟随重定向：带 Bearer key 的请求不允许被 302 转送到其他主机
        redirect: 'manual',
        source: 'provider', dispatcher, signal, timeoutMs: config.fetchTimeoutMs,
      })
      if (!ok) {
        const code = providerErrorCode(status)
        if (code === 'auth') sawAuth = true
        if (code === 'rate-limit') throw providerError('rate-limit')
        lastError = code
        continue
      }
      if (json === null) { sawInvalid = true; lastError = 'invalid-response'; continue }
      // Some gateways return HTTP 200 with a business-level auth error.
      if (endpoint.parse?.mode === 'zai-quota' && (json?.success === false || json?.code !== undefined && String(json.code) !== '200')) {
        const code = providerErrorCode(Number(json?.code))
        if (code === 'auth') sawAuth = true
        if (code === 'rate-limit') throw providerError(code)
        if (code === 'network') { sawInvalid = true; lastError = 'invalid-response' }
        else lastError = code
        continue
      }
      if (def.style === 'windows') {
        const mode = endpoint.parse?.mode
        const windows = mode === 'kimi-usage' ? parseKimiWindows(json) : mode === 'zai-quota' ? parseZaiWindows(json)
          : providerWindowsFromParse(json, endpoint.parse && endpoint.parse.windows)
        if (!windows) { sawInvalid = true; lastError = 'invalid-response'; continue }
        return { style: 'windows', label: def.label, windows, fetchedAt: Date.now() }
      }
      const balance = providerBalanceFromParse(json, endpoint.parse)
      if (!balance) { sawInvalid = true; lastError = 'invalid-response'; continue }
      const result = { style: 'balance', label: def.label, ...balance, fetchedAt: Date.now() }
      if (def.redBelow !== undefined) result.redBelow = def.redBelow
      return result
    } catch (e) {
      if (e.message === 'rate-limit') throw e
      signal?.throwIfAborted()
      const isTimeout = e && (e.code === 'timeout' || e.message === 'timeout')
      if (!sawInvalid) lastError = isTimeout ? 'timeout' : 'network'
    }
  }
  if (sawAuth) throw providerError('auth')
  if (sawInvalid) throw providerError('invalid-response')
  throw providerError(lastError)
}

// The settings test button checks the configured key, so it skips the order.
function fetchOpenCodeQuota(credentials, config, signal, dispatcher, directOnly) {
  const direct = { id: 'direct', read: () => fetchUsage(credentials, config, signal, dispatcher) }
  if (directOnly) return readInOrder([direct], null)
  return readInOrder([magpieTier(config, pickMagpieSubscription(['opencode', 'opencode-go']), signal, dispatcher), direct], quotaPinOf(config, 'opencode'), signal)
}

const OPENCODE_WINDOWS = [['rolling', 300, '5h'], ['weekly', 10080, '7d'], ['monthly', 43200, '30d']]

/** Pure: a missing or out-of-range percentage is an unmeasured window, not 0%. */
function parseOpenCodeUsage(usage, now) {
  const windows = []
  for (const [id, minutes, short] of OPENCODE_WINDOWS) {
    const win = usage[id]
    const used = win && (win.percent !== undefined ? win.percent : win.usagePercent)
    if (typeof used !== 'number' || !Number.isFinite(used) || used < 0 || used > 100) continue
    const resetInSec = Math.max(0, Math.round(Number(win.resetInSec) || 0))
    windows.push(quotaWindow({ id, minutes, short }, used, resetInSec || secondsUntil(win.resetsAt, now)))
  }
  return windows
}

async function fetchUsage(credentials, config, signal, dispatcher) {
  const key = await readUsageKey(credentials, config.apiKeyEnv)
  if (!key) throw new Error('no-credential')
  try {
    const { ok, status, json: payload } = await fetchQuotaJson(config.usageUrl, {
      headers: { authorization: 'Bearer ' + key },
      redirect: 'manual',
      source: 'opencode', dispatcher, signal, timeoutMs: config.fetchTimeoutMs,
    })
    if (!ok) throw new Error(providerErrorCode(status))
    const usage = payload && payload.usage
    if (!usage || typeof usage !== 'object') throw new Error('invalid-response')
    const now = Date.now()
    return { style: 'windows', fetchedAt: now, windows: parseOpenCodeUsage(usage, now) }
  } catch (e) {
    if (e && ['no-credential', 'auth', 'rate-limit', 'invalid-response', 'timeout'].includes(e.message)) throw e
    if (e && e.name === 'AbortError' && !signal?.aborted) throw new Error('timeout')
    throw new Error('network')
  }
}

export { pickPath, providerBalanceFromParse, providerWindowsFromParse, parseOpenCodeUsage, fetchProviderQuota, fetchOpenCodeQuota }
