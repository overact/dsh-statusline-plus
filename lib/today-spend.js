'use strict'
// Today's spend across every session, Host side.
//
// The per-session projection answers "what has this conversation cost". This
// answers "what has today cost", which cannot be derived from it: the projection
// keeps no day bucket, and re-deriving one would invalidate every stored row.
//
// Cost is bounded instead. A session's log is append-only, so a log whose file
// was not touched since local midnight contains no event from today; only the
// touched ones are read, through the Host's own replay (`sessionQuery.readSession`)
// rather than a decoder of ours. Fork prefixes are skipped: a fork that inherited
// yesterday's events must not be charged for them twice.
import { readdirSync, statSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { lastStreamUsage, normalizeSessionId } from './session-records.js'
import { timeOf } from './session-fold.js'
import { quoteUsage } from './session-metrics.js'

// One refresh reads at most this many logs: the corpus here has a handful of
// today-touched files, but a busier machine must not turn a cost line into a
// multi-second stall. What is left out is reported, never silently dropped.
const MAX_SESSIONS = 40

// The log file in one session directory, whichever format the Host writes. Its
// contents are decoded by the Host, not here, so the version only picks a file.
const LOG_NAME = /^session(?:\.v([1-9][0-9]*))?\.jsonl(?:\.zstd)?$/

function pickLogFile(directory, names) {
  let best = null
  for (const name of names) {
    const match = LOG_NAME.exec(name)
    if (!match) continue
    const candidate = { name, version: Number(match[1] || 0), compressed: name.endsWith('.zstd') }
    if (!best || candidate.version > best.version || candidate.version === best.version && candidate.compressed && !best.compressed) best = candidate
  }
  return best ? join(directory, best.name) : null
}

function logFileIn(directory) {
  let names
  try {
    names = readdirSync(directory)
  } catch (_) {
    return null
  }
  return pickLogFile(directory, names)
}

async function logFileInAsync(directory) {
  let names
  try {
    names = await readdir(directory)
  } catch (_) {
    return null
  }
  return pickLogFile(directory, names)
}

function startOfLocalDay(now) {
  const start = new Date(now)
  start.setHours(0, 0, 0, 0)
  return start.getTime()
}

function startOfLocalDaysAgo(now, daysAgo) {
  const d = new Date(now)
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() - daysAgo)
  return d.getTime()
}

function localDateKey(time) {
  const d = new Date(time)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// The logs that can contain an event from `since`. Cheap: two directory reads and
// one stat per session, no event decoding.
function touchedLogs(root, since) {
  const found = []
  let projects
  try {
    projects = readdirSync(root, { withFileTypes: true })
  } catch (_) {
    return found
  }
  for (const project of projects) {
    if (!project.isDirectory()) continue
    let sessions
    try {
      sessions = readdirSync(join(root, project.name), { withFileTypes: true })
    } catch (_) {
      continue
    }
    for (const session of sessions) {
      if (!session.isDirectory()) continue
      const id = normalizeSessionId(session.name)
      if (!id) continue
      const file = logFileIn(join(root, project.name, session.name))
      if (!file) continue
      let info = null
      try {
        info = statSync(file)
      } catch (_) {
        continue
      }
      if (info.mtimeMs < since) continue
      found.push({ id, dirName: session.name, file, bytes: info.size, mtime: info.mtimeMs })
    }
  }
  return found.sort((a, b) => b.mtime - a.mtime)
}

// Non-blocking corpus walk for the live route so large session histories never
// stall SSE writes, quota routes or projections on the event loop. Also returns
// the set of normalized ids that have a log file on disk (zero extra syscalls)
// so SQLite discovery can skip untouched JSONL sessions without re-reading them.
async function scanCorpusAsync(root, since) {
  const found = []
  const knownDiskIds = new Set()
  let projects
  try {
    projects = await readdir(root, { withFileTypes: true })
  } catch (_) {
    return { found, knownDiskIds }
  }
  const candidates = []
  for (const project of projects) {
    if (!project.isDirectory()) continue
    let sessions
    try {
      sessions = await readdir(join(root, project.name), { withFileTypes: true })
    } catch (_) {
      continue
    }
    for (const session of sessions) {
      if (!session.isDirectory()) continue
      const id = normalizeSessionId(session.name)
      if (!id) continue
      candidates.push({ id, dirName: session.name, dir: join(root, project.name, session.name) })
    }
  }
  const limit = 8
  let cursor = 0
  await Promise.all(Array.from({ length: Math.min(limit, candidates.length) }, async () => {
    while (cursor < candidates.length) {
      const item = candidates[cursor++]
      const file = await logFileInAsync(item.dir)
      if (!file) continue
      knownDiskIds.add(item.id)
      let info = null
      try {
        info = await stat(file)
      } catch (_) {
        continue
      }
      if (info.mtimeMs < since) continue
      found.push({ id: item.id, dirName: item.dirName, file, bytes: info.size, mtime: info.mtimeMs })
    }
  }))
  found.sort((a, b) => b.mtime - a.mtime)
  return { found, knownDiskIds }
}

// `assistant/attempt` is a retry that may have consumed tokens and produced no
// message. Counting both would charge a retried step twice, so an attempt is
// priced only when no message followed it for the same step.
function billableEvents(events, inherited, since = -Infinity) {
  const messaged = new Set()
  for (let i = inherited; i < events.length; i++) {
    const event = events[i]
    if (event && event.type === 'assistant/message') {
      const time = timeOf(event.time)
      if (time !== null && time < since) continue
      const data = event.data || {}
      messaged.add(String(data.turn) + ':' + String(data.step))
    }
  }
  const billable = []
  // A message carries its own route; a retry carries none, so it inherits the
  // route in force when it was sent (`request/header`), exactly like the Host's
  // per-session fold. Without this an attempt would be "unpriced" and the day
  // would read low.
  //
  // The route scan runs over the whole log (a header older than `since` still
  // describes the first request after it), while an event is billed only when
  // its own timestamp falls inside the window. A log touched today holds every
  // earlier day too: a session that ran past midnight must not carry yesterday's
  // spend into today.
  let route = null
  for (let i = inherited; i < events.length; i++) {
    const event = events[i]
    if (!event) continue
    if (event.type === 'request/header') {
      route = routeOf((event.data || {}).header?.config) || route
      continue
    }
    const time = timeOf(event.time)
    if (time === null || time < since) continue
    if (event.type === 'assistant/message') {
      billable.push({ event, route: routeOf(((event.data || {}).message || {}).source) || route })
    } else if (event.type === 'assistant/attempt') {
      const data = event.data || {}
      if (!messaged.has(String(data.turn) + ':' + String(data.step))) billable.push({ event, route })
    }
  }
  return billable
}

function usageOf(event) {
  const data = event.data || {}
  if (event.type === 'assistant/message' && data.usage && typeof data.usage === 'object') return data.usage
  return lastStreamUsage(data.stream)
}

function routeOf(source) {
  if (!source || typeof source !== 'object') return null
  const provider = typeof source.provider === 'string' && source.provider ? source.provider : null
  const model = typeof source.model === 'string' && source.model ? source.model : null
  if (!provider || !model) return null
  return { provider, model }
}

// The request's own instant: a request is paid at the tariff in force when it was
// sent, not at the one in force when this total is computed.
function observedAtOf(event) {
  const stream = (event.data || {}).stream
  if (Array.isArray(stream)) {
    for (const chunk of stream) {
      if (!chunk || typeof chunk !== 'object') continue
      const time = timeOf(chunk.time) ?? timeOf(chunk.time0)
      if (time !== null) return time
    }
  }
  return timeOf(event.time)
}

function recordActivityTime(record) {
  for (const candidate of [record?.updatedAt, record?.lastActivityAt, record?.lastEventAt, record?.header?.updatedAt, record?.header?.lastActivityAt]) {
    const t = timeOf(candidate)
    if (t !== null && t > 0) return t
  }
  return null
}

const SESSION_CACHE_LIMIT = 128

// { supported, start, sessions, counted, skipped, unpriced, cnyUnits, usdUnits, complete, history? }
async function todaySpend({ query, catalog, schedule, now = Date.now(), root = dshHomePath('sessions'), sessionCache = null, days = 1, log = () => {} } = {}) {
  if (!query || typeof query.readSession !== 'function') return { supported: false }
  const parsedDays = Number(days)
  const windowDays = Number.isFinite(parsedDays) ? Math.max(1, Math.min(7, Math.trunc(parsedDays))) : 1
  const todayStart = startOfLocalDay(now)
  const windowStart = startOfLocalDaysAgo(now, windowDays - 1)
  const dayKeys = []
  if (windowDays > 1) {
    for (let i = windowDays - 1; i >= 0; i--) dayKeys.push(localDateKey(startOfLocalDaysAgo(now, i)))
  }
  const dayKeySet = windowDays > 1 ? new Set(dayKeys) : null

  // Step 1: Collect JSONL logs touched since windowStart and the full set of disk session ids.
  const { found: logs, knownDiskIds } = await scanCorpusAsync(root, windowStart)
  const touchedIds = new Set(logs.map(entry => entry.id))

  // Step 2: SQLite & live-only discovery via sessionQuery.filterSessions (when available).
  const extras = []
  if (typeof query.filterSessions === 'function') {
    let records = null
    try {
      records = await query.filterSessions([])
    } catch (error) {
      log('today spend filterSessions: ' + (error && error.message))
    }
    if (Array.isArray(records)) {
      const seenExtras = new Set()
      for (const record of records) {
        const rawId = record?.header?.id
        const id = normalizeSessionId(rawId) || (typeof rawId === 'string' && rawId ? rawId : null)
        if (!id) continue
        if (touchedIds.has(id) || seenExtras.has(id)) continue
        if (!record.live && knownDiskIds.has(id)) continue
        const activityAt = recordActivityTime(record)
        if (!record.live && activityAt !== null && activityAt < windowStart) continue
        seenExtras.add(id)
        extras.push({
          id,
          dirName: rawId || id,
          file: null,
          bytes: 0,
          mtime: 0,
          live: !!record.live,
          activityAt,
          createdAt: Number(record?.header?.createdAt) || 0,
          sortTime: activityAt ?? (Number(record?.header?.createdAt) || 0),
        })
      }
      extras.sort((a, b) => (b.live ? 1 : 0) - (a.live ? 1 : 0) || b.sortTime - a.sortTime)
    }
  }

  const combined = logs.concat(extras).sort((a, b) =>
    (b.live ? 1 : 0) - (a.live ? 1 : 0) ||
    Math.max(b.mtime || 0, b.sortTime || 0) - Math.max(a.mtime || 0, a.sortTime || 0))
  const totalSessions = combined.length
  const picked = combined.slice(0, MAX_SESSIONS)
  let cnyUnits = 0, usdUnits = 0, counted = 0, unpriced = 0, skipped = 0
  const totalsByDay = windowDays > 1
    ? new Map(dayKeys.map(date => [date, { date, cnyUnits: 0, usdUnits: 0, counted: 0 }]))
    : null

  const readOne = async entry => {
    const cacheKey = !sessionCache ? null
      : entry.file ? `${entry.file}\0${entry.mtime}\0${entry.bytes}\0${windowStart}\0${todayStart}\0${windowDays}`
        : entry.live || entry.activityAt === null ? null
          : `query:${entry.id}\0${entry.activityAt}\0${windowStart}\0${todayStart}\0${windowDays}`
    if (cacheKey && sessionCache.has(cacheKey)) return sessionCache.get(cacheKey)
    let snapshot = null, lastError = null
    // Try the on-disk directory spelling first (DSH 0.2.x keys sessions with
    // `session-`), then the alternate form before calling it unreadable.
    const primary = entry.dirName || entry.id
    const secondary = primary === entry.id ? 'session-' + entry.id : entry.id
    for (const id of primary === secondary ? [primary] : [primary, secondary]) {
      try {
        const candidate = await query.readSession(id)
        if (candidate && Array.isArray(candidate.events)) {
          snapshot = candidate
          break
        }
      } catch (error) {
        lastError = error
      }
    }
    if (!snapshot) {
      log('today spend: ' + entry.id + ': ' + (lastError && lastError.message))
      return { skipped: true }
    }
    const inherited = Number.isInteger(snapshot.inheritedEventCount) ? snapshot.inheritedEventCount : 0
    let entryCny = 0, entryUsd = 0, entryUnpriced = 0, contributed = false
    const entryBuckets = windowDays > 1 ? Object.create(null) : null
    for (const { event, route } of billableEvents(snapshot.events, inherited, windowStart)) {
      const eventTime = timeOf(event.time)
      const isToday = eventTime !== null && eventTime >= todayStart
      const quote = quoteUsage({
        route,
        usage: usageOf(event),
        observedAt: observedAtOf(event),
        catalog,
        schedule,
      })
      if (!quote || quote.reason) {
        if (isToday) entryUnpriced++
        continue
      }
      if (entryBuckets && eventTime !== null) {
        const key = localDateKey(eventTime)
        if (dayKeySet.has(key)) {
          const bucket = entryBuckets[key] || (entryBuckets[key] = { cnyUnits: 0, usdUnits: 0, contributed: false })
          if (quote.currency === 'USD') bucket.usdUnits += quote.units
          else bucket.cnyUnits += quote.units
          bucket.contributed = true
        }
      }
      if (isToday) {
        if (quote.currency === 'USD') entryUsd += quote.units
        else entryCny += quote.units
        contributed = true
      }
    }
    const summary = {
      skipped: false,
      cnyUnits: entryCny,
      usdUnits: entryUsd,
      unpriced: entryUnpriced,
      contributed,
      ...(entryBuckets ? { buckets: entryBuckets } : {}),
    }
    if (cacheKey) {
      if (sessionCache.size >= SESSION_CACHE_LIMIT) sessionCache.delete(sessionCache.keys().next().value)
      sessionCache.set(cacheKey, summary)
    }
    return summary
  }
  const results = new Array(picked.length)
  let cursor = 0
  const concurrency = Math.min(4, picked.length)
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (cursor < picked.length) {
      const index = cursor++
      results[index] = await readOne(picked[index])
    }
  }))
  for (const item of results) {
    if (!item || item.skipped) { skipped++; continue }
    cnyUnits += item.cnyUnits
    usdUnits += item.usdUnits
    unpriced += item.unpriced
    if (item.contributed) counted++
    if (totalsByDay && item.buckets) {
      for (const date of Object.keys(item.buckets)) {
        const target = totalsByDay.get(date)
        const src = item.buckets[date]
        if (!target || !src) continue
        target.cnyUnits += src.cnyUnits
        target.usdUnits += src.usdUnits
        if (src.contributed) target.counted++
      }
    }
  }
  const result = {
    supported: true,
    start: todayStart,
    sessions: totalSessions,
    counted,
    skipped,
    unpriced,
    // Same unit as the per-session figure: 1e-8 of the currency.
    cnyUnits,
    usdUnits,
    complete: totalSessions <= MAX_SESSIONS && skipped === 0 && unpriced === 0,
  }
  if (totalsByDay) {
    result.history = dayKeys.map(date => totalsByDay.get(date))
  }
  return result
}

export { todaySpend, touchedLogs, billableEvents, startOfLocalDay, startOfLocalDaysAgo, localDateKey, MAX_SESSIONS }
