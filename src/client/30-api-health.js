    // ---------------- API ----------------
    var settingsScope = null
    var configSnapshot = null
    var configListeners = []
    function quotaRefreshOnStep(config) {
      if (!config) return false
      if (typeof config.quotaOnStep === 'boolean') return config.quotaOnStep
      return config.codexQuotaOnTurn !== false && config.antigravityQuotaOnTurn !== false &&
        !(config.providers || []).some(function (provider) { return provider.onTurn === false })
    }
    // One cache lifetime and retry delay for the chip and the model rail; both
    // paths used to repeat the same floor/default and rate-limit constants.
    var QUOTA_TTL_FLOOR_MS = 15000, QUOTA_TTL_DEFAULT_MS = 60000
    var QUOTA_RETRY_MS = 15000, QUOTA_RATE_RETRY_MS = 60000
    function quotaTtlMs(value) { return Math.max(QUOTA_TTL_FLOOR_MS, quotaNumber(value) || QUOTA_TTL_DEFAULT_MS) }
    function quotaRetryMs(error) { return error === 'rate-limit' ? QUOTA_RATE_RETRY_MS : QUOTA_RETRY_MS }
    // A step may ask for fresh quota, but only after the same cache window the
    // automatic path uses; a failing source keeps its retry ladder instead of
    // being retried by every agent step.
    function quotaStepRefreshDue(lastOkAt, lastError, ttlMs, now) {
      if (lastError) return false
      if (!lastOkAt) return true
      return now - lastOkAt >= quotaTtlMs(ttlMs)
    }
    // Every entry this plugin registers carries an id starting "statusline-plus";
    // the slots it shares with other plugins also carry theirs, so an error from
    // someone else's entry must not be reported as ours.
    var OWN_ID_PREFIX = 'statusline-plus'
    function isOwnEntry(registration) {
      var id = registration && (registration.id || (registration.options && registration.options.id))
      return typeof id === 'string' && id.indexOf(OWN_ID_PREFIX) === 0 ? id : ''
    }
    // ---------------- health ----------------
    // A surface that fails silently is worse than one that fails: the Host retires
    // a slot entry that throws (the row just loses a chip), and a browser bundle
    // served from cache speaks an older contract than the host it talks to (the
    // row just renders less). Neither leaves a trace a user can act on. Both are
    // recorded here and reported once, in Settings.
    var WIRE_EXPECTED = 2
    var health = { wire: null, faults: [] }
    var healthListeners = []
    var healthVersion = 0
    function healthEmit() {
      healthVersion++
      healthListeners.slice().forEach(function (listener) { listener(healthVersion) })
    }
    function noteWire(hostWire) {
      if (hostWire === health.wire) return
      health.wire = hostWire === null || hostWire === undefined ? null : Number(hostWire)
      healthEmit()
    }
    function noteFault(key, message) {
      var text = String(message || '').slice(0, 200)
      for (var i = 0; i < health.faults.length; i++) {
        if (health.faults[i].key === key && health.faults[i].message === text) return
      }
      // One line per slot, newest first: a throw on every render must not grow
      // without bound or push the useful first failure out of the panel.
      health.faults = [{ key: key, message: text, at: Date.now() }].concat(health.faults).slice(0, 3)
      healthEmit()
    }
    function healthState() { return health }
    function useHealth() {
      var pair = React.useState(healthVersion)
      React.useEffect(function () {
        var listener = pair[1]
        healthListeners.push(listener)
        return function () { healthListeners = healthListeners.filter(function (fn) { return fn !== listener }) }
      }, [])
      return health
    }
    function publishConfig(config) {
      configSnapshot = config
      configListeners.slice().forEach(function (listener) { listener(config) })
    }
    function mutateSettings(ops) {
      // Current DSH config forms expose only `writable` (mirrored from
      // settings.describe); the older `mode: 'host'` field is gone, so testing it
      // refused every write. Readiness is covered by the loading snapshot, whose
      // `writable` starts false until the Host document arrives.
      var snapshot = settingsScope && settingsScope.getSnapshot()
      if (!snapshot || snapshot.writable !== true) {
        return Promise.resolve({ ok: false, error: 'Settings are not writable on this connection.' })
      }
      return settingsScope.mutate(ops).then(function (applied) {
        // mutate() resolves false when the Host refuses the write (its own pre-persistence
        // validation, or a revision clash). Ignoring that reported success on a rejected
        // edit, so a change the Host had thrown away looked saved.
        if (applied === false) return { ok: false, error: t('configRejected') }
        return { ok: true, config: settingsScope.getSnapshot().value }
      }).catch(function (error) { return { ok: false, error: String(error.message || error) } })
    }
    function apiSetConfig(patch) {
      return mutateSettings(Object.keys(patch).map(function (key) { return { op: 'set', path: [key], value: patch[key] } }))
    }
    function useConfigSnapshot() {
      var pair = React.useState(configSnapshot)
      React.useEffect(function () {
        var listener = pair[1]
        configListeners.push(listener)
        listener(configSnapshot)
        return function () { configListeners = configListeners.filter(function (fn) { return fn !== listener }) }
      }, [])
      return pair[0]
    }
    function usePageVisible(enabled) {
      // The state only exists to re-render on visibilitychange; the value itself is
      // read live, so a stale entry can never latch the gate closed.
      var pair = React.useState(document.visibilityState !== 'hidden')
      React.useEffect(function () {
        if (enabled === false) return undefined
        // Re-seed on subscribe: while the gate was off no listener existed, so a tab
        // switch during that window is otherwise lost until the next visibilitychange.
        pair[1](document.visibilityState !== 'hidden')
        var change = function () { pair[1](document.visibilityState !== 'hidden') }
        document.addEventListener('visibilitychange', change)
        return function () { document.removeEventListener('visibilitychange', change) }
      }, [enabled])
      return enabled !== false && document.visibilityState !== 'hidden'
    }
    // DSH's boot graph carries the running release. The account provider turns
    // this display identity into its Platform client headers; it is never a
    // credential and the Host bounds every field again.
    function accountClientMetadata() {
      var version = null
      try {
        var release = window.__DSH_BOOT__ && window.__DSH_BOOT__.release
        if (release && typeof release.version === 'string' && release.version) version = release.version
      } catch (e) { /* an older shell may not publish a release in its boot graph */ }
      var metadata = {
        locale: activeLocale().indexOf('zh') === 0 ? 'zh-CN' : activeLocale().indexOf('en') === 0 ? 'en-US' : activeLocale(),
        timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
      }
      if (version) metadata.version = version
      return metadata
    }
    // fetchedAt is produced by the Host. Convert it into this browser's clock
    // using the Host's response timestamp, preserving cached-data age while
    // tolerating clock skew between the two machines.
    function normalizeQuotaTimestamps(result, receivedAt) {
      if (!result || !result.data || typeof result.data !== 'object') return result
      var serverNow = quotaNumber(result.serverNow)
      if (serverNow !== null) {
        var skew = serverNow - receivedAt
        var shift = function (obj, key) {
          var value = quotaNumber(obj && obj[key])
          if (value !== null) obj[key] = value - skew
        }
        shift(result.data, 'fetchedAt')
        shift(result.data, 'dataAsOf')
        if (Array.isArray(result.data.accounts)) {
          result.data.accounts.forEach(function (acct) {
            if (acct && typeof acct === 'object') {
              shift(acct, 'fetchedAt')
              shift(acct, 'dataAsOf')
            }
          })
        }
      }
      delete result.serverNow
      return result
    }
    function quotaRequest(resource, force, signal) {
      var endpoint = resource.kind === 'provider' ? 'provider-quota' : resource.kind === 'opencode' ? 'usage' : resource.kind + '-quota'
      var body = { id: resource.id, force: force === true }
      var modelProvider = String(resource.modelProvider || '').toLowerCase()
      if (modelProvider) {
        body.provider = modelProvider
        // Only the signed-in DeepSeek account provider needs Platform metadata.
        if (modelProvider === 'deepseek-account') body.account = accountClientMetadata()
      }
      return fetch('/statusline/api/' + endpoint, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body), signal: signal,
      }).then(function (response) {
        var receivedAt = Date.now()
        return response.json().then(function (result) { return normalizeQuotaTimestamps(result, receivedAt) }, function () {
          // A Host that rejects the route before the plugin handler (DSH
          // 0.2.3-alpha authenticates registered routes itself) answers with
          // plain text. Keep the status as the stable code instead of losing it
          // as a JSON parse failure.
          return { ok: false, error: response.status === 401 ? 'unauthorized' : response.status === 403 ? 'forbidden' : 'invalid-response' }
        })
      })
        .catch(function (error) { return { ok: false,
          error: error && error.name === 'AbortError' ? 'aborted' : error && error.name === 'SyntaxError' ? 'invalid-response' : 'network' } })
    }
    function apiUsage(force, signal) {
      var opts = {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ direct: true, force: force === true }),
      }
      if (signal) opts.signal = signal
      return fetch('/statusline/api/usage', opts).then(function (r) { return r.json() })
        .catch(function (e) { return { ok: false, error: (e && e.message) || String(e) } })
    }
    function apiGit(cwd, sessionId, signal, force) {
      var opts = {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cwd: cwd, sessionId: sessionId || undefined, force: force === true || undefined }),
      }
      // 网络挂载（sshfs）上 git status 可能很慢，10 秒超时避免挂死
      // `timeout` and `any` shipped separately; guard each so a browser with only
      // `timeout` still gets the 10 s bound plus its own abort signal.
      if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
        var deadline = AbortSignal.timeout(10000)
        opts.signal = signal && typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, deadline]) : deadline
      }
      if (signal && !opts.signal) opts.signal = signal
      return fetch('/statusline/api/git', opts)
        .then(function (r) { return r.json() })
        .catch(function (e) { return { ok: false, error: e && e.name === 'TimeoutError' ? 'git-timeout' : 'network' } })
    }
    function toneClass(pct) {
       return pct >= 80 ? 'd' : pct >= 50 ? 'w' : 's'
     }
    // 行数上万时压缩显示（196067 → 196k），精确值放 title
    function compactCount(n) {
      n = Number(n) || 0
      if (n < 10000) return String(n)
      if (n < 999500) return Math.round(n / 1000) + 'k'
      return (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M'
    }
     function formatPathSegs(path, maxSegs) {
      // 路径只保留最后 maxSegs 级（超出前缀 …/），完整路径放 title
      path = String(path || '').replace(/[\\/]+$/, '')
      var segs = path.split(/[\\/]/).filter(Boolean)
      if (segs.length <= maxSegs) return path
      return segs.slice(-maxSegs).join('/')
    }
    // Session-cumulative provider usage (the Host's `tokenUsage` projection).
    // Any missing or invalid bucket hides the whole breakdown; nothing is guessed.
    var CONTEXT_USAGE = [['uncachedInputTokens', 'input', 'contextUncached'], ['cacheReadTokens', 'read', 'contextCacheRead'],
      ['cacheWriteTokens', 'write', 'contextCacheWrite'], ['outputTokens', 'output', 'contextOutput']]
    function contextUsage(value) {
      if (!value || typeof value !== 'object') return null
      var out = { total: 0 }
      for (var i = 0; i < CONTEXT_USAGE.length; i++) {
        var n = value[CONTEXT_USAGE[i][0]]
        if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) return null
        out[CONTEXT_USAGE[i][0]] = n
        out.total += n
      }
      var input = out.uncachedInputTokens + out.cacheReadTokens + out.cacheWriteTokens
      out.cacheHitPct = input > 0 ? Math.round(out.cacheReadTokens / input * 1000) / 10 : null
      return out
    }
    // Percentages in a split table must add up to 100. Rounding each share on its
    // own prints totals like 99.9% or 100.1%, which reads as an arithmetic bug in
    // a panel whose whole job is accounting. Largest remainder hands the leftover
    // tenths to the largest fractional parts, so every row still rounds to at most
    // one tenth away from its exact share.
    function largestRemainderPct(values) {
      var total = 0, i
      for (i = 0; i < values.length; i++) total += values[i]
      if (!(total > 0)) return values.map(function () { return 0 })
      var scaled = values.map(function (value) { return value / total * 1000 })
      var tenths = scaled.map(function (value) { return Math.floor(value) })
      var used = 0
      for (i = 0; i < tenths.length; i++) used += tenths[i]
      var order = scaled.map(function (value, index) { return { index: index, rest: value - Math.floor(value) } })
        .sort(function (a, b) { return b.rest - a.rest || a.index - b.index })
      // The sum of the dropped fractions is always below the row count, so one
      // pass settles every leftover tenth.
      for (var left = 1000 - used, k = 0; k < order.length && left > 0; k++, left--) tenths[order[k].index] += 1
      return tenths.map(function (value) { return value / 10 })
    }
    var CONTEXT_TONE = { s: 'var(--dsw-alias-state-success-primary)', w: 'var(--dsw-alias-state-warn-primary)', d: 'var(--dsw-alias-state-error-primary)' }
    function ContextPanel(props) {
      var tone = toneClass(props.pct), usage = props.usage
      var left = Math.max(0, props.contextWindow - props.usedTokens)
      var breakdown = null
      if (usage && usage.total > 0) {
        // Most providers never report cache writes; drop that row unless it has tokens.
        var shownUsage = CONTEXT_USAGE.filter(function (spec) { return spec[1] !== 'write' || usage[spec[0]] > 0 })
        var shares = largestRemainderPct(shownUsage.map(function (spec) { return usage[spec[0]] }))
        var segments = [], rows = shownUsage.map(function (spec, index) {
          var tokens = usage[spec[0]], share = shares[index]
          var label = t(spec[2])
          if (spec[1] === 'read' && Number(props.cacheMisses) > 0) label += tf('contextCacheMisses', { n: props.cacheMisses })
          // A slice with tokens always gets a segment, even when its rounded
          // share is 0.0% and the width therefore draws nothing.
          if (tokens > 0) segments.push(React.createElement('span', { key: spec[1], className: 'slp-cost-segment slp-cost-tint', 'data-kind': spec[1], style: { width: share + '%' } }))
          return React.createElement('tr', { key: spec[1] },
            React.createElement('td', null, React.createElement('span', { className: 'slp-cost-label' },
              React.createElement('span', { className: 'slp-cost-swatch slp-cost-tint', 'data-kind': spec[1], 'aria-hidden': true }), label)),
            React.createElement('td', { className: 'slp-cost-tokens', title: String(tokens) + ' tokens' }, formatTokens(tokens)),
            React.createElement('td', null, share + '%'))
        })
        breakdown = [
          React.createElement('p', { key: 'head', className: 'slp-context-section' }, t('contextSession')),
          React.createElement('div', { key: 'bar', className: 'slp-cost-bar', 'aria-hidden': true }, segments),
          React.createElement('table', { key: 'table', className: 'slp-cost-table', 'aria-label': t('contextSession') },
            React.createElement('thead', null, React.createElement('tr', null,
              ['costKind', 'costTokens', 'costShare'].map(function (label) { return React.createElement('th', { key: label, scope: 'col' }, t(label)) }))),
            React.createElement('tbody', null, rows)),
          usage.cacheHitPct !== null ? React.createElement('p', { key: 'hit', className: 'slp-panel-note', title: t('contextCacheHitHint') },
            tf('contextCacheHit', { p: usage.cacheHitPct })) : null]
      }
      var compacted = props.compactions > 0 ? React.createElement('p', { className: 'slp-panel-note' }, tf('contextCompactions', { n: props.compactions })) : null
      return React.createElement('div', { className: 'slp-panel slp-context-panel', role: 'region', 'aria-label': t('contextTitle') },
        React.createElement('div', { className: 'slp-context-head' },
          React.createElement('strong', null, t('contextTitle'), hint(t('contextHint'))),
          React.createElement('span', { className: 'slp-context-big slp-context-pct ' + tone }, tf('contextPct', { p: props.pct }))),
        React.createElement('span', { className: 'slp-context-track', role: 'meter', 'aria-label': t('contextTitle'),
          'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': props.pct },
          React.createElement('span', { className: 'slp-context-fill', style: { width: props.pct + '%', background: CONTEXT_TONE[tone] } })),
        React.createElement('div', { className: 'slp-context-meta' },
          React.createElement('span', { title: String(props.usedTokens) + ' / ' + String(props.contextWindow) + ' tokens' }, formatTokens(props.usedTokens) + ' / ' + formatTokens(props.contextWindow)),
          React.createElement('span', null, tf('contextLeft', { n: formatTokens(left) }))),
        breakdown, compacted)
    }
    // CTX chip: used / capacity (the native ring already shows the percentage);
    // click for the percentage bar and the session's cache read/write split.
    function ContextRow(props) {
      var dismiss = useDismissiblePanel()
      if (!props.enabled || props.usedTokens === null || props.contextWindow === null || props.contextWindow <= 0) return null
      var exact = String(props.usedTokens) + ' / ' + String(props.contextWindow) + ' tokens'
      return React.createElement('span', { className: 'slp-context slp-group', ref: dismiss.rootRef, onBlur: dismiss.onBlur },
        React.createElement('button', { type: 'button', className: 'slp-context-trigger', 'aria-expanded': dismiss.open, 'data-peek': exact + ' · ' + t('contextOpen'), 'aria-label': t('contextLabel') + ' ' + exact,
          onClick: dismiss.toggle },
          React.createElement('span', { className: 'slp-context-label' }, t('contextLabel')),
          React.createElement('span', { className: 'slp-context-pct ' + toneClass(props.pct), title: exact }, formatTokens(props.usedTokens) + ' / ' + formatTokens(props.contextWindow))),
        dismiss.open ? React.createElement(ContextPanel, { usedTokens: props.usedTokens, contextWindow: props.contextWindow, pct: props.pct, usage: props.usage,
          compactions: props.compactions, cacheMisses: props.cacheMisses }) : null)
    }

    function fmtResetHours(sec) {
      sec = Math.max(0, Math.round(Number(sec) || 0))
      if (sec >= 48 * 3600) return (sec / 86400).toFixed(1) + 'd'
      if (sec >= 3600) return (sec / 3600).toFixed(1) + 'h'
      if (sec >= 60) return Math.ceil(sec / 60) + 'm'
      return sec + 's'
    }
    function fmtResetShort(sec) { return '(' + fmtResetHours(sec) + ')' }
    function minutesLabel(minutes, long) {
      var n = Number(minutes)
      if (!Number.isFinite(n) || n <= 0) return '—'
      if (long && n === 300) return t('win5h')
      if (n === 7 * 1440) return t(long ? 'winWeek' : 'codexWinWeek')
      if (n === 30 * 1440) return t(long ? 'winMonth' : 'codexWinMonth')
      return n < 60 ? n + 'm' : n < 1440 ? (n / 60) + 'h' : (n / 1440) + 'd'
    }
    function pctColor(pct) {
      if (pct >= 85) return 'var(--dsw-alias-state-error-primary)'
      if (pct >= 60) return 'var(--dsw-alias-state-warn-primary)'
      return 'var(--dsw-alias-state-success-primary)'
    }
    function clampPct(v) {
      v = Math.round(Number(v) || 0)
      return Math.max(0, Math.min(100, v))
    }
    function formatRate(v) {
      v = Number(v) || 0
      return String(Math.round(v))
    }
    // 紧凑 token 计数：517 / 12.2K / 517K / 1.2M（与官方 StatsLine 一致）
    function formatTokens(n) {
      n = Number(n) || 0
      // Round the number, then pick the unit from the rounded value: 999,999
      // rounds to 1000K, which reads as a different magnitude. Choose the unit
      // first and only fall back to a smaller one when rounding crosses over.
      var scaled = function (v) {
        return v >= 100 ? String(Math.round(v)) : String(Math.round(v * 10) / 10)
      }
      if (n < 1000) return String(n)
      var units = n < 1000000 ? ['K', n / 1000] : ['M', n / 1000000]
      if (units[0] === 'K' && Math.round(units[1]) >= 1000) units = ['M', n / 1000000]
      return scaled(units[1]) + units[0]
    }

    function fmtAge(sec) {
      var age = Math.max(0, Math.floor(Number(sec) || 0))
      return age < 60 ? age + 's' : age < 3600 ? Math.floor(age / 60) + 'm' : age < 86400 ? Math.floor(age / 3600) + 'h' : Math.floor(age / 86400) + 'd'
    }
    var MAGPIE_WARN_KEYS = {
      'renew-sign-in': 'magpieWarnRenewSignIn',
      'rate-limit': 'magpieWarnRateLimit',
      'read-error': 'magpieWarnReadError',
      deferred: 'magpieWarnDeferred',
    }
    function magpieReadWarningText(code) {
      return code && MAGPIE_WARN_KEYS[code] ? t(MAGPIE_WARN_KEYS[code]) : ''
    }
    function isValidQuotaTs(ts, now) {
      return ts !== null && ts !== undefined && ts > 0 && Number.isFinite(new Date(ts).getTime()) && ts <= now + 86400000
    }
    function quotaFreshness(data, ttlMs, staleError, now) {
      now = now === undefined ? Date.now() : now
      var fetchedAt = data && quotaNumber(data.fetchedAt)
      var dataAsOf = data && quotaNumber(data.dataAsOf)
      var validFetched = isValidQuotaTs(fetchedAt, now)
      var validAsOf = isValidQuotaTs(dataAsOf, now)
      // The timestamp comes from the Host, so a browser on another machine may
      // be a little behind it. Tolerate clock skew (show 0s) instead of turning
      // a valid fetch time into "unknown"; only an absent or absurd timestamp
      // loses the label, and then the panel hides it rather than guessing.
      if (!validFetched && !validAsOf) {
        return { label: null, title: null, stale: !!staleError, failed: !!staleError, upstreamStale: false }
      }
      var at = validAsOf && (!validFetched || dataAsOf < fetchedAt) ? dataAsOf : fetchedAt
      var upstreamGapMs = validAsOf && validFetched ? Math.max(0, fetchedAt - dataAsOf) : 0
      var readWarning = data && data.readWarning
      var upstreamStale = !!readWarning || upstreamGapMs >= 10 * 60 * 1000
      var ageText = fmtAge((now - at) / 1000)
      var ttl = quotaNumber(ttlMs), stale = !!staleError || upstreamStale || (ttl !== null && ttl > 0 && now - at >= ttl)
      var showAsOf = validAsOf && upstreamGapMs >= 60000
      var title = showAsOf
        ? tf('quotaAsOfTitle', { asOf: new Date(dataAsOf).toLocaleString(), age: ageText, checked: new Date(fetchedAt).toLocaleString() })
        : tf('quotaFetchedTitle', { time: new Date(at).toLocaleString(), age: ageText })
      if (staleError) title += ' · ' + t('quotaRefreshFailed') + ' (' + staleError + ')'
      else if (readWarning) {
        var warnText = magpieReadWarningText(readWarning)
        if (warnText) title += ' · ' + warnText
      } else if (stale) title += ' · ' + t('quotaCacheExpired')
      // An expired cache is normal (expiry never polls), so only a failed
      // refresh or stale upstream snapshot reads as a warning; `stale` still reports both.
      var label = staleError
        ? tf('quotaStaleAge', { age: ageText })
        : showAsOf ? tf('quotaAsOfAge', { age: ageText }) : tf('quotaAge', { age: ageText })
      return { label: label, title: title, stale: stale, failed: !!staleError, upstreamStale: upstreamStale }
    }
    function QuotaFreshness(props) {
      var hold = useHeldTitle()
      var state = quotaFreshness(props.data, props.ttlMs, props.staleError, props.now)
      if (!state.label) return null
      // The age in the text ticks every second while the panel is open.
      return React.createElement('span', Object.assign({ className: 'slp-quota-age' + (state.failed || state.upstreamStale ? ' slp-stale' : '') },
        hold(state.title, [props.data && props.data.fetchedAt, props.data && props.data.dataAsOf, props.data && props.data.readWarning, state.stale, state.failed, state.upstreamStale].join('|'))), state.label)
    }
    // One state per quota chip, shared by every source:
    // loading → fresh | stale (last good data, refresh failed) | retrying
    // (automatic retry scheduled) | exhausted (manual retry only) | error
    // (no data and no automatic retry: credentials, account choice, offline).
    var QUOTA_RETRYABLE = ['network', 'timeout', 'busy', 'rate-limit']
    // A missing subscription/credential is not a transient failure: the model's
    // own subscription is absent, so the chip says "Subscription not found".
    // It must never borrow another subscription's numbers.
    var QUOTA_ABSENT_ERRORS = ['no-credential', 'auth', 'invalid-response', 'not-found']
    function quotaState(props, now) {
      props = props || {}
      now = now === undefined ? Date.now() : now
      var failure = props.data ? props.staleError : props.error
      var retryAt = quotaNumber(props.retryAt)
      var retryInSec = retryAt !== null && failure ? Math.max(0, Math.ceil((retryAt - now) / 1000)) : null
      var state = !props.data && !props.error ? 'loading'
        : !failure ? 'fresh'
          : retryInSec !== null ? 'retrying'
            : props.retryExhausted ? 'exhausted'
              : props.data ? 'stale' : 'error'
      return { state: state, reason: failure || null, retryable: !!failure && QUOTA_RETRYABLE.indexOf(failure) !== -1,
        retryInSec: retryInSec, attempt: retryInSec !== null ? Math.max(1, Math.min(3, props.retryAttempt || 1)) : 0 }
    }
    // Every failure code the Host can return gets its own short label; only an
    // unknown one falls back to "unavailable". The raw code stays in the tooltip.
    var QUOTA_REASON_KEYS = {
      network: 'quotaNetworkShort', timeout: 'quotaTimeoutShort', 'rate-limit': 'quotaRateShort',
      auth: 'quotaAuthShort', 'no-credential': 'quotaNoCredShort',
      'signed-out': 'quotaSignedOutShort', 'no-account': 'quotaNoAccountShort',
      'invalid-response': 'quotaInvalidResponseShort', 'invalid-json': 'quotaInvalidResponseShort',
      'body-too-large': 'quotaInvalidResponseShort', 'body-read-failed': 'quotaInvalidResponseShort',
      'method-not-allowed': 'quotaInvalidResponseShort', 'json-required': 'quotaInvalidResponseShort',
      'not-found': 'quotaNotFoundShort', disabled: 'quotaDisabledShort',
      unauthorized: 'quotaUnauthorizedShort', forbidden: 'quotaForbiddenShort', 'cross-origin': 'quotaForbiddenShort',
      aborted: 'quotaAbortedShort', busy: 'quotaBusyShort',
    }
    function quotaReasonShort(reason) {
      return t(QUOTA_REASON_KEYS[reason] || 'quotaUnavailableShort')
    }
    // A short label says what happened; this says what the reader can do about
    // it. Both live in the details panel: the chip stays a reading.
    var QUOTA_ADVICE_KEYS = {
      network: 'quotaAdviceNetwork', timeout: 'quotaAdviceTimeout', 'rate-limit': 'quotaAdviceRate',
      auth: 'quotaAdviceAuth', 'no-credential': 'quotaAdviceNoCred',
      'signed-out': 'quotaAdviceSignedOut', 'no-account': 'quotaAdviceNoAccount',
      'invalid-response': 'quotaAdviceParse', 'invalid-json': 'quotaAdviceParse',
      'body-too-large': 'quotaAdviceParse', 'body-read-failed': 'quotaAdviceParse',
      'method-not-allowed': 'quotaAdviceParse', 'json-required': 'quotaAdviceParse',
      'not-found': 'quotaAdviceNotFound', disabled: 'quotaAdviceDisabled',
      unauthorized: 'quotaAdviceUnauthorized', forbidden: 'quotaAdviceForbidden', 'cross-origin': 'quotaAdviceForbidden',
      aborted: 'quotaAdviceAborted', busy: 'quotaAdviceBusy',
    }
    function quotaAdvice(reason) {
      return t(QUOTA_ADVICE_KEYS[reason] || 'quotaAdviceUnknown')
    }
    // The raw code for tooltips and panel lines, without repeating a label that
    // already reads as the code ("timeout (timeout)").
    function quotaReasonDetail(reason) {
      var label = quotaReasonShort(reason)
      return label === reason ? label : label + ' (' + reason + ')'
    }
    function fmtRetryIn(sec) {
      sec = Math.max(0, Math.round(Number(sec) || 0))
      return sec < 60 ? sec + 's' : Math.floor(sec / 60) + 'm' + (sec % 60 ? String(sec % 60).padStart(2, '0') + 's' : '')
    }
    // One sentence for the chip tooltip and the details panel.
    function quotaStatusText(status) {
      if (status.state === 'retrying') return tf('quotaRetryIn', { n: status.attempt, s: fmtRetryIn(status.retryInSec) })
      if (status.state === 'exhausted') return t('quotaRetryExhausted')
      return ''
    }
    // Per-second re-render only while a retry countdown is on a visible page.
    function useRetryClock(retryAt) {
      var visible = usePageVisible(!!retryAt), pair = React.useState(0)
      React.useEffect(function () {
        if (!retryAt || !visible) return undefined
        var timer = setInterval(function () { pair[1](function (n) { return n + 1 }) }, 1000)
        return function () { clearInterval(timer) }
      }, [retryAt, visible])
    }
    var QUOTA_CHIP_TICK_MS = 30000
    // A closed chip only shows reset times, so it ticks slowly; an open panel
    // shows its age in seconds and ticks every second.
    function useQuotaClock(enabled, intervalMs) {
      var visible = usePageVisible(enabled), pair = React.useState(Date.now())
      React.useEffect(function () {
        if (!visible) return undefined
        pair[1](Date.now())
        var timer = setInterval(function () { pair[1](Date.now()) }, intervalMs)
        return function () { clearInterval(timer) }
      }, [visible, intervalMs])
      // Ticks trigger rerenders, but a newly fetched timestamp is compared
      // with the current wall clock immediately.
      return Date.now()
    }

    // One lifecycle for all quota sources: one request, cancellation, silent refresh
    // and an actual visibility gate. Backend owns TTL and 429 backoff across tabs.
    function useQuotaResource(resource, config, stepCount) {
      var pair = React.useState(null), setResult = pair[1]
      var refreshPair = React.useState(false), refreshing = refreshPair[0], setRefreshing = refreshPair[1]
      var dispatch = React.useRef(function () {})
      var stepRefreshRef = React.useRef(function () {})
      var visible = usePageVisible(!!(config && config.enabled && config.showQuota))
      var enabled = !!(config && config.enabled && config.showQuota && visible && resource)
      var key = resource ? resource.key : ''
      var requestConfigKey = JSON.stringify([config && config.apiKeyEnv, config && config.usageUrl,
        config && config.cacheTtlMs, config && config.fetchTimeoutMs, config && config.codexAccount,
        config && config.antigravityAccount, config && config.quotaSources, resource && resource.provider,
        resource && resource.modelProvider])
      React.useEffect(function () {
        if (!enabled) { setRefreshing(false); return undefined }
        var alive = true, controller = null, pending = false, pendingForce = false
        var retryTimer = null, retries = 0, lastError = null, lastOkAt = 0
        var sameRequest = function (old) { return old && old.key === key && old.requestConfigKey === requestConfigKey }
        var offline = function () { return window.navigator && window.navigator.onLine === false }
        var clearRetry = function () { if (retryTimer !== null) clearTimeout(retryTimer); retryTimer = null }
        var failure = function (error, silent) {
          lastError = error
          setResult(function (old) {
            return { key: key, requestConfigKey: requestConfigKey,
              data: silent && sameRequest(old) ? old.data : null, error: error, retryExhausted: false }
          })
        }
        setRefreshing(false)
        setResult(function (old) { return sameRequest(old) ? old : null })
        var refresh = function (force, silent, retry) {
          if (!alive) return
          clearRetry()
          if (!retry) retries = 0
          // A new attempt ends any visible countdown; a fresh cycle also clears exhaustion.
          setResult(function (old) {
            if (!sameRequest(old) || (!old.retryAt && (retry || !old.retryExhausted))) return old
            return Object.assign({}, old, { retryAt: null, retryExhausted: retry ? old.retryExhausted : false })
          })
          if (offline()) { failure('network', true); setRefreshing(false); return }
          if (controller) {
            pending = true; pendingForce = pendingForce || force
            if (force) setRefreshing(true)
            return
          }
          if (force) setRefreshing(true)
          controller = new AbortController()
          quotaRequest(resource, force, controller.signal).then(function (result) {
            if (!alive) return
            if (result.ok) {
              retries = 0; lastError = null; lastOkAt = Date.now()
              setResult({ key: key, requestConfigKey: requestConfigKey, data: result.data, error: null })
            } else if (!(offline() && result.error === 'aborted')) {
              failure(result.error || 'network', silent)
            }
          }).finally(function () {
            controller = null
            if (!alive) return
            if (pending) {
              var forceNext = pendingForce; pending = false; pendingForce = false
              refresh(forceNext, true)
            } else {
              setRefreshing(false)
              if (!offline() && retries < 3 && QUOTA_RETRYABLE.indexOf(lastError) !== -1) {
                // Respect the Host's 15s error cache and at least 60s for 429s.
                var delay = quotaRetryMs(lastError) * Math.pow(2, retries)
                var retryAt = Date.now() + delay, attempt = retries + 1
                setResult(function (old) { return sameRequest(old) ? Object.assign({}, old, { retryAt: retryAt, retryAttempt: attempt }) : old })
                retryTimer = setTimeout(function () {
                  retryTimer = null; retries++; refresh(false, true, true)
                }, delay)
              } else if (retries >= 3 && QUOTA_RETRYABLE.indexOf(lastError) !== -1) {
                setResult(function (old) { return sameRequest(old) ? Object.assign({}, old, { retryExhausted: true }) : old })
              }
            }
          })
        }
        var online = function () {
          if (lastError === 'aborted' || QUOTA_RETRYABLE.indexOf(lastError) !== -1) refresh(false, true)
        }
        var focused = function () {
          // Do not reset an active retry cycle or enqueue duplicate requests.
          if (document.visibilityState !== 'hidden' && !controller && retryTimer === null) online()
        }
        var disconnected = function () {
          clearRetry(); failure('network', true); setRefreshing(false)
          if (controller) controller.abort()
        }
        if (typeof window.addEventListener === 'function') {
          window.addEventListener('online', online)
          window.addEventListener('offline', disconnected)
          window.addEventListener('focus', focused)
        }
        dispatch.current = refresh
        var stepRefresh = function (force) {
          if (!alive || retryTimer !== null) return
          if (lastError) return
          if (controller && !force) return
          if (!force && !quotaStepRefreshDue(lastOkAt, lastError, config && config.cacheTtlMs, Date.now())) return
          refresh(force, true, true)
        }
        stepRefreshRef.current = stepRefresh
        refresh(false, true)
        return function () {
          alive = false
          clearRetry()
          if (controller) controller.abort()
          setRefreshing(false)
          if (typeof window.removeEventListener === 'function') {
            window.removeEventListener('online', online)
            window.removeEventListener('offline', disconnected)
            window.removeEventListener('focus', focused)
          }
          dispatch.current = function () {}
          stepRefreshRef.current = function () {}
        }
      }, [enabled, key, requestConfigKey])
      var previousStep = React.useRef(null)
      React.useEffect(function () {
        var previous = previousStep.current
        previousStep.current = { key: key, count: stepCount }
        if (enabled && resource.onStep && previous && previous.key === key && stepCount > previous.count) stepRefreshRef.current(!resource.cacheOnStep)
      }, [enabled, key, stepCount, resource && resource.onStep, resource && resource.cacheOnStep])
      var result = pair[0] && pair[0].key === key && pair[0].requestConfigKey === requestConfigKey ? pair[0] : null
      return { data: result && result.data, error: result && !result.data ? result.error : null,
        staleError: result && result.data ? result.error : null,
        retryExhausted: !!(result && result.retryExhausted),
        retryAt: result && result.retryAt || null, retryAttempt: result && result.retryAttempt || 0,
        refreshing: refreshing,
        refresh: function () { dispatch.current(true, true) } }
    }

