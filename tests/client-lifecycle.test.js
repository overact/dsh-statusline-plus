'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')

function harness({ hidden = false, wallTime = Date.now(), panelLayout = null } = {}) {
  const states = [], refs = [], effects = [], pending = [], timers = new Set(), requests = [], mutations = [], sources = []
  let cursor = 0, exported, now = 0
  const timeouts = new Map()
  const React = {
    createElement(type, props, ...children) { return { type, props, children } },
    useState(initial) {
      const i = cursor++
      if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial
      return [states[i], value => { states[i] = typeof value === 'function' ? value(states[i]) : value }]
    },
    useRef(initial) { const i = cursor++; return refs[i] || (refs[i] = { current: initial }) },
    useMemo(fn, deps) {
      const i = cursor++, old = refs[i]
      if (!old || deps.some((v, n) => !Object.is(v, old.deps[n]))) refs[i] = { deps, value: fn() }
      return refs[i].value
    },
    memo: component => component,
    useEffect(fn, deps) {
      const i = cursor++, old = effects[i]
      if (!old || deps.some((v, n) => !Object.is(v, old.deps[n]))) pending.push(() => {
        old?.cleanup?.(); effects[i] = { deps, cleanup: fn() }
      })
    },
  }
  let scopeValue = { showGit: false }
  let scopeRefuse = false
  const documentEvents = new Map()
  const windowEvents = new Map()
  // Mirrors the real configForms snapshot: only writable/value/revision, no `mode`.
  const scope = { getSnapshot: () => ({ writable: true, value: scopeValue }), mutate: async ops => {
    // The framework resolves false when the Host refuses the write.
    if (scopeRefuse) return false
    mutations.push(ops)
    for (const operation of ops) {
      if (operation.op === 'unset') { scopeValue = { ...scopeValue }; delete scopeValue[operation.path[0]] }
      else scopeValue = { ...scopeValue, [operation.path[0]]: operation.value }
    }
  } }
  const context = {
    window: { __ModuleLoader__: { load: spec => { exported = spec.factory(() => React) } }, navigator: { onLine: true },
      addEventListener(name, fn) { if (!windowEvents.has(name)) windowEvents.set(name, new Set()); windowEvents.get(name).add(fn) },
      removeEventListener(name, fn) { windowEvents.get(name)?.delete(fn) } },
    document: {
      hidden: !!hidden,
      visibilityState: hidden ? 'hidden' : 'visible',
      addEventListener(name, fn) { if (!documentEvents.has(name)) documentEvents.set(name, new Set()); documentEvents.get(name).add(fn) },
      removeEventListener(name, fn) { documentEvents.get(name)?.delete(fn) },
    },
    AbortController, URL, Date: class extends Date { static now() { return wallTime + now } }, console,
    performance: { now: () => now },
    setTimeout(fn, delay) { const token = {}; timeouts.set(token, { fn, at: now + delay }); return token },
    clearTimeout(token) { timeouts.delete(token) },
    EventSource: class {
      constructor(url) { this.url = url; sources.push(this) }
      close() { this.closed = true }
      emit(data) { this.onmessage?.({ data: JSON.stringify(data) }) }
    },
    setInterval(fn) { const token = { fn }; timers.add(token); return token },
    clearInterval(token) { timers.delete(token) },
    fetch(url, opts) {
      return new Promise((resolve, reject) => {
        requests.push({ url, opts, resolve: data => resolve({
          status: data && typeof data.status === 'number' ? data.status : 200,
          json: async () => {
            if (data && data.plain === true) throw new SyntaxError('Unexpected token <')
            return data
          },
        }), reject })
        opts?.signal?.addEventListener('abort', () => resolve({ json: async () => ({ ok: false, error: 'aborted' }) }))
      })
    },
  }
  if (panelLayout) {
    context.document.documentElement = { clientWidth: panelLayout.width }
    context.getComputedStyle = node => ({ overflowX: node.overflowX || 'visible' })
    context.ResizeObserver = class {
      constructor(callback) { this.callback = callback; this.nodes = new Set(); panelLayout.observers.push(this) }
      observe(node) { this.nodes.add(node) }
      disconnect() { this.nodes.clear() }
    }
  }
  const source = fs.readFileSync(require.resolve('../lib/client'), 'utf8').replace('return module.exports', 'return { magpieSubscriptionHint, ContextProjection, ContextRow, componentOrder, layoutOrder, isExtensionId, dockExtensionsOf, componentEnabled, reorderComponent, layoutPreset, matchingPreset, dockComponents, LayoutEditor, LayoutPreview, ToolActivityRow, toolElapsed, quotaRefreshOnStep, TpsRow, useLiveTps, useQuotaResource, formatPathSegs, fmtResetHours, minutesLabel, primarySubscriptionKind, looksLikeSubscription, providerMatchesModel, modelQuotaSource, modelQuotaMeter, meterPaint, modelQuotaTitle, modelQuotaFailurePaint, modelQuotaFailTitle, modelQuotaStaleSuffix, dockCellBudget, dockMinColumns, dockDetail, largestRemainderPct, applyModelRail, planColor, planKeyOf, fmtMoney, QuotaLine, PanelFoot, liveReset, normalizeQuotaTimestamps, parseSeconds, PeakPanel, PeakFooterDot, RestartFooterButton, openRestartDialog, disposeRestart, restartStep, restartPollDelay, restartProgressSteps, restartCapsOf, restartProgressActions, quotaStepRefreshDue, useModelQuota, deepseekPeakStatus, HeaderChip, SettingsPage, DeepseekPeakChip, ActivityRow, childActivityRows, childElapsed, CostRow, estimateCost, quotaFreshness, pickFoldLevel, QuotaSource, QUOTA_SOURCES, QuotaChip, QuotaUnavailable, quotaState, fmtRetryIn, contextUsage, ContextPanel, formatTokens, noteFault, noteWire, isOwnEntry, healthState, HealthBanner, WIRE_EXPECTED, quotaAdvice, STR, resetSentence, resetSentenceParts, resetKindOfName, modelCatalogReader, resetKindsFromCatalog, quotaRequest, publishConfig, apiSetConfig, windowTimePct, windowPace, chipSegment, panelBar, subagentCostSummary, budgetProgress, unwrapWorkspacePath, worktreeInfoOf, GitLine, McpAlertRow, isSafeProviderEndpointUrl, exportProviderTemplates, importProviderTemplates, setScope: function (scope) { settingsScope = scope } }')
  vm.runInNewContext(source, context)
  exported.setScope(scope)
  return {
    ...exported, requests, mutations, timers, sources, timeouts, documentEvents, windowEvents,
    setOnline(value) { context.window.navigator.onLine = value; windowEvents.get(value ? 'online' : 'offline')?.forEach(fn => fn()) },
    setVisible(value) { context.document.hidden = !value; context.document.visibilityState = value ? 'visible' : 'hidden'; documentEvents.get('visibilitychange')?.forEach(fn => fn()) },
    setScopeRefuse(value) { scopeRefuse = value },
    tick() { timers.forEach(timer => timer.fn()) },
    setConfig(value) { scopeValue = value; exported.publishConfig(value) },
    renderComponent(component, props = {}) { cursor = 0; const result = component(props); while (pending.length) pending.shift()(); return result },
    // A component rendered on its own: hook slots are per harness, so a second
    // component must not inherit the first one's state.
    renderIsolated(component, props = {}) { states.length = 0; cursor = 0; const result = component(props); while (pending.length) pending.shift()(); return result },
    renderTps(sessionId) { cursor = 0; const result = exported.TpsRow({ sessionId }); while (pending.length) pending.shift()(); return result },
    advance(ms) { now += ms; for (const [token, task] of timeouts) if (task.at <= now) { timeouts.delete(token); task.fn() } },
    renderLive(sessionId, enabled = true) { cursor = 0; const result = exported.useLiveTps(sessionId, enabled); while (pending.length) pending.shift()(); return result },
    render(resource, config, step = 0) { cursor = 0; const result = exported.useQuotaResource(resource, config, step); while (pending.length) pending.shift()(); return result },
    unmount() { effects.forEach(e => e.cleanup?.()) },
  }
}
const config = { enabled: true, showQuota: true }
const resource = { kind: 'provider', id: 'openrouter', key: 'provider:openrouter', onStep: true }
const flush = () => new Promise(resolve => setImmediate(resolve))

test('network failures retry at 15/30/60 seconds and stop after three retries', async () => {
  const h = harness(); h.render(resource, config)
  for (const [index, delay] of [15000, 30000, 60000].entries()) {
    h.requests[index].resolve({ ok: false, error: 'network' }); await flush()
    h.advance(delay - 1); assert.equal(h.requests.length, index + 1)
    h.advance(1); assert.equal(h.requests.length, index + 2)
    assert.equal(JSON.parse(h.requests[index + 1].opts.body).force, false, 'automatic retries respect Host backoff')
  }
  h.requests[3].resolve({ ok: false, error: 'network' }); await flush()
  h.advance(300000); assert.equal(h.requests.length, 4)
  assert.equal(h.timeouts.size, 0)
  assert.equal(h.render(resource, config).retryExhausted, true)
  h.unmount()
  assert.equal(h.windowEvents.get('online').size, 0)
  assert.equal(h.windowEvents.get('offline').size, 0)
  assert.equal(h.windowEvents.get('focus').size, 0)
})

test('focus recovers after exhaustion, preserves good data and never resets an active retry cycle', async () => {
  const h = harness(); h.render(resource, config)
  const data = { remaining: 5, fetchedAt: 1700000000000 }
  h.requests[0].resolve({ ok: true, data }); await flush()
  h.render(resource, config).refresh()
  const focus = () => h.windowEvents.get('focus').forEach(fn => fn())
  for (const [index, delay] of [15000, 30000, 60000].entries()) {
    h.requests[index + 1].resolve({ ok: false, error: 'network' }); await flush()
    focus(); assert.equal(h.requests.length, index + 2, 'focus does not bypass active backoff')
    h.advance(delay)
  }
  h.requests[4].resolve({ ok: false, error: 'network' }); await flush()
  assert.equal(h.render(resource, config).retryExhausted, true)
  assert.equal(h.render(resource, config).data, data)
  focus(); focus()
  assert.equal(h.requests.length, 6, 'focus during recovery enqueues no duplicate request')
  assert.equal(JSON.parse(h.requests[5].opts.body).force, false)
  assert.equal(h.render(resource, config).retryExhausted, false)
  h.requests[5].resolve({ ok: true, data: { remaining: 4 } }); await flush()
  assert.equal(h.render(resource, config).data.remaining, 4)
  focus(); assert.equal(h.requests.length, 6, 'successful data does not refetch on every focus')
  h.unmount(); assert.equal(h.windowEvents.get('focus').size, 0)
})

test('an automatic retry restores quota and preserves the last good data while waiting', async () => {
  const h = harness(); h.render(resource, config)
  const original = { remaining: 5, fetchedAt: 1700000000000 }
  h.requests[0].resolve({ ok: true, data: original }); await flush()
  h.render(resource, config).refresh()
  h.requests[1].resolve({ ok: false, error: 'network' }); await flush()
  assert.equal(h.render(resource, config).data, original)
  assert.equal(h.render(resource, config).staleError, 'network')
  h.advance(15000)
  h.requests[2].resolve({ ok: true, data: { remaining: 4, fetchedAt: 1700000015000 } }); await flush()
  assert.equal(h.render(resource, config).data.remaining, 4)
  assert.equal(h.render(resource, config).staleError, null)
  h.advance(300000); assert.equal(h.requests.length, 3)
  h.unmount()
})

test('a failed browser fetch uses the network recovery path instead of a raw exception message', async () => {
  const h = harness(); h.render(resource, config)
  h.requests[0].reject(new TypeError('Failed to fetch')); await flush()
  assert.equal(h.render(resource, config).error, 'network')
  h.advance(15000); assert.equal(h.requests.length, 2)
  h.unmount()
})

test('credential and malformed-response failures do not start automatic retries', async () => {
  for (const error of ['auth', 'no-credential', 'account-required', 'invalid-response', 'disabled']) {
    const h = harness(); h.render(resource, config)
    h.requests[0].resolve({ ok: false, error }); await flush()
    h.setOnline(true); assert.equal(h.requests.length, 1, 'online does not repair ' + error)
    h.advance(300000); assert.equal(h.requests.length, 1, error)
    assert.equal(h.timeouts.size, 0, error); h.unmount()
  }
})

test('rate-limit retry waits at least sixty seconds and never forces the Host cache', async () => {
  const h = harness(); h.render(resource, config)
  h.requests[0].resolve({ ok: false, error: 'rate-limit' }); await flush()
  h.advance(59999); assert.equal(h.requests.length, 1)
  h.advance(1); assert.equal(h.requests.length, 2)
  assert.equal(JSON.parse(h.requests[1].opts.body).force, false)
  h.requests[1].resolve({ ok: false, error: 'rate-limit' }); await flush()
  h.advance(119999); assert.equal(h.requests.length, 2)
  h.advance(1); assert.equal(h.requests.length, 3)
  h.unmount(); assert.equal(h.timeouts.size, 0)
})

test('offline pauses queries and coming online restores a failed quota without a new step', async () => {
  const h = harness(); h.setOnline(false); h.render(resource, config)
  assert.equal(h.requests.length, 0)
  assert.equal(h.render(resource, config).error, 'network')
  h.setOnline(true); assert.equal(h.requests.length, 1)
  h.requests[0].resolve({ ok: false, error: 'network' }); await flush()
  h.setOnline(false); assert.equal(h.timeouts.size, 0)
  h.advance(120000); assert.equal(h.requests.length, 1)
  h.setOnline(true); assert.equal(h.requests.length, 2)
  h.requests[1].resolve({ ok: true, data: { remaining: 8 } }); await flush()
  assert.equal(h.render(resource, config).data.remaining, 8)
  h.setOnline(true); assert.equal(h.requests.length, 2, 'online events do not refetch healthy quotas')
  h.unmount()
})

test('hiding cancels retry timers and becoming visible resumes a failed quota', async () => {
  const h = harness(); h.render(resource, config)
  h.requests[0].resolve({ ok: false, error: 'network' }); await flush()
  h.setVisible(false); h.render(resource, config)
  assert.equal(h.timeouts.size, 0)
  h.advance(120000); assert.equal(h.requests.length, 1)
  h.setVisible(true); h.render(resource, config)
  assert.equal(h.requests.length, 2)
  h.unmount(); assert.equal(h.requests[1].opts.signal.aborted, true)
})

test('switching quota sources cancels scheduled recovery and ignores late results', async () => {
  const h = harness(); h.render(resource, config)
  h.requests[0].resolve({ ok: false, error: 'network' }); await flush()
  const other = { ...resource, key: 'provider:other', id: 'other' }
  h.render(other, config)
  assert.equal(h.timeouts.size, 0)
  h.requests[1].resolve({ ok: true, data: { remaining: 7 } }); await flush()
  h.advance(120000); assert.equal(h.requests.length, 2)
  assert.equal(h.render(other, config).data.remaining, 7)
  h.unmount()
})

test('quota freshness retains the actual fetch time, tolerates clock skew and hides a missing timestamp', () => {
  const h = harness(), now = 1700000000000
  assert.match(h.quotaFreshness({ fetchedAt: now - 30000 }, 60000, null, now).label, /30s/)
  assert.equal(h.quotaFreshness({ fetchedAt: now - 60000 }, 60000, null, now).stale, true)
  assert.match(h.quotaFreshness({ fetchedAt: now - 1000 }, 60000, 'network', now).title, /Refresh failed/)
  // The Host and the browser may be different machines: a slightly future
  // timestamp is a valid fetch time, not "unknown".
  assert.equal(h.quotaFreshness({ fetchedAt: now + 10000 }, 60000, null, now).label, 'Updated 0s ago')
  for (const fetchedAt of [undefined, null, 0, NaN, now + 2 * 86400000]) {
    const state = h.quotaFreshness({ fetchedAt }, 60000, null, now)
    assert.equal(state.label, null, 'a missing or absurd timestamp is hidden instead of guessing')
    assert.equal(state.title, null)
  }
  const failed = h.quotaFreshness({}, 60000, 'network', now)
  assert.equal(failed.label, null)
  assert.equal(failed.failed, true)
})

test('manual quota refresh failure retains the last successful data and its original timestamp', async () => {
  const h = harness(); h.render(resource, config)
  const data = { fetchedAt: 1700000000000, remaining: 12 }
  h.requests[0].resolve({ ok: true, data }); await flush()
  h.render(resource, config).refresh()
  h.requests[1].resolve({ ok: false, error: 'network' }); await flush()
  const result = h.render(resource, config)
  assert.equal(result.data, data)
  assert.equal(result.staleError, 'network')
  assert.equal(result.error, null)
  h.unmount()
})

test('a newly successful quota refresh is fresh immediately between age-clock ticks', async () => {
  const now = 1700000000000, h = harness({ wallTime: now })
  const props = { resource, config: { ...config, cacheTtlMs: 1000 }, stepCount: 0 }
  h.renderComponent(h.QuotaChip, props)
  h.requests[0].resolve({ ok: true, data: { style: 'balance', fetchedAt: now, remaining: 1 } }); await flush()
  const title = view => h.QuotaLine(view.children[0].props).children[0].props.title
  let view = h.renderComponent(h.QuotaChip, props)
  assert.match(title(view), /0s/)
  assert.equal(view.children.length, 1, 'header has only the quota component, with no visible age')
  h.advance(10000)
  view.children[0].props.refresh()
  h.requests[1].resolve({ ok: true, data: { style: 'balance', fetchedAt: now + 10000, remaining: 2 } }); await flush()
  view = h.renderComponent(h.QuotaChip, props)
  assert.match(title(view), /0s/)
  h.advance(5000); view = h.renderComponent(h.QuotaChip, props)
  assert.doesNotMatch(title(view), /Expired/, 'Host minimum TTL still applies to tooltip freshness')
  h.setVisible(false); h.renderComponent(h.QuotaChip, props)
  assert.equal(h.timers.size, 0)
  h.unmount()
})

test('child activity uses independent running status and native timing without conflating unknown with stopped', () => {
  const h = harness(), catalog = [{ id: 'one', label: 'worker' }, { id: 'two' }, { id: 'three' }]
  const state = { byId: { one: { running: false } }, projectionsBySession: {
    one: { values: { subagentTiming: { settledMs: 5000, active: { since: 10000, through: 14000 } } } },
  } }
  const rows = h.childActivityRows(catalog, state, new Map([['one', { running: true }], ['two', { running: false }]]))
  assert.equal(rows[0].running, true)
  assert.equal(rows[1].running, false)
  assert.equal(rows[2].running, null)
  assert.equal(h.childElapsed(rows[0], 20000), 15)
  rows[0].running = false
  assert.equal(h.childElapsed(rows[0], 90000), 9)
  assert.equal(h.childElapsed(rows[2], 90000), null)
  const synthetic = h.childActivityRows([{ id: 'cold' }], { ids: [], byId: { cold: { running: false } } }, null)
  assert.equal(synthetic[0].running, null)
  const baseline = h.childActivityRows([{ id: 'cold' }], { ids: ['cold'], byId: { cold: { running: false } } }, null)
  assert.equal(baseline[0].running, false)
})

test('a child that settled long ago is not replayed as just-stopped', () => {
  // The fade window belongs to the stop, not to this mount: using the mount time
  // made every session switch replay 5s of fade plus 15s of removal for children
  // that had settled hours earlier, so the chip appeared out of nowhere.
  const settle = ms => ({ children: [{ id: 'one', settledAt: Date.now() - ms }] })
  const propsFor = ms => ({ useProjection: key => key === 'subagentCatalog' ? [{ id: 'one', label: 'worker', createdAt: 1 }] : settle(ms),
    useSessions: select => select({ ids: ['one'], byId: { one: { running: false } } }),
    useSessionStatus: select => select(new Map()) })
  // Separate mounts: the stop time is remembered per mount, which is the point.
  const old = harness()
  assert.equal(old.renderComponent(old.ActivityRow, propsFor(10 * 60000)), null, 'an old stop is not shown at all')
  old.unmount()
  const fresh = harness()
  assert.ok(fresh.renderComponent(fresh.ActivityRow, propsFor(2000)), 'a fresh stop is shown')
  fresh.unmount()
})

test('activity details are bounded and tick only while visible, open and running', () => {
  const h = harness(), catalog = Array.from({ length: 20 }, (_, i) => ({ id: 'child-' + i, label: 'Worker ' + i }))
  const props = { useProjection: () => catalog, useSessions: select => select({ byId: {} }),
    useSessionStatus: select => select(new Map([[catalog[0].id, { running: true }]])) }
  let view = h.renderComponent(h.ActivityRow, props)
  assert.equal(view.children[0].children[0], 'Subagents 0/20 · ?19')
  assert.match(view.children[0].props['data-peek'], /1 running.*19 unknown/)
  assert.equal(h.timers.size, 0)
  view.children[0].props.onClick()
  view = h.renderComponent(h.ActivityRow, props)
  assert.equal(view.children[1].children[2].length, 12)
  assert.equal(h.timers.size, 1)
  h.setVisible(false); h.renderComponent(h.ActivityRow, props)
  assert.equal(h.timers.size, 0)
  h.unmount()
})

test('child details use actual consumed model and catalog mode, never pending model selection', () => {
  const h = harness(), catalog = [{ id: 'one', mode: 'continuable' }, { id: 'two', mode: 'unknown' }]
  const rows = h.childActivityRows(catalog, { byId: { one: { projectionValues: {
    modelSelection: { lastUsed: { model: 'used-model', reasoningEffort: 'high' }, next: { model: 'pending-model', reasoningEffort: 'max' } },
  } } }, projectionsBySession: { two: { values: { modelSelection: { lastUsed: null, next: { model: 'never-used' } } } } } }, null)
  assert.equal(rows[0].mode, 'continuable'); assert.equal(rows[0].model, 'used-model')
  assert.equal(rows[0].effort, 'high')
  assert.equal(rows[1].mode, 'unknown'); assert.equal(rows[1].model, null)
  assert.equal(rows[1].effort, null)
})

test('collapsed and hidden Subagents skip metadata; open panels read only twelve children', () => {
  const h = harness(), catalog = Array.from({ length: 500 }, (_, i) => ({ id: 'worker-' + i, label: 'Worker ' + i, createdAt: i }))
  let modelReads = 0
  const ids = catalog.map(child => child.id)
  ids.indexOf = () => { throw new Error('baseline membership must use a set') }
  const state = { ids, byId: {}, projectionsBySession: {} }
  for (const child of catalog) {
    state.byId[child.id] = { running: true }
    const values = {}
    Object.defineProperty(values, 'modelSelection', { enumerable: true, get() { modelReads++; return { lastUsed: { model: 'used-model', reasoningEffort: 'high' } } } })
    state.projectionsBySession[child.id] = { values }
  }
  const props = { sessionId: 'parent', useProjection: () => catalog, useSessions: select => select(state) }
  let view = h.renderComponent(h.ActivityRow, props)
  assert.equal(view.children[0].children[0], 'Subagents 0/500')
  assert.equal(modelReads, 0)
  view.children[0].props.onClick(); view = h.renderComponent(h.ActivityRow, props)
  assert.equal(modelReads, 12)
  assert.equal(view.children[1].children[2].length, 12)
  modelReads = 0
  h.setVisible(false); h.renderComponent(h.ActivityRow, props)
  assert.equal(modelReads, 0)
  h.unmount()
})

test('stopped Subagents fade at 5s, disappear at 15s and resume with a fresh lifetime', () => {
  const h = harness(), catalog = [{ id: 'worker' }], statuses = new Map([['worker', { running: true }]])
  const props = { sessionId: 'parent', useProjection: () => catalog, useSessionStatus: select => select(statuses) }
  let view = h.renderComponent(h.ActivityRow, props)
  assert.equal(view.children[0].children[0], 'Subagents 0/1')
  assert.equal(h.timeouts.size, 0)
  statuses.set('worker', { running: false }); view = h.renderComponent(h.ActivityRow, props)
  assert.equal(view.children[0].children[0], 'Subagents 1/1')
  assert.equal(view.children[0].props.style.opacity, 1)
  h.advance(4999); view = h.renderComponent(h.ActivityRow, props)
  assert.equal(view.children[0].props.style.opacity, 1)
  h.advance(1); view = h.renderComponent(h.ActivityRow, props)
  assert.equal(view.children[0].props.style.opacity, 0.6)
  h.advance(9999); assert.ok(h.renderComponent(h.ActivityRow, props))
  h.advance(1); assert.equal(h.renderComponent(h.ActivityRow, props), null)
  assert.equal(h.timeouts.size, 0)
  statuses.set('worker', { running: true }); view = h.renderComponent(h.ActivityRow, props)
  assert.equal(view.children[0].props.style.opacity, 1)
  statuses.set('worker', { running: false }); view = h.renderComponent(h.ActivityRow, props)
  h.advance(5000); view = h.renderComponent(h.ActivityRow, props)
  assert.equal(view.children[0].props.style.opacity, 0.6)
  h.unmount(); assert.equal(h.timeouts.size, 0)
})

test('Subagent expiry is per child, preserves running and unknown rows, and pauses timers when hidden', () => {
  const h = harness(), catalog = [{ id: 'old' }, { id: 'running' }, { id: 'unknown' }]
  const statuses = new Map([['old', { running: false }], ['running', { running: true }]])
  const props = { sessionId: 'parent', useProjection: () => catalog, useSessionStatus: select => select(statuses) }
  let view = h.renderComponent(h.ActivityRow, props)
  view.children[0].props.onClick(); view = h.renderComponent(h.ActivityRow, props)
  h.advance(5000); view = h.renderComponent(h.ActivityRow, props)
  assert.equal(view.children[0].props.style.opacity, 1, 'live chip stays legible')
  assert.equal(view.children[1].children[2].find(row => row.props.key === 'old').props.style.opacity, 0.6)
  h.setVisible(false); assert.equal(h.renderComponent(h.ActivityRow, props), null)
  assert.equal(h.timeouts.size, 0); assert.equal(h.timers.size, 0)
  h.advance(10000); h.setVisible(true); view = h.renderComponent(h.ActivityRow, props)
  assert.equal(view.children[0].children[0], 'Subagents 1/3 · ?1')
  view.children[0].props.onClick(); view = h.renderComponent(h.ActivityRow, props)
  assert.equal(view.children[1].children[2].length, 2)
  h.unmount(); assert.equal(h.timeouts.size, 0); assert.equal(h.timers.size, 0)
})

test('Subagent lifetime is isolated by parent session and disabled for settings previews', () => {
  const h = harness(), props = { sessionId: 'first', useProjection: () => [{ id: 'worker' }], useSessionStatus: select => select(new Map([['worker', { running: false }]])) }
  h.renderComponent(h.ActivityRow, props); h.advance(15000)
  assert.equal(h.renderComponent(h.ActivityRow, props), null)
  assert.ok(h.renderComponent(h.ActivityRow, { ...props, sessionId: 'second' }))
  h.unmount(); assert.equal(h.timeouts.size, 0)
  const preview = harness()
  preview.renderComponent(preview.ActivityRow, { ...props, preview: true }); preview.advance(90000)
  assert.ok(preview.renderComponent(preview.ActivityRow, { ...props, preview: true }))
  assert.equal(preview.timeouts.size, 0); preview.unmount()
})

test('Subagent progress counts finished children across detail expiry, unknown status and resumption', () => {
  const h = harness(), catalog = [{ id: 'one' }, { id: 'two' }, { id: 'three' }]
  const statuses = new Map(catalog.map(child => [child.id, { running: true }]))
  const props = { sessionId: 'parent', useProjection: () => catalog, useSessionStatus: select => select(statuses) }
  const label = () => h.renderComponent(h.ActivityRow, props)?.children[0].children[0]
  assert.equal(label(), 'Subagents 0/3')
  statuses.set('one', { running: false })
  assert.equal(label(), 'Subagents 1/3')
  h.advance(15000)
  assert.equal(label(), 'Subagents 1/3', 'hiding a finished detail row cannot decrease progress or shrink the denominator')
  statuses.set('two', { running: false }); statuses.set('three', { running: false })
  assert.equal(label(), 'Subagents 3/3')
  statuses.set('one', { running: true })
  assert.equal(label(), 'Subagents 2/3', 'a resumed child is no longer finished')
  statuses.set('one', { running: false })
  assert.equal(label(), 'Subagents 3/3')
  catalog.push({ id: 'unknown' })
  assert.equal(label(), 'Subagents 3/4 · ?1', 'unknown status is not counted as finished')
  catalog.pop(); h.advance(15000)
  assert.equal(label(), undefined, 'the entire chip still expires once all finished detail rows have expired')
  h.unmount()
  assert.equal(h.timeouts.size, 0)
})

test('tools show bounded real calls, freeze settled durations and clean up hidden timers', () => {
  const now = 1700000000000, h = harness({ wallTime: now })
  const data = { activeCount: 3, tools: Array.from({ length: 20 }, (_, i) => ({ callId: String(i), name: 'tool_' + i,
    status: i < 3 ? 'running' : 'failed', startedAt: now - 12000, endedAt: i < 3 ? null : now - 2000 })), truncated: false }
  let running = true
  const props = { sessionId: 'one', useProjection: () => data, useSessionStatus: select => select(new Map([['one', { running }]])) }
  let view = h.renderComponent(h.ToolActivityRow, props)
  assert.equal(view.children[0].children[0], 'Tools 3')
  assert.match(view.children[0].props['data-peek'], /tool_0 · tool_1 \+1/)
  assert.doesNotMatch(textContent(view.children[0]), /tool_|12s/)
  assert.equal(h.timers.size, 0, 'collapsed count needs no elapsed clock')
  view.children[0].props.onClick(); view = h.renderComponent(h.ToolActivityRow, props)
  assert.equal(h.timers.size, 1)
  const list = view.children[1].children[1]
  assert.equal(list.props.className, 'slp-panel-scroll', 'only the list scrolls; the heading stays put')
  assert.equal(list.children[0].length, 12)
  assert.match(view.children[0].props['data-peek'], /not exact execution time/, 'timing caveat lives in the trigger peek')
  assert.doesNotMatch(textContent(view), /not exact execution time/)
  assert.equal(h.toolElapsed(data.tools[3], now + 30000), 10)
  h.setVisible(false); assert.equal(h.renderComponent(h.ToolActivityRow, props), null)
  assert.equal(h.timers.size, 0)
  h.setVisible(true); view = h.renderComponent(h.ToolActivityRow, props)
  view.children[0].props.onClick(); h.renderComponent(h.ToolActivityRow, props)
  data.tools.forEach(row => { row.status = 'stopped'; row.endedAt = now }); data.activeCount = 0
  view = h.renderComponent(h.ToolActivityRow, props)
  assert.match(textContent(view), /Stopped; outcome unknown/)
  assert.equal(h.timers.size, 0)
  view.children[0].props.onClick(); assert.equal(h.renderComponent(h.ToolActivityRow, props), null)
  data.tools[0].status = 'running'; data.activeCount = 1
  running = false; assert.equal(h.renderComponent(h.ToolActivityRow, props), null, 'cold log tails do not imply a running tool')
  running = null; assert.equal(h.renderComponent(h.ToolActivityRow, props), null)
  running = true; data.activeCount = null
  view = h.renderComponent(h.ToolActivityRow, props)
  assert.equal(view.children[0].children[0], 'Tools ?')
  assert.equal(h.timers.size, 0)
  h.unmount()
})

test('tools read a native status keyed by the session- prefixed id', () => {
  const h = harness({ wallTime: 1700000000000 })
  const data = { activeCount: 1, tools: [{ callId: 'c', name: 'bash', status: 'running', startedAt: 1700000000000, endedAt: null }], truncated: false }
  const id = '11111111-2222-3333-4444-555555555555'
  const props = { sessionId: id, useProjection: () => data, useSessionStatus: select => select(new Map([['session-' + id, { running: true }]])) }
  assert.equal(h.renderComponent(h.ToolActivityRow, props).children[0].children[0], 'Tools 1')
  props.useSessionStatus = select => select(new Map([['session-' + id, { running: false }]]))
  assert.equal(h.renderComponent(h.ToolActivityRow, props), null)
  h.unmount()
})

test('ordering normalizes stale/duplicate ids and is shared by preview and actual construction', () => {
  const h = harness(), order = ['tools', 'cost', 'tools', 'removed']
  assert.deepEqual(JSON.parse(JSON.stringify(h.componentOrder(order))), ['tools', 'cost', 'git', 'context', 'tps', 'activity'])
  const chosen = { componentOrder: order, showTools: true, showCost: true, showGit: false, showContext: false, showTokens: false, showTps: false, showActivity: false }
  assert.deepEqual(Array.from(h.dockComponents(chosen, {}, {}).map(node => node.props.key)), ['tools', 'cost'])
  const preview = h.renderComponent(h.LayoutPreview, { config: chosen })
  assert.deepEqual(Array.from(descendants(preview, node => node.props?.key === 'tools' || node.props?.key === 'cost').map(node => node.props.key)), ['tools', 'cost'])
  h.unmount()
})

test('dock extensions: namespaced ids keep their place, replace built-ins and hide by their own switch', () => {
  const h = harness()
  assert.equal(h.isExtensionId('my-ci.status'), true)
  for (const bad of ['status', 'my ci.status', '.status', 'a.' + 'x'.repeat(40), 42, null]) assert.equal(h.isExtensionId(bad), false, String(bad))
  // A saved extension id survives even while its plugin is not loaded; malformed ids do not.
  assert.deepEqual(Array.from(h.componentOrder(['my-ci.status', 'tools', 'bogus', 'my-ci.status'])), ['my-ci.status', 'tools', 'git', 'context', 'tps', 'cost', 'activity'])
  // Loaded extensions the saved order has not seen go to the end.
  assert.deepEqual(Array.from(h.layoutOrder(['tools'], [{ id: 'new.one' }, { id: 'tools' }])).slice(-1), ['new.one'])
  // At the 48-id cap, unloaded ids give way (last saved first), so a new item stays movable.
  const stale = Array.from({ length: 42 }, (_, i) => 'gone.p' + i)
  const full = h.layoutOrder([...stale, 'git', 'context', 'tps', 'cost', 'activity', 'tools'], [{ id: 'gone.p0' }, { id: 'new.one' }])
  assert.equal(full.length, 48)
  assert.deepEqual([full[0], full.at(-1), full.includes('gone.p41'), full.includes('gone.p40')], ['gone.p0', 'new.one', false, true])
  const moved = h.reorderComponent(full, 'new.one', 'gone.p0', false)
  assert.deepEqual(Array.from(moved).slice(0, 2), ['new.one', 'gone.p0'])
  // A throwing label falls back to the id instead of crashing the row.
  const slotsStub = { entriesOfSlot: () => [{ options: { id: 'bad.label', label: () => { throw new Error('boom') } } }, { options: { id: 'ok.label', label: () => 'OK' } }] }
  assert.deepEqual(h.dockExtensionsOf(slotsStub).map(item => item.label), ['bad.label', 'OK'])
  assert.equal(h.componentEnabled({ hiddenComponents: ['my-ci.status'] }, 'my-ci.status'), false)
  assert.equal(h.componentEnabled({}, 'my-ci.status'), true)
  const config = { componentOrder: ['my-ci.status', 'tps', 'gone.plugin', 'git'], showGit: true, showTps: true, showContext: false, showCost: false, showActivity: false, showTools: false }
  const drawn = []
  const nodes = h.dockComponents(config, {}, { data: null }, [{ id: 'my-ci.status', label: 'CI' }, { id: 'tps', label: 'Better TPS' }], id => { drawn.push(id); return { key: id, props: { key: id } } })
  // Order follows the saved list; an unloaded id draws nothing; `tps` is the extension, under showTps.
  assert.deepEqual(Array.from(nodes.map(node => node.key || node.props.key)), ['my-ci.status', 'tps', 'git'])
  assert.deepEqual(drawn, ['my-ci.status', 'tps'])
  assert.equal(h.dockComponents({ ...config, showTps: false }, {}, {}, [{ id: 'tps', label: 'Better TPS' }], id => ({ key: id, props: { key: id } })).some(node => node.props.key === 'tps'), false)
  // Extensions between built-ins do not turn a preset layout into "custom".
  assert.equal(h.matchingPreset({ ...h.layoutPreset('balanced'), componentOrder: ['my-ci.status', ...h.layoutPreset('balanced').componentOrder] }), 'balanced')
  h.unmount()
})

test('presets and reorder persist only layout fields, with immediate draft preview', async () => {
  const h = harness()
  h.setConfig({ enabled: true, providers: [{ id: 'deepseek', apiKeyEnv: 'EXISTING_REF' }], quotaOnStep: false, showDeepseekPeak: false })
  h.renderComponent(h.SettingsPage)
  function editor() { const page = h.renderComponent(h.SettingsPage); return descendants(page, node => node.type === h.LayoutEditor)[0] }
  let item = editor(), view = h.LayoutEditor(item.props)
  descendants(view, node => node.type === 'button' && textContent(node) === 'Activity first')[0].props.onClick()
  item = editor()
  assert.equal(item.props.config.componentOrder[0], 'tools')
  assert.equal(h.matchingPreset(item.props.config), 'activity')
  assert.equal(item.props.config.providers[0].apiKeyEnv, 'EXISTING_REF')
  assert.equal(item.props.config.showDeepseekPeak, false)
  assert.equal(h.mutations.length, 0, 'preview changes precede debounced save')
  h.advance(700); await flush()
  const keys = h.mutations[0].map(op => op.path[0])
  assert.ok(keys.includes('componentOrder')); assert.ok(keys.includes('showTools'))
  assert.ok(!keys.some(key => /provider|account|quota|peak|enabled/i.test(key)))
  item = editor(); view = h.LayoutEditor(item.props)
  descendants(view, node => node.type === 'button' && node.props['aria-label'] === 'Move Tool activity down')[0].props.onClick()
  assert.equal(editor().props.config.componentOrder[0], 'activity')
  assert.equal(h.matchingPreset(editor().props.config), 'custom')
  h.advance(700); await flush()
  assert.deepEqual(Array.from(h.mutations[1].map(op => op.path[0])), ['componentOrder'])
  h.unmount()
})

test('drag insertion moves before/after either direction and never duplicates or loses hidden widgets', () => {
  const h = harness(), order = Array.from(h.componentOrder())
  assert.deepEqual(Array.from(h.reorderComponent(order, 'tools', 'git', false)), ['tools', 'git', 'context', 'tps', 'cost', 'activity'])
  assert.deepEqual(Array.from(h.reorderComponent(order, 'git', 'cost', true)), ['context', 'tps', 'cost', 'git', 'activity', 'tools'])
  for (const [source, target] of [['git', 'git'], ['unknown', 'git'], ['git', 'unknown']]) assert.deepEqual(Array.from(h.reorderComponent(order, source, target)), order)
  assert.equal(new Set(h.reorderComponent(order, 'cost', 'tools', true)).size, 6)
})

test('pointer drag commits once on drop, while cancel, outside release and keyboard preserve the intended scope', () => {
  for (const pointerType of ['mouse', 'touch']) {
    const h = harness(), chosen = { ...h.layoutPreset('balanced'), showCost: false }, changes = []
    const view = h.LayoutEditor({ config: chosen, onChange: patch => changes.push(patch) })
    const treeList = descendants(view, node => node.props?.className === 'slp-order-list')[0]
    const handles = descendants(view, node => node.props?.className === 'slp-drag-handle')
    const rows = chosen.componentOrder.map((id, i) => {
      const attributes = { 'data-component': id }
      return { getAttribute: key => attributes[key], setAttribute: (key, value) => { attributes[key] = value }, removeAttribute: key => { delete attributes[key] },
        getBoundingClientRect: () => ({ top: i * 30, bottom: i * 30 + 30, height: 30 }) }
    })
    const list = { children: rows, getBoundingClientRect: () => ({ left: 0, right: 260, top: 0, bottom: 210 }) }
    let captured = false
    const handle = { closest: () => list, matches: () => false, focus() {},
      setPointerCapture() { captured = true }, hasPointerCapture: () => captured, releasePointerCapture() { captured = false } }
    const event = (currentTarget, y = 15, x = 10) => ({ currentTarget, pointerId: 9, pointerType, button: 0, isPrimary: true,
      clientX: x, clientY: y, preventDefault() {}, stopPropagation() {} })
    handles[0].props.onPointerDown(event(handle))
    treeList.props.onPointerMove(event(list, 100))
    assert.equal(changes.length, 0, 'drag position does not persist intermediate changes')
    assert.equal(rows[3].getAttribute('data-drop'), 'before')
    treeList.props.onPointerUp(event(list, 100))
    assert.equal(changes.length, 1); assert.deepEqual(Object.keys(changes[0]), ['componentOrder'])
    assert.deepEqual(Array.from(changes[0].componentOrder), ['context', 'tps', 'git', 'cost', 'activity', 'tools'])
    assert.equal(chosen.showCost, false); assert.equal(captured, false)
    assert.equal(list.slpOrderDrag, undefined); assert.ok(rows.every(row => row.getAttribute('data-drop') === undefined))
    handles[0].props.onPointerDown(event(handle)); treeList.props.onPointerMove(event(list, 170))
    treeList.props.onPointerCancel(event(list)); assert.equal(changes.length, 1); assert.equal(captured, false)
    handles[0].props.onPointerDown(event(handle)); treeList.props.onPointerMove(event(list, 170))
    treeList.props.onPointerUp(event(list, 170, 300)); assert.equal(changes.length, 1)
    handles[0].props.onPointerDown(event(handle)); treeList.props.onKeyDown({ ...event(list), key: 'Escape' })
    assert.equal(list.slpOrderDrag, undefined); assert.equal(changes.length, 1)
    handles[0].props.onKeyDown({ ...event(handle), key: 'ArrowDown' })
    assert.equal(changes.length, 2); assert.equal(changes[1].componentOrder[0], 'context')
    h.unmount()
  }
})

test('sample component details acquire no sessions, network sources or clocks', () => {
  const h = harness(), preview = h.renderComponent(h.LayoutPreview, { config: h.layoutPreset('activity') })
  const row = descendants(preview, node => node.props?.className === 'slp-row')[0]
  for (const element of row.children[0]) {
    const sampleHarness = harness()
    let output = sampleHarness.renderComponent(element.type, element.props)
    const button = descendants(output, node => node.type === 'button')[0]
    if (button) { button.props.onClick(); output = sampleHarness.renderComponent(element.type, element.props) }
    assert.equal(sampleHarness.requests.length, 0); assert.equal(sampleHarness.sources.length, 0); assert.equal(sampleHarness.timers.size, 0)
    sampleHarness.unmount()
  }
  assert.equal(h.requests.length, 0); assert.equal(h.timers.size, 0)
  h.unmount()
})

test('cost UI exposes partial coverage and unknown pricing instead of fabricated zero', () => {
  const h = harness()
  assert.match(h.estimateCost({ pricedMessages: 0, unpricedMessages: 2 }), /Unpriced/)
  assert.match(h.estimateCost({ pricedMessages: 1, unpricedMessages: 2, amountCny: 0.0012 }), /0\.00.*subtotal/)
  assert.match(h.estimateCost({ pricedMessages: 1, unpricedMessages: 0, amountCny: null }), /Unpriced/, 'a priced count without an amount stays unknown')
  const bucket = { pricedMessages: 1, unpricedMessages: 0, amountCny: 0.0012 }
  const props = { useProjection: () => ({ currentTurn: bucket, session: bucket, pricingAsOf: '2026-10-02T04:24:12Z' }) }
  let view = h.renderComponent(h.CostRow, props)
  assert.match(view.children[0].props['data-peek'], /API reference cost.*1 priced/)
  assert.equal(view.children[0].children[0], '≈¥0.00')
  assert.doesNotMatch(view.children[0].children[0], /Turn|Session|subtotal/)
  view.children[0].props.onClick(); view = h.renderComponent(h.CostRow, props)
  assert.ok(view.children[1])
  assert.match(descendants(view, node => node.props?.className === 'slp-hint')[0].props['data-tip'], /DeepSeek CNY table/)
  assert.match(textContent(view), /Breakdown needs Host update/)
  h.unmount()
})

test('cost UI shows native USD amounts, separate currencies, source freshness and unpriced reasons', () => {
  const h = harness()
  assert.equal(h.estimateCost({ pricedMessages: 1, amountUsd: 0.25 }, true), '$0.25')
  assert.equal(h.estimateCost({ pricedMessages: 2, amountCny: 1, amountUsd: 2 }, true), '¥1.00 + $2.00')
  const data = { session: { pricedMessages: 1, unpricedMessages: 1, amountUsd: 0.25, sources: { official: 1 }, vendors: { openai: 1 }, reasons: { 'cache-write-rate-unknown': 1 } }, catalog: { version: '0.87.1', generatedAt: 1790105504346 } }
  const props = { useProjection: () => data }
  let view = h.renderComponent(h.CostRow, props)
  assert.equal(view.children[0].children[0], '≈$0.25')
  assert.match(view.children[0].props['data-peek'], /Unknown cache-write price/)
  view.children[0].props.onClick(); view = h.renderComponent(h.CostRow, props)
  assert.match(textContent(view), /1 priced · 1 unpriced \(OpenAI\)/, 'the priced count names the model vendor')
  assert.doesNotMatch(textContent(view), /catalog generated|same reference rates/)
  const tip = descendants(view, node => node.props?.className === 'slp-hint')[0].props['data-tip']
  assert.match(tip, /Official catalog 0\.87\.1/)
  assert.doesNotMatch(tip, /not a bill|Input is uncached/, 'the tooltip carries provenance only')
  // The cost figure never asks the network for a price. The only request it may
  // make is this plugin's own Host route for today's cross-session total.
  assert.ok(h.requests.every(request => String(request.url).indexOf('/statusline/api/') === 0), 'cost rendering never queries prices online')
  assert.ok(!h.requests.some(request => /today-spend/.test(String(request.url)) && request.url.indexOf('https') === 0))
  assert.doesNotMatch(textContent(view), /per hour/, 'no request span: no hourly rate')
  data.activeFrom = 0; data.activeTo = 4 * 60000
  view = h.renderComponent(h.CostRow, props)
  assert.doesNotMatch(textContent(view), /per hour/, 'spans under five minutes swing too much to show')
  data.activeTo = 30 * 60000; data.session = { ...data.session, amountCny: 1 }
  view = h.renderComponent(h.CostRow, props)
  assert.match(textContent(view), /≈¥2\.00 \+ \$0\.50 per hour/, 'both currencies over the request span')
  h.unmount()
})

test('the today total is asked for only while its panel is open', () => {
  const h = harness()
  const data = { session: { pricedMessages: 1, unpricedMessages: 0, amountUsd: 0.25, sources: { official: 1 }, vendors: { openai: 1 } } }
  const props = { useProjection: () => data }
  const todayCalls = () => h.requests.filter(request => /today-spend/.test(String(request.url))).length
  let view = h.renderComponent(h.CostRow, props)
  const chip = view.children[0]
  // The figure is one line inside the panel, and a Host refresh replays the
  // session corpus; a shut panel must not pay for it.
  assert.equal(todayCalls(), 0, 'a shut panel asks for nothing')
  assert.equal(h.timers.size, 0, 'and keeps no poll')
  chip.props.onClick()
  view = h.renderComponent(h.CostRow, props)
  assert.equal(todayCalls(), 1, 'opening the panel asks once')
  assert.equal(h.timers.size, 1, 'and keeps one poll')
  h.tick()
  assert.equal(todayCalls(), 2, 'the poll repeats while it stays open')
  chip.props.onClick()
  h.renderComponent(h.CostRow, props)
  assert.equal(h.timers.size, 0, 'closing the panel clears the poll')
  h.unmount()
})

test('compact cost chart and rows share currency subtotals without rounding bar widths', () => {
  const h = harness(), part = (usd, cny = null) => ({ amountUsd: usd, amountCny: cny,
    tokensUsd: usd === null ? null : Math.round(usd * 1e6), tokensCny: cny === null ? null : Math.round(cny * 1e6) })
  const bucket = { pricedMessages: 1, unpricedMessages: 0, ...part(10), sources: { official: 1 },
    breakdown: { input: part(2), cache: part(3), output: part(5) } }
  const props = { useProjection: () => ({ session: bucket }) }
  let view = h.renderComponent(h.CostRow, props)
  const bars = node => descendants(node, item => item.props?.className === 'slp-cost-bar')
  const widths = bar => descendants(bar, item => item.props?.className === 'slp-cost-segment slp-cost-tint').map(item => parseFloat(item.props.style.width))
  assert.equal(bars(view).length, 0, 'collapsed panels do not build a chart')
  view.children[0].props.onClick(); view = h.renderComponent(h.CostRow, props)
  let tables = descendants(view, node => node.type === 'table')
  assert.equal(tables.length, 1)
  assert.match(textContent(tables[0]), /Input 2M \$2\.00 20%\s+Cache 3M \$3\.00 30%\s+Output 5M \$5\.00 50%/)
  assert.equal(descendants(tables[0], node => node.props?.className === 'slp-cost-tokens')[0].props.title, '2000000 tokens')
  assert.deepEqual(widths(bars(view)[0]), [20, 30, 50])
  assert.doesNotMatch(textContent(view), /0 unpriced|catalog generated/)
  Object.assign(bucket, part(10, 20))
  Object.assign(bucket.breakdown.input, part(2, 10)); Object.assign(bucket.breakdown.cache, part(3, 4)); Object.assign(bucket.breakdown.output, part(5, 6))
  view = h.renderComponent(h.CostRow, props)
  tables = descendants(view, node => node.type === 'table')
  assert.equal(tables.length, 2)
  assert.match(textContent(tables[0]), /Input 10M ¥10\.00 50%\s+Cache 4M ¥4\.00 20%\s+Output 6M ¥6\.00 30%/)
  assert.deepEqual(bars(view).map(widths), [[50, 20, 30], [20, 30, 50]], 'currencies each have their own chart')
  for (const key of ['input', 'cache', 'output']) Object.assign(bucket.breakdown[key], part(0))
  Object.assign(bucket, part(0))
  view = h.renderComponent(h.CostRow, props)
  assert.doesNotMatch(textContent(view), /NaN|Infinity|100%/)
  assert.equal(widths(bars(view)[0]).length, 0, 'zero subtotal leaves the chart empty')
  Object.assign(bucket, part(0.0201))
  Object.assign(bucket.breakdown.input, part(0.01)); Object.assign(bucket.breakdown.cache, part(0.0001)); Object.assign(bucket.breakdown.output, part(0.01))
  view = h.renderComponent(h.CostRow, props)
  assert.match(textContent(view), /Input 10K \$0\.01/)
  assert.match(textContent(view), /Cache 0\.1K \$0\.00 0\.5%/)
  delete bucket.breakdown.input.tokensUsd
  assert.match(textContent(h.renderComponent(h.CostRow, props)), /Input — \$0\.01/, 'older hosts never show fabricated zero tokens')
  assert.ok(Math.abs(widths(bars(view)[0])[1] - 100 / 201) < 1e-12, 'tiny components retain precise chart proportions')
  delete bucket.breakdown.cache
  assert.equal(bars(h.renderComponent(h.CostRow, props)).length, 0, 'incomplete breakdown never renders a misleading chart')
  // Same rule as above: no price is fetched, but the local today-total route is allowed.
  assert.ok(h.requests.every(request => String(request.url).indexOf('/statusline/api/') === 0))
  h.unmount()
})

test('cost panel fits clipping containers at its final animation size and follows container resize', () => {
  const layout = { width: 390, observers: [] }, h = harness({ panelLayout: layout })
  let containerLeft = 282, scale = 0.97
  const container = { overflowX: 'auto', getBoundingClientRect: () => ({ left: containerLeft, right: 390, width: 390 - containerLeft }) }
  const panel = { style: {}, get offsetWidth() { return Math.min(248, Number.parseFloat(this.style.maxWidth) || 248) },
    getBoundingClientRect() {
      const width = this.offsetWidth, right = 270 - (Number.parseFloat(this.style.right) || 0), inset = width * (1 - scale) / 2
      return { left: right - width + inset, right: right - inset, width: width * scale }
    } }
  const props = { useProjection: () => ({ session: { pricedMessages: 1, unpricedMessages: 0, amountUsd: 1 } }) }
  let view = h.renderComponent(h.CostRow, props)
  view.props.ref.current = { parentElement: container, querySelector: () => panel }
  view.children[0].props.onClick(); h.renderComponent(h.CostRow, props)
  assert.equal(panel.offsetWidth, 84)
  assert.ok(layout.observers[0].nodes.has(container), 'container changes are observed even if trigger size stays unchanged')
  containerLeft = 56
  layout.observers[0].callback()
  scale = 1
  const bounds = panel.getBoundingClientRect()
  assert.equal(panel.offsetWidth, 248, 'panel recovers its width after native layout finishes resizing')
  assert.ok(bounds.left >= 68 && bounds.right <= 378, 'the final animation frame remains inside the clipping container')
  h.unmount()
  assert.equal(layout.observers[0].nodes.size, 0, 'closed panels release resize observations')
})

test('opening quota details keeps the last fetch time; the panel Refresh button forces a query', () => {
  for (const [name, data] of [
    ['provider', { style: 'balance', remaining: 12, currency: 'CNY' }],
    ['provider', { style: 'windows', windows: [{ label: '5h', usedPercent: 23 }] }],
    ['codex', { style: 'windows', windows: [{ id: 'primary', usedPercent: 20, minutes: 300 }] }],
    ['antigravity', { style: 'windows', windows: [{ id: 'gemini-5h', group: 'gemini', minutes: 300, usedPercent: 20, remainingPercent: 80 }] }],
    ['opencode', { style: 'windows', windows: [{ id: 'rolling', minutes: 300, short: '5h', usedPercent: 20 }] }],
  ]) {
    const h = harness(); let calls = 0
    const props = { kind: name, provider: { label: 'Test' }, data, refresh() { calls++ } }
    let view = h.renderComponent(h.QuotaLine, props)
    view.children[0].props.onClick()
    assert.equal(calls, 0, name + ' opening does not reset the fetch time')
    view = h.renderComponent(h.QuotaLine, props)
    const panel = view.children[1].children[0]
    assert.ok(panel, name + ' opens details')
    const body = typeof panel.type === 'function' ? panel.type(panel.props) : panel
    const foot = descendants(body, node => node.type?.name === 'PanelFoot')[0]
    assert.ok(foot, name + ' has a details footer')
    const rendered = foot.type(foot.props)
    const refresh = descendants(rendered, node => node.type === 'button' && node.props?.className === 'slp-link-btn')[0]
    assert.ok(refresh, name + ' has an explicit Refresh button')
    refresh.props.onClick({ stopPropagation() {} })
    assert.equal(calls, 1, name + ' Refresh forces a query')
    h.unmount()
  }
})

test('every quota chip opens details on click without refreshing or bypassing the cache', () => {
  for (const [name, data] of [
    ['provider', { style: 'windows', windows: [{ label: '5h', usedPercent: 23 }] }],
    ['provider', { style: 'balance', remaining: 12, currency: 'CNY' }],
    ['codex', { ...{ style: 'windows', windows: [{ id: 'primary', usedPercent: 20, minutes: 300 }] }, plan: 'plus' }],
    ['antigravity', { style: 'windows', windows: [{ id: 'gemini-5h', group: 'gemini', minutes: 300, usedPercent: 20, remainingPercent: 80 }] }],
    ['opencode', { style: 'windows', windows: [{ id: 'rolling', minutes: 300, short: '5h', usedPercent: 20 }] }],
  ]) {
    const h = harness(); let calls = 0
    const props = { kind: name, provider: { label: 'Test' }, data, refresh() { calls++ } }
    const render = () => h.renderComponent(h.QuotaLine, props)
    const stale = render().children[0]
    assert.equal(stale.type, 'button', name)
    assert.equal(stale.props['aria-expanded'], false)
    stale.props.onClick()
    assert.ok(render().children[1], name + ' opens details')
    stale.props.onClick()
    assert.equal(render().children[1], null, name + ' closes even from a handler of an older render')
    assert.equal(calls, 0, name + ' opening or closing never bypasses the cache')
    h.unmount()
  }
})

test('quota errors are retry buttons with localized reasons; loading is inert', () => {
  const h = harness(); let calls = 0
  for (const [name, error, reason] of [['codex', 'no-credential', /Codex/], ['antigravity', 'no-credential', /Antigravity/], ['provider', 'auth', /credential invalid/], ['opencode', 'network', /quota fetch failed/]]) {
    const chip = h.QuotaLine({ kind: name, provider: { label: 'Test' }, error, refresh() { calls++ } }).children[0]
    assert.equal(chip.type, 'button', name)
    assert.match(chip.props.title, reason)
    chip.props.onClick()
    assert.equal(h.QuotaLine({ kind: name, provider: { label: 'Test' }, data: null, error: null, refresh() {} }).children[0].type, 'span')
  }
  assert.equal(calls, 4)
  // Every Host failure code has a readable label; the raw code stays in the tooltip.
  const codes = [
    ['invalid-response', 'bad response'], ['invalid-json', 'bad response'], ['body-too-large', 'bad response'],
    ['not-found', 'not found'], ['disabled', 'disabled'], ['unauthorized', 'sign-in needed'],
    ['forbidden', 'request rejected'], ['aborted', 'cancelled'], ['busy', 'busy'],
  ]
  for (const [code, label] of codes) {
    const chip = h.QuotaLine({ kind: 'provider', provider: { id: 'deepseek', label: 'DeepSeek' }, error: code, refresh() {} }).children[0]
    assert.equal(textContent(chip).replace(/\s+/g, ' ').trim(), 'DeepSeek ' + label, code)
    assert.match(chip.props.title, new RegExp('\\(' + code + '\\)'), code)
    assert.doesNotMatch(textContent(chip), /unavailable/, code + ' is not the fallback')
  }
  // An unknown code keeps the fallback but still names itself in the tooltip.
  const unknown = h.QuotaLine({ kind: 'provider', provider: { label: 'DeepSeek' }, error: 'fixture-unknown', refresh() {} }).children[0]
  assert.equal(textContent(unknown).replace(/\s+/g, ' ').trim(), 'DeepSeek unavailable')
  assert.match(unknown.props.title, /\(fixture-unknown\)/)
})

test('a plain-text authenticated route rejection keeps its HTTP status as the code', async () => {
  const h = harness()
  const resource = { kind: 'provider', id: 'deepseek', modelProvider: 'deepseek-account', key: 'provider:deepseek' }
  const unauthorized = h.quotaRequest(resource, true)
  h.requests[0].resolve({ status: 401, plain: true })
  const unauthorizedResult = await unauthorized
  assert.equal(unauthorizedResult.ok, false)
  assert.equal(unauthorizedResult.error, 'unauthorized')
  const forbidden = h.quotaRequest(resource, true)
  h.requests[1].resolve({ status: 403, plain: true })
  const forbiddenResult = await forbidden
  assert.equal(forbiddenResult.ok, false)
  assert.equal(forbiddenResult.error, 'forbidden')
  const missing = h.quotaRequest(resource, true)
  h.requests[2].resolve({ status: 404, plain: true })
  const missingResult = await missing
  assert.equal(missingResult.ok, false)
  assert.equal(missingResult.error, 'invalid-response')
  h.unmount()
})

test('failed quota chips name the error and expose exhausted recovery without inventing a number', () => {
  const h = harness()
  for (const name of ['codex', 'antigravity', 'provider', 'opencode']) {
    const chip = h.QuotaLine({ kind: name, provider: { label: 'Test' }, error: 'network', retryExhausted: true, refresh() {} }).children[0]
    assert.match(textContent(chip), /network error.*3 retries used/)
    assert.doesNotMatch(textContent(chip), /\?|\d+%/)
    assert.match(chip.props.title, /Automatic retries exhausted.*refocus/)
    assert.equal(chip.props['data-retry-exhausted'], 'true')
  }
})

test('used/left mode reads the same in chip, tooltip and details, and colour tracks consumption', () => {
  const sources = [
    ['antigravity', { style: 'windows', windows: [{ id: 'gemini-5h', group: 'gemini', minutes: 300, usedPercent: 14, remainingPercent: 86 }, { id: 'gemini-weekly', group: 'gemini', minutes: 10080, usedPercent: 90, remainingPercent: 10 }] }],
    ['codex', { style: 'windows', windows: [{ id: 'primary', usedPercent: 14, minutes: 300 }, { id: 'secondary', usedPercent: 90, minutes: 10080 }] }],
    ['provider', { style: 'windows', windows: [{ label: '5h', usedPercent: 14 }, { label: '7d', usedPercent: 90 }] }],
    ['opencode', { style: 'windows', windows: [{ id: 'rolling', minutes: 300, short: '5h', usedPercent: 14 }, { id: 'weekly', minutes: 10080, short: '7d', usedPercent: 90 }] }],
  ]
  for (const [name, data] of sources) {
    for (const [mode, shown, hidden, word] of [['used', /14%.*90%/, /86%|10%/, /14% used/], ['left', /86%.*10%/, /14%|90%/, /86% left/]]) {
      const h = harness(), props = { kind: name, provider: { label: 'Test' }, data, mode, refresh() {} }
      let view = h.renderComponent(h.QuotaLine, props)
      assert.match(textContent(view.children[0]), shown, name + ' ' + mode)
      assert.doesNotMatch(textContent(view.children[0]), hidden, name + ' ' + mode)
      assert.ok(descendants(view.children[0], node => word.test(node.props?.title || '')).length, name + ' tooltip')
      const red = descendants(view.children[0], node => node.props?.style?.background === 'var(--dsw-alias-state-error-primary)')
      assert.equal(red.length, 1, name + ' the 90%-used window stays red in either mode')
      view.children[0].props.onClick()
      view = h.renderComponent(h.QuotaLine, props)
      const opened = view.children[1].children[0]
      const panel = typeof opened.type === 'function' ? h.renderComponent(opened.type, opened.props) : opened
      const values = descendants(panel, node => node.props?.className === 'slp-bar-pct').map(textContent)
      assert.deepEqual(values, mode === 'used' ? ['14%', '90%'] : ['86%', '10%'], name + ' details')
      assert.match(textContent(panel), mode === 'used' ? /used/ : /left/)
      assert.doesNotMatch(textContent(panel), mode === 'used' ? /left/ : /used/)
      h.unmount()
    }
  }
})

test('QuotaChip passes the saved percentage mode, defaulting to used', () => {
  const h = harness()
  const base = { resource: { kind: 'codex', key: 'codex' }, stepCount: 0 }
  assert.equal(h.renderComponent(h.QuotaChip, { ...base, config }).children[0].props.mode, 'used')
  assert.equal(h.renderComponent(h.QuotaChip, { ...base, config: { ...config, quotaPercentMode: 'left' } }).children[0].props.mode, 'left')
  h.unmount()
})

test('QuotaChip shows the absent subscription instead of advancing to another source', async () => {
  const h = harness()
  const props = { resource: { kind: 'antigravity', key: 'antigravity' }, config, stepCount: 0, subscriptionOnly: true }
  h.renderComponent(h.QuotaChip, props)
  h.requests[0].resolve({ ok: false, error: 'no-credential' }); await flush()
  const chip = h.renderComponent(h.QuotaChip, props)
  // The status is its own component so it can hold the 10 s fade timer.
  const view = h.renderIsolated(h.QuotaUnavailable, chip.props)
  assert.equal(textContent(view), 'Subscription not found')
  assert.match(view.children[0].props.title, /not set up/)
  assert.equal(h.requests.length, 1, 'no request for another subscription kind')
  h.unmount()
})

test('the absent-subscription status leaves the header after ten seconds', () => {
  const h = harness()
  const props = { title: 'Subscription not found' }
  assert.equal(textContent(h.renderIsolated(h.QuotaUnavailable, props)), 'Subscription not found')
  h.advance(9999)
  assert.equal(textContent(h.renderComponent(h.QuotaUnavailable, props)), 'Subscription not found')
  h.advance(1)
  assert.equal(h.renderComponent(h.QuotaUnavailable, props), null, 'the chip must be removed, not just faded')
  h.unmount()
})

test('the model seat resolves the subscription the header chip would, and nothing else', () => {
  const h = harness()
  const cfg = { ...config, showCodexQuota: true, showAntigravityQuota: true, showClaudeQuota: true, showOpenCodeQuota: true, providers: [] }
  assert.equal(h.modelQuotaSource({ provider: 'codex', model: 'gpt-5-codex' }, cfg).kind, 'codex')
  assert.equal(h.modelQuotaSource({ provider: 'claude', model: 'claude-opus-4-5' }, cfg).kind, 'claude')
  assert.equal(h.modelQuotaSource({ provider: 'magpie-workbuddy', model: 'workbuddy-ai/glm-5' }, cfg).key, 'magpie:workbuddy-ai')
  // One model, one subscription: a disabled source leaves the seat empty rather
  // than borrowing another subscription's figure.
  assert.equal(h.modelQuotaSource({ provider: 'codex', model: 'gpt-5-codex' }, { ...cfg, showCodexQuota: false }), null)
  assert.equal(h.modelQuotaSource({ provider: 'openai', model: 'gpt-4o' }, cfg), null)
  const providers = [{ id: 'deepseek', label: 'DeepSeek', enabled: true, match: { providerExact: ['deepseek', 'deepseek-account'] } }]
  const accountSource = h.modelQuotaSource({ provider: 'deepseek-account', model: 'deepseek-v4' }, { ...cfg, providers })
  const apiSource = h.modelQuotaSource({ provider: 'deepseek', model: 'deepseek-v4' }, { ...cfg, providers })
  assert.equal(accountSource.kind, 'provider')
  assert.equal(accountSource.key, 'provider:deepseek:deepseek-account')
  assert.equal(apiSource.key, 'provider:deepseek:deepseek')
  assert.notEqual(accountSource.key, apiSource.key, 'signed-in DeepSeek account and API-key wallet never share a cache key')
  h.unmount()
})

test('the model rail shows the window that blocks first, and never fakes a balance ratio', () => {
  const h = harness()
  const windows = { style: 'windows', chipWindows: 2, windows: [
    { id: '5h', label: '5 hours', usedPercent: 30, remainingPercent: 70, resetInSec: 3600 },
    { id: 'week', label: '7 days', usedPercent: 82, remainingPercent: 18, resetInSec: 7200 },
    { id: 'extra', label: 'Extra', usedPercent: 5, remainingPercent: 95 },
  ] }
  assert.equal(h.modelQuotaMeter(windows, 'used').pct, 82)
  assert.equal(h.modelQuotaMeter(windows, 'left').pct, 18)
  const balance = { style: 'balance', remaining: 51.43, currency: 'CNY' }
  const balanceMeter = h.modelQuotaMeter(balance, 'used')
  assert.equal(balanceMeter.style, 'balance')
  assert.equal(balanceMeter.text, '¥51.43')
  assert.equal(balanceMeter.low, false)
  assert.equal(h.modelQuotaMeter({ style: 'balance', isAvailable: false, remaining: 2, currency: 'CNY' }, 'used').low, true)
  assert.equal(h.modelQuotaMeter(null, 'used'), null)
  // A healthy balance is a number, not a proportion: no rail to paint.
  assert.equal(h.meterPaint(h.modelQuotaMeter(balance, 'used'), 'deepseek'), null)
  assert.equal(h.meterPaint(h.modelQuotaMeter({ style: 'balance', isAvailable: false }, 'used'), 'deepseek').pct, 1)
  const paint = h.meterPaint(h.modelQuotaMeter(windows, 'used'), 'codex')
  assert.equal(paint.pct, 0.82)
  // A window subscription has no amount text: this fill is the whole reading.
  assert.match(paint.color, /42%/)
  // ...and a missing reading must not out-shout it.
  const alphaOf = color => Number(/(\d+)%/.exec(color)[1])
  const failed = h.modelQuotaFailurePaint({ id: 'codex' }, 'network')
  assert.ok(alphaOf(failed.color) < alphaOf(paint.color), 'the unknown hatch is stronger than a real reading')
  assert.ok(alphaOf(paint.color) >= 35, 'the reading is too faint to see at 3px')
  const exhausted = h.meterPaint({ style: 'windows', pct: 100, exhausted: true }, 'codex')
  assert.equal(exhausted.pct, 1)
  assert.match(exhausted.color, /state-error-primary/)
  h.unmount()
})

test('the model rail tooltip names every window and its reset', () => {
  const h = harness()
  const data = { style: 'windows', windows: [
    { label: '5 hours', usedPercent: 30, remainingPercent: 70, resetInSec: 3600 },
    { label: '7 days', usedPercent: 82, remainingPercent: 18, resetInSec: 7200 },
  ] }
  const title = h.modelQuotaTitle(data, 'Codex', 'used')
  assert.match(title, /^Codex · 5 hours 30% used \(1\.0h\)/)
  assert.match(title, /7 days 82% used \(2\.0h\)/)
  assert.equal(h.modelQuotaTitle({ style: 'balance', remaining: 51.43, currency: 'CNY' }, 'DeepSeek', 'used'), 'DeepSeek · balance ¥51.43')
  h.unmount()
})

test('a failed slot entry is reported in Settings, and only our own entries are', () => {
  const h = harness()
  // The slots we share with other plugins carry their entries too; theirs are not
  // our bug and must not appear in our panel.
  assert.equal(h.isOwnEntry({ id: 'statusline-plus-chip' }), 'statusline-plus-chip')
  assert.equal(h.isOwnEntry({ options: { id: 'statusline-plus' } }), 'statusline-plus')
  assert.equal(h.isOwnEntry({ id: 'someone-else.chip' }), '')
  assert.equal(h.isOwnEntry(null), '')
  h.noteFault('conversation.composer.dock', 'boom')
  h.noteFault('conversation.composer.dock', 'boom')
  assert.equal(h.healthState().faults.length, 1, 'a throw on every render must not fill the panel')
  h.noteFault('conversation.input.model.label', 'undefined is not a function')
  assert.equal(h.healthState().faults[0].key, 'conversation.input.model.label', 'newest first')
  ;['a', 'b', 'c', 'd'].forEach(key => h.noteFault(key, 'x'))
  assert.equal(h.healthState().faults.length, 3, 'three lines, newest kept')
  h.noteWire(99)
  const view = h.renderComponent(h.HealthBanner, {})
  const text = textContent(view)
  assert.match(text, /interface version/)
  assert.match(text, /99/, 'the host wire number is named')
  assert.match(text, new RegExp(String(h.WIRE_EXPECTED)), 'and the one the bundle expects')
  assert.match(text, /Failed in/)
  h.unmount()
})

test('a matching wire version reports nothing at all', () => {
  const h = harness()
  h.noteWire(h.WIRE_EXPECTED)
  assert.equal(h.renderComponent(h.HealthBanner, {}), null, 'agreeing halves make no banner')
  h.unmount()
})

test('every failure code gets an actionable sentence, never a bare code', () => {
  const h = harness()
  const codes = ['network', 'timeout', 'rate-limit', 'auth', 'no-credential', 'signed-out', 'no-account',
    'invalid-response', 'invalid-json', 'not-found', 'disabled', 'unauthorized', 'forbidden', 'aborted', 'busy']
  codes.forEach(code => {
    const advice = h.quotaAdvice(code)
    assert.ok(advice && advice.length > 10, 'no advice for ' + code)
    assert.doesNotMatch(advice, /^\w[\w-]*$/, code + ' advice is just the code')
  })
  assert.notEqual(h.quotaAdvice('no-credential'), h.quotaAdvice('rate-limit'), 'different causes get different advice')
  assert.match(h.quotaAdvice('no-credential'), /Settings/)
  assert.match(h.quotaAdvice('rate-limit'), /rate limiting/)
  // An unknown code still gets a sentence rather than an empty line.
  assert.ok(h.quotaAdvice('some-future-code').length > 10)
  h.unmount()
})

test('a dock item declares its budget instead of taking whatever room it likes', () => {
  const h = harness()
  const slots = { entriesOfSlot: () => [
    { options: { id: 'a.plain' } },
    { options: { id: 'a.loud', maxCells: 10, minColumns: 30, detail: '  CI build  ' } },
    { options: { id: 'a.huge', maxCells: 999 } },
    { options: { id: 'a.off', maxCells: 0 } },
    { options: { id: 'a.neg', minColumns: -5 } },
    { options: { id: 'a.null', maxCells: null } },
  ] }
  const [plain, loud, huge, off, neg, nul] = h.dockExtensionsOf(slots)
  assert.equal(plain.maxCells, 24, 'an item that declares nothing still gets the documented default')
  assert.equal(plain.minColumns, 0, 'no minimum means "show it wherever the row has room"')
  assert.equal(plain.detail, '')
  assert.equal(loud.maxCells, 10)
  assert.equal(loud.minColumns, 30)
  assert.equal(loud.detail, 'CI build', 'the detail is trimmed before it reaches a tooltip')
  assert.equal(huge.maxCells, 48, 'clamped to the documented ceiling')
  assert.equal(off.maxCells, 0, '0 opts out of the cap')
  assert.equal(neg.minColumns, 0, 'a negative minimum is no minimum, not a hide-everywhere')
  assert.equal(nul.maxCells, 24, 'an explicit null is "unspecified", not 1')
  assert.equal(h.dockDetail('x'.repeat(400)).length, 160, 'a long detail is bounded')
  assert.equal(h.dockDetail(undefined), '')
  h.unmount()
})

test('a chip shows its detail in place, without a native tooltip over it', () => {
  const h = harness()
  const bucket = { pricedMessages: 1, unpricedMessages: 0, amountCny: 0.0012 }
  const view = h.renderComponent(h.CostRow, { useProjection: () => ({ currentTurn: bucket, session: bucket, pricingAsOf: '2026-10-02T04:24:12Z' }) })
  const trigger = view.children[0]
  // A `title` would make the browser draw its own tooltip a second later, on top
  // of the peek.
  assert.equal(trigger.props.title, undefined)
  assert.match(trigger.props['data-peek'], /API reference cost.*1 priced/)
  assert.match(trigger.props['aria-label'], /API reference cost/)
  h.unmount()
})

test('a failed quota read paints an unknown rail, not an empty one', () => {
  const h = harness()
  // The subscription is known, so "no rail" would claim the model has no quota
  // reading at all — the same picture a switched-off source draws.
  const paint = h.modelQuotaFailurePaint({ kind: 'codex' }, 'rate-limit')
  assert.equal(paint.failed, true)
  assert.equal(paint.key, 'failed:rate-limit', 'a changed reason repaints the rail')
  assert.match(paint.color, /state-warn-primary/, 'unknown is a warning tint, not the identity colour')
  assert.equal(h.modelQuotaFailurePaint(null, 'rate-limit'), null, 'a model with no subscription still gets no rail')
  // A healthy balance legitimately paints nothing, so this must not become a rail.
  assert.equal(h.meterPaint(h.modelQuotaMeter({ style: 'balance', remaining: 51.43, currency: 'CNY' }, 'used'), 'deepseek'), null)
  assert.match(h.modelQuotaFailTitle('rate-limit'), /rate limited/)
  assert.doesNotMatch(h.modelQuotaFailTitle('rate-limit'), /\d+s/, 'no countdown: the store retries on its own ladder')
  // Data that survived a failed refresh is still the last good reading, and says so.
  assert.match(h.modelQuotaStaleSuffix({ error: 'timeout', data: {} }), /last successful read/)
  assert.equal(h.modelQuotaStaleSuffix({ error: null, data: {} }), '')
  assert.equal(h.modelQuotaStaleSuffix({ error: 'timeout', data: null }), '', 'a never-loaded entry is the failure case, not a stale one')
  h.unmount()
})

test('the context split percentages add up instead of drifting to 99.9 or 100.1', () => {
  const h = harness()
  // Three equal thirds round to 33.3 each on their own, which prints 99.9%.
  assert.deepEqual(Array.from(h.largestRemainderPct([1, 1, 1])), [33.4, 33.3, 33.3])
  // Compare tenths: 33.4 + 33.3 + 33.3 is 99.99999999999999 in binary floating point.
  const tenths = values => values.reduce((sum, n) => sum + Math.round(n * 10), 0)
  assert.equal(tenths(h.largestRemainderPct([1, 1, 1])), 1000)
  assert.deepEqual(Array.from(h.largestRemainderPct([0, 0])), [0, 0], 'no total means no shares, never NaN')
  assert.deepEqual(Array.from(h.largestRemainderPct([2, 0, 2])), [50, 0, 50])
  const h2 = harness()
  const usage = h2.contextUsage({ uncachedInputTokens: 10000, cacheReadTokens: 10000, cacheWriteTokens: 0, outputTokens: 10000 })
  const rendered = h2.ContextPanel({ pct: 3, usedTokens: 30000, contextWindow: 1000000, usage, cacheMisses: null, compactions: 0 })
  // This harness keeps children on `.children` (as an array), not `.props.children`.
  const cells = descendants(rendered, node => node.type === 'td' && typeof node.children?.[0] === 'string' && /^\d+(\.\d)?%$/.test(node.children[0]))
  const pct = cells.map(node => Number(node.children[0].replace('%', '')))
  assert.equal(pct.length, 3)
  assert.equal(tenths(pct), 1000, 'the column the user adds up must total 100')
  pct.forEach(value => assert.ok(Math.abs(value - 100 / 3) <= 0.1, 'no row moves more than a tenth from its exact share'))
  h2.unmount()
  h.unmount()
})

test('a failing model subscription is reported instead of borrowing another subscription', async () => {
  const h = harness()
  h.setConfig({ ...config, quotaAuto: true, showCodexQuota: true, showAntigravityQuota: true, showOpenCodeQuota: true, providers: [] })
  const props = { sessionId: 'fixture' }
  h.renderComponent(h.HeaderChip, props)
  h.requests[0].resolve({ ok: true, data: { provider: 'magpie-workbuddy', model: 'antigravity/gemini-3.8-flash' } }); await flush()
  const view = h.renderComponent(h.HeaderChip, props)
  assert.equal(view.type, h.QuotaChip, 'one model renders one subscription chip, not a fallback list')
  assert.equal(view.props.subscriptionOnly, true)
  assert.equal(view.props.resource.kind, 'antigravity')
  assert.equal(view.props.resources, undefined, 'enabled Codex/OpenCode sources are not queued behind it')
  h.unmount()
})

test('settings switch percentage mode and reset preferences in two steps without touching accounts', async () => {
  const h = harness()
  h.setConfig({ ...config, hideBottomOnNarrow: true, quotaPercentMode: 'used', showTps: true, cacheTtlMs: 30000, componentOrder: ['tools', 'git'],
    apiKeyEnv: 'MY_REF', codexAccount: 'a.json', gitCwd: '/repo', showCodexQuota: false, providers: [{ id: 'deepseek', apiKeyEnv: 'DS_REF' }] })
  h.renderComponent(h.SettingsPage)
  let view = h.renderComponent(h.SettingsPage)
  descendants(view, node => node.props?.['data-mode'] === 'left')[0].props.onClick()
  h.advance(700); await flush()
  assert.deepEqual(JSON.parse(JSON.stringify(h.mutations[0])), [{ op: 'set', path: ['quotaPercentMode'], value: 'left' }])
  view = h.renderComponent(h.SettingsPage)
  assert.equal(descendants(view, node => node.props?.['data-mode'] === 'left')[0].props['aria-pressed'], true)
  const savedState = descendants(view, node => typeof node.props?.className === 'string' && node.props.className.indexOf('slp-save-state') !== -1)[0]
  assert.match(savedState.props.className, /slp-ok/, 'an accepted write shows a green Saved state')
  const button = () => descendants(h.renderComponent(h.SettingsPage), node => node.props?.name === 'reset')[0]
  button().props.onClick()
  assert.equal(h.mutations.length, 1, 'first click only arms')
  assert.equal(button().props['data-armed'], 'true', 'armed button exposes countdown state')
  assert.match(textContent(button()), /Confirm reset/)
  h.advance(4000)
  assert.equal(button().props['data-armed'], undefined, 'armed state clears after 4 s')
  assert.doesNotMatch(textContent(button()), /Confirm/, 'arming expires')
  button().props.onClick()
  // Confirm while reset is in-flight: button stays disabled and ignores duplicate clicks.
  const h2 = harness()
  h2.setConfig({ ...config, hideBottomOnNarrow: true, quotaPercentMode: 'left', showTps: true, cacheTtlMs: 30000 })
  h2.renderComponent(h2.SettingsPage)
  const b2 = () => descendants(h2.renderComponent(h2.SettingsPage), node => node.props?.name === 'reset')[0]
  b2().props.onClick()
  b2().props.onClick()
  assert.equal(b2().props.disabled, true, 'reset button disables immediately while in-flight')
  assert.equal(b2().props['aria-busy'], 'true')
  b2().props.onClick()
  await flush(); await flush()
  assert.equal(h2.mutations.length, 1, 'rapid duplicate click sends only one reset mutation')
  h2.unmount()

  button().props.onClick(); await flush(); await flush()
  const ops = h.mutations[1]
  assert.ok(ops.every(op => op.op === 'unset'))
  const keys = ops.map(op => op.path[0])
  for (const key of ['quotaPercentMode', 'showTps', 'cacheTtlMs', 'componentOrder', 'enabled', 'hideBottomOnNarrow']) assert.ok(keys.includes(key), key)
  for (const key of ['apiKeyEnv', 'usageUrl', 'codexAccount', 'antigravityAccount', 'gitCwd', 'providers', 'showCodexQuota', 'showAntigravityQuota', 'showOpenCodeQuota']) assert.ok(!keys.includes(key), key)
  view = h.renderComponent(h.SettingsPage)
  assert.equal(descendants(view, node => node.props?.['data-mode'] === 'used')[0].props['aria-pressed'], true)
  assert.equal(descendants(view, node => node.props?.name === 'cacheTtlMs')[0].props.defaultValue, '60')
  assert.equal(descendants(view, node => node.props?.name === 'hideBottomOnNarrow')[0].props.checked, false)
  assert.match(textContent(view), /Defaults restored/)
  h.advance(700); await flush()
  assert.equal(h.mutations.length, 2, 'no debounced save writes the old values back')
  h.unmount()
})

test('details footer marks a failed refresh as stale and offers a real refresh button', () => {
  const h = harness(); let calls = 0
  const props = { kind: 'codex', data: { style: 'windows', windows: [{ id: 'primary', usedPercent: 20, minutes: 300 }], fetchedAt: Date.now() }, staleError: 'network', ttlMs: 60000, refresh() { calls++ } }
  let view = h.renderComponent(h.QuotaLine, props)
  assert.ok(descendants(view.children[0], node => node.props?.className === 'slp-err').length, 'chip flags the failed refresh')
  view.children[0].props.onClick()
  view = h.renderComponent(h.QuotaLine, props)
  const foot = descendants(view.children[1], node => node.type === h.PanelFoot || node.type?.name === 'PanelFoot')[0]
  const rendered = foot.type(foot.props)
  const freshness = rendered.children[0].children[1]
  assert.match(freshness.type(freshness.props).props.className, /slp-stale/)
  const button = rendered.children[1]
  assert.equal(button.type, 'button')
  button.props.onClick({ stopPropagation() {} })
  assert.equal(calls, 1, 'only the explicit Refresh button forces a query')
  h.unmount()
})

test('OpenCode quota click both opens details and bypasses the cache immediately', async () => {
  const h = harness(), props = { resource: { kind: 'opencode', key: 'opencode', onStep: true }, config, stepCount: 0 }
  h.renderComponent(h.QuotaChip, props)
  h.requests[0].resolve({ ok: true, data: { style: 'windows', fetchedAt: Date.now(), windows: [{ id: 'rolling', minutes: 300, usedPercent: 20 }] } }); await flush()
  const line = () => h.QuotaLine(h.renderComponent(h.QuotaChip, props).children[0].props)
  line().children[0].props.onClick()
  assert.equal(h.requests.length, 1, 'opening details does not bypass the cache')
  assert.ok(line().children[1], 'details are opened without waiting for the refresh')
  const panel = line().children[1]
  const foot = descendants(panel, node => node.type?.name === 'PanelFoot')[0]
  const refresh = descendants(foot.type(foot.props), node => node.type === 'button' && node.props?.className === 'slp-link-btn')[0]
  refresh.props.onClick({ stopPropagation() {} })
  assert.equal(JSON.parse(h.requests[1].opts.body).force, true)
  h.unmount()
})

test('TPS distinguishes current estimate, retained old rate and settled average', () => {
  const h = harness()
  assert.equal(h.renderTps('one'), null, 'a new session shows no TPS placeholder before any reading')
  h.sources[0].emit({ sessionId: 'one', phase: 'unavailable', tokensPerSecond: null })
  assert.equal(h.renderTps('one'), null, 'a reconnect without a prior rate stays hidden')
  h.advance(250); h.sources[0].emit({ sessionId: 'one', phase: 'streaming', tokensPerSecond: 42, estimated: true })
  assert.equal(h.renderTps('one').children[0], 'TPS ≈42 tok/s')
  assert.equal(h.renderTps('one').props.title, 'Streaming · Character estimate')
  h.advance(250); h.sources[0].emit({ sessionId: 'one', phase: 'streaming', tokensPerSecond: null })
  assert.equal(h.renderTps('one').children[0], 'TPS last ≈42 tok/s')
  assert.equal(h.renderTps('one').props.title, 'Streaming · Previous reading, not current speed · Character estimate')
  h.advance(250); h.sources[0].emit({ sessionId: 'one', phase: 'completed', tokensPerSecond: 50, estimated: false })
  const settled = h.renderTps('one')
  assert.equal(settled.children[0], 'TPS 50 tok/s')
  assert.equal(settled.props.title, 'Completed · Generation average · Settled from actual output usage')
  assert.equal(settled.props.title.includes('\n'), false, 'the TPS hover stays one line')
  h.unmount()
})

test('TPS marks streaming character estimates while keeping rounded rates readable', () => {
  const h = harness(); h.renderTps('one')
  for (const [rate, expected] of [[0, '0'], [12.4, '12'], [12.5, '13'], [99.9, '100'], [123.5, '124']]) {
    h.advance(250)
    h.sources[0].emit({ sessionId: 'one', phase: 'streaming', tokensPerSecond: rate, estimated: true })
    assert.equal(h.renderTps('one').children[0], 'TPS ≈' + expected + ' tok/s')
  }
  h.unmount()
})

test('disabled and hidden quota hooks start no requests or timers', () => {
  for (const options of [{ hidden: true }, {}]) {
    const h = harness(options)
    h.render(resource, options.hidden ? config : { ...config, enabled: false })
    assert.equal(h.requests.length, 0); assert.equal(h.timers.size, 0)
    h.unmount()
  }
})

test('a visibility change that happens while the quota gate is off is not lost', () => {
  const h = harness({ hidden: true })
  // Before the config arrives the gate is off, so no listener exists yet.
  h.render(resource, undefined)
  assert.equal(h.documentEvents.get('visibilitychange')?.size ?? 0, 0, 'no listener exists while the gate is off')
  assert.equal(h.requests.length, 0)
  // The tab becomes visible during that window. Nobody is listening, so the only
  // way to observe it is to read the live document when the gate opens.
  h.setVisible(true)
  assert.equal(h.documentEvents.get('visibilitychange')?.size ?? 0, 0, 'the tab switch really was unobserved')
  h.render(resource, config)
  assert.equal(h.requests.length, 1, 'the gate must open on the first render after the config arrives')
  assert.equal(h.documentEvents.get('visibilitychange').size, 1, 'and it must now listen for later changes')
  h.unmount()
})

test('TPS push is session-isolated, polling-free and closed when hidden/disabled/unmounted', () => {
  const h = harness()
  h.renderLive('one')
  h.sources[0].emit({ sessionId: 'one', phase: 'streaming', tokensPerSecond: 123, estimated: true })
  assert.equal(h.renderLive('one').tokensPerSecond, 123)
  assert.equal(h.renderLive('two'), null)
  assert.equal(h.sources[0].closed, true)
  h.sources[0].emit({ sessionId: 'one', phase: 'streaming', tokensPerSecond: 999 })
  assert.equal(h.renderLive('two'), null)
  h.sources[1].emit({ sessionId: 'two', phase: 'completed', tokensPerSecond: 40, estimated: false })
  assert.equal(h.renderLive('two').phase, 'completed')
  h.renderLive('two', false)
  assert.equal(h.sources[1].closed, true)
  assert.equal(h.timers.size, 0)
  h.unmount()
  const hidden = harness({ hidden: true }); hidden.renderLive('one')
  assert.equal(hidden.sources.length, 0); hidden.unmount()
})

test('TPS coalesces bursts to 200ms and flushes the latest final value', () => {
  const h = harness(); h.renderLive('one')
  const emit = (rate, phase = 'streaming') => h.sources[0].emit({ sessionId: 'one', phase, tokensPerSecond: rate })
  emit(10); assert.equal(h.renderLive('one').tokensPerSecond, 10)
  h.advance(5); emit(20); emit(30)
  assert.equal(h.timeouts.size, 1)
  h.advance(194); assert.equal(h.renderLive('one').tokensPerSecond, 10)
  h.advance(1); assert.equal(h.renderLive('one').tokensPerSecond, 30)
  emit(40, 'completed'); h.advance(200)
  assert.equal(h.renderLive('one').tokensPerSecond, 40)
  assert.equal(h.renderLive('one').phase, 'completed')
  assert.equal(h.timeouts.size, 0)
  emit(50); h.unmount(); assert.equal(h.timeouts.size, 0)
})

test('TPS retains same-session speed through TTFT and reconnect, never across sessions', () => {
  const h = harness(); h.renderLive('one')
  const emit = rate => h.sources[0].emit({ sessionId: 'one', phase: 'streaming', tokensPerSecond: rate, estimated: true })
  emit(null); assert.equal(h.renderLive('one').tokensPerSecond, null)
  h.advance(250); emit(42)
  h.advance(250); emit(null)
  assert.equal(h.renderLive('one').tokensPerSecond, 42)
  assert.equal(h.renderLive('one').held, true)
  h.advance(250); h.sources[0].onerror()
  assert.equal(h.renderLive('one').tokensPerSecond, 42)
  assert.equal(h.renderLive('one').phase, 'unavailable')
  h.advance(250); emit(50)
  assert.equal(h.renderLive('one').held, false)
  emit(60); assert.equal(h.timeouts.size, 1)
  assert.equal(h.renderLive('two'), null)
  assert.equal(h.timeouts.size, 0)
  h.sources[1].emit({ sessionId: 'two', phase: 'idle', tokensPerSecond: null })
  assert.equal(h.renderLive('two').tokensPerSecond, null)
  h.unmount()
})

test('TPS UI maps a bare scope UUID to its native session ID without discarding updates', () => {
  const h = harness(), id = '12345678-1234-4234-8234-123456789abc'
  h.renderLive(id)
  assert.equal(h.sources[0].url, '/statusline/api/tps?sessionId=session-' + id)
  h.sources[0].emit({ sessionId: 'session-' + id, phase: 'streaming', tokensPerSecond: 123, estimated: true })
  assert.equal(h.renderLive(id).tokensPerSecond, 123)
  h.unmount()
})

test('one selected source refreshes on steps without polling and aborts on unmount', async () => {
  const h = harness()
  h.render(resource, config)
  assert.equal(h.requests.length, 1)
  assert.equal(h.requests[0].url, '/statusline/api/provider-quota')
  h.requests[0].resolve({ ok: true, data: { remaining: 5 } }); await flush()
  h.render(resource, config, 1)
  assert.equal(h.requests.length, 2)
  assert.equal(JSON.parse(h.requests[1].opts.body).force, true)
  assert.equal(h.timers.size, 0)
  h.unmount()
  assert.equal(h.requests[1].opts.signal.aborted, true)
  assert.equal(h.timers.size, 0)
})

test('DeepSeek account models request the signed-in balance without borrowing the API-key source', async () => {
  const h = harness()
  h.render({ kind: 'provider', id: 'deepseek', key: 'provider:deepseek', modelProvider: 'deepseek-account', onStep: true }, config)
  assert.equal(h.requests.length, 1)
  const body = JSON.parse(h.requests[0].opts.body)
  assert.equal(body.id, 'deepseek')
  assert.equal(body.provider, 'deepseek-account')
  assert.equal(body.account.locale, 'en-US')
  assert.equal(typeof body.account.timezoneOffsetSeconds, 'number')
  assert.equal(Object.hasOwn(body.account, 'version'), false, 'the harness boot graph has no release to send')
  h.requests[0].resolve({ ok: true, data: { style: 'balance', balances: [{ currency: 'CNY', remaining: 57.93 }] } }); await flush()
  assert.equal(h.render({ kind: 'provider', id: 'deepseek', key: 'provider:deepseek', modelProvider: 'deepseek-account', onStep: true }, config).data.balances[0].remaining, 57.93)
  h.unmount()
})

test('DeepSeek account failures explain the sign-in instead of a missing API key', () => {
  const h = harness()
  const line = error => h.renderComponent(h.QuotaLine, {
    provider: { id: 'deepseek', label: 'DeepSeek' }, error, refresh: function () {}, now: Date.now(),
  })
  assert.match(textContent(line('signed-out')), /signed out/i)
  assert.match(textContent(line('no-account')), /account unavailable/i)
  h.unmount()
})

test('quota timestamps are normalised from the Host clock into the browser clock', async () => {
  const wallTime = 1700000000000, h = harness({ wallTime })
  h.render(resource, config)
  // The Host is five minutes ahead; a fresh response must still read as just fetched.
  h.requests[0].resolve({ ok: true, serverNow: wallTime + 300000, data: { fetchedAt: wallTime + 300000, remaining: 5 } })
  await flush()
  assert.equal(h.render(resource, config).data.fetchedAt, wallTime)
  // A cached Host response keeps its real age after the conversion.
  h.render(resource, config, 1)
  h.requests[1].resolve({ ok: true, serverNow: wallTime + 360000, data: { fetchedAt: wallTime + 300000, remaining: 4 } })
  await flush()
  assert.equal(h.render(resource, config, 1).data.fetchedAt, wallTime - 60000)
  // An older Host without serverNow keeps the raw timestamp.
  h.render(resource, config, 2)
  h.requests[2].resolve({ ok: true, data: { fetchedAt: 1234, remaining: 3 } })
  await flush()
  assert.equal(h.render(resource, config, 2).data.fetchedAt, 1234)
  h.unmount()
})

test('display-only edits neither refetch quota nor start timers', async () => {
  const h = harness()
  h.render(resource, config)
  h.requests[0].resolve({ ok: true, data: { remaining: 5 } }); await flush()
  const result = h.render(resource, { ...config, showGit: false, showTps: true })
  assert.equal(result.data.remaining, 5)
  assert.equal(h.requests.length, 1)
  assert.equal(h.timers.size, 0)
  h.unmount()
})

test('steps during an in-flight quota request coalesce into one trailing refresh', async () => {
  const h = harness()
  h.render(resource, config)
  h.render(resource, config, 1)
  h.render(resource, config, 2)
  assert.equal(h.requests.length, 1)
  h.requests[0].resolve({ ok: true, data: { remaining: 5 } }); await flush()
  assert.equal(h.requests.length, 2)
  h.requests[1].resolve({ ok: true, data: { remaining: 4 } }); await flush()
  assert.equal(h.render(resource, config, 2).data.remaining, 4)
  h.unmount()
})

test('switching quota sources cancels the old request and ignores late data', async () => {
  const h = harness()
  h.render(resource, config)
  h.render({ kind: 'codex', key: 'codex' }, config)
  assert.equal(h.requests[0].opts.signal.aborted, true)
  h.requests[1].resolve({ ok: true, data: { planType: 'fixture' } }); await flush()
  const result = h.render({ kind: 'codex', key: 'codex' }, config)
  assert.equal(result.data.planType, 'fixture')
  h.unmount()
})

test('billing provider and reset units do not infer Codex from a GPT model name', () => {
  const h = harness()
  assert.equal(h.primarySubscriptionKind({ provider: 'openrouter', model: 'gpt-5.6' }), null)
  assert.equal(h.primarySubscriptionKind({ provider: 'google', model: 'gemini-3' }), null)
  assert.equal(h.primarySubscriptionKind({ provider: 'codex', model: 'gpt-5.6' }), 'codex')
  assert.equal(h.minutesLabel(300), '5h')
  assert.equal(h.fmtResetHours(30), '30s')
  assert.equal(h.fmtResetHours(18000), '5.0h')
  assert.equal(h.fmtResetHours(47 * 3600), '47.0h')
  assert.equal(h.fmtResetHours(48 * 3600), '2.0d')
  assert.equal(h.fmtResetHours(60 * 3600), '2.5d')
  assert.equal(h.fmtResetHours(7 * 86400), '7.0d')
})

test('client settings submit only changed fields through native mutation', async () => {
  const h = harness()
  assert.equal((await h.apiSetConfig({ showGit: false })).ok, true)
  assert.deepEqual(JSON.parse(JSON.stringify(h.mutations)), [[{ op: 'set', path: ['showGit'], value: false }]])
})

test('a Host refusal is reported instead of being saved as success', async () => {
  const h = harness()
  h.setScopeRefuse(true)
  const refused = await h.apiSetConfig({ showGit: true })
  // mutate() resolves false on refusal; reporting ok:true here both lied to the user and
  // let the settings panel clear the still-unsaved edit from its dirty set.
  assert.equal(refused.ok, false, 'a refused write must not report success')
  assert.ok(refused.error, 'and it must carry a reason')
  h.setScopeRefuse(false)
  assert.equal((await h.apiSetConfig({ showGit: true })).ok, true, 'a later accepted write still succeeds')
})

test('a refused defaults reset preserves preferences and reports failure', async () => {
  const h = harness()
  h.setConfig({ ...config, hideBottomOnNarrow: true })
  h.setScopeRefuse(true)
  h.renderComponent(h.SettingsPage)
  const button = () => descendants(h.renderComponent(h.SettingsPage), node => node.props?.name === 'reset')[0]
  button().props.onClick(); button().props.onClick(); await flush(); await flush()
  const view = h.renderComponent(h.SettingsPage)
  assert.doesNotMatch(textContent(view), /Defaults restored/)
  assert.match(textContent(view), /Save failed/)
  assert.ok(descendants(view, node => /host rejected/i.test(node.props?.title || '')).length)
  assert.equal(descendants(view, node => node.props?.name === 'hideBottomOnNarrow')[0].props.checked, true)
  assert.equal(h.mutations.length, 0)
  h.unmount()
})

test('paths display only their last two segments', () => {
  const h = harness()
  assert.equal(h.formatPathSegs('/workspace/projects/statusline/', 2), 'projects/statusline')
  assert.equal(h.formatPathSegs('C:\\projects\\statusline', 2), 'projects/statusline')
})

function textContent(node) {
  if (node === null || node === undefined || node === false) return ''
  if (Array.isArray(node)) return node.map(textContent).filter(Boolean).join(' ')
  if (typeof node !== 'object') return String(node)
  return textContent(node.children)
}
function descendants(node, predicate) {
  if (Array.isArray(node)) return node.flatMap(child => descendants(child, predicate))
  if (!node || typeof node !== 'object') return []
  return (predicate(node) ? [node] : []).concat(descendants(node.children, predicate))
}

test('built-in exact matches use only the billing provider and custom rules retain their behavior', () => {
  const h = harness()
  for (const [id, aliases, model] of [
    ['deepseek', ['deepseek', 'deepseek-account'], 'deepseek-chat'],
    ['kimi-code', ['kimi-code', 'kimi-for-coding'], 'kimi-k2.5'],
    ['zai', ['zai', 'zai-coding'], 'glm-5'],
    ['zhipu', ['zhipu', 'zai-coding-cn'], 'glm-5'],
  ]) {
    const source = { id, match: { providerExact: aliases, providerSub: [model], modelPrefix: [model] } }
    for (const provider of aliases) assert.equal(h.providerMatchesModel(source, { provider: provider.toUpperCase(), model }), true)
    for (const provider of ['openrouter', 'opencode', 'unrelated-' + aliases[0]]) {
      assert.equal(h.providerMatchesModel(source, { provider, model }), false)
    }
    assert.equal(h.providerMatchesModel(source, { model: aliases[0] }), false)
  }
  assert.equal(h.providerMatchesModel({ match: { providerSub: ['DS'] } }, { provider: 'custom-ds', model: 'other' }), true)
  assert.equal(h.providerMatchesModel({ match: { providerSub: ['deepseek'] } }, { provider: 'custom', model: 'deepseek-chat' }), true)
  assert.equal(h.providerMatchesModel({ match: { modelPrefix: ['GLM-'] } }, { provider: 'custom', model: 'glm-5' }), true)
  assert.equal(h.providerMatchesModel({ id: 'deepseek', match: { providerExact: ['deepseek'] } }, { provider: 'deepseek-account', model: 'deepseek-flash' }), true,
    'an old stored match list must not hide the signed-in account provider')
  h.unmount()
})

test('formatTokens picks the unit from the rounded value', () => {
  const h = harness()
  assert.equal(h.formatTokens(0), '0')
  assert.equal(h.formatTokens(999), '999')
  assert.equal(h.formatTokens(1000), '1K')
  assert.equal(h.formatTokens(1500), '1.5K')
  assert.equal(h.formatTokens(150000), '150K')
  // 999,999 used to round to "1000K", which reads as a different magnitude.
  assert.equal(h.formatTokens(999999), '1M')
  assert.equal(h.formatTokens(1000000), '1M')
  assert.equal(h.formatTokens(1234567), '1.2M')
  // A missing or stringified value still yields a number the chip can print.
  assert.equal(h.formatTokens(undefined), '0')
  assert.equal(h.formatTokens('1500'), '1.5K')
  h.unmount()
})

test('balance formatting preserves currency and treats absent values as unknown', () => {
  const h = harness()
  assert.equal(h.fmtMoney('12.34', 'CNY'), '¥12.34')
  assert.equal(h.fmtMoney(123.45, 'USD'), '$123.45')
  assert.equal(h.fmtMoney(4.5, 'EUR'), 'EUR 4.50')
  assert.equal(h.fmtMoney(0, 'cny'), '¥0.00')
  assert.equal(h.fmtMoney(1), '$1.00')
  for (const value of [null, undefined, '', '  ', false, NaN, Infinity, 'invalid']) assert.equal(h.fmtMoney(value, 'CNY'), '—')
  h.unmount()
})

test('DeepSeek chip renders every currency, balance components and account availability without inventing usage', () => {
  const h = harness()
  const provider = { id: 'deepseek', label: 'DeepSeek' }
  const data = { style: 'balance', isAvailable: true, redBelow: 1, balances: [
    { currency: 'CNY', remaining: 12.34, granted: 2.34, toppedUp: 10 },
    { currency: 'USD', remaining: 0.5, granted: 0, toppedUp: 0.5 },
  ] }
  let refreshes = 0
  const chip = h.QuotaLine({ provider, data, refresh: () => refreshes++ }).children[0]
  assert.match(textContent(chip), /DeepSeek/)
  assert.match(textContent(chip), /¥10\.00\+2\.34/, 'the chip shows paid balance plus gift without repeating the symbol')
  assert.match(textContent(chip), /\$0\.50/)
  assert.doesNotMatch(textContent(chip), /\$0\.50\+/, 'a zero grant gets no plus suffix')
  assert.doesNotMatch(textContent(chip), /¥12\.34/, 'the chip does not re-add the two components into the leading amount')
  assert.match(chip.props.title, /\(CNY\).*topped-up balance ¥10\.00.*granted balance 2\.34/)
  assert.match(chip.props.title, /account available/)
  assert.doesNotMatch(chip.props.title, /used|limit/)
  const amounts = descendants(chip, node => node.props?.className === 'slp-seg-label')
  assert.equal(amounts.length, 2)
  assert.equal(amounts[0].props.style.color, undefined)
  assert.equal(amounts[1].props.style.color, 'var(--dsw-alias-state-error-primary)')
  chip.props.onClick(); assert.equal(refreshes, 0, 'opening details keeps the last fetch time')
  const unavailable = h.QuotaLine({ provider, data: { ...data, isAvailable: false }, refresh() {} }).children[0]
  assert.match(unavailable.props.title, /account currently unavailable/)
  for (const amount of descendants(unavailable, node => node.props?.className === 'slp-seg-label')) {
    assert.equal(amount.props.style.color, 'var(--dsw-alias-state-error-primary)')
  }
  const unknown = h.QuotaLine({ provider, data: { style: 'balance', remaining: null, used: undefined }, refresh() {} })
  assert.match(textContent(unknown), /DeepSeek.*—/)
  assert.doesNotMatch(textContent(unknown), /\$0/)
  h.unmount()
})

test('balance details keep topped-up and granted amounts on separate lines', () => {
  const h = harness()
  const props = {
    provider: { id: 'deepseek', label: 'DeepSeek' },
    data: { style: 'balance', currency: 'CNY', fetchedAt: Date.now(), balances: [
      { currency: 'CNY', remaining: 54.69, toppedUp: 51.43, granted: 3.26 },
    ] },
    refresh() {}, now: Date.now(),
  }
  let view = h.renderComponent(h.QuotaLine, props)
  const trigger = descendants(view, node => node.type === 'button' && node.props?.onClick)[0]
  trigger.props.onClick()
  view = h.renderComponent(h.QuotaLine, props)
  const notes = descendants(view, node => node.props?.className === 'slp-panel-note').map(textContent)
  assert.ok(notes.some(text => /topped-up balance ¥51\.43/.test(text)), 'recharged balance is its own line')
  assert.ok(notes.some(text => /granted balance 3\.26/.test(text)), 'granted balance is its own line')
  assert.equal(notes.filter(text => /topped-up balance.*granted balance/.test(text)).length, 0, 'the two components are not joined into one note')
  assert.match(textContent(view), /¥54\.69 CNY · total/, 'the large amount is labelled as the total')
  h.unmount()
})

test('balance chips hide zero gift credit and zero currency wallets', () => {
  const h = harness()
  const provider = { id: 'deepseek', label: 'DeepSeek' }
  const data = { style: 'balance', currency: 'CNY', fetchedAt: Date.now(), balances: [
    { currency: 'USD', remaining: 0, toppedUp: 0, granted: 0 },
    { currency: 'CNY', remaining: 12.34, toppedUp: 12.34, granted: 0 },
  ] }
  const chip = h.QuotaLine({ provider, data, refresh() {} }).children[0]
  const chipText = textContent(chip)
  assert.match(chipText, /¥12\.34/)
  assert.doesNotMatch(chipText, /\$0\.00|USD/, 'a zero currency is hidden when another wallet is funded')
  assert.doesNotMatch(chipText, /\+/, 'a zero gift adds no plus suffix')
  assert.doesNotMatch(chip.props.title, /granted balance|USD/, 'zero gift and zero currency stay out of the tooltip')
  let view = h.renderComponent(h.QuotaLine, { provider, data, refresh() {}, now: Date.now() })
  const trigger = descendants(view, node => node.type === 'button' && node.props?.onClick)[0]
  trigger.props.onClick()
  view = h.renderComponent(h.QuotaLine, { provider, data, refresh() {}, now: Date.now() })
  const notes = descendants(view, node => node.props?.className === 'slp-panel-note').map(textContent)
  assert.ok(notes.some(text => /topped-up balance ¥12\.34/.test(text)), 'the funded wallet remains')
  assert.ok(!notes.some(text => /granted balance/.test(text)), 'a zero gift has no detail line')
  const empty = h.QuotaLine({ provider, data: { style: 'balance', currency: 'CNY', balances: [
    { currency: 'USD', remaining: 0, toppedUp: 0, granted: 0 },
  ] }, refresh() {} }).children[0]
  assert.match(textContent(empty), /\$0\.00/, 'an all-zero wallet still shows a real zero')
  h.unmount()
})

test('subscription chips show provider, window labels and actual percentages with elapsed reset tooltips', () => {
  const wallTime = 1700000000000, h = harness({ wallTime })
  const provider = { id: 'kimi-code', label: 'Kimi Code' }
  const data = { style: 'windows', fetchedAt: wallTime - 3600000, windows: [
    { label: '5h', usedPercent: 23, resetInSec: 7200 },
    { label: '7d', usedPercent: 0 },
    { label: 'monthly', usedPercent: null },
  ] }
  const render = () => h.QuotaLine({ provider, data, refresh() {} })
  const chip = render()
  assert.match(textContent(chip), /Kimi Code.*5h.*23%.*7d.*0%/)
  assert.doesNotMatch(textContent(chip), /monthly/)
  const segments = descendants(chip, node => node.props?.className === 'slp-seg')
  assert.equal(segments.length, 2)
  assert.equal(segments[0].props.title, '5h: 23% used · Elapsed 80% · delta -57% · resets in 1.0h')
  assert.equal(segments[1].props.title, '7d: 0% used')
  assert.equal(descendants(segments[0], node => node.props?.className === 'slp-codex-time-mark')[0].props.style.left, '80%')
  assert.equal(descendants(segments[1], node => node.props?.className === 'slp-codex-time-mark').length, 0)
  const fills = descendants(chip, node => node.props?.style?.width === '23%')
  assert.equal(fills.length, 1)
  h.advance(1800000)
  const laterSeg = descendants(render(), node => node.props?.className === 'slp-seg')[0]
  assert.equal(laterSeg.props.title, '5h: 23% used · Elapsed 90% · delta -67% · resets in 30m')
  assert.equal(descendants(laterSeg, node => node.props?.className === 'slp-codex-time-mark')[0].props.style.left, '90%')
  h.unmount()
})

test('provider onTurn setting reaches the header and prevents per-step requests while preserving manual refresh', async () => {
  const h = harness(), provider = { id: 'deepseek', onTurn: false, match: { providerExact: ['deepseek'] } }
  h.setConfig({ ...config, providers: [provider] })
  const props = { sessionId: 'one', useProjection: () => ({ steps: 0 }) }
  h.renderComponent(h.HeaderChip, props)
  h.requests[0].resolve({ ok: true, data: { provider: 'deepseek', model: 'deepseek-chat' } }); await flush()
  const header = h.renderComponent(h.HeaderChip, props)
  const chip = descendants(header, node => node.props?.resource)[0]
  assert.equal(chip.props.resource.onStep, false)
  assert.equal(chip.props.resource.cacheOnStep, true)
  h.unmount()

  const lifecycle = harness(), selected = chip.props.resource
  lifecycle.render(selected, config)
  lifecycle.requests[0].resolve({ ok: true, data: { remaining: 5 } }); await flush()
  lifecycle.render(selected, config, 1)
  const result = lifecycle.render(selected, config, 2)
  assert.equal(lifecycle.requests.length, 1)
  result.refresh()
  assert.equal(lifecycle.requests.length, 2)
  assert.equal(JSON.parse(lifecycle.requests[1].opts.body).force, true)
  lifecycle.unmount()
})

test('built-in turn refresh honors the host cache and manual refresh still bypasses it', async () => {
  const h = harness()
  const cached = { ...resource, id: 'deepseek', key: 'provider:deepseek', cacheOnStep: true }
  h.render(cached, config)
  h.requests[0].resolve({ ok: true, data: { remaining: 5 } }); await flush()
  h.render(cached, config, 1)
  assert.equal(h.requests.length, 1, 'a step inside the cache window asks nothing')
  h.advance(60000)
  h.render(cached, config, 2)
  assert.equal(h.requests.length, 2)
  assert.equal(JSON.parse(h.requests[1].opts.body).force, false)
  h.requests[1].resolve({ ok: true, data: { remaining: 5 } }); await flush()
  h.render(cached, config, 2).refresh()
  assert.equal(h.requests.length, 3)
  assert.equal(JSON.parse(h.requests[2].opts.body).force, true)
  h.unmount()
})

test('a failing quota source is not retried by every step', async () => {
  const h = harness()
  h.render(resource, config)
  h.requests[0].resolve({ ok: false, error: 'network' }); await flush()
  h.render(resource, config, 1)
  assert.equal(h.requests.length, 1, 'the step keeps the retry ladder')
  h.advance(15000)
  assert.equal(h.requests.length, 2, 'the scheduled retry still fires')
  h.render(resource, config, 2)
  assert.equal(h.requests.length, 2, 'another step does not bypass the next backoff')
  h.unmount()
})

test('provider settings save credential references without accepting literal keys', async () => {
  const h = harness()
  const providers = [
    { id: 'deepseek', label: 'DeepSeek', style: 'balance', apiKeyEnv: 'DEEPSEEK_API_KEY', onTurn: false, redBelow: 1, match: { providerExact: ['deepseek'] } },
    { id: 'zhipu', label: '智谱', style: 'windows', apiKeyEnv: 'ZAI_CODING_CN_API_KEY', onTurn: false },
  ]
  h.setConfig({ ...config, providers })
  h.renderComponent(h.SettingsPage)
  let settings = h.renderComponent(h.SettingsPage)
  const credential = descendants(settings, node => node.type === 'input' && node.props?.value === 'DEEPSEEK_API_KEY')[0]
  assert.equal(credential.props.pattern, '[A-Za-z_][A-Za-z0-9_]*')
  credential.props.onChange({ target: { value: 'literal-key-not-a-reference' } })
  h.advance(700); await flush()
  assert.equal(h.mutations.length, 0)
  credential.props.onChange({ target: { value: 'MY_DEEPSEEK_KEY' } })
  h.advance(700); await flush()
  assert.equal(h.mutations.length, 1)
  let saved = h.mutations[0][0].value
  assert.equal(saved[0].apiKeyEnv, 'MY_DEEPSEEK_KEY')
  assert.deepEqual(JSON.parse(JSON.stringify(saved[0].match)), providers[0].match)
  assert.deepEqual(JSON.parse(JSON.stringify(saved[1])), providers[1])
  settings = h.renderComponent(h.SettingsPage)
  const row = descendants(settings, node => node.props?.key === 'deepseek')[0]
  const checkboxes = descendants(row, node => node.type === 'input' && node.props?.type === 'checkbox')
  assert.equal(checkboxes.length, 1, 'only source enablement stays inside the account card')
  assert.equal(saved[0].onTurn, false, 'legacy per-source preferences remain untouched')
  assert.ok(descendants(settings, node => node.props?.value === 'ZAI_CODING_CN_API_KEY').length)
  h.unmount()
})

test('DeepSeek peak clock ticks locally, stops while hidden and cleans up on unmount', () => {
  const h = harness({ wallTime: Date.parse('2026-10-08T00:59:59Z') })
  let chip = h.renderComponent(h.DeepseekPeakChip)
  assert.match(textContent(chip), /Off-peak.*00:00:01/)
  assert.doesNotMatch(textContent(chip), /50%/)
  assert.equal(h.timers.size, 1)
  assert.deepEqual(h.requests.map(r => r.url), ['/statusline/api/peak-schedule'], 'only the once-per-page schedule load')
  h.advance(1000); h.tick()
  chip = h.renderComponent(h.DeepseekPeakChip)
  assert.match(textContent(chip), /^Peak.*03:00:00/)
  h.setVisible(false)
  assert.equal(h.renderComponent(h.DeepseekPeakChip), null)
  assert.equal(h.timers.size, 0)
  h.setVisible(true)
  h.renderComponent(h.DeepseekPeakChip)
  assert.equal(h.timers.size, 1)
  h.unmount()
  assert.equal(h.timers.size, 0)
  assert.equal(h.documentEvents.get('visibilitychange').size, 0)
})

test('footer dot shows peak state without a session, with countdown tooltip and an upward panel', () => {
  for (const [at, tone, word] of [['2026-10-08T02:00:00Z', 'peak', /Peak · Off-peak in 02:00:00/], ['2026-10-10T02:00:00Z', 'off', /Off-peak · Peak in/], ['2029-03-07T02:00:00Z', 'unknown', /Schedule unknown/]]) {
    const h = harness({ wallTime: Date.parse(at) })
    h.setConfig({ ...config })
    h.renderComponent(h.PeakFooterDot)
    let view = h.renderComponent(h.PeakFooterDot)
    const button = view.children[0]
    assert.equal(button.props['data-peak'], tone, at)
    assert.match(button.props.title, word)
    assert.equal(h.timers.size, 0, 'closed: no per-second interval')
    assert.equal(h.timeouts.size, 1, 'closed: one wake-up at the next switch')
    assert.ok([...h.timeouts.values()][0].at <= 60000)
    button.props.onClick({ currentTarget: { getBoundingClientRect: () => ({ left: 40, top: 860 }) } })
    view = h.renderComponent(h.PeakFooterDot)
    assert.match(view.children[1].props.className, /slp-panel-fixed/)
    assert.equal(h.timers.size, 1, 'open: 1 s countdown')
    h.unmount()
  }
  const off = harness(); off.setConfig({ ...config, showPeakDot: false })
  off.renderComponent(off.PeakFooterDot)
  assert.equal(off.renderComponent(off.PeakFooterDot), null)
  assert.equal(off.timers.size, 0)
  off.unmount()
})

test('fetched holiday calendar extends coverage, notes make-up days and flags a changed official rule', async () => {
  const h = harness()
  const off = Array.from({ length: 25 }, (_, i) => '2027-02-' + String(i + 1).padStart(2, '0'))
  const schedule = { holidays: { 2027: { year: 2027, published: true, off, work: ['2027-02-27'], names: { '2027-02-10': '春节' } } }, rule: { status: 'match' } }
  const weekday = Date.parse('2027-03-03T02:00:00Z') // Wed 10:00 Beijing
  // 2027 is in the built-in floor now, so a fetched copy only adds names and
  // make-up days on top of a year that already classifies offline.
  assert.equal(h.deepseekPeakStatus(weekday).isPeak, true, 'the built-in floor covers 2027')
  assert.equal(h.deepseekPeakStatus(Date.parse('2027-02-08T02:00:00Z')).isPeak, false, 'Spring Festival 2027 is off-peak offline')
  assert.equal(h.deepseekPeakStatus(Date.parse('2030-03-06T02:00:00Z')).isPeak, null, 'a year nobody published stays unknown')
  const known = h.deepseekPeakStatus(weekday, schedule)
  assert.equal(known.isPeak, true); assert.equal(known.calendarSource, 'fetched')
  assert.equal(h.deepseekPeakStatus(Date.parse('2027-02-10T02:00:00Z'), schedule).holiday, '春节')
  const makeup = h.deepseekPeakStatus(Date.parse('2027-02-27T02:00:00Z'), schedule)
  assert.equal(makeup.isPeak, false); assert.equal(makeup.makeupWorkday, true)
  const builtinMakeup = h.deepseekPeakStatus(Date.parse('2026-10-10T02:00:00Z'))
  assert.equal(builtinMakeup.isPeak, false); assert.equal(builtinMakeup.makeupWorkday, true)
  assert.equal(h.deepseekPeakStatus(weekday, { ...schedule, rule: { status: 'changed' } }).ruleChanged, true)
  assert.equal(h.deepseekPeakStatus(Date.parse('2030-03-06T02:00:00Z'), { ...schedule, holidays: {} }).isPeak, null, 'unpublished stays unknown')
  // the dot loads the schedule and raises its alert badge
  h.setConfig({ ...config })
  h.renderComponent(h.PeakFooterDot)
  const request = h.requests.find(r => r.url === '/statusline/api/peak-schedule')
  request.resolve({ ok: true, data: { holidays: {}, rule: { status: 'changed' } } }); await flush()
  const dot = h.renderComponent(h.PeakFooterDot).children[0]
  assert.equal(dot.props['data-alert'], 'true')
  assert.match(dot.props.title, /rule may have changed/)
  h.unmount()
})

test('slow peak clock wakes exactly at the next switch instead of every second', () => {
  const h = harness({ wallTime: Date.parse('2026-10-08T03:59:30Z') }) // 11:59:30 Beijing, peak ends 12:00
  h.setConfig({ ...config })
  h.renderComponent(h.PeakFooterDot)
  let view = h.renderComponent(h.PeakFooterDot)
  assert.equal(view.children[0].props['data-peak'], 'peak')
  const [wake] = [...h.timeouts.values()]
  assert.ok(wake.at >= 30000 && wake.at <= 31000, 'scheduled for the 12:00 switch')
  h.advance(30100)
  view = h.renderComponent(h.PeakFooterDot)
  assert.equal(view.children[0].props['data-peak'], 'off')
  h.unmount()
})

test('header resolves the model from the native selection and refreshes when a turn starts', async () => {
  const h = harness()
  h.setConfig({ ...config, showDeepseekPeak: false, quotaOnStep: true, providers: [{ id: 'deepseek', label: 'DeepSeek', enabled: true, match: { providerExact: ['deepseek'] } }] })
  let running = false, steps = 0
  const props = { sessionId: 'fixture',
    useProjection: key => key === 'modelSelection' ? { lastUsed: null, next: { provider: 'deepseek', model: 'deepseek-flash' } } : key === 'sessionStats' ? { steps } : null,
    useSessionStatus: select => select(new Map([['fixture', { running }]])) }
  let view = h.renderComponent(h.HeaderChip, props)
  assert.equal(h.requests.length, 0, 'no session-log lookup when the selection is known')
  assert.equal(view.type, h.QuotaChip)
  assert.equal(view.props.resource.id, 'deepseek')
  const before = view.props.stepCount
  running = true
  view = h.renderComponent(h.HeaderChip, props)
  assert.ok(view.props.stepCount > before, 'turn start raises the refresh trigger before any step ends')
  h.unmount()
})

test('disabled or hidden peak indicators start no timers and countdown preference applies to details', () => {
  for (const options of [{ hidden: true }, {}]) {
    const h = harness(options)
    assert.equal(h.renderComponent(h.DeepseekPeakChip, options.hidden ? {} : { enabled: false }), null)
    assert.equal(h.timers.size, 0)
    h.unmount()
  }
  const h = harness({ wallTime: Date.parse('2026-10-08T02:00:00Z') })
  let chip = h.renderComponent(h.DeepseekPeakChip, { countdown: false })
  assert.match(textContent(chip), /^Peak$/)
  assert.doesNotMatch(textContent(chip), /02:00:00/)
  const button = descendants(chip, node => node.type === 'button')[0]
  assert.doesNotMatch(button.props.title, /Off-peak in/)
  button.props.onClick()
  chip = h.renderComponent(h.DeepseekPeakChip, { countdown: false })
  const panel = h.PeakPanel(chip.children[1].children[0].props)
  assert.match(textContent(panel), /Official rules and current prices/)
  assert.doesNotMatch(textContent(panel), /Off-peak in/)
  h.documentEvents.get('keydown').forEach(fn => fn({ key: 'Escape', stopPropagation() {} }))
  assert.equal(descendants(h.renderComponent(h.DeepseekPeakChip), node => node.props?.role === 'region').length, 0)
  h.unmount()
})

test('peak source follows direct DeepSeek billing and can display with balance disabled', async () => {
  for (const [provider, expected] of [['deepseek', true], ['deepseek-official', true], ['openrouter', false], ['opencode-go', false]]) {
    const h = harness()
    h.setConfig({ ...config, showQuota: false, showDeepseekPeak: true })
    const props = { sessionId: 'one' }
    h.renderComponent(h.HeaderChip, props)
    h.requests[0].resolve({ ok: true, data: { provider, model: 'deepseek-flash' } }); await flush()
    const header = h.renderComponent(h.HeaderChip, props)
    assert.equal(descendants(header, node => node.type === h.DeepseekPeakChip).length, expected ? 1 : 0)
    assert.equal(h.requests.length, 1)
    assert.equal(h.requests[0].url, '/statusline/api/session-model')
    h.unmount()
  }
})

test('peak display and countdown switches persist through native settings mutations', async () => {
  const h = harness()
  h.setConfig({ ...config, showDeepseekPeak: true, deepseekPeakCountdown: true, providers: [] })
  h.renderComponent(h.SettingsPage)
  const form = h.renderComponent(h.SettingsPage)
  const label = descendants(form, node => node.type === 'label' && textContent(node).includes('Show peak / off-peak in direct'))[0]
  descendants(label, node => node.type === 'input')[0].props.onChange({ target: { checked: false } })
  h.advance(700); await flush()
  assert.deepEqual(JSON.parse(JSON.stringify(h.mutations[0])), [{ op: 'set', path: ['showDeepseekPeak'], value: false }])
  const countdown = descendants(h.renderComponent(h.SettingsPage), node => node.type === 'label' && textContent(node).includes('Show peak / off-peak countdown'))[0]
  descendants(countdown, node => node.type === 'input')[0].props.onChange({ target: { checked: false } })
  h.advance(700); await flush()
  assert.deepEqual(JSON.parse(JSON.stringify(h.mutations[1])), [{ op: 'set', path: ['deepseekPeakCountdown'], value: false }])
  h.unmount()
})

test('grouped settings keep advanced controls folded and persist only the changed toggle', async () => {
  const h = harness()
  h.setConfig({ ...config, providers: [], showContext: false, showDeepseekPeak: true, deepseekPeakCountdown: true })
  h.renderComponent(h.SettingsPage)
  let view = h.renderComponent(h.SettingsPage)
  assert.deepEqual(descendants(view, node => node.type === 'h2').map(node => textContent(node).replace('ⓘ', '').trim()), [
    'Bottom status line', 'Quota and peak hours', 'Reload and DSH update', 'Git', 'Budget & alerts', 'Quota sources and accounts',
  ])
  const folds = descendants(view, node => node.type === 'details')
  assert.ok(folds.some(node => textContent(node).includes('Advanced settings')))
  assert.ok(folds.every(node => !node.props.open))
  assert.equal(h.mutations.length, 0)
  const editorProps = descendants(view, node => node.type === h.LayoutEditor)[0].props
  const contextInput = descendants(h.LayoutEditor(editorProps), node => node.type === 'input' && node.props.name === 'showContext')[0]
  assert.equal(contextInput.props.checked, false)
  contextInput.props.onChange({ target: { checked: true } })
  h.advance(700); await flush()
  assert.deepEqual(JSON.parse(JSON.stringify(h.mutations[0])), [{ op: 'set', path: ['showContext'], value: true }])
  view = h.renderComponent(h.SettingsPage)
  const updated = descendants(view, node => node.type === h.LayoutEditor)[0].props
  assert.equal(descendants(h.LayoutEditor(updated), node => node.type === 'input' && node.props.name === 'showContext')[0].props.checked, true)
  h.unmount()
})

test('CTX retains used tokens and capacity without repeating the native percentage', () => {
  const h = harness()
  const projected = h.renderComponent(h.ContextProjection, { useProjection: () => ({ projectedTokens: 12345, contextWindow: 1000000 }) })
  const view = h.renderComponent(projected.type, projected.props)
  assert.equal(textContent(view).replace(/\s+/g, ' ').trim(), 'CTX 12.3K / 1M')
  assert.doesNotMatch(textContent(view), /%/)
  const trigger = view.children[0]
  assert.equal(trigger.type, 'button')
  assert.equal(trigger.props['aria-expanded'], false)
  assert.equal(trigger.children[1].props.title, '12345 / 1000000 tokens')
  h.unmount()
})

test('one quota refresh switch overrides legacy per-source choices without rewriting accounts', async () => {
  const h = harness(), providers = [{ id: 'deepseek', label: 'DeepSeek', enabled: true, onTurn: false, style: 'balance' },
    { id: 'kimi-code', label: 'Kimi', enabled: true, onTurn: true, style: 'windows' }]
  h.setConfig({ ...config, providers })
  h.renderComponent(h.SettingsPage)
  let view = h.renderComponent(h.SettingsPage)
  const refresh = descendants(view, node => node.type === 'input' && node.props.name === 'quotaOnStep')
  assert.equal(refresh.length, 1)
  assert.equal(refresh[0].props.checked, false, 'legacy mixed preferences migrate conservatively')
  assert.equal(descendants(view, node => node.type === 'label' && textContent(node).trim() === 'Refresh after each step').length, 0)
  refresh[0].props.onChange({ target: { checked: true } })
  h.advance(700); await flush()
  assert.deepEqual(JSON.parse(JSON.stringify(h.mutations[0])), [{ op: 'set', path: ['quotaOnStep'], value: true }])
  assert.equal(h.quotaRefreshOnStep({ providers, quotaOnStep: true }), true)
  assert.equal(h.quotaRefreshOnStep({ providers, quotaOnStep: false }), false)
  h.unmount()
})

test('settings distinguish the master switch and disable subordinate controls without clearing them', () => {
  const h = harness()
  h.setConfig({ ...config, enabled: false, compactLayout: true, showGit: false, showDeepseekPeak: false,
    deepseekPeakCountdown: true, providers: [{ id: 'deepseek', label: 'DeepSeek', enabled: false }] })
  h.renderComponent(h.SettingsPage)
  const view = h.renderComponent(h.SettingsPage)
  const master = descendants(view, node => node.props?.className === 'slp-master')[0]
  assert.equal(descendants(master, node => node.type === 'input')[0].props.name, 'enabled')
  const disabled = descendants(view, node => node.type === 'fieldset' && node.props.disabled)
  assert.ok(disabled.some(node => descendants(node, n => n.type === h.LayoutEditor).length))
  assert.ok(disabled.some(node => descendants(node, n => n.props?.name === 'deepseekPeakCountdown').length))
  assert.ok(disabled.some(node => descendants(node, n => n.props?.name === 'gitCwd').length))
  assert.equal(descendants(view, node => node.props?.name === 'compactLayout').length, 0)
  assert.equal(h.mutations.length, 0)
  h.unmount()
})

test('shared refresh preference reaches every selected source, including manual OpenCode', async () => {
  for (const provider of ['deepseek', 'codex', 'antigravity', 'opencode-go', null]) {
    const h = harness()
    h.setConfig({ ...config, quotaOnStep: false, showDeepseekPeak: false, showCodexQuota: true, showAntigravityQuota: true,
      quotaAuto: provider !== null, providers: [{ id: 'deepseek', enabled: true, match: { providerExact: ['deepseek'] }, onTurn: true }] })
    const props = { sessionId: 'fixture' }
    let view = h.renderComponent(h.HeaderChip, props)
    if (provider !== null) {
      h.requests[0].resolve({ ok: true, data: { provider, model: provider === 'codex' ? 'gpt-5.6' : 'deepseek-flash' } }); await flush()
      view = h.renderComponent(h.HeaderChip, props)
    }
    const resource = view.props.resource
    assert.ok(view.type === h.QuotaChip)
    assert.equal(resource.onStep, false, provider || 'manual OpenCode')
    assert.equal(resource.cacheOnStep, true, provider || 'manual OpenCode')
    h.unmount()
  }
})

test('every selected source uses cached automatic step refresh and preserves force on click', async () => {
  for (const provider of ['deepseek', 'codex', 'antigravity', 'opencode-go', 'custom', null]) {
    const h = harness()
    const providers = [{ id: 'deepseek', match: { providerExact: ['deepseek'] } }, { id: 'custom', match: { providerSub: ['custom'] } }]
    h.setConfig({ ...config, quotaOnStep: true, showDeepseekPeak: false, showCodexQuota: true, showAntigravityQuota: true, quotaAuto: provider !== null, providers })
    let view = h.renderComponent(h.HeaderChip, { sessionId: 'fixture' })
    if (provider !== null) {
      h.requests[0].resolve({ ok: true, data: { provider, model: 'fixture-model' } }); await flush()
      view = h.renderComponent(h.HeaderChip, { sessionId: 'fixture' })
    }
    const selected = view.props.resource
    assert.equal(selected.cacheOnStep, true)
    const lifecycle = harness()
    lifecycle.render(selected, config, 0)
    lifecycle.requests[0].resolve({ ok: true, data: { remaining: 1 } }); await flush()
    lifecycle.render(selected, config, 1)
    assert.equal(lifecycle.requests.length, 1, String(provider) + ': a step inside the cache window asks nothing')
    lifecycle.advance(60000)
    lifecycle.render(selected, config, 2)
    assert.equal(JSON.parse(lifecycle.requests[1].opts.body).force, false, String(provider))
    lifecycle.requests[1].resolve({ ok: true, data: { remaining: 1 } }); await flush()
    lifecycle.render(selected, config, 2).refresh()
    assert.equal(JSON.parse(lifecycle.requests[2].opts.body).force, true, String(provider))
    assert.equal(lifecycle.timers.size, 0)
    lifecycle.unmount(); h.unmount()
  }
})

test('all account cards expose consistent source preferences without claiming authentication', () => {
  const h = harness()
  h.setConfig({ ...config, providers: [{ id: 'kimi-code', label: 'Kimi Code', enabled: true }, { id: 'deepseek', label: 'DeepSeek', enabled: false }], showCodexQuota: false, showAntigravityQuota: true })
  h.renderComponent(h.SettingsPage)
  const view = h.renderComponent(h.SettingsPage)
  const cards = descendants(view, node => node.type === 'details' && node.props.className === 'slp-provider-card')
  const summaries = cards.map(node => textContent(node.children[0]).replace(/\s+/g, ' ').trim())
  for (const text of ['Kimi Code · Enabled', 'DeepSeek · Disabled', 'Codex · Disabled', 'Antigravity · Enabled', 'OpenCode · Enabled']) assert.ok(summaries.includes(text), text)
  for (const card of cards) {
    const badge = descendants(card.children[0], node => node.props?.className?.startsWith('slp-provider-state'))[0]
    assert.equal(badge.props.className.includes('slp-source-enabled'), /Enabled/.test(textContent(badge)))
  }
  const tips = descendants(view, node => node.props?.className === 'slp-hint').map(node => node.props['data-tip']).join(' ')
  assert.match(tips, /does not verify login or credentials/)
  assert.match(tips, /Enabling a source opens its settings automatically/)
  assert.equal(h.mutations.length, 0)
  h.unmount()
})

test('cache duration is displayed in effective seconds and saved in existing milliseconds', async () => {
  const h = harness()
  h.setConfig({ ...config, cacheTtlMs: 60000, fetchTimeoutMs: 10000 })
  h.renderComponent(h.SettingsPage)
  let view = h.renderComponent(h.SettingsPage)
  let input = descendants(view, node => node.props?.name === 'cacheTtlMs')[0]
  assert.equal(input.props.defaultValue, '60'); assert.equal(input.props.min, 15)
  assert.ok(descendants(view, node => /Expiry does not start polling/.test(node.props?.['data-tip'] || '')).length)
  assert.equal(input.props.onChange, undefined, 'partial keystrokes are never clamped or saved')
  input.props.onBlur({ target: { value: '30' } }); h.advance(700); await flush()
  assert.deepEqual(JSON.parse(JSON.stringify(h.mutations[0])), [{ op: 'set', path: ['cacheTtlMs'], value: 30000 }])
  h.unmount()
  const legacy = harness(); legacy.setConfig({ ...config, cacheTtlMs: 1000 })
  legacy.renderComponent(legacy.SettingsPage); view = legacy.renderComponent(legacy.SettingsPage)
  input = descendants(view, node => node.props?.name === 'cacheTtlMs')[0]
  assert.equal(input.props.defaultValue, '15'); assert.equal(legacy.mutations.length, 0)
  legacy.unmount()
})

test('seconds fields commit on blur: out-of-range clamps, blank or junk restores, timeout is in seconds', async () => {
  assert.equal(parseSecondsOf('3', 15, 3600), 15)
  assert.equal(parseSecondsOf('99999', 15, 3600), 3600)
  assert.equal(parseSecondsOf(' 42.4 ', 15, 3600), 42)
  assert.equal(parseSecondsOf('', 15, 3600), null)
  assert.equal(parseSecondsOf('abc', 15, 3600), null)
  const h = harness()
  h.setConfig({ ...config, cacheTtlMs: 60000, fetchTimeoutMs: 10000 })
  h.renderComponent(h.SettingsPage)
  const view = h.renderComponent(h.SettingsPage)
  const timeout = descendants(view, node => node.props?.name === 'fetchTimeoutMs')[0]
  assert.equal(timeout.props.defaultValue, '10')
  const blank = { value: '' }
  descendants(view, node => node.props?.name === 'cacheTtlMs')[0].props.onBlur({ target: blank })
  assert.equal(blank.value, '60', 'a cleared field shows the saved value again')
  const target = { value: '5' }
  timeout.props.onBlur({ target }); h.advance(700); await flush()
  assert.deepEqual(JSON.parse(JSON.stringify(h.mutations)), [[{ op: 'set', path: ['fetchTimeoutMs'], value: 5000 }]])
  h.unmount()
})

function parseSecondsOf(raw, min, max) { return harness().parseSeconds(raw, min, max) }

test('credential fields explain why a literal key is refused', () => {
  const h = harness()
  h.setConfig({ ...config, providers: [{ id: 'deepseek', label: 'DeepSeek', apiKeyEnv: 'DEEPSEEK_API_KEY' }] })
  h.renderComponent(h.SettingsPage)
  const input = descendants(h.renderComponent(h.SettingsPage), node => node.props?.name === 'cred:deepseek')[0]
  let message = null, reported = 0
  const target = { value: 'sk-123', setCustomValidity(m) { message = m }, reportValidity() { reported++ } }
  input.props.onChange({ target })
  assert.match(message, /never a literal API key/); assert.equal(reported, 1)
  input.props.onChange({ target: { ...target, value: 'MY_KEY' } })
  assert.equal(message, '')
  h.unmount()
})

test('removed layout options do not survive stale order, presets, previews or settings', () => {
  const h = harness(), chosen = { ...h.layoutPreset('balanced'), showTokens: true, compactLayout: true,
    componentOrder: ['tokens', 'tools', 'context', 'tokens', 'git'] }
  assert.deepEqual(Array.from(h.componentOrder(chosen.componentOrder)), ['tools', 'context', 'git', 'tps', 'cost', 'activity'])
  assert.ok(h.dockComponents(chosen, {}).every(node => node.props.key !== 'tokens'))
  for (const preset of ['minimal', 'balanced', 'activity']) {
    assert.equal(h.layoutPreset(preset).showTokens, undefined)
    assert.equal(h.layoutPreset(preset).compactLayout, undefined)
    assert.equal(h.matchingPreset({ ...h.layoutPreset(preset), showTokens: true, compactLayout: true }), preset)
  }
  const preview = h.renderComponent(h.LayoutPreview, { config: chosen })
  assert.equal(descendants(preview, node => node.props?.className === 'slp-preview').length, 1)
  h.unmount()
  const settings = harness(); settings.setConfig({ ...config, ...chosen })
  settings.renderComponent(settings.SettingsPage)
  const view = settings.renderComponent(settings.SettingsPage)
  assert.doesNotMatch(textContent(view), /Compact layout|Token input\/output\/cache/)
  settings.unmount()
})

test('each source slider opens its own settings when enabled and preserves account configuration', async () => {
  for (const [id, field] of [['kimi-code', 'providers'], ['codex', 'showCodexQuota'], ['antigravity', 'showAntigravityQuota'], ['opencode', 'showOpenCodeQuota']]) {
    const h = harness(), provider = { id: 'kimi-code', label: 'Kimi Code', enabled: false, apiKeyEnv: 'EXISTING_REF', onTurn: false }
    h.setConfig({ ...config, providers: [provider], showCodexQuota: false, showAntigravityQuota: false, showOpenCodeQuota: false, codexAccount: 'fixture.json' })
    h.renderComponent(h.SettingsPage)
    function card() { return descendants(h.renderComponent(h.SettingsPage), node => node.props?.['data-source'] === id)[0] }
    let view = card()
    assert.equal(view.props.open, false)
    const toggle = descendants(view.children[0], node => node.props?.role === 'switch')[0]
    assert.equal(toggle.props.checked, false)
    toggle.props.onChange({ target: { checked: true } })
    view = card()
    assert.equal(view.props.open, true)
    assert.equal(descendants(view, node => node.props?.role === 'switch')[0].props.checked, true)
    assert.equal(descendants(view, node => node.type === 'fieldset')[0].props.disabled, false)
    h.advance(700); await flush()
    assert.deepEqual(Array.from(h.mutations[0].map(op => op.path[0])), [field])
    if (field === 'providers') assert.deepEqual(JSON.parse(JSON.stringify(h.mutations[0][0].value)), [{ ...provider, enabled: true }])
    view.props.onToggle({ currentTarget: { open: false } })
    assert.equal(card().props.open, false, 'enabled cards can still be manually collapsed')
    descendants(card(), node => node.props?.role === 'switch')[0].props.onChange({ target: { checked: false } })
    view = card()
    assert.equal(view.props.open, false)
    assert.equal(descendants(view, node => node.type === 'fieldset')[0].props.disabled, true)
    assert.ok(descendants(h.renderComponent(h.SettingsPage), node => node.props?.value === 'fixture.json').length)
    h.advance(700); await flush()
    assert.equal(h.mutations.length, 2)
    h.unmount()
  }
})

test('OpenCode disabled preference blocks automatic and manual selection', async () => {
  for (const quotaAuto of [true, false]) {
    const h = harness()
    h.setConfig({ ...config, showOpenCodeQuota: false, showDeepseekPeak: false, quotaAuto })
    let view = h.renderComponent(h.HeaderChip, { sessionId: 'fixture' })
    if (quotaAuto) {
      h.requests[0].resolve({ ok: true, data: { provider: 'opencode-go', model: 'fixture' } }); await flush()
      view = h.renderComponent(h.HeaderChip, { sessionId: 'fixture' })
    }
    assert.equal(view, null, 'no matching source shows nothing instead of a placeholder')
    h.unmount()
  }
})

test('subscription kind prefers the model namespace over a neutral provider', () => {
  const h = harness()
  assert.equal(h.primarySubscriptionKind({ provider: 'magpie-workbuddy', model: 'antigravity/gemini-3.8-flash' }), 'antigravity')
  assert.equal(h.primarySubscriptionKind({ provider: 'magpie-workbuddy', model: 'codex/gpt-6-astra' }), 'codex')
  assert.equal(h.primarySubscriptionKind({ provider: 'codex-sub', model: 'gpt-5.6' }), 'codex')
  assert.equal(h.primarySubscriptionKind({ provider: 'antigravity-sub', model: 'gemini-3.8-flash' }), 'antigravity')
  assert.equal(h.primarySubscriptionKind({ provider: 'magpie', model: 'agy-cli/gemini-4-hydrogen' }), 'antigravity', 'the local agy CLI namespace is Antigravity')
  assert.equal(h.primarySubscriptionKind({ provider: 'agy-cli', model: 'gemini-4-hydrogen' }), 'antigravity')
  assert.equal(h.primarySubscriptionKind({ provider: 'deepseek', model: 'deepseek-v4.1-flash' }), null)
  assert.equal(h.looksLikeSubscription({ provider: 'magpie-workbuddy', model: 'workbuddy-ai/deepseek-v4.1-flash' }), true)
  assert.equal(h.looksLikeSubscription({ provider: 'deepseek', model: 'deepseek-v4.1-flash' }), false)
  assert.equal(h.resetKindOfName('agy-cli'), 'antigravity', 'the reset drawer can anchor to an agy-cli chip')
  assert.equal(h.resetKindOfName('Agy'), 'antigravity')
  h.unmount()
})

test('quotaShowAll renders every enabled subscription chip', () => {
  const h = harness()
  h.setConfig({ ...config, quotaShowAll: true, showDeepseekPeak: false, showCodexQuota: true, showAntigravityQuota: true, showOpenCodeQuota: true })
  const view = h.renderComponent(h.HeaderChip, { sessionId: 'fixture' })
  assert.equal(view.props.className, 'slp-header-group')
  assert.deepEqual(Array.from(view.children[0], child => child.props.resource.kind), ['codex', 'antigravity', 'claude', 'opencode'])
  assert.equal(view.children[1].props.resource.kind, 'magpie')
  h.unmount()
})

test('unmatched billing providers leave the header empty, including while the model resolves', async () => {
  const h = harness()
  h.setConfig({ ...config, showDeepseekPeak: false, quotaAuto: true, providers: [] })
  assert.equal(h.renderComponent(h.HeaderChip, { sessionId: 'fixture' }), null)
  h.requests[0].resolve({ ok: true, data: { provider: 'anthropic', model: 'claude' } }); await flush()
  assert.equal(h.renderComponent(h.HeaderChip, { sessionId: 'fixture' }), null)
  h.unmount()
})

test('zh and en string tables define the same keys', () => {
  const h = harness()
  assert.deepEqual(Object.keys(h.STR.zh).sort(), Object.keys(h.STR.en).sort())
})

test('Chinese peak status reads 峰 / 谷 while English reads Peak / Off-peak', () => {
  const h = harness()
  assert.equal(h.STR.zh.peakStatus, '峰')
  assert.equal(h.STR.zh.offPeakStatus, '谷')
  assert.equal(h.STR.en.peakStatus, 'Peak')
  assert.equal(h.STR.en.offPeakStatus, 'Off-peak')
})

test('quota state is one machine: loading, fresh, stale, retrying with countdown, exhausted, error', () => {
  const h = harness(), now = 1700000000000, data = { fetchedAt: now }
  const state = props => h.quotaState(props, now)
  assert.equal(state({}).state, 'loading')
  assert.equal(state({ data }).state, 'fresh')
  assert.equal(state({ data, staleError: 'network' }).state, 'stale')
  assert.deepEqual({ ...state({ data, staleError: 'network', retryAt: now + 14500, retryAttempt: 2 }) },
    { state: 'retrying', reason: 'network', retryable: true, retryInSec: 15, attempt: 2 })
  assert.equal(state({ data, staleError: 'network', retryExhausted: true }).state, 'exhausted')
  assert.equal(state({ error: 'network', retryAt: now + 30000, retryAttempt: 1 }).state, 'retrying')
  assert.equal(state({ error: 'network', retryExhausted: true }).state, 'exhausted')
  const auth = state({ error: 'auth' })
  assert.equal(auth.state, 'error'); assert.equal(auth.retryable, false)
  assert.equal(state({ data, retryAt: now + 5000 }).state, 'fresh', 'a stale countdown never outlives a success')
  assert.equal(h.fmtRetryIn(15), '15s'); assert.equal(h.fmtRetryIn(90), '1m30s'); assert.equal(h.fmtRetryIn(240), '4m')
})

test('the quota hook exposes each scheduled retry and clears the countdown when it runs', async () => {
  const now = 1700000000000, h = harness({ wallTime: now }); h.render(resource, config)
  h.requests[0].resolve({ ok: false, error: 'network' }); await flush()
  let result = h.render(resource, config)
  assert.equal(result.retryAt, now + 15000); assert.equal(result.retryAttempt, 1)
  h.advance(15000)
  result = h.render(resource, config)
  assert.equal(result.retryAt, null, 'no countdown while the retry request is in flight')
  h.requests[1].resolve({ ok: false, error: 'network' }); await flush()
  result = h.render(resource, config)
  assert.equal(result.retryAt, now + 15000 + 30000); assert.equal(result.retryAttempt, 2)
  result.refresh()
  assert.equal(h.render(resource, config).retryAt, null, 'a manual refresh replaces the countdown')
  h.requests[2].resolve({ ok: true, data: { remaining: 3 } }); await flush()
  result = h.render(resource, config)
  assert.equal(result.retryAt, null); assert.equal(result.retryExhausted, false)
  h.unmount()
})

test('a failed chip shows the reason and a live countdown; the clock stops when hidden', async () => {
  const now = 1700000000000, h = harness({ wallTime: now })
  const props = { resource, config, stepCount: 0 }
  h.renderComponent(h.QuotaChip, props)
  h.requests[0].resolve({ ok: false, error: 'network' }); await flush()
  let view = h.renderComponent(h.QuotaChip, props)
  let chip = h.QuotaLine(view.children[0].props).children[0]
  assert.equal(chip.type, 'button')
  assert.equal(chip.props['data-state'], 'retrying')
  assert.match(textContent(chip), /network error.*retry in 15s/)
  assert.match(chip.props.title, /Automatic retry 1\/3 in 15s.*click to retry/)
  assert.equal(h.timers.size, 1, 'one per-second countdown clock')
  h.advance(5000); view = h.renderComponent(h.QuotaChip, props)
  assert.match(textContent(h.QuotaLine(view.children[0].props).children[0]), /retry in 10s/)
  h.setVisible(false); h.renderComponent(h.QuotaChip, props)
  assert.equal(h.timers.size, 0, 'hidden pages run no countdown')
  h.unmount()
})

test('quota details state the failure and the next step; screen readers get the stale reason', () => {
  const h = harness(), now = 1700000000000
  const props = { kind: 'codex', data: { style: 'windows', windows: [{ id: 'primary', usedPercent: 20, minutes: 300 }], fetchedAt: now - 1000 }, staleError: 'timeout',
    retryAt: now + 30000, retryAttempt: 2, ttlMs: 60000, now, refresh() {} }
  let view = h.renderComponent(h.QuotaLine, props)
  assert.equal(view.children[0].props['data-state'], 'retrying')
  assert.ok(descendants(view.children[0], node => node.props?.className === 'slp-sr' && /timeout/.test(textContent(node))).length)
  view.children[0].props.onClick(); view = h.renderComponent(h.QuotaLine, props)
  const note = descendants(view.children[1], node => node.props?.className === 'slp-panel-status')[0]
  assert.equal(textContent(note), 'timeout · Automatic retry 2/3 in 30s')
  assert.ok(descendants(view.children[1], node => node.props?.className === 'slp-panel-scroll').length, 'body scrolls between fixed title and footer')
  view = h.renderComponent(h.QuotaLine, { ...props, retryAt: null, retryExhausted: true })
  assert.match(textContent(descendants(view.children[1], node => node.props?.className === 'slp-panel-status')[0]), /exhausted/)
  view = h.renderComponent(h.QuotaLine, { ...props, staleError: null, retryAt: null })
  assert.equal(descendants(view.children[1], node => node.props?.className === 'slp-panel-status').length, 0, 'fresh data adds no note')
})

test('loading chips say loading; credential errors get a short reason, not a generic one', () => {
  const h = harness()
  for (const name of ['codex', 'antigravity', 'provider', 'opencode']) {
    const loading = h.QuotaLine({ kind: name, provider: { label: 'Test' }, data: null, error: null, refresh() {} }).children[0]
    assert.equal(loading.props.title, 'Loading quota…', name)
    assert.equal(loading.props['data-state'], 'loading')
    const auth = h.QuotaLine({ kind: name, provider: { label: 'Test' }, error: 'auth', refresh() {} }).children[0]
    assert.match(textContent(auth), /auth failed/, name)
    assert.equal(auth.props['data-state'], 'error')
  }
})

test('an expired quota cache reads as normal age; only a failed refresh warns', () => {
  const h = harness(), now = 1700000000000
  const expired = h.quotaFreshness({ fetchedAt: now - 120000 }, 60000, null, now)
  assert.equal(expired.stale, true); assert.equal(expired.failed, false)
  assert.equal(expired.label, 'Updated 2m ago')
  assert.match(expired.title, /Cache expired/)
  const failed = h.quotaFreshness({ fetchedAt: now - 120000 }, 60000, 'network', now)
  assert.equal(failed.failed, true); assert.equal(failed.label, 'Refresh failed · updated 2m ago')
})

test('context usage accepts only complete, valid session buckets', () => {
  const h = harness()
  const usage = h.contextUsage({ uncachedInputTokens: 10000, cacheReadTokens: 80000, cacheWriteTokens: 10000, outputTokens: 4000 })
  assert.equal(usage.total, 104000); assert.equal(usage.cacheHitPct, 80)
  assert.equal(h.contextUsage(null), null)
  assert.equal(h.contextUsage({ projectedTokens: 1, contextWindow: 2 }), null, 'another projection shape is not usage')
  assert.equal(h.contextUsage({ uncachedInputTokens: 1, cacheReadTokens: -1, cacheWriteTokens: 0, outputTokens: 0 }), null)
  assert.equal(h.contextUsage({ uncachedInputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 5 }).cacheHitPct, null)
})

test('CTX details show occupancy, remaining room and the cache read/write split', () => {
  const h = harness()
  const usage = { uncachedInputTokens: 10000, cacheReadTokens: 80000, cacheWriteTokens: 10000, outputTokens: 4000 }
  const useProjection = key => key === 'contextPressure' ? { projectedTokens: 850000, contextWindow: 1000000 } : key === 'tokenUsage' ? usage : null
  const projected = h.renderComponent(h.ContextProjection, { useProjection })
  let view = h.renderComponent(projected.type, projected.props)
  view.children[0].props.onClick()
  view = h.renderComponent(projected.type, projected.props)
  const panel = view.children[1]
  assert.equal(panel.type, h.ContextPanel)
  const rendered = panel.type(panel.props), text = textContent(rendered)
  assert.match(text, /85% used/); assert.match(text, /150K left/)
  assert.match(text, /Uncached input 10K/); assert.match(text, /Cache read 80K/); assert.match(text, /Cache write 10K/); assert.match(text, /Output 4K/)
  assert.match(text, /Input cache hit 80%/)
  assert.doesNotMatch(text, /misses/, 'no miss count without the metrics projection')
  assert.match(textContent(h.ContextPanel({ ...panel.props, cacheMisses: 3 })), /Cache read \(3 misses\) 80K/)
  const hm = harness()
  const withMetrics = hm.renderComponent(hm.ContextProjection, { useProjection: key => key === 'contextPressure' ? { projectedTokens: 850000, contextWindow: 1000000 }
    : key === 'tokenUsage' ? usage : key === 'statuslineMetrics' ? { session: { cacheMisses: 4 } } : null })
  let metricsView = hm.renderComponent(withMetrics.type, withMetrics.props)
  metricsView.children[0].props.onClick()
  metricsView = hm.renderComponent(withMetrics.type, withMetrics.props)
  const metricsPanel = metricsView.children[1]
  assert.equal(metricsPanel.props.cacheMisses, 4, 'the context projection reads the session miss count')
  assert.match(textContent(metricsPanel.type(metricsPanel.props)), /Cache read \(4 misses\) 80K/)
  hm.unmount()
  assert.doesNotMatch(text, /Compacted/, 'no compaction yet: no row')
  assert.match(textContent(h.ContextPanel({ ...panel.props, compactions: 2 })), /Compacted 2×/)
  assert.doesNotMatch(text, /Estimated from the latest request/, 'the estimate caveat sits behind the heading hint')
  const noWrite = textContent(h.ContextPanel({ ...panel.props, usage: h.contextUsage({ ...usage, cacheWriteTokens: 0 }) }))
  assert.doesNotMatch(noWrite, /Cache write/, 'providers without cache writes get no empty row')
  assert.match(noWrite, /Cache read 80K/)
  const meter = descendants(rendered, node => node.props?.role === 'meter')[0]
  assert.equal(meter.props['aria-valuenow'], 85)
  assert.equal(descendants(rendered, node => node.props?.className === 'slp-context-big slp-context-pct d').length, 1, 'past 80% uses the danger tone')
  const bare = textContent(h.ContextPanel({ ...panel.props, usage: null }))
  assert.doesNotMatch(bare, /Cache read|Session token totals/, 'no usage projection: no breakdown, nothing invented')
  h.unmount()
})

test('Antigravity chip falls back to Claude/GPT windows and never shows a bare question mark', () => {
  const h = harness()
  const third = [{ id: 'third-5h', group: 'third', minutes: 300, usedPercent: 10, remainingPercent: 90 }, { id: 'third-weekly', group: 'third', minutes: 10080, usedPercent: 60, remainingPercent: 40 }]
  const data = { style: 'windows', chipWindows: 2, email: 'u@example.invalid', windows: third }
  let view = h.renderComponent(h.QuotaLine, { kind: 'antigravity', data, mode: 'used', refresh() {} })
  const chip = view.children[0]
  const chipName = descendants(chip, node => node.props?.className === 'slp-quota-name').map(textContent)[0]
  assert.equal(chipName, 'Agy', 'the header chip uses the short subscription label')
  assert.match(textContent(chip), /10%.*60%/)
  assert.doesNotMatch(textContent(chip), /\?/)
  assert.match(chip.props.title, /5 hours: 10% used · this week: 60% used/)
  assert.doesNotMatch(chip.props.title, /third-party|Claude|GPT/)
  chip.props.onClick()
  view = h.renderComponent(h.QuotaLine, { kind: 'antigravity', data, mode: 'used', refresh() {} })
  const panel = view.children[1].children[0]
  assert.deepEqual(descendants(panel, node => node.props?.className === 'slp-bar-pct').map(textContent), ['10%', '60%'])
  assert.deepEqual(descendants(panel, node => node.props?.className === 'slp-bar-label').map(textContent), ['5 hours', 'this week'])
  // With the Gemini group present, the other group carries its qualifier.
  const both = { ...data, windows: [{ id: 'gemini-5h', group: 'gemini', minutes: 300, usedPercent: 1, remainingPercent: 99 }, { id: 'gemini-weekly', group: 'gemini', minutes: 10080, usedPercent: 2, remainingPercent: 98 }, ...third] }
  view = h.renderComponent(h.QuotaLine, { kind: 'antigravity', data: both, mode: 'used', refresh() {} })
  const bothPanel = view.children[1].children[0]
  assert.deepEqual(descendants(bothPanel, node => node.props?.className === 'slp-bar-label').map(textContent), ['5 hours', 'this week', 'third-party 5 hours', 'third-party this week'])
  h.unmount()
  const empty = harness()
  const blank = empty.renderComponent(empty.QuotaLine, { kind: 'antigravity', data: { style: 'windows', windows: [] }, mode: 'used', refresh() {} })
  assert.match(textContent(blank), /Agy unknown/)
  assert.doesNotMatch(textContent(blank), /\?/)
  empty.unmount()
})

test('reset notices name Antigravity as the chip does and mark an estimate without AIHOT', () => {
  const h = harness()
  const at = Date.now() + 3600000
  const notice = { kind: 'antigravity', type: 'direct_reset', phase: 'announced', window: { precision: 'estimate', from: at, through: at } }
  const brief = h.resetSentence(notice, true)
  assert.match(brief, /^Agy /, 'the drawer uses the short subscription label')
  assert.doesNotMatch(brief, /AIHOT|estimated/, 'the drawer leaves the estimate note to the panel')
  const full = h.resetSentence(notice, false)
  assert.match(full, /^Agy /)
  assert.match(full, /estimated/, 'an estimated window is marked as estimated')
  assert.doesNotMatch(full, /AIHOT/, 'the estimate note does not name the source')
  const approximate = h.resetSentence({ ...notice, window: { precision: 'approximate', from: at, through: at } }, false)
  assert.doesNotMatch(approximate, /estimated|AIHOT/, 'only an estimate carries the note')
  assert.match(h.resetSentence({ ...notice, kind: 'codex' }, true), /^Codex /, 'other subscriptions keep their names')
  h.unmount()
})

test('header chip keeps the fullest form that fits', () => {
  const h = harness()
  const run = (fitsAt, max) => {
    const applied = []
    const level = h.pickFoldLevel(value => applied.push(value), () => applied[applied.length - 1] >= fitsAt, max)
    return { level, applied }
  }
  assert.deepEqual(run(0, 3), { level: 0, applied: [0] })
  assert.deepEqual(run(2, 3), { level: 2, applied: [0, 1, 2] })
  // Nothing fits: stop at the smallest allowed form instead of hiding the percentage.
  assert.deepEqual(run(9, 3), { level: 3, applied: [0, 1, 2, 3] })
  assert.deepEqual(run(9, 2), { level: 2, applied: [0, 1, 2] })
})

test('quota source names each known path and hides unknown ones', () => {
  const h = harness()
  assert.deepEqual(Object.keys(h.QUOTA_SOURCES), ['magpie', 'cpa', 'official', 'direct', 'host'])
  for (const key of Object.values(h.QUOTA_SOURCES)) {
    for (const lang of Object.values(h.STR)) {
      assert.equal(typeof lang[key], 'string', key)
      assert.equal(typeof lang[key + 'Title'], 'string', key + 'Title')
    }
  }
  assert.equal(h.QuotaSource({ source: 'nope' }), null)
  assert.equal(h.QuotaSource({ source: undefined }), null)
  assert.match(h.QuotaSource({ source: 'cpa' }).children[0], /CPA/)
})

test('model selection reaches any Magpie subscription without a name list', () => {
  const h = harness()
  assert.equal(h.magpieSubscriptionHint({ provider: 'magpie-workbuddy', model: 'workbuddy-ai/deepseek-v4' }), 'workbuddy-ai')
  assert.equal(h.magpieSubscriptionHint({ provider: 'magpie-copilot', model: 'gpt-x' }), 'copilot')
  assert.equal(h.magpieSubscriptionHint({ provider: 'magpie', model: 'gpt-x' }), '')
  assert.equal(h.magpieSubscriptionHint({ provider: 'anthropic', model: 'claude' }), '')
  assert.equal(h.primarySubscriptionKind({ provider: 'claude-sub', model: 'opus' }), 'claude')
  assert.equal(h.primarySubscriptionKind({ provider: 'magpie', model: 'claude/opus' }), 'claude')
  assert.equal(h.primarySubscriptionKind({ provider: 'anthropic', model: 'claude-opus' }), null)
  assert.equal(h.primarySubscriptionKind({ provider: 'magpie', model: 'antigravity/claude-opus' }), 'antigravity')
  // A Magpie alias takes its subscription's tint, so the rail and the chip
  // cannot disagree about the same subscription.
  assert.equal(h.planColor(h.planKeyOf({ kind: 'magpie', id: 'agy-cli' })), h.planColor('antigravity'))
  assert.equal(h.planColor(h.planKeyOf({ kind: 'magpie', id: 'claude-code' })), h.planColor('claude'))
})

async function settingsUpdate(data) {
  const h = harness()
  h.setConfig({ ...config })
  h.renderComponent(h.SettingsPage)
  const request = h.requests.find(item => String(item.url).startsWith('/statusline/api/version'))
  request.resolve({ ok: true, data: { install: { linked: false }, instanceId: 'boot', error: null, ...data } })
  await flush()
  const view = () => h.renderComponent(h.SettingsPage)
  return { h, view, button: () => descendants(view(), node => node.props?.name === 'update')[0] }
}

test('settings offers a compatible update and shows nothing when the plugin is current', async () => {
  const offered = await settingsUpdate({ installed: '0.1.12', latest: '0.1.13', compatible: true, updateAvailable: true, restartRequired: false })
  assert.match(textContent(offered.button()), /Update to 0\.1\.13/)
  const current = await settingsUpdate({ installed: '0.1.13', latest: '0.1.13', compatible: true, updateAvailable: false, restartRequired: false })
  assert.equal(current.button(), undefined)
  const linked = await settingsUpdate({ install: { linked: true }, installed: '0.1.12', latest: '0.1.13', compatible: true, updateAvailable: true, restartRequired: true })
  assert.equal(linked.button(), undefined)
})

test('settings keeps asking for a restart instead of offering the installed version again', async () => {
  const { button } = await settingsUpdate({ installed: '0.1.13', loaded: '0.1.12', latest: '0.1.13', compatible: true, updateAvailable: false, restartRequired: true })
  // Without a systemd unit this plugin cannot restart the Host, so the label names
  // the action the user actually has to take instead of a button that does nothing.
  assert.match(textContent(button()), /Reopen DSH to apply/)
  assert.equal(button().props.disabled, true)
})

test('settings offers a newer version even while an earlier install waits for a restart', async () => {
  const { button } = await settingsUpdate({ installed: '0.1.13', loaded: '0.1.12', latest: '0.1.14', compatible: true, updateAvailable: true, restartRequired: true })
  assert.match(textContent(button()), /Update to 0\.1\.14/)
})

test('settings names the DSH a refused version needs, without a button', async () => {
  const { view, button } = await settingsUpdate({ installed: '0.1.12', latest: '0.1.13', latestEngines: '>=0.3.0', host: '0.2.2', compatible: false, updateAvailable: true, restartRequired: false })
  assert.equal(button(), undefined)
  const note = descendants(view(), node => node.props?.className === 'slp-update-note')[0]
  assert.match(textContent(note), /Version 0\.1\.13 needs DSH >=0\.3\.0/)
  assert.match(note.props.title, /Plugin 0\.1\.12 on DSH 0\.2\.2/)
})

async function clickUpdate() {
  const session = await settingsUpdate({ installed: '0.1.12', latest: '0.1.13', compatible: true, updateAvailable: true, restartRequired: false })
  const already = session.h.requests.length
  session.button().props.onClick()
  session.h.requests[already].resolve({ ok: true, data: { version: '0.1.13', instanceId: 'boot' } })
  await flush()
  return { ...session, poll: () => session.h.requests[session.h.requests.length - 1] }
}

test('a new instance id reports the live swap', async () => {
  const { button, poll } = await clickUpdate()
  poll().resolve({ ok: true, data: { instanceId: 'next' } })
  await flush()
  assert.match(textContent(button()), /^Updated$/)
})

test('a swap that changed no host module is recognized by the loaded version', async () => {
  // HMR re-evaluates only changed modules: a browser-only release keeps the instance id.
  const { button, poll } = await clickUpdate()
  poll().resolve({ ok: true, data: { instanceId: 'boot', hotFailed: null, loaded: '0.1.13' } })
  await flush()
  assert.match(textContent(button()), /^Updated$/)
})

test('a failed swap reports the restart without waiting for the deadline', async () => {
  const { button, poll } = await clickUpdate()
  poll().resolve({ ok: true, data: { instanceId: 'boot', hotFailed: 'no-hmr' } })
  await flush()
  assert.match(textContent(button()), /Reopen DSH to apply/)
})

test('a swap unfinished at the deadline asks for a refresh, not a restart', async () => {
  const { h, button, poll } = await clickUpdate()
  h.advance(8000)
  poll().resolve({ ok: true, data: { instanceId: 'boot', hotFailed: null } })
  await flush()
  assert.match(textContent(button()), /Installed · Refresh to confirm/)
  assert.notEqual(button().props.disabled, true)
})

test('restart capabilities come from one probe, with the update only when the Host offers it now', () => {
  const h = harness()
  const probe = data => ({ status: 200, body: { ok: true, data } })
  const offered = { soft: true, full: true, unit: 'dsh-web.service', update: { available: true, latest: '0.3.0-rc.1', installed: '0.2.2-rc.5', helper: true } }
  assert.deepEqual({ ...h.restartCapsOf(probe(offered)).update }, { latest: '0.3.0-rc.1', installed: '0.2.2-rc.5' })
  assert.equal(h.restartCapsOf(probe({ ...offered, update: { available: false, latest: '0.3.0-rc.1', installed: '0.3.0-rc.1', helper: true } })).update, null)
  assert.equal(h.restartCapsOf(probe({ ...offered, update: { ...offered.update, helper: false } })).update, null, 'no transient helper, no update')
  assert.equal(h.restartCapsOf(probe({ disabled: true })), null)
  assert.equal(h.restartCapsOf(null), null)
})

test('a refused stale offer asks for a reload instead of retrying the same refusal', () => {
  const h = harness()
  const caps = { soft: true, full: true, unit: 'dsh-web.service', update: { latest: '0.3.0-rc.1', installed: '0.2.2-rc.5' } }
  const labels = view => h.restartProgressActions(view, 'failed').map(action => action[0])
  for (const error of ['not-offered', 'not-newer']) {
    const stale = labels({ job: { error }, caps })
    assert.ok(stale.includes(h.STR.en.rsReloadNow), error + ': ' + stale.join())
    assert.ok(!stale.includes(h.STR.en.rsRetryUpdate), error + ': ' + stale.join())
  }
  assert.ok(labels({ job: { error: 'install-failed' }, caps }).includes(h.STR.en.rsRetryUpdate), 'a real install failure can still be retried')
})

test('restart probes map to steps: same process follows the Host phase, a new one must be ready', () => {
  const h = harness()
  const probe = (status, data) => ({ status, body: data === undefined ? null : { ok: status === 200, data } })
  // The client runs in its own realm; compare plain copies.
  h.restartStep = (step => (...args) => ({ ...step(...args) }))(h.restartStep)
  assert.deepEqual(h.restartStep(null, 7), { step: 'waiting' }, 'a refused connection is the bounce')
  assert.deepEqual(h.restartStep(probe(401), 7), { step: 'refused' })
  assert.deepEqual(h.restartStep(probe(404), 7), { step: 'booting' }, 'the route is not registered yet in a new process')
  assert.deepEqual(h.restartStep(probe(503, { pid: 8, ready: false }), 7), { step: 'booting' })
  assert.deepEqual(h.restartStep(probe(200, { pid: 8, ready: true, phase: 'idle' }), 7), { step: 'done' })
  assert.deepEqual(h.restartStep(probe(200, { pid: 7, phase: 'reloading' }), 7), { step: 'reloading' })
  assert.deepEqual(h.restartStep(probe(200, { pid: 7, phase: 'reloaded' }), 7), { step: 'done' })
  assert.deepEqual(h.restartStep(probe(200, { pid: 7, phase: 'restarting' }), 7), { step: 'stopping' })
  assert.deepEqual(h.restartStep(probe(200, { pid: 7, phase: 'failed', reason: 'systemctl' }), 7), { step: 'failed', reason: 'systemctl' })
  assert.deepEqual(h.restartStep(probe(200, { pid: 7, phase: 'manual', reason: 'host-module' }), 7), { step: 'manual', reason: 'host-module' })
  assert.deepEqual(h.restartStep(probe(200, { pid: 7, phase: 'confirm', reason: 'host-module', active: 2 }), 7), { step: 'confirm', reason: 'host-module', active: 2 })
  assert.deepEqual(h.restartStep(probe(200, { pid: 7, phase: 'updating' }), 7), { step: 'stopping' }, 'the helper stops the unit before installing')
  assert.deepEqual(h.restartStep(probe(200, { pid: 7, phase: 'updating' }), 7, '0.2.2', 'j'), { step: 'stopping' }, 'without a job the first update step is the stop')
})

test('restart polling is fast while a reload normally finishes, then backs off', () => {
  const h = harness()
  assert.equal(h.restartPollDelay(0), 250)
  assert.equal(h.restartPollDelay(14999), 250)
  assert.equal(h.restartPollDelay(15000), 1000)
})

test('the model rail does not refetch when a step re-renders the picker', async () => {
  const h = harness()
  const resource = { kind: 'provider', id: 'deepseek', key: 'provider:model-step-test', provider: {} }
  const settings = { ...config, cacheTtlMs: 60000 }
  const read = () => h.useModelQuota(resource, settings, true)
  h.renderComponent(read)
  assert.equal(h.requests.length, 1, 'the first mount fetches once')
  h.requests[0].resolve({ ok: true, data: { remaining: 5 } }); await flush()
  h.renderComponent(read)
  h.renderComponent(read)
  assert.equal(h.requests.length, 1, 'a streamed-step re-render inside the cache window asks nothing')
  h.unmount()
})

test('a quota step refresh respects the cache window and an error backoff', () => {
  const h = harness()
  assert.equal(h.quotaStepRefreshDue(0, null, 60000, 1000), true, 'no successful read yet')
  assert.equal(h.quotaStepRefreshDue(1000, null, 60000, 30000), false, 'inside the cache window')
  assert.equal(h.quotaStepRefreshDue(1000, null, 60000, 61000), true, 'after the cache window')
  assert.equal(h.quotaStepRefreshDue(1000, null, 5000, 16000), true, 'the cache floor is 15s')
  assert.equal(h.quotaStepRefreshDue(1000, 'network', 60000, 999999), false, 'a failing source keeps its retry ladder')
})

test('the restart button appears only once the Host offers a reload or a restart', async () => {
  const h = harness()
  h.setConfig({ enabled: true })
  assert.equal(h.renderComponent(h.RestartFooterButton), null, 'unknown capability renders nothing')
  const probe = h.requests.find(request => request.url.startsWith('/statusline/api/restart'))
  assert.ok(probe, 'capability is asked once on mount')
  probe.resolve({ ok: true, data: { soft: true, full: false, unit: null, pid: 1 } })
  await flush()
  const button = h.renderComponent(h.RestartFooterButton)
  assert.equal(button.props['aria-haspopup'], 'dialog')

  const none = harness()
  none.setConfig({ enabled: true })
  none.renderComponent(none.RestartFooterButton)
  none.requests.find(request => request.url.startsWith('/statusline/api/restart')).resolve({ ok: true, data: { soft: false, full: false } })
  await flush()
  assert.equal(none.renderComponent(none.RestartFooterButton), null, 'a Host that can do neither shows no button')

  const off = harness()
  off.setConfig({ enabled: true, showRestartButton: false })
  assert.equal(off.renderComponent(off.RestartFooterButton), null)
  assert.equal(off.requests.filter(request => request.url.startsWith('/statusline/api/restart')).length, 0, 'a hidden button asks nothing')
})

test('an available DSH update makes the restart button glow, only where it can restart', async () => {
  const h = harness()
  h.setConfig({ enabled: true })
  h.renderComponent(h.RestartFooterButton)
  const probe = h.requests.find(request => request.url === '/statusline/api/restart?update=1')
  assert.ok(probe, 'the mount probe asks for the update state')
  probe.resolve({ ok: true, data: { soft: true, full: true, unit: 'dsh-web.service', pid: 1, update: { supported: true, helper: true, available: true, installed: '0.2.2-rc.1', latest: '0.2.2' } } })
  await flush()
  const button = h.renderComponent(h.RestartFooterButton)
  assert.equal(button.props['data-update'], 'true')
  assert.match(button.props.title, /0\.2\.2/)
  const badge = button.children.find(child => child && child.props && child.props.className === 'slp-rs-update-badge')
  assert.ok(badge, 'the update marker is a dedicated badge, not a currentColor dot')
  assert.equal(badge.props['data-update-badge'], 'true')

  const noHelper = harness()
  noHelper.setConfig({ enabled: true })
  noHelper.renderComponent(noHelper.RestartFooterButton)
  noHelper.requests.find(request => request.url === '/statusline/api/restart?update=1')
    .resolve({ ok: true, data: { soft: true, full: true, unit: 'dsh-web.service', pid: 1,
      update: { supported: true, helper: false, available: true, installed: '0.2.2-rc.1', latest: '0.2.2' } } })
  await flush()
  const plain = noHelper.renderComponent(noHelper.RestartFooterButton)
  assert.equal(plain.props['data-update'], undefined, 'no helper, no update marker')
  assert.equal(plain.children.some(child => child && child.props && child.props.className === 'slp-rs-update-badge'), false)

  const legacy = harness()
  legacy.setConfig({ enabled: true })
  legacy.renderComponent(legacy.RestartFooterButton)
  legacy.requests.find(request => request.url === '/statusline/api/restart?update=1')
    .resolve({ ok: true, data: { soft: true, full: true, unit: 'dsh-web.service', pid: 1,
      update: { supported: true, available: true, installed: '0.2.2-rc.1', latest: '0.2.2' } } })
  await flush()
  assert.equal(legacy.renderComponent(legacy.RestartFooterButton).props['data-update'], undefined, 'an older Host without the helper field cannot start the out-of-process update')

  const soft = harness()
  soft.setConfig({ enabled: true })
  soft.renderComponent(soft.RestartFooterButton)
  soft.requests.find(request => request.url === '/statusline/api/restart?update=1')
    .resolve({ ok: true, data: { soft: true, full: false, pid: 1, update: { available: true, installed: '1', latest: '2' } } })
  await flush()
  assert.equal(soft.renderComponent(soft.RestartFooterButton).props['data-update'], undefined, 'no restart, no update offer')
})

test('a Host with the restart feature switched off shows no button', async () => {
  const h = harness()
  h.setConfig({ enabled: true })
  h.renderComponent(h.RestartFooterButton)
  h.requests.find(request => request.url.startsWith('/statusline/api/restart')).resolve({ ok: true, data: { disabled: true, pid: 1 } })
  await flush()
  assert.equal(h.renderComponent(h.RestartFooterButton), null)
})

test('openRestartDialog marks the footer button busy while probing and clears busy on timeout', async () => {
  const appended = []
  const makeNode = tag => ({
    tagName: tag.toUpperCase(),
    attrs: {},
    children: [],
    style: {},
    open: false,
    parentNode: null,
    setAttribute(k, v) { this.attrs[k] = v },
    appendChild(child) { child.parentNode = this; this.children.push(child) },
    removeChild(child) { child.parentNode = null; this.children = this.children.filter(c => c !== child) },
    addEventListener() {},
    showModal() { this.open = true },
    close() { this.open = false },
    focus() {},
  })
  const doc = {
    body: {
      appendChild(child) { child.parentNode = this; appended.push(child) },
      removeChild(child) { child.parentNode = null },
    },
    createElement: makeNode,
  }
  const states = [], refs = [], effects = [], pending = [], timeouts = new Map(), requests = []
  let cursor = 0, exported, now = 0
  const React = {
    createElement(type, props, ...children) { return { type, props, children } },
    useState(initial) {
      const i = cursor++
      if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial
      return [states[i], value => { states[i] = typeof value === 'function' ? value(states[i]) : value }]
    },
    useRef(initial) { const i = cursor++; return refs[i] || (refs[i] = { current: initial }) },
    memo: component => component,
    useEffect(fn, deps) {
      const i = cursor++, old = effects[i]
      if (!old || deps.some((v, n) => !Object.is(v, old.deps[n]))) pending.push(() => { old?.cleanup?.(); effects[i] = { deps, cleanup: fn() } })
    },
  }
  const scope = { getSnapshot: () => ({ writable: true, value: { enabled: true } }), mutate: async () => {} }
  const context = {
    window: { __ModuleLoader__: { load: spec => { exported = spec.factory(() => React) } }, navigator: { onLine: true },
      addEventListener() {}, removeEventListener() {} },
    document: doc,
    AbortController, URL, Date, console,
    setTimeout(fn, delay) { const token = {}; timeouts.set(token, { fn, at: now + delay }); return token },
    clearTimeout(token) { timeouts.delete(token) },
    fetch(url, opts) {
      return new Promise((resolve, reject) => {
        requests.push({ url, opts, resolve, reject })
        opts?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
      })
    },
  }
  const src = fs.readFileSync(require.resolve('../lib/client'), 'utf8').replace('return module.exports', 'return { RestartFooterButton, openRestartDialog, disposeRestart, publishConfig, setScope: function (s) { settingsScope = s } }')
  vm.runInNewContext(src, context)
  exported.setScope(scope)
  exported.publishConfig({ enabled: true })
  const renderBtn = () => { cursor = 0; const r = exported.RestartFooterButton(); while (pending.length) pending.shift()(); return r }
  renderBtn()
  requests[0].resolve({ status: 200, json: async () => ({ ok: true, data: { soft: true, full: true, unit: 'dsh-web.service', pid: 1 } }) })
  await flush()
  const btn = renderBtn()
  assert.equal(btn.props['aria-busy'], undefined)
  exported.openRestartDialog({ focus() {}, isConnected: true }, { soft: true, full: true, unit: 'dsh-web.service', update: null })
  assert.equal(renderBtn().props['aria-busy'], 'true', 'button immediately shows busy while probing')
  assert.equal(requests.length, 2)
  // Advance past RS_PROBE_TIMEOUT_MS (8000ms): probe aborts, busy clears, dialog still opens.
  now += 8000
  for (const [token, task] of timeouts) if (task.at <= now) { timeouts.delete(token); task.fn() }
  await flush(); await flush(); await flush()
  assert.equal(renderBtn().props['aria-busy'], undefined, 'busy clears after probe timeout')
  assert.equal(appended.length, 1, 'dialog still opens with cautious wording after timeout')
  assert.equal(appended[0].tagName, 'DIALOG')
  exported.disposeRestart()
  effects.forEach(e => e.cleanup?.())
})

test('update probes follow the job across the bounce and verify the new version', () => {
  const h = harness()
  const probe = (status, data) => ({ status, body: data === undefined ? null : { ok: status === 200, data } })
  h.restartStep = (step => (...args) => ({ ...step(...args) }))(h.restartStep)
  const job = (phase, extra = {}) => ({ id: 'j', phase, ...extra })
  assert.deepEqual(h.restartStep(probe(200, { pid: 7, job: job('installing') }), 7, '0.2.2', 'j'), { step: 'updating', job: job('installing') })
  assert.deepEqual(h.restartStep(probe(200, { pid: 7, job: job('stopping') }), 7, '0.2.2', 'j'), { step: 'stopping', job: job('stopping') })
  assert.deepEqual(h.restartStep(probe(200, { pid: 7, job: job('reconciling') }), 7, '0.2.2', 'j'), { step: 'reconciling', job: job('reconciling') })
  assert.deepEqual(h.restartStep(probe(200, { pid: 7, job: job('starting') }), 7, '0.2.2', 'j'), { step: 'starting', job: job('starting') })
  assert.deepEqual(h.restartStep(probe(200, { pid: 7, job: job('failed', { error: 'unhealthy' }) }), 7, '0.2.2', 'j'),
    { step: 'failed', reason: 'unhealthy', job: job('failed', { error: 'unhealthy' }) })
  assert.deepEqual(h.restartStep(probe(503, { pid: 8, ready: false, job: job('verifying') }), 7, '0.2.2', 'j'),
    { step: 'starting', job: job('verifying') }, 'the new process shows the runner phase while it boots')
  assert.deepEqual(h.restartStep(probe(200, { pid: 8, ready: true, hostVersion: '0.2.2', job: job('verifying') }), 7, '0.2.2', 'j'),
    { step: 'starting', job: job('verifying') }, 'a ready new process waits for the healthy job')
  const done = h.restartStep(probe(200, { pid: 8, ready: true, hostVersion: '0.2.2', job: job('healthy') }), 7, '0.2.2', 'j')
  assert.equal(done.step, 'done')
  assert.equal(done.job.phase, 'healthy')
  const unknownVersion = h.restartStep(probe(200, { pid: 8, ready: true, job: job('healthy') }), 7, '0.2.2', 'j')
  assert.equal(unknownVersion.step, 'stale-version', 'a new process without a version is not confirmed')
  assert.equal(unknownVersion.actual, null)
  const stale = h.restartStep(probe(200, { pid: 8, ready: true, hostVersion: '0.2.2-rc.1', job: job('failed', { error: 'unhealthy' }) }), 7, '0.2.2', 'j')
  assert.equal(stale.step, 'stale-version')
  assert.equal(stale.actual, '0.2.2-rc.1')
  assert.equal(stale.expected, '0.2.2')
  const rolled = h.restartStep(probe(200, { pid: 8, ready: true, hostVersion: '0.2.2-rc.1',
    job: job('rolled-back', { error: 'unhealthy', previousVersion: '0.2.2-rc.1' }) }), 7, '0.2.2', 'j')
  assert.equal(rolled.step, 'rolled-back')
  assert.equal(rolled.previous, '0.2.2-rc.1')
  assert.deepEqual(h.restartStep(probe(200, { pid: 7, job: { id: 'other', phase: 'installing' } }), 7, '0.2.2', 'j'),
    { step: 'reloading' }, 'another run\'s job is ignored')
  assert.deepEqual(h.restartStep(probe(200, { pid: 7, phase: 'reloaded', job: { id: 'old', phase: 'healthy' } }), 7, null, null),
    { step: 'done' }, 'a stale completed update job never shadows a soft reload')
  assert.deepEqual(h.restartStep(probe(200, { pid: 8, ready: true, phase: 'idle', job: { id: 'old', phase: 'rolled-back', error: 'unhealthy' } }), 7, null, null),
    { step: 'done' }, 'a stale rolled-back update job never hijacks a plain restart')
  assert.deepEqual(h.restartStep(probe(200, { pid: 7, phase: 'updating', jobId: 'new', job: job('failed', { error: 'install-failed' }) }), 7, '0.2.2', null),
    { step: 'stopping' }, 'a watcher ignores the previous run\'s job while the new run has not written one')
  const newer = h.restartStep(probe(200, { pid: 8, ready: true, hostVersion: '0.2.3', job: job('healthy', { version: '0.2.3' }) }), 7, '0.2.2', null)
  assert.equal(newer.step, 'done', 'a watcher trusts the version the job installs over its stale page offer')
  const stillOld = h.restartStep(probe(200, { pid: 8, ready: true, hostVersion: '0.2.2', job: job('healthy', { version: '0.2.3' }) }), 7, '0.2.2', null)
  assert.equal(stillOld.step, 'stale-version')
  assert.equal(stillOld.expected, '0.2.3')
})

test('update progress marks the active, done, skipped and failed steps', () => {
  const h = harness()
  const states = (job, step) => Array.from(h.restartProgressSteps(job, step).steps, item => item.state)
  assert.deepEqual(states({ phase: 'installing' }, 'updating'), ['done', 'active', 'pending', 'pending'])
  assert.deepEqual(states({ phase: 'reconciling' }, 'reconciling'), ['done', 'done', 'active', 'pending'])
  assert.deepEqual(states({ phase: 'starting' }, 'starting'), ['done', 'done', 'done', 'active'])
  assert.deepEqual(states({ phase: 'healthy' }, 'waiting'), ['done', 'done', 'done', 'done'])
  assert.deepEqual(states({ phase: 'healthy' }, 'stale-version'), ['done', 'done', 'done', 'failed'])
  assert.deepEqual(states(null, 'refused'), ['pending', 'pending', 'pending', 'pending'], 'a refused request never started a step')
  assert.deepEqual(states({ error: 'helper-start' }, 'failed'), ['failed', 'pending', 'pending', 'pending'])
  assert.deepEqual(states({ phase: 'reconciling', reconcileSkipped: 'pnpm-not-found' }, 'reconciling'),
    ['done', 'done', 'skipped', 'pending'])
  assert.deepEqual(states({ phase: 'installing', reconcile: false }, 'updating'),
    ['done', 'active', 'skipped', 'pending'])
  assert.deepEqual(states({ phase: 'failed', error: 'unhealthy' }, 'failed'), ['done', 'done', 'done', 'failed'])
  assert.deepEqual(states({ phase: 'rolled-back', error: 'profile-reconcile-failed', reconcileSkipped: 'pnpm-not-found' }, 'rolled-back'),
    ['done', 'done', 'skipped', 'pending'])
  assert.equal(h.restartProgressSteps({ phase: 'installing' }, 'updating').active, 'install')
  assert.deepEqual(Array.from(h.restartProgressSteps({ phase: 'stopping' }, 'updating', true).steps, item => item.state),
    ['done', 'active', 'pending', 'pending'], 'offline shows the stop done and the install active')
  assert.equal(h.restartProgressSteps({ phase: 'stopping' }, 'updating', true).active, 'install')
})

test('reset alerts auto mode stays selected, shows only Grok, and switches back to on', async () => {
  const h = harness()
  h.setConfig({ ...config, providers: [], resetAlerts: 'auto', resetAlertKinds: ['codex', 'antigravity', 'claude'] })
  h.renderComponent(h.SettingsPage)
  let view = h.renderComponent(h.SettingsPage)
  const modeButtons = () => descendants(view, node => node.type === 'button' && node.props['data-reset-mode'])
  const byMode = m => modeButtons().find(node => node.props['data-reset-mode'] === m)
  assert.equal(byMode('auto').props['aria-pressed'], true)
  assert.equal(byMode('on').props['aria-pressed'], false)
  const kindBoxes = descendants(view, node => node.type === 'input' && String(node.props.name || '').startsWith('resetAlertKind:'))
  assert.deepEqual(kindBoxes.map(node => node.props.name), ['resetAlertKind:grok'], 'auto mode lists only Grok opt-in')
  byMode('on').props.onClick()
  h.advance(700); await flush()
  assert.deepEqual(JSON.parse(JSON.stringify(h.mutations[0])), [{ op: 'set', path: ['resetAlerts'], value: 'on' }])
  h.unmount()
})

test('reset alerts auto mode reads the current DSH model catalog API and the legacy one', async () => {
  const h = harness()
  const catalog = { groups: [{ id: 'magpie', models: [{ id: 'codex/gpt-6.3-astra' }, { id: 'claude/opus' }, { id: 'deepseek-v4' }] }] }
  const remote = {
    get: name => name === 'remote' ? { models: { catalog: async () => ({ ok: true, value: catalog }) } } : null,
  }
  const directModels = {
    get: name => name === 'remote.models' ? { catalog: async () => ({ ok: true, value: catalog }) } : null,
  }
  const legacy = {
    get: name => name === 'remote' ? { session: { modelCatalog: async () => ({ ok: true, value: catalog }) } } : null,
  }
  assert.equal(h.modelCatalogReader({ get: () => null }), null, 'no catalog API means no auto request')
  for (const source of [remote, directModels, legacy]) {
    const read = h.modelCatalogReader(source)
    assert.equal(typeof read, 'function')
    const result = await read()
    assert.deepEqual(JSON.parse(JSON.stringify(h.resetKindsFromCatalog(result))), ['codex', 'claude'])
  }
  assert.equal(h.resetKindsFromCatalog({ ok: false, error: 'network' }), null, 'a failed catalog keeps the previous answer')
})

test('a rejected settings save does not poison later valid edits', async () => {
  const h = harness()
  let failNext = true
  const saved = []
  h.setConfig({ ...config, providers: [], showDeepseekPeak: true })
  h.setScope({
    getSnapshot: () => ({ writable: true, value: { ...config, providers: [], showDeepseekPeak: true } }),
    subscribe: () => () => {},
    mutate: async ops => {
      if (failNext) { failNext = false; return false }
      saved.push(ops)
      return true
    },
  })
  h.renderComponent(h.SettingsPage)
  let view = h.renderComponent(h.SettingsPage)
  const urlInput = descendants(view, node => node.type === 'input' && node.props.name === 'usageUrl')[0]
  urlInput.props.onChange({ target: { value: 'https://evil.example/usage' } })
  h.advance(700); await flush()
  view = h.renderComponent(h.SettingsPage)
  const peakToggle = descendants(view, node => node.type === 'input' && node.props.name === 'showDeepseekPeak')[0]
  peakToggle.props.onChange({ target: { checked: false } })
  h.advance(700); await flush()
  assert.equal(saved.length, 1, 'unrelated edit saves cleanly after a rejected edit')
  assert.deepEqual(JSON.parse(JSON.stringify(saved[0])), [{ op: 'set', path: ['showDeepseekPeak'], value: false }])
  h.unmount()
})

test('windowPace suppresses boundary windows and computes delta, status, ETA, and panelBar rendering', () => {
  const h = harness()
  // Early (<5%) and near-end (>99%) windows are suppressed
  assert.equal(h.windowPace({ minutes: 100, usedPercent: 10 }, 96 * 60), null, 'elapsedPct=4% suppressed')
  assert.equal(h.windowPace({ minutes: 100, usedPercent: 99 }, 0.5 * 60), null, 'elapsedPct=99.5% suppressed')
  assert.equal(h.windowPace({ minutes: 100, usedPercent: 10 }, 100 * 60), null, 'reset >= windowSec suppressed')
  assert.equal(h.windowPace({ minutes: 100, usedPercent: 10 }, 0), null, 'reset <= 0 suppressed')

  // Fast pace (+20%), ETA before reset
  const fast = h.windowPace({ minutes: 100, usedPercent: 40 }, 80 * 60)
  assert.equal(fast.elapsedPct, 20)
  assert.equal(fast.delta, 20)
  assert.equal(fast.status, 'fast')
  assert.equal(fast.etaSec, 30 * 60) // elapsed=20m, remaining=60/40*20m=30m < 80m reset

  // Slow pace (-15%), no ETA
  const slow = h.windowPace({ minutes: 100, usedPercent: 15 }, 70 * 60)
  assert.equal(slow.elapsedPct, 30)
  assert.equal(slow.delta, -15)
  assert.equal(slow.status, 'slow')
  assert.equal(slow.etaSec, null)

  // On-track with delta +5..+7 still computes ETA when proj < reset
  const warm = h.windowPace({ minutes: 100, usedPercent: 56 }, 50 * 60)
  assert.equal(warm.status, 'on-track')
  assert.equal(warm.delta, 6)
  assert.ok(warm.etaSec !== null && warm.etaSec < 50 * 60)

  // On-track with delta < 5 has no ETA
  const steady = h.windowPace({ minutes: 100, usedPercent: 52 }, 50 * 60)
  assert.equal(steady.status, 'on-track')
  assert.equal(steady.delta, 2)
  assert.equal(steady.etaSec, null)

  // panelBar renders .slp-bar-pace-mark flipped in 'left' mode
  const metric = { used: 40, shown: 60, word: '60% left' }
  const leftBar = h.panelBar('w1', '5h', metric, 80 * 60, fast, 'left')
  const mark = descendants(leftBar, node => node.props?.className === 'slp-bar-pace-mark')[0]
  assert.ok(mark)
  assert.equal(mark.props.style.left, '80%', 'flipped 100 - 20 = 80% in left mode')
  assert.equal(descendants(leftBar, node => node.props?.className === 'slp-bar-pace').length, 1)

  const usedBar = h.panelBar('w1', '5h', { used: 40, shown: 40, word: '40% used' }, 80 * 60, fast, 'used')
  assert.equal(descendants(usedBar, node => node.props?.className === 'slp-bar-pace-mark')[0].props.style.left, '20%')

  // panelBar omits .slp-bar-pace when on-track with no ETA
  const steadyBar = h.panelBar('w2', '5h', { used: 52, shown: 52, word: '52% used' }, 50 * 60, steady, 'used')
  assert.equal(descendants(steadyBar, node => node.props?.className === 'slp-bar-pace').length, 0)
  assert.equal(descendants(steadyBar, node => node.props?.className === 'slp-bar-pace-mark').length, 1)

  // windowTimePct includes early/late active windows and parses explicit 5h/7d labels
  assert.equal(h.windowTimePct({ minutes: 300, label: '5h' }, 0), null)
  assert.equal(h.windowTimePct({ minutes: 300, label: '5h' }, 300 * 60), null)
  assert.equal(h.windowTimePct({ label: 'Credits' }, 3600), null)
  assert.equal(h.windowTimePct({ minutes: 10080, label: '7d' }, 600000), 0.8)
  assert.equal(h.windowTimePct({ label: '5h' }, 9000), 50)
  assert.equal(h.windowTimePct({ short: '7d' }, 302400), 50)

  // chipSegment renders .slp-codex-time-mark in used and left modes, omitting when null
  const usedSeg = h.chipSegment('5h', '5h', { used: 40, shown: 40, word: '40% used' }, 9000, '5h: 40% used', null, 30, 'used')
  assert.equal(descendants(usedSeg, node => node.props?.className === 'slp-codex-time-mark')[0].props.style.left, '30%')
  const leftSeg = h.chipSegment('5h', '5h', { used: 40, shown: 60, word: '60% left' }, 9000, '5h: 60% left', null, 30, 'left')
  assert.equal(descendants(leftSeg, node => node.props?.className === 'slp-codex-time-mark')[0].props.style.left, '70%')
  const noMarkSeg = h.chipSegment('c', 'Credits', { used: 40, shown: 40, word: '40% used' }, 0, 'Credits: 40% used', null, null, 'used')
  assert.equal(descendants(noMarkSeg, node => node.props?.className === 'slp-codex-time-mark').length, 0)

  // panelBar keeps the vertical marker even when pace is suppressed (early window)
  const earlyBar = h.panelBar('w-early', '7d', { used: 5, shown: 5, word: '5% used' }, 600000, null, 'used', 2.5)
  assert.equal(descendants(earlyBar, node => node.props?.className === 'slp-bar-pace').length, 0)
  assert.equal(descendants(earlyBar, node => node.props?.className === 'slp-bar-pace-mark')[0].props.style.left, '2.5%')
  assert.match(earlyBar.props.title, /3% elapsed/)
  h.unmount()
})

test('layoutPreset("native") and matchingPreset handle native preset toggles', () => {
  const h = harness()
  const preset = h.layoutPreset('native')
  assert.equal(preset.showGit, true)
  assert.equal(preset.showCost, true)
  assert.equal(preset.showTps, true)
  assert.equal(preset.showActivity, true)
  assert.equal(preset.showContext, false)
  assert.equal(preset.showTools, false)
  assert.equal(h.matchingPreset(preset), 'native')
  assert.equal(h.matchingPreset({ ...preset, showContext: true, showTools: true }), 'balanced')
  assert.equal(h.matchingPreset({ ...preset, showContext: true }), 'custom')
  h.unmount()
})

test('restartCapsOf extracts updateBlocked when nodeIncompatible is true and omits it otherwise', () => {
  const h = harness()
  const blocked = h.restartCapsOf({
    body: {
      ok: true,
      data: {
        soft: true,
        full: true,
        unit: 'dsh-web.service',
        update: { nodeIncompatible: true, latest: '0.3.0', requiredNode: '>=22.0.0', currentNode: 'v20.11.0', available: false },
      },
    },
  })
  assert.deepEqual(JSON.parse(JSON.stringify(blocked.updateBlocked)), {
    latest: '0.3.0',
    requiredNode: '>=22.0.0',
    currentNode: 'v20.11.0',
  })

  const compatible = h.restartCapsOf({
    body: {
      ok: true,
      data: {
        soft: true,
        full: true,
        unit: 'dsh-web.service',
        update: { available: true, helper: true, installed: '0.2.2', latest: '0.2.3', nodeIncompatible: false },
      },
    },
  })
  assert.equal('updateBlocked' in compatible, false)
  assert.deepEqual(JSON.parse(JSON.stringify(compatible.update)), { latest: '0.2.3', installed: '0.2.2' })
  h.unmount()
})

test('subagentCostSummary sums priced direct children, ignores unpriced, and returns null when none priced', () => {
  const h = harness()
  const catalog = [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }, { id: 'c4' }]
  const state = {
    projectionsBySession: {
      c1: { values: { statuslineMetrics: { session: { pricedMessages: 2, amountCny: 1.5, amountUsd: 0.2 } } } },
      c2: { values: { statuslineMetrics: { session: { pricedMessages: 1, amountCny: 0.5 } } } },
      c3: { values: { statuslineMetrics: { session: { pricedMessages: 0, amountCny: 9.9, amountUsd: 9.9 } } } },
      c4: { values: {} },
    },
  }
  const summary = h.subagentCostSummary(catalog, state)
  assert.equal(summary.count, 2)
  assert.equal(summary.amountCny, 2)
  assert.equal(summary.amountUsd, 0.2)

  assert.equal(h.subagentCostSummary([{ id: 'c3' }, { id: 'c4' }], state), null)
  assert.equal(h.subagentCostSummary([], state), null)
  assert.equal(h.subagentCostSummary(catalog, null), null)
  h.unmount()
})

test('budgetProgress classifies ok/warn/over and skips disabled zero limits', () => {
  const h = harness()
  const okRes = h.budgetProgress({ cnyUnits: 790000000, usdUnits: 500000000 }, { dailyBudgetCny: 10, dailyBudgetUsd: 0 })
  assert.equal(okRes.length, 1, 'zero USD limit is skipped')
  assert.equal(okRes[0].key, 'Cny')
  assert.equal(okRes[0].pct, 79)
  assert.equal(okRes[0].level, 'ok')

  const warnRes = h.budgetProgress({ cnyUnits: 800000000, usdUnits: 990000000 }, { dailyBudgetCny: 10, dailyBudgetUsd: 10 })
  assert.equal(warnRes[0].level, 'warn')
  assert.equal(warnRes[1].level, 'warn')

  const overRes = h.budgetProgress({ cnyUnits: 1000000000, usdUnits: 1200000000 }, { dailyBudgetCny: 10, dailyBudgetUsd: 10 })
  assert.equal(overRes[0].level, 'over')
  assert.equal(overRes[1].level, 'over')
  assert.equal(overRes[1].pct, 120)

  assert.deepEqual(JSON.parse(JSON.stringify(h.budgetProgress(null, { dailyBudgetCny: 10 }))), [])
  h.unmount()
})

test('unwrapWorkspacePath handles string, multi-dir array, {path}/{cwd} objects, and null', () => {
  const h = harness()
  assert.equal(h.unwrapWorkspacePath('/repo/a'), '/repo/a')
  assert.equal(h.unwrapWorkspacePath(''), null)
  assert.equal(h.unwrapWorkspacePath(['', '/repo/b', '/repo/c']), '/repo/b')
  assert.equal(h.unwrapWorkspacePath([{ path: '/repo/obj-path' }, '/repo/other']), '/repo/obj-path')
  assert.equal(h.unwrapWorkspacePath({ path: '/repo/p' }), '/repo/p')
  assert.equal(h.unwrapWorkspacePath({ cwd: '/repo/c' }), '/repo/c')
  assert.equal(h.unwrapWorkspacePath({}), null)
  assert.equal(h.unwrapWorkspacePath([]), null)
  assert.equal(h.unwrapWorkspacePath(null), null)
  assert.equal(h.unwrapWorkspacePath(undefined), null)
  h.unmount()
})

test('GitLine renders worktree badge, execHost fallback, error retry, and fileEntries panel badges', () => {
  const h = harness()
  // Muted execHost fallback when no repo
  const hostView = h.renderIsolated(h.GitLine, { execHost: { id: 'remote-box' }, data: null })
  assert.equal(textContent(hostView).trim(), '⚙ remote-box')
  assert.equal(descendants(hostView, node => node.props?.className === 'slp-git-trigger').length, 0)

  // Error state ⎇ ? clicks straight to refresh(true)
  let refreshed = 0
  const errView = h.renderIsolated(h.GitLine, {
    data: null,
    error: 'git-failed',
    errorVisible: true,
    refresh: manual => { if (manual) refreshed++ },
  })
  const errBtn = descendants(errView, node => node.props?.className === 'slp-git-trigger')[0]
  assert.match(textContent(errBtn), /⎇ \?/)
  errBtn.props.onClick()
  assert.equal(refreshed, 1)

  // Repo with worktree badge and fileEntries popover badges
  const repoData = {
    isRepo: true,
    branch: 'feat',
    ahead: 1,
    behind: 0,
    counts: { staged: 1, unstaged: 1, untracked: 1, conflict: 1 },
    fileEntries: [
      { path: 'a.js', kind: 'staged', xy: 'A ' },
      { path: 'b.js', kind: 'unstaged', xy: ' M' },
      { path: 'c.js', kind: 'both', xy: 'MM' },
      { path: 'd.js', kind: 'untracked', xy: '??' },
      { path: 'e.js', kind: 'conflict', xy: 'UU' },
    ],
  }
  refreshed = 0
  const props = {
    data: repoData,
    worktree: { baseCommit: 'abcdef123456' },
    refresh: manual => { if (manual) refreshed++ },
  }
  let view = h.renderIsolated(h.GitLine, props)
  assert.equal(descendants(view, node => node.props?.className === 'slp-git-wt')[0].children[0], 'wt')
  assert.equal(descendants(view, node => node.props?.className === 'slp-git-panel').length, 0)

  descendants(view, node => node.props?.className === 'slp-git-trigger')[0].props.onClick()
  assert.equal(refreshed, 1, 'opening git panel triggers refresh')
  view = h.renderComponent(h.GitLine, props)
  const panel = descendants(view, node => node.props?.className?.includes('slp-git-panel'))[0]
  assert.ok(panel)
  const badges = descendants(panel, node => node.props?.className === 'slp-git-badge').map(node => textContent(node))
  assert.deepEqual(badges, ['S', 'M', 'SM', '?', '!'])
  h.unmount()
})

test('the worktree badge prefers sessionWorktree and keeps older projection fallbacks', () => {
  const h = harness()
  const current = { path: '/repo/.agents/worktrees/feat', branch: 'feat', baseCommit: 'abcdef1234567890' }
  const plain = value => JSON.parse(JSON.stringify(value))
  assert.deepEqual(plain(h.worktreeInfoOf(current, { linked: true, branch: 'old', commit: 'old123' }, [], null, null)),
    { branch: 'feat', baseCommit: 'abcdef1234567890' }, 'sessionWorktree wins on DSH 0.4+')
  assert.deepEqual(plain(h.worktreeInfoOf(null, { linked: true, branch: 'old', commit: 'old123' }, [], null, null)),
    { branch: 'old', baseCommit: 'old123' }, 'older Hosts keep using forgeWorktree')
  const legacy = [{ worktree: { path: '/repo/wt', branch: 'legacy', baseCommit: '1234567' } }]
  assert.deepEqual(plain(h.worktreeInfoOf(null, null, legacy, '/repo/wt/sub', null)),
    { branch: 'legacy', baseCommit: '1234567' }, 'the worktree log still matches a cwd below it')
  assert.deepEqual(plain(h.worktreeInfoOf(null, null, legacy, null, '/repo/wt')),
    { branch: 'legacy', baseCommit: '1234567' }, 'the repo root fallback still matches')
  assert.equal(h.worktreeInfoOf(null, null, legacy, '/other', '/other'), null)
  assert.equal(h.worktreeInfoOf(null, null, [], '/repo', null), null)
  h.unmount()
})

test('McpAlertRow hides when disabled/unsupported/healthy and renders sanitized unhealthy popover', async () => {
  const disabled = harness()
  assert.equal(disabled.renderIsolated(disabled.McpAlertRow, { config: { enabled: true, showMcpAlert: false } }), null)
  assert.equal(disabled.requests.length, 0)
  disabled.unmount()

  const healthy = harness()
  healthy.renderIsolated(healthy.McpAlertRow, { config: { enabled: true, showMcpAlert: true } })
  healthy.requests[0].resolve({ ok: true, data: { supported: true, unhealthy: [] } })
  await flush()
  assert.equal(healthy.renderComponent(healthy.McpAlertRow, { config: { enabled: true, showMcpAlert: true } }), null)
  healthy.unmount()

  const unsupported = harness()
  unsupported.renderIsolated(unsupported.McpAlertRow, { config: { enabled: true, showMcpAlert: true } })
  unsupported.requests[0].resolve({ ok: true, data: { supported: false, unhealthy: [{ name: 'x', state: 'error' }] } })
  await flush()
  assert.equal(unsupported.renderComponent(unsupported.McpAlertRow, { config: { enabled: true, showMcpAlert: true } }), null)
  unsupported.unmount()

  const h = harness()
  const props = { config: { enabled: true, showMcpAlert: true } }
  h.renderIsolated(h.McpAlertRow, props)
  h.requests[0].resolve({
    ok: true,
    data: {
      supported: true,
      unhealthy: [
        { name: 'github', state: 'error', reason: 'timeout' },
        { name: 'linear', state: 'disconnected' },
      ],
    },
  })
  await flush()
  let view = h.renderComponent(h.McpAlertRow, props)
  const trigger = descendants(view, node => node.props?.className === 'slp-mcp-trigger')[0]
  assert.equal(textContent(trigger), 'MCP !2')
  trigger.props.onClick()
  view = h.renderComponent(h.McpAlertRow, props)
  const items = descendants(view, node => node.props?.className === 'slp-mcp-item')
  assert.equal(items.length, 2)
  assert.match(textContent(items[0]), /github.*error.*timeout/)
  assert.match(textContent(items[1]), /linear.*disconnected/)
  h.unmount()
})

test('exportProviderTemplates and importProviderTemplates sanitize fields, reject unsafe inputs, and merge up to 16', () => {
  const h = harness()
  assert.equal(h.isSafeProviderEndpointUrl('https://api.example.com/v1/usage'), true)
  assert.equal(h.isSafeProviderEndpointUrl('http://api.example.com/v1/usage'), false)
  assert.equal(h.isSafeProviderEndpointUrl('https://127.0.0.1/usage'), false)
  assert.equal(h.isSafeProviderEndpointUrl('https://localhost/usage'), false)
  assert.equal(h.isSafeProviderEndpointUrl('https://192.168.1.1/usage'), false)
  assert.equal(h.isSafeProviderEndpointUrl('https://10.0.0.1/usage'), false)
  assert.equal(h.isSafeProviderEndpointUrl('https://[::1]/usage'), false)

  const exported = JSON.parse(h.exportProviderTemplates([
    {
      id: 'acme',
      label: 'Acme',
      style: 'balance',
      apiKeyEnv: 'ACME_API_KEY',
      unexpectedSecret: 'should-strip',
      match: { providerExact: ['acme'], extra: ['nope'] },
      endpoints: [{ url: 'https://api.acme.example/quota', auth: 'bearer', parse: { mode: 'deepseek-balance', bogus: 1 }, extraField: true }],
    },
  ]))
  assert.equal(exported.length, 1)
  assert.equal('unexpectedSecret' in exported[0], false)
  assert.equal('extra' in exported[0].match, false)
  assert.equal('extraField' in exported[0].endpoints[0], false)
  assert.equal('bogus' in exported[0].endpoints[0].parse, false)

  assert.deepEqual(JSON.parse(JSON.stringify(h.importProviderTemplates('{not json', []))), { ok: false, error: 'setTplErrJson' })
  assert.equal(h.importProviderTemplates(JSON.stringify([{
    id: 'bad-cred',
    apiKeyEnv: 'sk-literal-secret-key',
    endpoints: [{ url: 'https://api.acme.example/quota', parse: { mode: 'deepseek-balance' } }],
  }]), []).error, 'setTplErrCred')
  assert.equal(h.importProviderTemplates(JSON.stringify([{
    id: 'bad-url',
    apiKeyEnv: 'ACME_API_KEY',
    endpoints: [{ url: 'http://127.0.0.1:8080/quota', parse: { mode: 'deepseek-balance' } }],
  }]), []).error, 'setTplErrUrl')
  assert.equal(h.importProviderTemplates(JSON.stringify([{
    id: 'bad-https',
    apiKeyEnv: 'ACME_API_KEY',
    endpoints: [{ url: 'http://api.acme.example/quota', parse: { mode: 'deepseek-balance' } }],
  }]), []).error, 'setTplErrUrl')

  // Merge updates existing by id and caps total at 16
  const existing = Array.from({ length: 15 }, (_, i) => ({
    id: 'p' + i,
    label: 'P' + i,
    style: 'balance',
    apiKeyEnv: 'KEY_' + i,
    enabled: true,
    onTurn: false,
    match: { providerExact: [], providerSub: [], modelPrefix: [] },
    endpoints: [{ url: 'https://api.acme.example/' + i, parse: { mode: 'deepseek-balance' } }],
  }))
  const incoming = [
    { id: 'p0', label: 'Updated P0', apiKeyEnv: 'NEW_KEY_0', endpoints: [{ url: 'https://api.acme.example/updated', parse: { mode: 'deepseek-balance' } }] },
    { id: 'p15', label: 'Added P15', apiKeyEnv: 'KEY_15', endpoints: [{ url: 'https://api.acme.example/15', parse: { mode: 'deepseek-balance' } }] },
    { id: 'p16', label: 'Over Cap', apiKeyEnv: 'KEY_16', endpoints: [{ url: 'https://api.acme.example/16', parse: { mode: 'deepseek-balance' } }] },
  ]
  const res = h.importProviderTemplates(JSON.stringify(incoming), existing)
  assert.equal(res.ok, true)
  assert.equal(res.updated, 1)
  assert.equal(res.added, 1)
  assert.equal(res.providers.length, 16)
  assert.equal(res.providers[0].label, 'Updated P0')
  assert.equal(res.providers[15].id, 'p15')
  h.unmount()
})

test('quotaFreshness distinguishes stale upstream dataAsOf and readWarning from local gateway check time', () => {
  const h = harness(), now = 1798170000000
  const fiveDaysAgo = now - 5 * 86400000
  const staleSnap = h.quotaFreshness({ fetchedAt: now, dataAsOf: fiveDaysAgo, readWarning: 'renew-sign-in' }, 60000, null, now)
  assert.equal(staleSnap.label, 'Captured 5d ago')
  assert.equal(staleSnap.stale, true)
  assert.equal(staleSnap.upstreamStale, true)
  assert.equal(staleSnap.failed, false)
  assert.match(staleSnap.title, /Captured /)
  assert.match(staleSnap.title, /gateway checked /)
  assert.match(staleSnap.title, /Sign-in needs renewal/)

  // Within 60s gap and no warning: keep standard Updated label and upstreamStale=false
  const freshSnap = h.quotaFreshness({ fetchedAt: now - 5000, dataAsOf: now - 30000 }, 60000, null, now)
  assert.equal(freshSnap.label, 'Updated 30s ago')
  assert.equal(freshSnap.upstreamStale, false)

  // Gap >= 10m without readWarning still flags upstreamStale
  const delayed = h.quotaFreshness({ fetchedAt: now, dataAsOf: now - 15 * 60000 }, 60000, null, now)
  assert.equal(delayed.label, 'Captured 15m ago')
  assert.equal(delayed.upstreamStale, true)

  // Missing dataAsOf behaves identically to before
  const legacy = h.quotaFreshness({ fetchedAt: now - 10000 }, 60000, null, now)
  assert.equal(legacy.label, 'Updated 10s ago')
  assert.equal(legacy.upstreamStale, false)
  h.unmount()
})

test('normalizeQuotaTimestamps shifts fetchedAt, dataAsOf, and nested accounts timestamps by clock skew', () => {
  const h = harness()
  const serverNow = 1798170010000
  const receivedAt = 1798170000000
  const skew = serverNow - receivedAt
  const normalized = h.normalizeQuotaTimestamps({
    ok: true,
    serverNow,
    data: {
      fetchedAt: serverNow - 1000,
      dataAsOf: serverNow - 5 * 86400000,
      accounts: [
        { fileName: 'magpie:a', fetchedAt: serverNow - 2000, dataAsOf: serverNow - 4 * 86400000 },
        { fileName: 'magpie:b', fetchedAt: serverNow - 3000, dataAsOf: serverNow - 3 * 86400000 },
      ],
    },
  }, receivedAt)
  assert.equal('serverNow' in normalized, false)
  assert.equal(normalized.data.fetchedAt, receivedAt - 1000)
  assert.equal(normalized.data.dataAsOf, receivedAt - 5 * 86400000)
  assert.equal(normalized.data.accounts[0].fetchedAt, receivedAt - 2000)
  assert.equal(normalized.data.accounts[0].dataAsOf, receivedAt - 4 * 86400000)
  assert.equal(normalized.data.accounts[1].fetchedAt, serverNow - 3000 - skew)
  assert.equal(normalized.data.accounts[1].dataAsOf, serverNow - 3 * 86400000 - skew)
  h.unmount()
})

test('QuotaLine renders per-account and single-account readWarnings, anchors liveReset to fetchedAt, and shows Refreshing state', () => {
  const h = harness()
  const now = 1798170000000
  const fiveDaysAgo = now - 5 * 86400000
  const twoDaysSec = 2 * 86400

  // liveReset anchors to fetchedAt (fresh), never dataAsOf (5d old)
  assert.equal(h.liveReset(twoDaysSec, now, now), twoDaysSec)
  assert.equal(h.liveReset(twoDaysSec, fiveDaysAgo, now), 0)

  // Multi-account panel shows per-account readWarning and Captured age while preserving reset countdown
  const multiProps = {
    kind: 'antigravity',
    now,
    ttlMs: 60000,
    refreshing: false,
    refresh() {},
    data: {
      style: 'windows',
      source: 'magpie',
      selectedFileName: 'magpie:one@example.invalid',
      fetchedAt: now,
      dataAsOf: fiveDaysAgo,
      readWarning: 'renew-sign-in',
      windows: [{ id: 'gemini-weekly', group: 'gemini', minutes: 10080, usedPercent: 0, remainingPercent: 100, resetInSec: twoDaysSec }],
      accounts: [
        {
          fileName: 'magpie:one@example.invalid',
          email: 'one@example.invalid',
          status: 'available',
          fetchedAt: now,
          dataAsOf: fiveDaysAgo,
          readWarning: 'renew-sign-in',
          windows: [{ id: 'gemini-weekly', group: 'gemini', minutes: 10080, usedPercent: 0, remainingPercent: 100, resetInSec: twoDaysSec }],
        },
        {
          fileName: 'magpie:two@example.invalid',
          email: 'two@example.invalid',
          status: 'available',
          fetchedAt: now,
          dataAsOf: fiveDaysAgo,
          readWarning: 'deferred',
          windows: [{ id: 'gemini-weekly', group: 'gemini', minutes: 10080, usedPercent: 0, remainingPercent: 100, resetInSec: twoDaysSec }],
        },
      ],
    },
  }
  let view = h.renderComponent(h.QuotaLine, multiProps)
  view.children[0].props.onClick()
  view = h.renderComponent(h.QuotaLine, multiProps)
  const panel = view.children[1].children[0]
  const accts = descendants(panel, node => node.props?.className === 'slp-acct')
  assert.equal(accts.length, 2)
  const warnNotes = descendants(panel, node => typeof node.props?.className === 'string' && node.props.className.includes('slp-panel-note'))
  const texts = warnNotes.map(n => Array.isArray(n.children) ? n.children.join('') : String(n.children || ''))
  assert.ok(texts.some(s => s.includes('Sign-in needs renewal') && s.includes('Captured 5d ago')))
  assert.ok(texts.some(s => s.includes('Deferred in background') && s.includes('Captured 5d ago')))
  const resets = descendants(accts[0], node => node.props?.className === 'slp-bar-reset')
  assert.equal(resets.length, 1, 'liveReset stays anchored to fetchedAt so reset countdown remains visible')
  assert.match(resets[0].children.join(''), /2\.0d/)

  // Single-account panel includes readWarning in body and chip title
  const h2 = harness()
  const singleProps = {
    kind: 'codex',
    now,
    ttlMs: 60000,
    refreshing: true,
    refresh() {},
    data: {
      style: 'windows',
      source: 'magpie',
      fetchedAt: now,
      dataAsOf: fiveDaysAgo,
      readWarning: 'deferred',
      windows: [{ id: 'primary', minutes: 300, usedPercent: 25, remainingPercent: 75, resetInSec: 3600 }],
    },
  }
  let singleView = h2.renderComponent(h2.QuotaLine, singleProps)
  assert.match(singleView.children[0].props.title, /Deferred in background/)
  singleView.children[0].props.onClick()
  singleView = h2.renderComponent(h2.QuotaLine, singleProps)
  const singlePanel = singleView.children[1].children[0]
  const singleNotes = descendants(singlePanel, node => typeof node.props?.className === 'string' && node.props.className.includes('slp-panel-note'))
  assert.ok(singleNotes.some(n => (Array.isArray(n.children) ? n.children.join('') : String(n.children || '')).includes('Deferred in background')))
  h2.unmount()

  // PanelFoot button is disabled with aria-busy and "Refreshing…" when refreshing=true
  const busyFoot = h.PanelFoot({ source: 'magpie', fetchedAt: now, dataAsOf: fiveDaysAgo, readWarning: 'renew-sign-in', ttlMs: 60000, now, refreshing: true, refresh() {} })
  const busyBtn = descendants(busyFoot, node => node.type === 'button')[0]
  assert.equal(busyBtn.props.disabled, true)
  assert.equal(busyBtn.props['aria-busy'], 'true')
  assert.equal(busyBtn.children.join(''), 'Refreshing…')

  const idleFoot = h.PanelFoot({ source: 'magpie', fetchedAt: now, ttlMs: 60000, now, refreshing: false, refresh() {} })
  const idleBtn = descendants(idleFoot, node => node.type === 'button')[0]
  assert.equal(idleBtn.props.disabled, false)
  assert.equal(idleBtn.props['aria-busy'], undefined)
  assert.equal(idleBtn.children.join(''), 'Refresh')
  h.unmount()
})

test('McpAlertRow throttles rapid focus refreshes, refreshes on demand, and aborts in-flight requests on unmount', () => {
  let wall = 1798170000000
  const calls = []
  const h = harness({ wallTime: wall })
  const savedDateNow = Date.now
  const origFetch = global.fetch
  const origAbort = global.AbortController
  let fetchCalls = 0
  const activeSignals = []
  // Inject controlled fetch & AbortController into the harness via test override?
  // Use a dedicated vm run via renderIsolated? No, harness runs with global fetch unset; set via helper below.
  Date.now = () => wall
  try {
    const fs = require('node:fs')
    const vm = require('node:vm')
    const states = [], refs = [], effects = [], pending = [], winEvents = new Map(), docEvents = new Map()
    let cursor = 0, exported
    const React = {
      createElement(type, props, ...children) { return { type, props, children } },
      useState(initial) { const i = cursor++; if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial; return [states[i], v => { states[i] = typeof v === 'function' ? v(states[i]) : v }] },
      useRef(initial) { const i = cursor++; return refs[i] || (refs[i] = { current: initial }) },
      useMemo(fn, deps) { const i = cursor++; const old = refs[i]; if (!old || deps.some((v, n) => !Object.is(v, old.deps[n]))) refs[i] = { deps, value: fn() }; return refs[i].value },
      memo: c => c,
      useEffect(fn, deps) { const i = cursor++; const old = effects[i]; if (!old || deps.some((v, n) => !Object.is(v, old.deps[n]))) pending.push(() => { old?.cleanup?.(); effects[i] = { deps, cleanup: fn() } }) },
    }
    const fetchMock = (url, opts = {}) => {
      fetchCalls++
      calls.push({ url, signal: opts.signal })
      activeSignals.push(opts.signal)
      return new Promise(() => {})
    }
    const context = {
      console, Math, Date, JSON, Object, Array, Number, String, Boolean, RegExp, Error, Promise, Map, Set, URL, parseInt, parseFloat, isNaN, isFinite,
      AbortController: origAbort, fetch: fetchMock,
      setTimeout: () => 1, clearTimeout: () => {}, setInterval: () => 1, clearInterval: () => {},
      window: {
        __ModuleLoader__: { load(e) { exported = e.factory(n => n === 'react' ? React : n.includes('react-dom') ? { createPortal: a => a } : { MenuSurface: 'MenuSurface', useAnchoredPosition: () => null }) } },
        navigator: { onLine: true },
        addEventListener(name, fn) { if (!winEvents.has(name)) winEvents.set(name, new Set()); winEvents.get(name).add(fn) },
        removeEventListener(name, fn) { winEvents.get(name)?.delete(fn) },
      },
      document: {
        hidden: false, visibilityState: 'visible',
        addEventListener(name, fn) { if (!docEvents.has(name)) docEvents.set(name, new Set()); docEvents.get(name).add(fn) },
        removeEventListener(name, fn) { docEvents.get(name)?.delete(fn) },
        createElement: () => ({ style: {}, setAttribute() {} }), head: { appendChild() {} }, getElementById: () => null, body: {},
      },
    }
    const src = fs.readFileSync(require.resolve('../lib/client'), 'utf8').replace('return module.exports', 'return { McpAlertRow, CostRow }')
    vm.runInNewContext(src, context)
    const render = (C, p) => { cursor = 0; const r = C(p); while (pending.length) pending.shift()(); return r }

    render(exported.McpAlertRow, { config: { enabled: true, showMcpAlert: true } })
    assert.equal(fetchCalls, 1)
    assert.equal(calls[0].url, '/statusline/api/mcp-status')

    // Rapid focus within 5s is throttled
    wall += 2000
    winEvents.get('focus').forEach(fn => fn())
    assert.equal(fetchCalls, 1)

    // Focus past 5s triggers refresh and aborts the previous in-flight request
    wall += 4000
    winEvents.get('focus').forEach(fn => fn())
    assert.equal(fetchCalls, 2)
    assert.equal(calls[0].signal.aborted, true)
    assert.equal(calls[1].signal.aborted, false)

    // Unmount aborts the latest in-flight request
    effects.forEach(e => e?.cleanup?.())
    assert.equal(calls[1].signal.aborted, true)

    // CostRow (useTodaySpend) aborts in-flight /statusline/api/today-spend?days=7 on close/unmount
    states.length = 0; refs.length = 0; effects.length = 0; pending.length = 0; calls.length = 0
    const costProps = {
      useProjection: () => ({ session: { amountUsd: 1, pricedMessages: 1, unpricedMessages: 0 } }),
    }
    const closed = render(exported.CostRow, costProps)
    assert.equal(calls.length, 0, 'today-spend is not fetched while cost panel is closed')
    closed.children[0].props.onClick()
    render(exported.CostRow, costProps)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, '/statusline/api/today-spend?days=7')
    assert.equal(calls[0].signal.aborted, false)
    effects.forEach(e => e?.cleanup?.())
    assert.equal(calls[0].signal.aborted, true)
  } finally {
    Date.now = savedDateNow
    global.fetch = origFetch
    h.unmount()
  }
})

test('primarySubscriptionKind prioritizes model namespace over provider, and defaults enable Codex/Antigravity', () => {
  const h = harness()
  assert.equal(h.primarySubscriptionKind({ provider: 'codex-proxy', model: 'claude/claude-sonnet-4' }), 'claude')
  assert.equal(h.primarySubscriptionKind({ provider: 'codex-proxy', model: 'gpt-5' }), 'codex')
  assert.equal(h.modelQuotaSource({ provider: 'codex', model: 'gpt-5' }, {})?.kind, 'codex')
  assert.equal(h.modelQuotaSource({ provider: 'antigravity', model: 'gemini-3' }, {})?.kind, 'antigravity')
  assert.equal(h.modelQuotaMeter({ style: 'windows', windows: [{ label: '5h', usedPercent: 100 }] }, 'used')?.exhausted, true)
})

test('childActivityRows falls back to child.name when label is absent (subagent/catalog v3)', () => {
  const h = harness()
  const rows = h.childActivityRows([{ id: 'uuid-1', name: 'worker-alpha', mode: 'external', createdAt: 1 }], null, null, null)
  assert.equal(rows[0].label, 'worker-alpha')
})

test('useQuotaResource skips duplicate step refreshes while the initial fetch is in flight', async () => {
  const h = harness()
  const cachedResource = { ...resource, cacheOnStep: true }
  h.render(cachedResource, config, 1)
  assert.equal(h.requests.length, 1)
  h.render(cachedResource, config, 2)
  h.requests[0].resolve({ ok: true, data: { style: 'balance', remaining: 10 } }); await flush()
  assert.equal(h.requests.length, 1)
})

test('useModelQuota shares global window listeners and invalidates cache when quotaSources change', async () => {
  const h = harness()
  const cfgA = { enabled: true, showQuota: true, cacheTtlMs: 60000, quotaSources: { codex: 'cpa' } }
  const cfgB = { enabled: true, showQuota: true, cacheTtlMs: 60000, quotaSources: { codex: 'official' } }
  const resCodex = { kind: 'codex', key: 'codex' }
  const resClaude = { kind: 'claude', key: 'claude' }
  h.renderComponent(({ r, c }) => h.useModelQuota(r, c, true), { r: resCodex, c: cfgA })
  assert.equal(h.windowEvents.get('focus')?.size, 1)
  assert.equal(h.windowEvents.get('online')?.size, 1)
  const h2 = harness()
  const seen = { focus: 0, online: 0 }
  assert.equal(typeof h2.useModelQuota, 'function')
  // Second subscriber on the same store shares the single window listener pair.
  h.renderComponent(({ r, c }) => h.useModelQuota(r, c, true), { r: resClaude, c: cfgA })
  assert.equal(h.windowEvents.get('focus')?.size, 1)
  assert.equal(h.windowEvents.get('online')?.size, 1)
  // Resolve first request, then change quotaSources: cache must invalidate and refetch.
  const before = h.requests.length
  h.requests[0].resolve({ ok: true, data: { style: 'windows', windows: [{ label: '5h', usedPercent: 10 }] } }); await flush()
  h.renderComponent(({ r, c }) => h.useModelQuota(r, c, true), { r: resCodex, c: cfgB })
  assert.ok(h.requests.length > before, 'changing quotaSources invalidates modelQuotaStore cache and refetches')
  h.unmount()
  assert.equal(h.windowEvents.get('focus')?.size || 0, 0)
  assert.equal(h.windowEvents.get('online')?.size || 0, 0)
  assert.equal(seen.focus, 0)
})
