'use strict'
/**
 * Magpie gateway quota source: the subscriptions magpie already keeps fresh.
 *
 * magpie serves `/v1/magpie/quotas` on its local gateway and refreshes every
 * account it manages. When CPA is no longer running (or its saved access
 * tokens have gone stale), that endpoint is the only place with live numbers;
 * the CPA files under ~/.cli-proxy-api stop being refreshed.
 */
import { fetchQuotaJson, providerError, providerErrorCode, quotaNetworkDetails } from './quota-http.js'
import { antigravityStatus, antigravityWindows, quotaWindow, secondsUntil } from './quota-window.js'

const DEFAULT_MAGPIE_URL = 'http://127.0.0.1:3425'

// The gateway lives on loopback, so a stopped magpie refuses the connection
// immediately. The deadline only covers a busy gateway: the first Antigravity
// read after a restart refreshes three accounts and has been observed taking
// over 3 s, longer than the previous 2.5 s cap (a timeout there used to fall
// through to a stale CPA mirror and surface as an auth failure).
const MAGPIE_TIMEOUT_MS = 8000

function magpieBase() {
  return String(process.env.MAGPIE_GATEWAY_URL || DEFAULT_MAGPIE_URL).replace(/\/+$/, '')
}

// Every subscription reads the same response. The plugin passes a shared reader
// so one refresh of several chips is one request to a possibly busy gateway.
function fetchMagpieQuotas(config, signal, dispatcher) {
  return config && config.readMagpie ? config.readMagpie(signal) : requestMagpieQuotas(signal, dispatcher)
}

async function requestMagpieQuotas(signal, dispatcher) {
  try {
    const { ok, status, json } = await fetchQuotaJson(magpieBase() + '/v1/magpie/quotas', {
      method: 'GET', headers: { Accept: 'application/json' },
      source: 'magpie', dispatcher, signal, timeoutMs: MAGPIE_TIMEOUT_MS,
    })
    if (!ok) throw providerError(providerErrorCode(status))
    if (!json || !Array.isArray(json.data)) throw providerError('invalid-response')
    return json.data
  } catch (error) {
    if (error && error.code) throw error
    // Refused means Magpie is not running here, the same as not having it. Any
    // other failure may be a busy gateway, which is worth retrying.
    if (quotaNetworkDetails(error).codes.includes('ECONNREFUSED')) throw providerError('no-credential')
    throw providerError('network')
  }
}

function percent(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return null
  return Math.max(0, Math.min(100, n))
}

// magpie window names are localized ("Gemini · 7 days", "Claude & GPT · 5 hours").
// Match on the two facts that matter: which pool, and whether it resets in 5h or 7d.
function windowKind(name) {
  const label = String(name || '')
  const pool = /gemini/i.test(label) ? 'gemini' : /claude|gpt|third/i.test(label) ? 'third' : null
  const period = /5\s*hour|5h/i.test(label) ? '5h' : /7\s*day|week|7d/i.test(label) ? 'weekly' : null
  return pool && period ? { pool, period } : null
}

/** Pure: map magpie's antigravity rows onto the statusline's account shape.
 * Magpie reports the local agy CLI as `agy-cli`; it is the same subscription. */
function parseMagpieAntigravity(rows, now) {
  const accounts = []
  let unnamed = 0
  for (const row of Array.isArray(rows) ? rows : []) {
    const provider = row && typeof row.provider === 'string' ? row.provider.toLowerCase() : ''
    if (!row || row.error || (provider !== 'antigravity' && provider !== 'agy-cli')) continue
    const entries = []
    for (const win of Array.isArray(row.windows) ? row.windows : []) {
      const kind = windowKind(win && win.name)
      const used = percent(win && win.used)
      if (kind && used !== null) entries.push({ ...kind, used, resetInSec: secondsUntil(win.resetsAt, now) })
    }
    const windows = antigravityWindows(entries)
    if (!windows.length) continue
    const fileName = row.user ? 'magpie:' + row.user : (++unnamed === 1 ? 'magpie' : 'magpie#' + unnamed)
    accounts.push({ fetchedAt: now, email: row.user || undefined, fileName,
      priority: 0, windows, status: antigravityStatus(windows) })
  }
  if (!accounts.length) return null
  const selected = accounts.find(a => a.status === 'available') || accounts[0]
  return { ...selected, style: 'windows', chipWindows: 2, selectedFileName: selected.fileName, accounts }
}

function windowMinutes(name) {
  const match = /(\d+(?:\.\d+)?)\s*(hour|day|week)/i.exec(String(name || ''))
  if (!match) return undefined
  const unit = match[2].toLowerCase()
  return Math.round(Number(match[1]) * (unit === 'hour' ? 60 : unit === 'day' ? 1440 : 10080))
}

/** Pure: magpie's codex row, shortest window first. A known length is named locally. */
function parseMagpieCodex(rows, now) {
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || row.error || typeof row.provider !== 'string' || row.provider.toLowerCase() !== 'codex') continue
    const windows = rowWindows(row, now)
      .map(({ label, short, ...win }) => win.minutes === undefined ? { label, short, ...win } : win)
      .sort((left, right) => (left.minutes ?? Number.MAX_SAFE_INTEGER) - (right.minutes ?? Number.MAX_SAFE_INTEGER))
    if (!windows.length) continue
    return { style: 'windows', chipWindows: 2, windows, fetchedAt: now,
      ...(row.plan !== undefined && row.plan !== null ? { plan: String(row.plan) } : {}) }
  }
  return null
}

const MAX_SUBSCRIPTION_WINDOWS = 12

// "Gemini · 5 hours" stays readable in the panel; a chip only has room for "5h".
// A name without a duration ("Total credits") keeps its words instead of being
// cut mid-word at ten characters.
function shortWindowLabel(name) {
  const label = String(name || '').trim()
  const match = /(\d+(?:\.\d+)?)\s*(hour|day|week)/i.exec(label)
  if (match) return match[1] + match[2][0].toLowerCase()
  if (label.length <= 18) return label
  const cut = label.slice(0, 18)
  const space = cut.lastIndexOf(' ')
  return (space >= 8 ? cut.slice(0, space) : cut).trim()
}

// A credit pool reported as parts plus a total ("Credits", "Extra credits",
// "Total credits"): the total is the usable pool. Its limit is the sum of its
// siblings' limits, which is the one signal a provider-neutral reader can use.
// Returns the index of that window, or -1.
function creditAggregate(windows) {
  const sized = []
  windows.forEach((win, index) => {
    const limit = Number(win && win.limit)
    if (Number.isFinite(limit) && limit > 0) sized.push({ limit, index })
  })
  if (sized.length < 3) return -1
  const close = (sum, target) => Math.abs(sum - target) <= Math.max(0.5, target * 0.01)
  for (const candidate of sized) {
    const others = sized.filter(item => item !== candidate)
    for (let a = 0; a < others.length; a++) {
      for (let b = a + 1; b < others.length; b++) {
        if (close(others[a].limit + others[b].limit, candidate.limit)) return candidate.index
        for (let c = b + 1; c < others.length; c++) {
          if (close(others[a].limit + others[b].limit + others[c].limit, candidate.limit)) return candidate.index
        }
      }
    }
  }
  return -1
}

// Order a row's windows so a detected total leads, and report whether it did.
// The components stay in the list for the details panel; only the chip is
// narrowed to the total, because "Credits 100%" beside "Extra credits 24%"
// reads as exhausted while the pool still has credits.
function orderedWindows(row) {
  const windows = (Array.isArray(row && row.windows) ? row.windows : []).slice(0, MAX_SUBSCRIPTION_WINDOWS)
  const aggregate = creditAggregate(windows)
  if (aggregate < 0) return { windows, aggregate: false }
  return { windows: [windows[aggregate], ...windows.filter((_, index) => index !== aggregate)], aggregate: true }
}

function rowWindows(row, now) {
  const out = []
  for (const win of Array.isArray(row && row.windows) ? row.windows : []) {
    const used = percent(win && win.used)
    if (used === null) continue
    const minutes = windowMinutes(win.name)
    out.push(quotaWindow({ label: String(win.name || '').slice(0, 60), short: shortWindowLabel(win.name), ...(minutes === undefined ? {} : { minutes }) },
      used, secondsUntil(win.resetsAt, now)))
    if (out.length >= MAX_SUBSCRIPTION_WINDOWS) break
  }
  // A provider may list its weekly window first. Read the shorter 5-hour
  // window first and leave the weekly one after the other windows, so the
  // panel and chip agree on a useful order.
  const rank = win => win.minutes === 300 ? 0 : win.minutes === 10080 ? 2 : 1
  return out.sort((a, b) => rank(a) - rank(b))
}

// A subscription's two model groups use the same 5-hour/weekly names as
// Antigravity. Recognize the shape from the window names alone, so an alias
// Magpie reports but this plugin does not know still gets the readable local
// labels ("5 hours", "this week", "third-party ...") instead of raw service
// names. Mixed or unrelated windows keep their original names.
function accountWindows(row, ordered, now) {
  const entries = []
  let measured = 0
  for (const win of ordered.windows) {
    const used = percent(win && win.used)
    if (used === null) continue
    measured++
    const kind = windowKind(win && win.name)
    if (!kind) continue
    entries.push({ ...kind, used, resetInSec: secondsUntil(win.resetsAt, now) })
  }
  if (measured > 0 && entries.length === measured) {
    const windows = antigravityWindows(entries)
    if (windows.length) return windows
  }
  return rowWindows({ windows: ordered.windows }, now)
}

function accountFileName(id, index) {
  return 'magpie:' + id + ':' + (index + 1)
}

function accountIdentity(id, row, index) {
  const user = typeof row.user === 'string' ? row.user.trim() : ''
  const priority = typeof row.priority === 'number' ? row.priority
    : typeof row.priority === 'string' && row.priority.trim() ? Number(row.priority) : NaN
  return {
    fileName: accountFileName(id, index),
    ...(user ? { email: user } : { accountLabel: id }),
    ...(Number.isFinite(priority) ? { priority } : {}),
  }
}

/**
 * Pure: every subscription this user's Magpie reports, whatever it is called.
 * The list differs per user, so no provider name is assumed here. A row Magpie
 * could not read (an `error`, or no measured window) is not shown as a quota.
 * Several accounts of one provider keep their own windows; the chip and the
 * headline use the first account with quota left, while the details panel can
 * show every account.
 */
function parseMagpieSubscriptions(rows, now) {
  const groups = new Map()
  for (const row of Array.isArray(rows) ? rows : []) {
    const id = row && typeof row.provider === 'string' ? row.provider.trim().toLowerCase() : ''
    if (!id || row.error) continue
    const ordered = orderedWindows(row)
    const windows = accountWindows(row, ordered, now)
    if (!windows.length) continue
    if (!groups.has(id)) groups.set(id, [])
    groups.get(id).push({ row, windows, chipWindows: ordered.aggregate ? 1 : 2 })
  }
  return [...groups].map(([id, entries]) => {
    const selected = entries.find(item => item.windows.every(win => !win.exhausted)) || entries[0]
    const result = {
      id, style: 'windows', label: typeof selected.row.name === 'string' && selected.row.name.trim() ? selected.row.name.trim().slice(0, 40) : id,
      ...(typeof selected.row.plan === 'string' && selected.row.plan ? { plan: selected.row.plan.slice(0, 60) } : {}),
      accountCount: entries.length, windows: selected.windows, chipWindows: selected.chipWindows, fetchedAt: now,
    }
    if (entries.length > 1) {
      const accounts = entries.map((item, index) => ({
        ...accountIdentity(id, item.row, index), windows: item.windows, fetchedAt: now,
        status: item.windows.every(win => !win.exhausted) ? 'available' : 'exhausted',
      }))
      result.accounts = accounts
      result.selectedFileName = accounts[entries.indexOf(selected)].fileName
    }
    return result
  })
}

// A hint may be a model namespace (`workbuddy`) for a provider `workbuddy-ai`, or
// the reverse. An exact name always wins over a prefix.
function matchMagpieSubscription(list, hints) {
  const names = hints.map(hint => String(hint || '').trim().toLowerCase()).filter(Boolean)
  return list.find(item => names.includes(item.id)) ||
    list.find(item => names.some(name => item.id.startsWith(name + '-') || name.startsWith(item.id + '-'))) || null
}

async function fetchMagpieSubscriptions(config, signal, dispatcher) {
  return parseMagpieSubscriptions(await fetchMagpieQuotas(config, signal, dispatcher), Date.now())
}

// The Magpie step of a subscription's reading order. `pick` maps the rows to this
// subscription's result, or null when Magpie does not have it.
function magpieTier(config, pick, signal, dispatcher) {
  return { id: 'magpie', tool: true, read: async () => {
    const hit = pick(await fetchMagpieQuotas(config, signal, dispatcher), Date.now())
    if (!hit) throw providerError('no-credential')
    return hit
  } }
}

function pickMagpieSubscription(hints) {
  return (rows, now) => matchMagpieSubscription(parseMagpieSubscriptions(rows, now), hints)
}

export {
  DEFAULT_MAGPIE_URL,
  magpieBase,
  fetchMagpieQuotas,
  fetchMagpieSubscriptions,
  parseMagpieSubscriptions,
  matchMagpieSubscription,
  magpieTier,
  pickMagpieSubscription,
  requestMagpieQuotas,
  parseMagpieAntigravity,
  parseMagpieCodex,
  windowKind,
  windowMinutes,
}
