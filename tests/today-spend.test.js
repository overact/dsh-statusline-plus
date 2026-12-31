'use strict'
// Today's spend across sessions. The Host does the log replay, so these tests
// supply the events the Host would hand back and check the arithmetic and the
// two rules that make the number trustworthy: a fork is not charged for its
// inherited prefix, and a retried step is charged once.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtempSync, writeFileSync, mkdirSync, utimesSync, rmSync } = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const { todaySpend, touchedLogs, billableEvents, startOfLocalDay, startOfLocalDaysAgo, localDateKey } = require('../lib/today-spend.js')

const ID = { a: '11111111-1111-4111-8111-111111111111', b: '22222222-2222-4222-8222-222222222222',
  fork: '33333333-3333-4333-8333-333333333333', retry: '44444444-4444-4444-8444-444444444444',
  torn: '55555555-5555-4555-8555-555555555555', odd: '66666666-6666-4666-8666-666666666666',
  today: '77777777-7777-4777-8777-777777777777', old: '88888888-8888-4888-8888-888888888888' }
const MESSAGE = (turn, step, { time = Date.now(), model = 'deepseek-flash', provider = 'deepseek', usage } = {}) => ({
  type: 'assistant/message', seq: 1, time,
  data: {
    turn, step,
    message: { source: { provider, model } },
    usage: usage || { inputTokens: 1000, outputTokens: 1000, cacheReadTokens: 0 },
  },
})
const HEADER = time => ({ type: 'request/header', seq: 0, time,
  data: { header: { config: { provider: 'deepseek', model: 'deepseek-flash' } } } })
const ATTEMPT = (turn, step, time = Date.now()) => ({
  type: 'assistant/attempt', seq: 1, time, data: { turn, step, stream: [{ type: 'chunk', time, chunk: { type: 'text', text: '' } },
    { type: 'chunk', time, chunk: { type: 'usage', usage: { inputTokens: 2000, outputTokens: 0 } } }] },
})

// The three arithmetic tests below assert an exact unit count, so the tariff they
// price at must not move. DeepSeek charges double inside its peak windows
// (weekdays 09:00-12:00 and 14:00-18:00 Beijing), and a fixture that priced
// `Date.now()` therefore failed for six hours of every weekday. An empty window
// list prices every request at the off-peak tariff without moving the clock, so
// the day boundary (`startOfLocalDay`) and the mtime filter stay real while the
// expected number stops depending on when the suite runs. The tariff rule itself
// is pinned in tests/session-metrics.test.js, not here.
const OFF_PEAK_SCHEDULE = { windows: [], holidays: {} }

function queryOf(sessions) {
  return { readSession: async id => { for (const s of sessions) if (s.id === id) return s.value; throw new Error('not found') } }
}

// A sessions root with one directory per id, in the layout the Host uses.
function sessionsRoot(entries) {
  const root = mkdtempSync(join(tmpdir(), 'slp-today-'))
  for (const entry of entries) {
    const directory = join(root, '--project--', entry.id)
    mkdirSync(directory, { recursive: true })
    const file = join(directory, 'session.v4.jsonl.zstd')
    writeFileSync(file, 'x')
    if (entry.ageMs) {
      const at = (Date.now() - entry.ageMs) / 1000
      utimesSync(file, at, at)
    }
  }
  return root
}

test('a session without a Host replay is reported as unsupported, not as zero', async () => {
  assert.deepEqual(await todaySpend({}), { supported: false })
  assert.deepEqual(await todaySpend({ query: {} }), { supported: false })
})

test('every priced request adds up, in the unit the per-session figure uses', async () => {
  const now = Date.now()
  const root = sessionsRoot([{ id: ID.a }, { id: ID.b }])
  try {
    const result = await todaySpend({
      now, root, schedule: OFF_PEAK_SCHEDULE,
      query: queryOf([
        { id: ID.a, value: { inheritedEventCount: 0, events: [MESSAGE(1, 1, { time: now })] } },
        { id: ID.b, value: { inheritedEventCount: 0, events: [MESSAGE(1, 1, { time: now })] } },
      ]),
    })
    // 500000 units per request (see quoteUsage for 1000 in / 1000 out, see the
    // DeepSeek card), two sessions.
    assert.equal(result.cnyUnits, 1000000)
    assert.equal(result.usdUnits, 0)
    assert.equal(result.counted, 2)
    assert.equal(result.complete, true)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('a fork is not charged for the events it inherited', async () => {
  const now = Date.now()
  const root = sessionsRoot([{ id: ID.fork }])
  try {
    const inherited = MESSAGE(1, 1, { time: now })
    const own = MESSAGE(2, 1, { time: now })
    const result = await todaySpend({
      now, root, schedule: OFF_PEAK_SCHEDULE,
      query: queryOf([{ id: ID.fork, value: { inheritedEventCount: 1, events: [inherited, own] } }]),
    })
    assert.equal(result.cnyUnits, 500000, 'one request was paid, not two')
    assert.equal(result.counted, 1)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('a retried step is charged once, and a retry that produced no message still is', async () => {
  const now = Date.now()
  const root = sessionsRoot([{ id: ID.retry }])
  try {
    const result = await todaySpend({
      now, root, schedule: OFF_PEAK_SCHEDULE,
      query: queryOf([{ id: ID.retry, value: { inheritedEventCount: 0, events: [
        HEADER(now),
        ATTEMPT(1, 1, now), MESSAGE(1, 1, { time: now }),   // retried, then produced a message: one charge
        ATTEMPT(1, 2, now),                                  // retried and never settled: its tokens were spent
      ] } }]),
    })
    assert.equal(result.counted, 1)
    // 500000 for the message + 200000 for the 2000 uncached input tokens of the attempt.
    assert.equal(result.cnyUnits, 700000)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('a session that ran past midnight does not carry yesterday into today', async () => {
  const now = Date.now()
  const start = startOfLocalDay(now)
  const root = sessionsRoot([{ id: ID.a }])
  try {
    const result = await todaySpend({
      now, root,
      query: queryOf([{ id: ID.a, value: { inheritedEventCount: 0, events: [
        // Yesterday's request: same log (the file was touched today), not today's spend.
        HEADER(start - 3600000),
        MESSAGE(1, 1, { time: start - 3600000 }),
        // A request that began before midnight and settled after it: the event
        // carries the settlement time, so it belongs to today.
        MESSAGE(2, 1, { time: start + 60000 }),
      ] } }]),
    })
    assert.equal(result.cnyUnits, 500000, 'one request today, not two')
    assert.equal(result.counted, 1)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('a log the Host cannot replay is counted as uncounted, never as free', async () => {
  const now = Date.now()
  const root = sessionsRoot([{ id: ID.torn }])
  try {
    const result = await todaySpend({
      now, root,
      query: { readSession: async () => { throw new Error('torn tail') } },
    })
    assert.equal(result.skipped, 1)
    assert.equal(result.cnyUnits, 0)
    assert.equal(result.complete, false, 'an unreadable log makes the total a lower bound')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('only logs touched since local midnight are read', () => {
  const root = sessionsRoot([{ id: ID.today }, { id: ID.old, ageMs: 26 * 3600000 }])
  try {
    const found = touchedLogs(root, startOfLocalDay(Date.now()))
    assert.deepEqual(found.map(entry => entry.id), [ID.today])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('an unpriced request is counted, not summed into a smaller number', async () => {
  const now = Date.now()
  const root = sessionsRoot([{ id: ID.odd }])
  try {
    const result = await todaySpend({
      now, root,
      query: queryOf([{ id: ID.odd, value: { inheritedEventCount: 0, events: [
        MESSAGE(1, 1, { time: now, provider: 'unknown-vendor', model: 'mystery-1' }),
      ] } }]),
    })
    assert.equal(result.unpriced, 1)
    assert.equal(result.cnyUnits, 0)
    assert.equal(result.counted, 0)
    assert.equal(result.complete, false)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('an attempt followed by a message for the same step is not billed twice', () => {
  const events = [ATTEMPT(1, 1), MESSAGE(1, 1)]
  assert.equal(billableEvents(events, 0).length, 1)
  assert.equal(billableEvents(events, 0)[0].event.type, 'assistant/message')
  assert.equal(billableEvents([ATTEMPT(1, 7)], 0).length, 1, 'a retry with no message is still a cost')
  // A retry has no source of its own: it is billed at the route that was in force.
  const header = { type: 'request/header', seq: 0, time: Date.now(), data: { header: { config: { provider: 'deepseek', model: 'deepseek-flash' } } } }
  assert.deepEqual(billableEvents([header, ATTEMPT(1, 7)], 0)[0].route, { provider: 'deepseek', model: 'deepseek-flash' })
  // Partial source missing model falls back to the request header route instead of turning unpriced.
  const partialMsg = { type: 'assistant/message', seq: 1, time: Date.now(), data: { turn: 1, step: 2, message: { source: { provider: 'deepseek' } }, usage: { inputTokens: 100, outputTokens: 10 } } }
  assert.deepEqual(billableEvents([header, partialMsg], 0)[0].route, { provider: 'deepseek', model: 'deepseek-flash' })
})

test('todaySpend tries dirName first, falls back when null, and caches unchanged sessions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'slp-today-null-'))
  try {
    const id = '11111111-1111-4111-8111-111111111111'
    const dir = join(root, 'proj', 'session-' + id)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'session.v4.jsonl'), '\n')
    const now = new Date(2026, 11, 12, 12, 0, 0).getTime()
    const seen = []
    const query = {
      readSession: async requested => {
        seen.push(requested)
        if (requested === 'session-' + id) return null
        return {
          inheritedEventCount: 0,
          events: [
            { type: 'request/header', seq: 0, time: now, data: { header: { config: { provider: 'deepseek', model: 'deepseek-flash' } } } },
            { type: 'assistant/message', seq: 1, time: now, data: { turn: 1, step: 1, stream: [{ time0: now }], usage: { inputTokens: 1000000, outputTokens: 0 } } },
          ],
        }
      },
    }
    const sessionCache = new Map()
    const first = await todaySpend({ query, root, now, sessionCache, schedule: { windows: [], holidays: {} } })
    assert.deepEqual(seen, ['session-' + id, id], 'tries on-disk dirName first, then falls back on null')
    assert.equal(first.counted, 1)
    assert.equal(first.skipped, 0)
    assert.ok(first.cnyUnits > 0)
    // Second call with unchanged file reuses the cached session subtotal without re-reading.
    const second = await todaySpend({ query, root, now, sessionCache, schedule: { windows: [], holidays: {} } })
    assert.equal(seen.length, 2, 'unchanged session is served from sessionCache')
    assert.equal(second.cnyUnits, first.cnyUnits)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('SQLite-only sessions are discovered via filterSessions, sorted live-first, and live entries skip caching', async () => {
  const root = mkdtempSync(join(tmpdir(), 'slp-today-sqlite-'))
  try {
    const now = new Date(2026, 11, 12, 12, 0, 0).getTime()
    const liveId = 'aaaa1111-1111-4111-8111-111111111111'
    const coldNewId = 'bbbb2222-2222-4222-8222-222222222222'
    const coldOldId = 'cccc3333-3333-4333-8333-333333333333'
    const readOrder = []
    let liveMessages = 1
    const query = {
      filterSessions: async () => [
        { header: { id: 'session-' + coldOldId, createdAt: now - 300000 }, updatedAt: now - 300000, live: false },
        { header: { id: 'session-' + liveId, createdAt: now - 600000 }, live: true },
        { header: { id: 'session-' + coldNewId, createdAt: now - 100000 }, updatedAt: now - 100000, live: false },
      ],
      readSession: async id => {
        readOrder.push(id)
        const bare = id.replace(/^session-/, '')
        if (bare === liveId) {
          const events = []
          for (let i = 1; i <= liveMessages; i++) events.push(MESSAGE(i, 1, { time: now }))
          return { inheritedEventCount: 0, events }
        }
        return { inheritedEventCount: 0, events: [MESSAGE(1, 1, { time: now })] }
      },
    }
    const sessionCache = new Map()
    const first = await todaySpend({ query, root, now, sessionCache, schedule: OFF_PEAK_SCHEDULE })
    assert.deepEqual(readOrder, ['session-' + liveId, 'session-' + coldNewId, 'session-' + coldOldId],
      'live session is read first, then cold sessions newest-first')
    assert.equal(first.sessions, 3)
    assert.equal(first.counted, 3)
    assert.equal(first.cnyUnits, 1500000)
    assert.equal('history' in first, false, 'days=1 preserves exact return shape without history')
    assert.equal(first.complete, true)

    // Second pass: cold sessions come from cache, live session is re-read so spend stays fresh.
    readOrder.length = 0
    liveMessages = 2
    const second = await todaySpend({ query, root, now, sessionCache, schedule: OFF_PEAK_SCHEDULE })
    assert.deepEqual(readOrder, ['session-' + liveId])
    assert.equal(second.cnyUnits, 2000000)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('JSONL fast-path skips untouched disk sessions even when filterSessions lists them', async () => {
  const root = sessionsRoot([{ id: ID.today }, { id: ID.old, ageMs: 26 * 3600000 }])
  try {
    const now = Date.now()
    const seen = []
    const query = {
      filterSessions: async () => [
        { header: { id: 'session-' + ID.old, createdAt: now - 26 * 3600000 }, live: false },
        { header: { id: 'session-' + ID.today, createdAt: now - 1000 }, live: false },
      ],
      readSession: async id => {
        seen.push(id)
        return { inheritedEventCount: 0, events: [MESSAGE(1, 1, { time: now })] }
      },
    }
    const result = await todaySpend({ query, root, now, schedule: OFF_PEAK_SCHEDULE })
    assert.deepEqual(seen, [ID.today], 'untouched disk session is not re-read through readSession')
    assert.equal(result.sessions, 1)
    assert.equal(result.counted, 1)
    assert.equal(result.cnyUnits, 500000)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('days: 7 returns ordered 7-day history buckets and isolates today totals from earlier days', async () => {
  const now = new Date(2026, 11, 12, 15, 0, 0).getTime()
  const root = sessionsRoot([{ id: ID.a }])
  try {
    const todayNoon = new Date(2026, 11, 12, 12, 0, 0).getTime()
    const yesterdayNoon = new Date(2026, 11, 11, 12, 0, 0).getTime()
    const sixDaysAgoNoon = new Date(2026, 11, 6, 12, 0, 0).getTime()
    const eightDaysAgoNoon = new Date(2026, 11, 4, 12, 0, 0).getTime()
    const result = await todaySpend({
      now, root, days: 7, schedule: OFF_PEAK_SCHEDULE,
      query: queryOf([{ id: ID.a, value: { inheritedEventCount: 0, events: [
        MESSAGE(1, 1, { time: eightDaysAgoNoon }), // outside 7-day window
        MESSAGE(2, 1, { time: sixDaysAgoNoon }),   // oldest bucket
        MESSAGE(3, 1, { time: yesterdayNoon }),    // yesterday bucket (must NOT affect today)
        MESSAGE(4, 1, { time: yesterdayNoon, provider: 'unknown-vendor', model: 'mystery-1' }), // yesterday unpriced (must NOT affect today's complete/unpriced)
        MESSAGE(5, 1, { time: todayNoon }),        // today
      ] } }]),
    })
    assert.equal(result.cnyUnits, 500000, 'today totals include only today')
    assert.equal(result.usdUnits, 0)
    assert.equal(result.counted, 1)
    assert.equal(result.unpriced, 0, 'yesterday unpriced request does not taint today')
    assert.equal(result.complete, true)
    assert.equal(result.history.length, 7)
    assert.deepEqual(
      result.history.map(b => b.date),
      [6, 5, 4, 3, 2, 1, 0].map(d => localDateKey(startOfLocalDaysAgo(now, d))),
    )
    assert.deepEqual(result.history[0], { date: '2026-12-06', cnyUnits: 500000, usdUnits: 0, counted: 1 })
    assert.deepEqual(result.history[5], { date: '2026-12-11', cnyUnits: 500000, usdUnits: 0, counted: 1 })
    assert.deepEqual(result.history[6], { date: '2026-12-12', cnyUnits: 500000, usdUnits: 0, counted: 1 })
    assert.deepEqual(result.history[1], { date: '2026-12-07', cnyUnits: 0, usdUnits: 0, counted: 0 })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('SQLite discovery prunes non-live records with updatedAt before windowStart and orders by activity', async () => {
  const root = sessionsRoot([])
  try {
    const now = Date.now()
    const staleId = 'aaaaaaaa-0000-4000-8000-000000000091'
    const oldCreatedFreshUpdateId = 'aaaaaaaa-0000-4000-8000-000000000092'
    const recentNoUpdateId = 'aaaaaaaa-0000-4000-8000-000000000093'
    const liveStaleId = 'aaaaaaaa-0000-4000-8000-000000000094'
    const readOrder = []
    const query = {
      filterSessions: async () => [
        { header: { id: 'session-' + staleId, createdAt: now - 10 * 86400000 }, updatedAt: now - 8 * 86400000, live: false },
        { header: { id: 'session-' + oldCreatedFreshUpdateId, createdAt: now - 10 * 86400000 }, updatedAt: now - 1000, live: false },
        { header: { id: 'session-' + recentNoUpdateId, createdAt: now - 5000 }, live: false },
        { header: { id: 'session-' + liveStaleId, createdAt: now - 10 * 86400000 }, updatedAt: now - 8 * 86400000, live: true },
      ],
      readSession: async id => {
        readOrder.push(id)
        return { inheritedEventCount: 0, events: [MESSAGE(1, 1, { time: now })] }
      },
    }
    const result = await todaySpend({ query, root, now, schedule: OFF_PEAK_SCHEDULE })
    assert.deepEqual(
      readOrder,
      ['session-' + liveStaleId, 'session-' + oldCreatedFreshUpdateId, 'session-' + recentNoUpdateId],
      'cold records with updatedAt before windowStart are pruned; live and undated records stay',
    )
    assert.equal(result.sessions, 3)
    assert.equal(result.counted, 3)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('live SQLite sessions survive more than 40 older JSONL files and cold SQLite cache keys on activityAt', async () => {
  const now = Date.now()
  const disk = Array.from({ length: 42 }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    ageMs: (i + 10) * 60000,
  }))
  const root = sessionsRoot(disk)
  try {
    const liveId = 'dddd4444-4444-4444-8444-444444444444'
    const coldId = 'eeee5555-5555-4555-8555-555555555555'
    let coldUpdated = now - 5000
    let coldCount = 1
    const readIds = []
    const query = {
      filterSessions: async () => [
        { header: { id: 'session-' + liveId, createdAt: now - 3600000 }, updatedAt: now - 1000, live: true },
        { header: { id: 'session-' + coldId, createdAt: now - 3600000 }, updatedAt: coldUpdated, live: false },
      ],
      readSession: async id => {
        readIds.push(id)
        if (id === 'session-' + coldId) {
          return { inheritedEventCount: 0, events: Array.from({ length: coldCount }, (_, i) => MESSAGE(i + 1, 1, { time: now })) }
        }
        return { inheritedEventCount: 0, events: [MESSAGE(1, 1, { time: now })] }
      },
    }
    const sessionCache = new Map()
    const first = await todaySpend({ query, root, now, sessionCache, schedule: OFF_PEAK_SCHEDULE })
    assert.ok(readIds.includes('session-' + liveId), 'live SQLite session is not truncated by 40 older JSONL files')
    assert.ok(readIds.includes('session-' + coldId), 'recent cold SQLite session is included')
    const baseCny = first.cnyUnits

    // Resumed and settled again with newer updatedAt must invalidate the cold cache entry.
    readIds.length = 0
    coldUpdated = now - 500
    coldCount = 2
    const second = await todaySpend({ query, root, now, sessionCache, schedule: OFF_PEAK_SCHEDULE })
    assert.ok(readIds.includes('session-' + coldId), 'updated cold SQLite session bypasses stale cache')
    assert.equal(second.cnyUnits, baseCny + 500000)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
