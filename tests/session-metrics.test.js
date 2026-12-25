'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createRequire } = require('node:module')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')
const { installSessionServices, createSession, hasCheckpoints } = require('./native-session-store.cjs')
const { createSessionMetricsProjection, quoteUsage, tariffAt, COVERAGE_START, PRICING_AS_OF, MONEY_UNITS } = require('../lib/session-metrics')
const { createPricingCatalog } = require('../lib/model-pricing')
const { PeakScheduleSource } = require('../lib/peak-schedule')

const beijing = value => Date.parse(value + '+08:00')
const PEAK = beijing('2026-10-08T10:00:00')
const OFF_PEAK = beijing('2026-10-08T19:00:00')
const route = { provider: 'deepseek', model: 'deepseek-flash' }
const usage = { inputTokens: 1000000, outputTokens: 1000000, cacheReadTokens: 1000000 }
const quote = (patch = {}) => quoteUsage({ route, usage, startedAt: PEAK, observedAt: PEAK + 1000, ...patch })
const cny = result => result.units / MONEY_UNITS

function fold(inheritedEventCount = 0, catalog, schedule) {
  const definition = createSessionMetricsProjection(catalog, schedule)
  let state = definition.init({}, inheritedEventCount), seq = 0
  return {
    definition,
    get state() { return state },
    get view() { return definition.wire.view(state) },
    event(type, data = {}, time = PEAK, extra = {}) {
      state = definition.apply(state, { type, data, time, seq: seq++, ...extra })
      definition.stateSchema.parse(state); definition.wire.viewSchema.parse(definition.wire.view(state))
      return state
    },
    request(turn = 1, step = 1, selection = route, time = PEAK) {
      this.event('turn/start', { turn }, time)
      this.event('step/start', { turn, step }, time)
      this.event('request/header', { header: { config: selection } }, time)
    },
    message(turn = 1, step = 1, sample, selection = route, time = PEAK + 1000) {
      if (arguments.length < 3) sample = usage
      return this.event('assistant/message', { turn, step, usage: sample,
        message: { source: selection }, stream: [{ type: 'chunk', time, chunk: { type: 'usage', usage: sample } }] }, time)
    },
  }
}

test('native price quotes settle subscription usage, replace corrections and keep currencies separate', () => {
  const cost = { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 }
  const catalog = createPricingCatalog([{ provider: 'openai', model: 'gpt-6-sol', cost }], { version: 'fixture', generatedAt: PEAK })
  const f = fold(0, catalog), codex = { provider: 'codex', model: 'gpt-6-sol' }
  f.request(1, 1, codex); f.message(1, 1, usage, codex)
  assert.equal(f.view.currency, 'USD'); assert.equal(f.view.session.amountUsd, 12.2)
  assert.equal(f.view.session.amountCny, null); assert.equal(f.view.session.sources.official, 1)
  assert.equal(f.view.session.vendors.openai, 1)
  assert.equal(f.view.session.breakdown.input.amountUsd, 2)
  assert.equal(f.view.session.breakdown.cache.amountUsd, 0.2)
  assert.equal(f.view.session.breakdown.output.amountUsd, 10)
  assert.equal(f.view.session.breakdown.input.tokensUsd, 1000000)
  assert.equal(f.view.session.breakdown.cache.tokensUsd, 1000000)
  assert.equal(f.view.session.breakdown.output.tokensUsd, 1000000)
  assert.equal(f.view.session.breakdown.input.tokensCny, null)
  f.message(1, 1, { inputTokens: 1000000, outputTokens: 0 }, codex)
  assert.equal(f.view.session.amountUsd, 2); assert.equal(f.view.session.pricedMessages, 1)
  assert.equal(f.view.session.breakdown.cache.amountUsd, 0)
  assert.equal(f.view.session.breakdown.output.amountUsd, 0)
  assert.equal(f.view.session.breakdown.cache.tokensUsd, 0)
  assert.equal(f.view.session.breakdown.output.tokensUsd, 0)
  f.event('step/end', { turn: 1, step: 1 }); f.event('step/start', { turn: 1, step: 2 }); f.message(1, 2)
  assert.equal(f.view.currency, 'mixed'); assert.equal(f.view.session.amountCny, 10.04)
  assert.equal(f.view.session.amountUsd, 2); assert.equal(f.view.session.pricedMessages, 2)
  assert.equal(f.view.session.breakdown.input.amountCny, 2)
  assert.equal(f.view.session.breakdown.cache.amountCny, 0.04)
  assert.equal(f.view.session.breakdown.output.amountCny, 8)
  assert.equal(f.view.session.breakdown.input.tokensCny, 1000000)
  assert.equal(f.view.session.breakdown.input.tokensUsd, 1000000)
  f.event('llm/retry-started', { turn: 1, step: 2 }); f.message(1, 2, usage, codex)
  assert.equal(f.view.session.amountUsd, 14.2); assert.equal(f.view.session.pricedMessages, 3)
  assert.equal(f.view.session.breakdown.input.amountUsd, 4)
  assert.equal(f.view.session.breakdown.cache.amountUsd, 0.2)
  assert.equal(f.view.session.breakdown.output.amountUsd, 10)
  assert.equal(f.view.session.breakdown.input.tokensUsd, 2000000)
  assert.equal(f.view.session.breakdown.cache.tokensUsd, 1000000)
  const next = createPricingCatalog([{ provider: 'openai', model: 'gpt-6-sol', cost: { ...cost, input: 3 } }], { version: 'fixture', generatedAt: PEAK })
  assert.notEqual(createSessionMetricsProjection(catalog).stateVersion, createSessionMetricsProjection(next).stateVersion)
})

test('token breakdown combines cache reads and writes, excludes unknown prices and replaces repeated settlement', () => {
  const catalog = createPricingCatalog([{ provider: 'openai', model: 'gpt-6-sol', cost: { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 } }])
  const f = fold(0, catalog), selection = { provider: 'codex', model: 'gpt-6-sol' }
  const sample = { inputTokens: 12000, cacheReadTokens: 1000000, cacheWriteTokens: 700, outputTokens: 90, reasoningTokens: 80 }
  f.request(1, 1, selection); f.message(1, 1, sample, selection)
  assert.equal(f.view.session.breakdown.cache.tokensUsd, 1000700)
  assert.equal(f.view.session.breakdown.output.tokensUsd, 90, 'reasoning is already included in provider output')
  const previous = f.state
  f.message(1, 1, sample, selection)
  assert.equal(f.state, previous, 'a repeated settlement does not accrue tokens twice')
  f.message(1, 1, { ...sample, cacheReadTokens: 2000000 }, selection)
  assert.equal(f.view.session.breakdown.cache.tokensUsd, 2000700)
  f.event('step/end', { turn: 1, step: 1 }); f.event('step/start', { turn: 1, step: 2 })
  f.message(1, 2, sample, { provider: 'unknown', model: 'unknown' })
  assert.equal(f.view.session.unpricedMessages, 1)
  assert.equal(f.view.session.breakdown.input.tokensUsd, 12000, 'counts correspond to the priced subtotal')
})

test('token accumulation overflow preserves the prior subtotal even when a component rate is zero', () => {
  const catalog = createPricingCatalog([{ provider: 'openai', model: 'gpt-6-sol', cost: { input: 0, output: 1, cacheRead: 0, cacheWrite: 0 } }])
  const f = fold(0, catalog), selection = { provider: 'codex', model: 'gpt-6-sol' }
  f.request(1, 1, selection); f.message(1, 1, { inputTokens: Number.MAX_SAFE_INTEGER, outputTokens: 0 }, selection)
  f.event('step/end', { turn: 1, step: 1 }); f.event('step/start', { turn: 1, step: 2 })
  f.message(1, 2, { inputTokens: 1, outputTokens: 0 }, selection)
  assert.equal(f.view.session.breakdown.input.tokensUsd, Number.MAX_SAFE_INTEGER)
  assert.equal(f.view.session.pricedMessages, 1)
  assert.equal(f.view.session.reasons['usage-overflow'], 1)
})

test('Go V4.1 Flash uses the same vendor reference and request-time peak discount as direct API', () => {
  const go = { provider: 'opencode-go', model: 'deepseek-v4.1-flash' }
  const catalog = createPricingCatalog([
    { ...go, cost: { input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0 } },
    { provider: 'deepseek', model: 'deepseek-flash', cost: { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0 } },
  ])
  for (const [time, amount] of [[PEAK, 1.506], [OFF_PEAK, 0.753]]) {
    const f = fold(0, catalog)
    f.request(1, 1, go, time); f.message(1, 1, usage, go, time + 1000)
    assert.equal(f.view.session.amountUsd, amount)
    assert.equal(f.view.session.pricedMessages, 1)
    assert.equal(f.view.session.unpricedMessages, 0)
    assert.deepEqual(f.view.session.reasons, {})
  }
})

test('gateway-prefixed usage settles at the same reference price with and without a host catalog', () => {
  const catalog = createPricingCatalog([
    { provider: 'deepseek', model: 'deepseek-flash', cost: { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0 } },
  ])
  for (const source of [catalog, undefined]) {
    for (const time of [PEAK, OFF_PEAK]) {
      const direct = fold(0, source)
      direct.request(1, 1, route, time); direct.message(1, 1, usage, route, time + 1000)
      for (const model of ['workbuddy-ai/deepseek-v4.1-flash', 'custom/deepseek-flash', 'proxy/deepseek/deepseek-v4.1-flash',
        'mistral-vibe/deepseek-v4-1-flash-1017', 'mistral-vibe/deepseek-v4p1-flash', 'custom/DeepSeek-V4.1-Flash',
        'proxy/deepseek/deepseek-v4.1-flash-sg', 'proxy/deepseek/deepseek-flash-latest']) {
        const f = fold(0, source), selection = { provider: 'magpie-workbuddy', model }
        f.request(1, 1, selection, time); f.message(1, 1, usage, selection, time + 1000)
        assert.deepEqual(f.view.session, direct.view.session)
        assert.equal(f.view.session.unpricedMessages, 0)
        assert.deepEqual(f.state.request.route, selection, 'pricing normalization must not rewrite the request route')
      }
    }
    for (const model of ['deepseek-v4.1-flash-sg', 'deepseek-v4.1-flash-fast', 'deepseek-v4.1-flash-spot',
      'deepseek-v4.1-flash-free', 'deepseek-v4.1-flash:batch', 'deepseek-v4.1-flash-vision-exp']) {
      assert.equal(quote({ catalog: source, route: { provider: 'deepseek', model: 'workbuddy-ai/' + model } }).reason, null, model)
    }
  }
})

test('verified DeepSeek Flash/Pro prices apply to disjoint input, cache reads and output buckets', () => {
  assert.deepEqual(cny(quote()), 10.04)
  assert.deepEqual(cny(quote({ startedAt: OFF_PEAK, observedAt: OFF_PEAK + 1000 })), 5.02)
  assert.deepEqual(cny(quote({ route: { ...route, model: 'deepseek-v4-pro' } })), 36.3)
  assert.deepEqual(cny(quote({ route: { ...route, model: 'deepseek-v4-pro' }, startedAt: OFF_PEAK, observedAt: OFF_PEAK + 1000 })), 18.15)
  assert.deepEqual(cny(quote({ route: { ...route, model: 'deepseek-v4.1-flash' } })), 10.04)
  assert.deepEqual(cny(quote({ route: { ...route, model: 'deepseek-v4.1-flash-1017' } })), 10.04)
  assert.deepEqual(cny(quote({ route: { ...route, model: 'deepseek-v4-1-flash-1017' } })), 10.04)
  for (const model of ['deepseek-v4.1-flash-fast', 'deepseek-v4.1-flash-spot', 'deepseek-v4.1-flash-free',
    'deepseek-v4.1-flash:batch', 'deepseek-v4.1-flash-vision-exp']) {
    assert.deepEqual(cny(quote({ route: { ...route, model } })), 10.04, model)
  }
  assert.equal(quote({ usage: { inputTokens: 10, outputTokens: 20, cacheReadTokens: 30, reasoningTokens: 20 } }).units, 10 * 200 + 20 * 800 + 30 * 4)
})

test('cache misses count requests with input but no cache read', () => {
  assert.equal(quote({ usage: { inputTokens: 100, outputTokens: 10 } }).cacheMiss, true)
  assert.equal(quote({ usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 1 } }).cacheMiss, false)
  assert.equal(quote({ usage: { inputTokens: 0, outputTokens: 10 } }).cacheMiss, false, 'no prompt input: no miss')
  assert.equal(quote({ usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: -1 } }).cacheMiss, false, 'invalid usage is not a miss')
})

test('session metrics count cache misses and replace a corrected settlement', () => {
  const f = fold(0)
  f.request(1, 1)
  f.message(1, 1, { inputTokens: 100, outputTokens: 10 })
  assert.equal(f.view.session.cacheMisses, 1)
  f.message(1, 1, { inputTokens: 100, outputTokens: 10, cacheReadTokens: 50 })
  assert.equal(f.view.session.cacheMisses, 0, 'a corrected settlement replaces the earlier miss')
  f.event('step/end', { turn: 1, step: 1 })
  f.event('step/start', { turn: 1, step: 2 })
  f.message(1, 2, { inputTokens: 100, outputTokens: 10 })
  assert.equal(f.view.session.cacheMisses, 1)
  assert.equal(f.view.session.pricedMessages, 2)
})

test('official fallback reference is channel-independent and unknown model versions stay unpriced', () => {
  for (const provider of ['openrouter', 'opencode', 'opencode-go', 'deepseek-custom', 'reseller-deepseek']) assert.deepEqual(cny(quote({ route: { ...route, provider } })), 10.04)
  for (const model of ['deepseek-chat', 'deepseek-reasoner', 'deepseek-v3', 'deepseek-v4-flash', 'deepseek-v4-flash-vision-exp',
    'gpt-5', '__proto__', 'constructor']) assert.equal(quote({ route: { ...route, model } }).reason, 'unsupported-model')
  assert.equal(quote({ route: { ...route, provider: 'DEEPSEEK-OFFICIAL' } }).reason, null)
})

test('pricing reuses the peak indicator cache offline and schedule snapshots invalidate checkpoints', () => {
  let fetches = 0
  const source = new PeakScheduleSource({ fetch() { fetches++; throw new Error('no pricing fetch') } })
  const time = beijing('2027-02-10T10:00:00')
  source.data.holidays[2027] = { year: 2027, published: true, off: ['2027-02-10'], work: [], names: {} }
  const snapshot = source.pricingSnapshot(), f = fold(0, undefined, snapshot)
  assert.deepEqual(Object.keys(snapshot.holidays[2027]).sort(), ['off', 'published'], 'pricing retains no holiday names or make-up metadata')
  f.request(1, 1, route, time); f.message(1, 1, usage, route, time + 1)
  assert.equal(f.view.session.amountCny, 5.02)
  const originalVersion = f.definition.stateVersion
  source.data.holidays[2027].off = []
  const updated = source.pricingSnapshot()
  assert.notEqual(createSessionMetricsProjection(undefined, updated).stateVersion, originalVersion)
  assert.equal(tariffAt(time, snapshot), 'offPeak', 'original snapshot stays stable')
  assert.equal(tariffAt(time, updated), 'peak')
  assert.deepEqual(cny(quote({ schedule: { ...snapshot, rule: { status: 'changed' } } })), 10.04,
    'a changed official rule sentence warns the user but must not leave the message unpriced')
  assert.equal(quote({ schedule: { ...snapshot, rule: { status: 'unreadable' } } }).reason, null,
    'an unreadable official rule sentence warns the user but must not leave the message unpriced')
  assert.equal(fetches, 0)
})

test('missing, malformed or inconsistent usage is unknown and cache writes have no fabricated rate', () => {
  for (const sample of [undefined, null, {}, { inputTokens: null, outputTokens: 0 }, { inputTokens: 1 },
    { inputTokens: -1, outputTokens: 0 }, { inputTokens: 1.5, outputTokens: 0 }, { inputTokens: 1, outputTokens: NaN },
    { inputTokens: 1, outputTokens: 0, cacheReadTokens: null }, { inputTokens: 1, outputTokens: 0, cacheWriteTokens: '0' }]) {
    const result = quote({ usage: sample })
    assert.equal(result.reason, 'missing-or-invalid-usage'); assert.equal(result.units, null)
  }
  assert.equal(quote({ usage: { ...usage, totalTokens: 123 } }).reason, 'inconsistent-usage')
  assert.equal(quote({ usage: { ...usage, cacheWriteTokens: 10 } }).reason, 'cache-write-rate-unknown')
  assert.equal(quote({ usage: { inputTokens: 0, outputTokens: Number.MAX_SAFE_INTEGER } }).reason, 'usage-overflow')
})

test('price verification cut prevents current rates from being applied to earlier history', () => {
  assert.equal(quote({ observedAt: COVERAGE_START - 1 }).reason, 'historical-price-unknown')
  assert.equal(quote({ observedAt: COVERAGE_START }).reason, null)
  for (const observedAt of [undefined, null, NaN, Infinity]) assert.equal(quote({ observedAt }).reason, 'request-time-unknown')
})

test('a request is priced at the tariff in effect at its first stream record', () => {
  const peakStart = beijing('2026-10-08T11:59:59'), offPeakEnd = beijing('2026-10-08T12:00:01')
  assert.equal(tariffAt(peakStart), 'peak'); assert.equal(tariffAt(offPeakEnd), 'offPeak')
  // Dispatched in peak, first stream record in off-peak: the whole request is off-peak.
  assert.deepEqual(cny(quote({ observedAt: offPeakEnd })), 5.02)
  // Dispatched in off-peak, first stream record in peak: the whole request is peak.
  assert.deepEqual(cny(quote({ observedAt: beijing('2026-10-08T14:00:01') })), 10.04)
  // Past every published year, including the built-in floor: no tariff is invented.
  assert.equal(quote({ observedAt: beijing('2029-01-01T10:00:00') }).reason, 'tariff-window-unknown')
  const f = fold(); f.request(1, 1, route, peakStart); f.message(1, 1, usage, route, offPeakEnd)
  assert.equal(f.view.session.amountCny, 5.02)
  assert.equal(f.view.session.amountCny, 5.02)
  assert.equal(f.view.session.breakdown.input.amountCny, 1)
  assert.equal(f.view.session.breakdown.cache.amountCny, 0.02)
  assert.equal(f.view.session.breakdown.output.amountCny, 4)
  assert.equal(f.view.session.breakdown.input.tokensCny, 1000000, 'one tariff keeps token counts unchanged')
})

test('published holiday ranges and weekends suppress peak pricing independently of host timezone', () => {
  const original = process.env.TZ
  try {
    for (const timezone of ['UTC', 'Australia/Sydney', 'America/New_York']) {
      process.env.TZ = timezone
      for (const time of ['2026-10-02T10:00:00', '2026-10-07T15:00:00', '2026-10-10T15:00:00']) assert.equal(tariffAt(beijing(time)), 'offPeak')
      assert.equal(tariffAt(PEAK), 'peak')
    }
  } finally { if (original === undefined) delete process.env.TZ; else process.env.TZ = original }
})

test('current user turn aggregates multiple steps and resets only on a new turn', () => {
  const f = fold(); f.request(); f.message()
  f.event('step/end', { turn: 1, step: 1 }); f.event('step/start', { turn: 1, step: 2 }); f.message(1, 2)
  assert.equal(f.state.current.cnyUnits / MONEY_UNITS, 20.08); assert.equal(f.view.session.amountCny, 20.08)
  assert.equal(f.view.current.amountCny, 20.08); assert.equal(f.view.current.pricedMessages, 2)
  assert.equal(f.state.current.pricedMessages, 2)
  f.event('step/end', { turn: 1, step: 2 }); f.event('turn/end', { turn: 1 })
  assert.equal(f.state.current.cnyUnits / MONEY_UNITS, 20.08)
  assert.equal(f.view.current.amountCny, 20.08)
  f.event('turn/start', { turn: 2 })
  assert.equal(f.state.turn, 2); assert.equal(f.state.current.pricedMessages, 0)
  assert.equal(f.view.current.pricedMessages, 0); assert.equal(f.view.current.amountCny, null)
  assert.equal(f.view.currentTurn, undefined, 'unused per-turn amounts are not sent to browsers')
  assert.equal(f.view.session.amountCny, 20.08)
  f.event('step/start', { turn: 2, step: 1 }, OFF_PEAK); f.message(2, 1, usage, route, OFF_PEAK + 1000)
  assert.equal(f.state.current.cnyUnits / MONEY_UNITS, 5.02); assert.equal(f.view.session.amountCny, 25.1)
  assert.equal(f.view.current.amountCny, 5.02); assert.equal(f.view.current.pricedMessages, 1)
})

test('model changes bind per request and pending next selection cannot reprice earlier requests', () => {
  const f = fold(); f.request()
  const unchanged = f.state, oldView = f.view
  f.event('model/selection', { provider: 'deepseek', model: 'deepseek-v4-pro' })
  assert.equal(f.state, unchanged); assert.equal(f.view, oldView)
  f.message(); f.event('step/end', { turn: 1, step: 1 })
  f.event('step/start', { turn: 1, step: 2 }); f.event('request/header', { header: { config: { ...route, model: 'deepseek-v4-pro' } } })
  f.message(1, 2, usage, { ...route, model: 'deepseek-v4-pro' })
  assert.equal(f.view.session.amountCny, 46.34)
  const reseller = fold(); reseller.request(); reseller.message(1, 1, usage, { provider: 'openrouter', model: 'deepseek-flash' })
  assert.equal(reseller.view.session.amountCny, 10.04); assert.equal(reseller.view.session.unpricedMessages, 0)
})

test('same-attempt settlement corrections replace accounting while explicit retries add independent calls', () => {
  const f = fold(); f.request(); const first = f.message()
  assert.equal(f.message(), first)
  f.message(1, 1, { inputTokens: 1000000, outputTokens: 0 })
  assert.equal(f.view.session.amountCny, 2); assert.equal(f.view.session.pricedMessages, 1)
  f.event('llm/retry-started', { turn: 1, step: 1 }, OFF_PEAK)
  f.event('assistant/attempt', { turn: 1, step: 1, stream: [
    { type: 'chunk', time: OFF_PEAK + 1, chunk: { type: 'usage', usage: { inputTokens: 1000000, outputTokens: 0 } } },
  ] }, OFF_PEAK + 2)
  assert.equal(f.view.session.amountCny, 3); assert.equal(f.view.session.pricedMessages, 2)
})

test('missing usage and missing settlements remain separately counted, including cancelled steps', () => {
  const f = fold(); f.request(); f.message(1, 1, undefined)
  assert.equal(f.view.session.amountCny, null); assert.equal(f.view.session.unpricedMessages, 1)
  f.event('step/end', { turn: 1, step: 1 })
  f.event('step/start', { turn: 1, step: 2 }); f.event('step/end', { turn: 1, step: 2 })
  assert.equal(f.view.session.unpricedMessages, 2)
  assert.equal(f.view.session.reasons['missing-settlement'], 1)
  assert.equal(f.view.pendingRequest, false)
  f.event('step/start', { turn: 1, step: 3 }); f.message(1, 3)
  assert.equal(f.view.session.amountCny, 10.04); assert.equal(f.view.session.unpricedMessages, 2)
})

test('zero costs require explicit complete zero usage and no unpriced messages', () => {
  const f = fold(); assert.equal(f.view.session.amountCny, null)
  f.request(); assert.equal(f.view.pendingRequest, true); assert.equal(f.view.session.amountCny, null)
  f.message(1, 1, { inputTokens: 0, outputTokens: 0 })
  assert.equal(f.view.session.amountCny, 0); assert.equal(f.view.pendingRequest, false)
  f.event('step/end', { turn: 1, step: 1 }); f.event('step/start', { turn: 1, step: 2 }); f.message(1, 2, undefined)
  assert.equal(f.view.session.amountCny, null); assert.equal(f.view.session.unpricedMessages, 1)
})

test('fold extracts usage and source metadata without reading or retaining any message content', () => {
  const f = fold(); f.request()
  const message = { source: route }
  Object.defineProperty(message, 'content', { get() { throw new Error('content must remain private') } })
  const packed = { type: 'text-chunks', time0: PEAK + 1000 }
  Object.defineProperty(packed, 'texts', { get() { throw new Error('generated text must remain private') } })
  const raw = { type: 'text-delta' }
  Object.defineProperty(raw, 'text', { get() { throw new Error('generated text must remain private') } })
  f.event('assistant/message', { turn: 1, step: 1, message, stream: [packed,
    { type: 'chunk', time: PEAK + 1001, chunk: raw },
    { type: 'chunk', time: PEAK + 1002, chunk: { type: 'usage', usage } },
  ] }, PEAK + 2000)
  assert.equal(f.view.session.amountCny, 10.04)
  assert.doesNotMatch(JSON.stringify(f.state), /content|texts|text-delta|stream|message/)
})

test('request span covers first dispatch to latest settlement and only successful compactions count', () => {
  const f = fold()
  assert.equal(f.view.activeFrom, null); assert.equal(f.view.activeTo, null); assert.equal(f.view.compactions, 0)
  f.request(); f.message()
  assert.equal(f.view.activeFrom, PEAK); assert.equal(f.view.activeTo, PEAK + 1000)
  const settled = f.view
  f.message()
  assert.equal(f.view, settled, 'a repeated settlement with the same times keeps the published view')
  f.event('step/end', { turn: 1, step: 1 }); f.event('step/start', { turn: 1, step: 2 }, PEAK + 60000)
  f.message(1, 2, usage, route, PEAK + 90000)
  assert.equal(f.view.activeFrom, PEAK); assert.equal(f.view.activeTo, PEAK + 90000)
  f.event('compaction/start', { compactionId: 'c1', turn: null })
  f.event('compaction/end', { compactionId: 'c1', turn: null })
  f.event('compaction/end', { compactionId: 'c2', turn: null, error: 'summary failed' })
  assert.equal(f.view.compactions, 1, 'a failed compaction is not counted')
})

test('fork-inherited events are excluded and checkpoint continuation preserves only own-session totals', () => {
  const f = fold(4)
  f.event('turn/start', { turn: 1 }); f.event('step/start', { turn: 1, step: 1 })
  f.event('request/header', { header: { config: route } }); f.message()
  assert.equal(f.view.session.pricedMessages, 0); assert.equal(f.view.session.amountCny, null)
  f.request(2); f.message(2)
  assert.equal(f.view.session.amountCny, 10.04)
  assert.equal(f.view.scope, 'session-only'); assert.equal(f.view.includesSubagents, false); assert.equal(f.view.excludesInherited, true)
  assert.equal(f.view.session.breakdown.input.tokensCny, 1000000, 'counts exclude inherited fork events')
  assert.equal(f.view.pricingAsOf, PRICING_AS_OF)
  assert.equal(f.view.billingVerified, false)
  assert.equal(f.view.pricingBasis, 'vendor-or-openrouter-reference')
  const restored = f.definition.stateSchema.parse(JSON.parse(JSON.stringify(f.state)))
  const continued = f.definition.apply(restored, { type: 'turn/start', data: { turn: 3 }, time: PEAK, seq: 20 })
  assert.equal(continued.current.pricedMessages, 0); assert.equal(continued.view.session.amountCny, 10.04)
})

test('session money overflow becomes an unpriced request and preserves previously counted subtotal', () => {
  const f = fold(), huge = { inputTokens: Math.floor(Number.MAX_SAFE_INTEGER / 400), outputTokens: 0 }
  f.request(); f.message(1, 1, huge); f.event('step/end', { turn: 1, step: 1 })
  f.event('step/start', { turn: 1, step: 2 }); f.message(1, 2, huge); f.event('step/end', { turn: 1, step: 2 })
  const subtotal = f.view.session.amountCny
  f.event('step/start', { turn: 1, step: 3 }); f.message(1, 3, huge)
  assert.equal(f.view.session.pricedMessages, 2); assert.equal(f.view.session.unpricedMessages, 1)
  assert.equal(f.view.session.reasons['cost-overflow'], 1)
  assert.equal(f.view.session.amountCny, subtotal)
})

test('native DSH 0.2.0 projection registry registers, replays and publishes the runtime-defined wire key', async t => {
  const fromDsh = createRequire(process.env.DSH_PACKAGE_DIR ? join(process.env.DSH_PACKAGE_DIR, 'package.json') : require.resolve('@deepseek-ai/dsh/package.json'))
  const dsh = name => import(pathToFileURL(fromDsh.resolve('@deepseek-ai/' + name)).href)
  const [{ Context }, { SessionProjectionRegistry }] = await Promise.all([dsh('cordis'), dsh('dsh-session-projection')])
  const { createAssistantMessage } = await dsh('dsh-llm')
  const ctx = new Context(); t.after(() => ctx.fiber.dispose())
  await installSessionServices(ctx, dsh); new SessionProjectionRegistry(ctx)
  const definition = createSessionMetricsProjection(), changes = []
  const fiber = ctx.plugin({ name: 'metrics-fixture', inject: ['sessionProjections'], apply(scope) {
    scope.sessionProjections.register(definition)
    scope.sessionProjections.onChanged((session, key, value, seq) => changes.push({ session, key, value, seq }))
  } })
  await fiber.await()
  const seed = [
    { type: 'turn/start', data: { turn: 1 }, seq: 0, time: PEAK },
    { type: 'step/start', data: { turn: 1, step: 1 }, seq: 1, time: PEAK },
    { type: 'request/header', data: { header: { config: route }, reason: 'initial' }, seq: 2, time: PEAK },
    { type: 'assistant/message', data: { turn: 1, step: 1, message: createAssistantMessage({ content: [], source: route }), usage,
      stream: [{ type: 'chunk', time: PEAK + 1, chunk: { type: 'usage', usage } }] }, seq: 3, time: PEAK + 1, surfaceOp: 'append' },
  ]
  const session = await createSession(ctx, 'session-f2345678-1234-4234-8234-123456789abc', { seed })
  const snapshot = ctx.sessionProjections.snapshot(session, ['statuslineMetrics'])
  assert.equal(snapshot.values.statuslineMetrics.session.amountCny, 10.04)
  session.append('turn/start', { turn: 2 })
  const wire = ctx.sessionProjections.snapshot(session, ['statuslineMetrics']).values.statuslineMetrics
  assert.equal(wire.currentTurn, undefined)
  assert.equal(ctx.sessionProjections.stateOf(session, 'statuslineMetrics').turn, 2)
  assert.ok(changes.some(change => change.key === 'statuslineMetrics'))
  // 0.2.x checkpoints; 0.3.0 persists projection state through its cache instead.
  if (hasCheckpoints(ctx)) {
    const checkpoint = ctx.sessionProjections.checkpoint(session)
    assert.equal(ctx.sessionProjections.viewCheckpoint(checkpoint).statuslineMetrics.session.amountCny, 10.04)
  }
  await fiber.dispose()
  assert.equal(ctx.sessionProjections.snapshot(session, ['statuslineMetrics']).values.statuslineMetrics, undefined)
})
