    // ---------------- 模型座位上的订阅额度 ----------------
    // The header chip only exists once a session has started, but the composer's
    // model button is there from the first paint. It carries the same reading as a
    // 3px rail on the button's bottom edge: on the button while the session is
    // empty, and on every row of the model picker. See
    // docs/features/model-quota-bar.md.
    //
    // The rail is written as inline background layers on the Host's own button:
    // its hover rule sets the `background` shorthand, which resets a
    // background-image written by a stylesheet rule (verified in Chromium).
    var usePaintEffect = typeof React.useLayoutEffect === 'function' ? React.useLayoutEffect : React.useEffect

    // Subscription identity for the rail's tint. Token mixes, so both themes keep
    // working; a balance source never uses it for a proportion.
    // Non-subscription providers; Magpie reports the model namespace as the id.
    var PLAN_COLORS = {
      deepseek: 'var(--dsw-alias-brand-primary)', 'kimi-code': 'color-mix(in oklab, var(--dsw-alias-state-business-primary) 45%, var(--dsw-alias-state-error-primary))',
      zai: 'var(--dsw-alias-state-warn-primary)', zhipu: 'var(--dsw-alias-state-warn-primary)', openrouter: 'var(--dsw-alias-label-tertiary)',
      workbuddy: 'color-mix(in oklab, var(--dsw-alias-state-business-primary) 55%, var(--dsw-alias-state-success-primary))',
      'workbuddy-ai': 'color-mix(in oklab, var(--dsw-alias-state-business-primary) 55%, var(--dsw-alias-state-success-primary))',
    }
    SUBSCRIPTION_KINDS.forEach(function (kind) { PLAN_COLORS[kind] = SUBSCRIPTIONS[kind].color })
    function planColor(key) {
      return PLAN_COLORS[key] || 'var(--dsw-alias-label-secondary)'
    }
    function planKeyOf(source) {
      if (!source) return ''
      if (source.kind === 'provider') return source.id
      // A Magpie subscription carries its own id (`workbuddy-ai`); a known alias
      // (`agy-cli`, `claude-code`) takes the subscription's own colour.
      if (source.kind === 'magpie') return subscriptionKindOf(source.id) || String(source.id || 'magpie')
      return source.kind
    }
    function quotaKindEnabled(config, kind) {
      var sub = SUBSCRIPTIONS[kind]
      if (!config || !sub || !sub.setting) return false
      return sub.showDefault ? config[sub.setting] !== false : !!config[sub.setting]
    }
    // The one model-to-subscription order: the header chip and the model seat's
    // rail both read it, so they cannot disagree about which source a model uses.
    // `subscriptionOnly` and `quietAbsent` are the chip's reading rules: a source
    // with no data is reported, never replaced by another subscription's figure.
    function modelQuotaSource(model, config) {
      if (!model || !config) return null
      var providers = config.providers || []
      for (var i = 0; i < providers.length; i++) {
        var provider = providers[i]
        if (provider && provider.enabled !== false && providerMatchesModel(provider, model)) {
          var routeKey = model.provider ? ':' + String(model.provider).toLowerCase() : ''
          return { kind: 'provider', id: provider.id, provider: provider, modelProvider: model.provider,
            key: 'provider:' + provider.id + routeKey, plan: provider.label || provider.id, subscriptionOnly: false, quietAbsent: false }
        }
      }
      var kind = primarySubscriptionKind(model)
      if (kind && quotaKindEnabled(config, kind)) {
        var sub = SUBSCRIPTIONS[kind]
        return { kind: kind, key: kind, plan: sub.short ? t(sub.short) : sub.name, subscriptionOnly: true, quietAbsent: false }
      }
      if (!kind) {
        var hint = magpieSubscriptionHint(model)
        if (hint) {
          return { kind: 'magpie', id: hint, provider: { id: hint, label: hint, noApiKey: true }, key: 'magpie:' + hint,
            plan: hint, subscriptionOnly: true, quietAbsent: !looksLikeSubscription(model) }
        }
      }
      return null
    }
    function enabledQuotaKinds(config) {
      return QUOTA_SUBSCRIPTION_KINDS.filter(function (kind) { return quotaKindEnabled(config, kind) })
    }
    // One number per subscription: the window that will block you first. A
    // balance has no denominator, so it reports its amount instead of a ratio;
    // only a warning state (unavailable or below the red line) becomes a rail.
    function modelQuotaMeter(data, mode) {
      if (!data) return null
      if (data.style === 'balance') {
        var wallets = Array.isArray(data.balances) && data.balances.length ? data.balances : [data]
        var main = wallets[0] || {}
        var remaining = quotaNumber(main.remaining)
        var currency = main.currency || data.currency || ''
        var redBelow = quotaNumber(data.redBelow)
        var low = data.isAvailable === false || (redBelow !== null && remaining !== null && remaining < redBelow)
        return { style: 'balance', text: remaining !== null ? fmtMoney(remaining, currency) : '', low: low }
      }
      var windows = validWindows(data)
      if (!windows.length) return null
      var shown = chipWindowsOf(data, windows)
      var worst = shown[0]
      for (var i = 1; i < shown.length; i++) if (shown[i].usedPercent > worst.usedPercent) worst = shown[i]
      var metric = quotaMetric(worst.usedPercent, worst.remainingPercent, mode)
      return { style: 'windows', pct: metric.shown, used: metric.used, exhausted: worst.exhausted === true || worst.usedPercent >= 100, window: worst }
    }
    function meterPaint(meter, plan) {
      if (!meter) return null
      if (meter.style === 'balance') {
        return meter.low ? { pct: 1, key: 'balance:low', color: 'color-mix(in oklab, var(--dsw-alias-state-error-primary) 18%, transparent)' } : null
      }
      var pct = Math.max(0, Math.min(1, meter.pct / 100))
      // A window subscription has no amount text: this 3px fill is the whole
      // reading, so it carries the state colour at a strength the eye can pick
      // out. It stays a fill behind text, not a block.
      var color = meter.exhausted
        ? 'color-mix(in oklab, var(--dsw-alias-state-error-primary) 42%, transparent)'
        : 'color-mix(in oklab, ' + planColor(plan) + ' 42%, transparent)'
      return { pct: pct, key: 'windows:' + meter.pct + ':' + (meter.exhausted ? 'exhausted' : plan), color: color }
    }
    // A failed read is not "nothing to show". The subscription is known and the
    // seat is in use, so an empty rail would claim the model has no quota
    // reading at all — the same picture a user sees for a model whose source is
    // switched off. Paint a hatched track instead: unknown, and visibly so.
    function modelQuotaFailurePaint(source, error) {
      if (!source) return null
      // Quieter than a reading on purpose: a texture saying "no value" must not
      // out-shout the rows that do have one.
      return { failed: true, key: 'failed:' + (error || 'unknown'),
        color: 'color-mix(in oklab, var(--dsw-alias-state-warn-primary) 20%, transparent)' }
    }
    function applyModelRail(node, paint) {
      var span = 'calc(100% - 12px) 3px'
      if (paint.failed) {
        node.setAttribute('data-slp-model-rail', 'failed')
        // Hatching reads as "no reading" at 3px; a solid wash would read as a
        // value. The track underneath keeps the rail's position legible.
        node.style.backgroundImage = 'repeating-linear-gradient(135deg, ' + paint.color + ' 0 3px, transparent 3px 6px), ' +
          'linear-gradient(color-mix(in oklab, var(--dsw-alias-label-tertiary) 10%, transparent) 0 100%)'
        node.style.backgroundSize = span + ', ' + span
        node.style.backgroundPosition = '6px calc(100% - 3px), 6px calc(100% - 3px)'
        node.style.backgroundRepeat = 'no-repeat, no-repeat'
        return
      }
      node.setAttribute('data-slp-model-rail', paint.pct >= 1 ? 'full' : 'part')
      node.style.backgroundImage = 'linear-gradient(' + paint.color + ' 0 100%), linear-gradient(color-mix(in oklab, var(--dsw-alias-label-tertiary) 10%, transparent) 0 100%)'
      node.style.backgroundSize = 'calc((100% - 12px) * ' + paint.pct + ') 3px, calc(100% - 12px) 3px'
      node.style.backgroundPosition = '6px calc(100% - 3px), 6px calc(100% - 3px)'
      node.style.backgroundRepeat = 'no-repeat, no-repeat'
    }
    function clearModelRail(node) {
      node.removeAttribute('data-slp-model-rail')
      node.style.backgroundImage = ''
      node.style.backgroundSize = ''
      node.style.backgroundPosition = ''
      node.style.backgroundRepeat = ''
    }
    // One request per subscription, shared by the button and the picker rows: a
    // cold picker would otherwise ask once per model, and four Claude models are
    // one subscription.
    var modelQuotaStore = (function () {
      var entries = new Map(), listeners = new Set(), lastConfigKey = null, bound = false
      function notify(key) { listeners.forEach(function (listener) { if (listener.key === key) listener.fn() }) }
      function configFingerprint(config) {
        if (!config) return ''
        return JSON.stringify([
          config.quotaSources || null,
          config.apiKeyEnv || '',
          config.codexAccount || '',
          config.antigravityAccount || '',
          config.cacheTtlMs || 0,
          (config.providers || []).map(function (p) {
            return p ? [p.id, p.enabled !== false, p.apiKeyEnv || '', p.redBelow, p.endpoints || null] : null
          }),
        ])
      }
      function ensureConfig(config) {
        var nextKey = configFingerprint(config)
        if (lastConfigKey !== null && lastConfigKey !== nextKey) {
          entries.clear()
          listeners.forEach(function (listener) { listener.fn() })
        }
        lastConfigKey = nextKey
      }
      function refreshAll() {
        var seen = new Set()
        listeners.forEach(function (listener) {
          if (!listener.key || seen.has(listener.key)) return
          seen.add(listener.key)
          read(listener.resource, listener.getConfig())
        })
      }
      function syncWindowListeners() {
        if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
        if (listeners.size > 0 && !bound) {
          bound = true
          window.addEventListener('focus', refreshAll)
          window.addEventListener('online', refreshAll)
        } else if (listeners.size === 0 && bound) {
          bound = false
          window.removeEventListener('focus', refreshAll)
          window.removeEventListener('online', refreshAll)
        }
      }
      function read(resource, config) {
        if (!resource || !resource.key) return
        ensureConfig(config)
        var entry = entries.get(resource.key)
        if (!entry) { entry = { data: null, error: null, at: 0, retryAt: 0, inflight: false }; entries.set(resource.key, entry) }
        if (entry.inflight) return
        var now = Date.now()
        var ttl = quotaTtlMs(config && config.cacheTtlMs)
        if (entry.retryAt && now < entry.retryAt) return
        if (entry.data && now - entry.at < ttl) return
        entry.inflight = true
        var reqConfigKey = lastConfigKey
        quotaRequest(resource, false).then(function (result) {
          if (reqConfigKey !== lastConfigKey) return
          entry.inflight = false
          if (result && result.ok) { entry.data = result.data; entry.error = null; entry.at = Date.now(); entry.retryAt = 0 }
          else {
            entry.error = (result && result.error) || 'network'
            // Stay behind the Host's 15 s error cache and 60 s for 429s.
            entry.retryAt = Date.now() + quotaRetryMs(entry.error)
          }
          notify(resource.key)
        })
      }
      return {
        configKey: configFingerprint,
        snapshot: function (key) { return entries.get(key) || null },
        read: read,
        subscribe: function (fn, key, resource, getConfig) {
          var listener = { fn: fn, key: key, resource: resource, getConfig: getConfig }
          listeners.add(listener)
          syncWindowListeners()
          return function () {
            listeners.delete(listener)
            syncWindowListeners()
          }
        },
      }
    })()
    function useModelQuota(resource, config, active) {
      var pair = React.useState(0), bump = pair[1]
      var configRef = React.useRef(config)
      configRef.current = config
      var key = resource ? resource.key : ''
      var cfgKey = active && key ? modelQuotaStore.configKey(config) : ''
      React.useEffect(function () {
        if (!active || !key) return undefined
        var alive = true
        var before = modelQuotaStore.snapshot(key)
        var off = modelQuotaStore.subscribe(
          function () { if (alive) bump(function (n) { return n + 1 }) },
          key,
          resource,
          function () { return configRef.current },
        )
        modelQuotaStore.read(resource, configRef.current)
        if (before !== modelQuotaStore.snapshot(key)) bump(function (n) { return n + 1 })
        return function () {
          alive = false
          off()
        }
      }, [active, key, cfgKey])
      return key ? modelQuotaStore.snapshot(key) : null
    }
    // The composer dock mounts only in `variant === "composer"`; the Host renders
    // nothing there in a blank (hero) session. That public mount is the signal
    // that the conversation has started, so the button can drop its rail while
    // the picker keeps its rows.
    var composerStarted = false
    var composerStartedListeners = new Set()
    function setComposerStarted(value) {
      if (composerStarted === value) return
      composerStarted = value
      composerStartedListeners.forEach(function (fn) { fn() })
    }
    function useComposerStarted() {
      var pair = React.useState(composerStarted), value = pair[0], set = pair[1]
      // Layout effect: the dock reports itself before paint, so a conversation
      // never shows the rail for one frame.
      usePaintEffect(function () {
        var fn = function () { set(composerStarted) }
        composerStartedListeners.add(fn)
        fn()
        return function () { composerStartedListeners.delete(fn) }
      }, [])
      return value
    }
    function modelQuotaTitle(data, plan, mode) {
      if (!data) return ''
      var name = (typeof data.label === 'string' && data.label) || plan || ''
      if (data.style === 'balance') {
        var wallets = Array.isArray(data.balances) && data.balances.length ? data.balances : [data]
        var amounts = wallets.map(function (wallet) {
          var left = quotaNumber(wallet && wallet.remaining)
          return left === null ? '' : fmtMoney(left, (wallet && wallet.currency) || data.currency)
        }).filter(Boolean)
        return amounts.length ? name + ' · ' + tf('modelQuotaBalance', { v: amounts.join(' · ') }) : name
      }
      var windows = validWindows(data)
      if (!windows.length) return name
      return name + ' · ' + windows.map(function (win) {
        var label = windowLongLabel(win, windows, name)
        var text = label + ' ' + quotaMetric(win.usedPercent, win.remainingPercent, mode).word
        var reset = quotaNumber(win.resetInSec)
        return reset > 0 ? text + ' ' + fmtResetShort(reset) : text
      }).join(' · ')
    }
    // Tooltip for a rail whose subscription is known but whose reading failed.
    // No countdown: the store retries on its own ladder and a frozen "15s" would
    // be a lie by the time it is read.
    function modelQuotaFailTitle(error) {
      return tf('modelQuotaFailed', { reason: quotaReasonShort(error) })
    }
    // A figure that survived a failed refresh is still the last good reading, and
    // the tooltip says so, so it cannot pass for a fresh one.
    function modelQuotaStaleSuffix(entry) {
      return entry && entry.error && entry.data ? ' · ' + t('modelQuotaStale') : ''
    }
    function resolveBadgeText(text) {
      if (typeof text === 'string') return text
      if (!text || typeof text !== 'object') return ''
      return String(text[currentLang()] || text.en || '')
    }
    // The Host's own label renders `model.name` and an optional Tag badge; a
    // slot registration replaces that fallback, so both are reproduced here.
    function modelBadgeNode(model) {
      if (!model || !model.badge) return null
      var text = resolveBadgeText(model.badge.text)
      if (!text) return null
      if (Primitives && typeof Primitives.Tag === 'function') return React.createElement(Primitives.Tag, { tone: model.badge.tone }, text)
      return React.createElement('span', { className: 'slp-mq-badge' }, text)
    }
    // The Host's model rows set their highlight in `onMouseMove`, and model
    // rows deliberately have no `:hover` rule (the non-model cells do). A wheel
    // scroll moves a different row under a stationary pointer without firing
    // `mousemove`, so the old row keeps the highlight until the pointer moves.
    // Re-dispatch the event the Host already listens for on the row under the
    // pointer; the Host remains the only writer of its active/highlight state.
    // The listeners belong to a node the Host owns and outlives this component, so
    // they are not torn down on unmount: the next row that mounts reuses the
    // binding. The disposer is parked on that node under a global symbol instead of
    // a module-level WeakSet, because `client-hmr` re-evaluates this bundle (which
    // starts a fresh WeakSet) while the Host's menu DOM survives. A reload used to
    // stack a second set of listeners on the same scroller, and every wheel tick
    // then dispatched two synthetic mousemoves; a reload now disposes the binding
    // the previous instance left behind before installing its own.
    var MODEL_SCROLL_SLOT = typeof Symbol === 'function' ? Symbol.for('dsh.statusline-plus.modelScroll') : '__slpModelScroll'
    var MODEL_SCROLL_OWNER = {}
    var modelScrollDisposers = new Set()
    function disposeModelMenuScrolls() {
      modelScrollDisposers.forEach(function (entry) { try { entry.dispose() } catch (_) {} })
      modelScrollDisposers.clear()
    }
    function bindModelMenuScroll(label) {
      if (!label || typeof document === 'undefined') return
      modelScrollDisposers.forEach(function (entry) {
        if (!entry.scroller.isConnected) { try { entry.dispose() } catch (_) {} }
      })
      var row = label.closest && label.closest('button, [role="menuitemradio"], [role="option"]')
      if (!row) return
      var scroller = row.parentElement
      while (scroller && scroller !== document.body) {
        var overflow = getComputedStyle(scroller).overflowY
        if (overflow === 'auto' || overflow === 'scroll') break
        scroller = scroller.parentElement
      }
      if (!scroller || scroller === document.body) return
      var existing = scroller[MODEL_SCROLL_SLOT]
      // Already bound by this copy of the bundle: every other row reuses it.
      if (existing && existing.owner === MODEL_SCROLL_OWNER) return
      // Bound by a copy that a hot update replaced: release it before rebinding.
      if (existing && typeof existing.dispose === 'function') existing.dispose()
      var pointer = null, last = null, queued = false, wheelDriven = false, wheelTimer = 0
      var remember = function (event) { pointer = { x: event.clientX, y: event.clientY } }
      var rememberWheel = function (event) {
        remember(event)
        wheelDriven = true
        if (wheelTimer) clearTimeout(wheelTimer)
        wheelTimer = setTimeout(function () { wheelDriven = false; last = null }, 500)
      }
      var follow = function () {
        if (!scroller.isConnected || !pointer) return
        var node = document.elementFromPoint(pointer.x, pointer.y)
        var target = node && node.closest && node.closest('button, [role="menuitemradio"], [role="option"]')
        if (!target || !scroller.contains(target) || target === last) return
        last = target
        target.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: pointer.x, clientY: pointer.y }))
      }
      var onScroll = function () {
        // Only a wheel-driven scroll should move the highlight; search,
        // keyboard and focus scrolls have their own active-row rules.
        if (!wheelDriven || queued) return
        queued = true
        requestAnimationFrame(function () { queued = false; follow() })
      }
      // Matching `capture` is what removeEventListener compares; `passive` is
      // accepted but ignored there.
      var dispose = function () {
        if (wheelTimer) { clearTimeout(wheelTimer); wheelTimer = 0 }
        last = null
        scroller.removeEventListener('pointermove', remember, { capture: true })
        scroller.removeEventListener('wheel', rememberWheel, { capture: true })
        scroller.removeEventListener('scroll', onScroll)
        var slot = scroller[MODEL_SCROLL_SLOT]
        if (slot && slot.dispose === dispose) scroller[MODEL_SCROLL_SLOT] = null
        modelScrollDisposers.delete(entry)
      }
      var entry = { scroller: scroller, dispose: dispose }
      scroller[MODEL_SCROLL_SLOT] = { owner: MODEL_SCROLL_OWNER, dispose: dispose }
      modelScrollDisposers.add(entry)
      // Passive: the wheel's native scrolling is never delayed or prevented.
      scroller.addEventListener('pointermove', remember, { passive: true, capture: true })
      scroller.addEventListener('wheel', rememberWheel, { passive: true, capture: true })
      scroller.addEventListener('scroll', onScroll, { passive: true })
    }
    // Registered into `conversation.input.model.label`. `placement` is the
    // Host's: `trigger` (the composer button), `menu` (the picker's Model cell)
    // and `option` (one model row).
    function ModelQuotaLabelView(props) {
      useLocaleRevision()
      var config = useConfigSnapshot()
      var placement = props.placement === 'option' ? 'option' : props.placement === 'menu' ? 'menu' : 'trigger'
      var started = useComposerStarted()
      var model = { provider: props.provider && props.provider.id, model: props.model && props.model.id }
      var source = config && config.enabled && config.showQuota ? modelQuotaSource(model, config) : null
      var active = !!source && (placement === 'option' ? config.modelQuotaRows !== false
        : placement === 'trigger' ? config.modelQuotaBar !== false && !started : false)
      var entry = useModelQuota(source, config, active)
      var meter = entry && entry.data ? modelQuotaMeter(entry.data, config && config.quotaPercentMode) : null
      // A known subscription with no reading is a failure, not an absence. A
      // healthy balance paints nothing by design, so this is decided before
      // meterPaint rather than after it.
      var failure = active && !meter && entry && entry.error ? String(entry.error) : ''
      var paint = !active ? null : meter ? meterPaint(meter, planKeyOf(source)) : failure ? modelQuotaFailurePaint(source, failure) : null
      var showInfo = placement === 'option' || (placement === 'trigger' && !started)
      var hostRef = React.useRef(null)
      var paintKey = paint ? paint.key : ''
      React.useEffect(function () {
        if (placement === 'option' && hostRef.current) bindModelMenuScroll(hostRef.current)
      }, [placement])
      usePaintEffect(function () {
        var node = hostRef.current && hostRef.current.closest ? hostRef.current.closest('button') : null
        if (!node) return undefined
        if (!paint) return function () { clearModelRail(node) }
        applyModelRail(node, paint)
        return function () { clearModelRail(node) }
      }, [paintKey])
      var badge = modelBadgeNode(props.model)
      var title = ''
      if (showInfo) {
        if (entry && entry.data) title = modelQuotaTitle(entry.data, source && source.plan, config && config.quotaPercentMode) + modelQuotaStaleSuffix(entry)
        else if (failure) title = modelQuotaFailTitle(failure)
      }
      var amount = showInfo && meter && meter.style === 'balance' ? meter.text : ''
      return React.createElement('span', { className: 'slp-mq slp-mq-' + placement, ref: hostRef, title: title || undefined },
        placement === 'trigger' ? badge : null,
        placement === 'trigger' && badge ? ' ' : null,
        React.createElement('span', { className: 'slp-mq-name' }, String((props.model && props.model.name) || '')),
        placement !== 'trigger' && badge ? ' ' : null,
        placement !== 'trigger' ? badge : null,
        amount ? React.createElement('span', { className: 'slp-mq-amount' }, amount) : null)
    }
    // The Host re-renders the picker on every streamed step. The label's props
    // carry the same primitive identity then, so skip the subtree; the store's
    // subscription still re-renders it when its own quota key changes.
    function sameModelQuotaLabel(a, b) {
      if (a.placement !== b.placement || a.selected !== b.selected) return false
      var ap = a.provider || {}, bp = b.provider || {}, am = a.model || {}, bm = b.model || {}
      if (ap.id !== bp.id || am.id !== bm.id || am.name !== bm.name) return false
      var ab = am.badge, bb = bm.badge
      if (!ab || !bb) return ab === bb
      if (ab.tone !== bb.tone) return false
      return ab.text === bb.text || (typeof ab.text === 'object' && typeof bb.text === 'object' && JSON.stringify(ab.text) === JSON.stringify(bb.text))
    }
    var ModelQuotaLabel = typeof React.memo === 'function' ? React.memo(ModelQuotaLabelView, sameModelQuotaLabel) : ModelQuotaLabelView

    function quotaNumber(v) {
      if (typeof v !== 'number' && (typeof v !== 'string' || !v.trim())) return null
      var n = Number(v)
      return Number.isFinite(n) ? n : null
    }
    function fmtMoney(v, currency) {
      var n = quotaNumber(v)
      if (n === null) return '—'
      var code = String(currency || 'USD').toUpperCase()
      var prefix = code === 'USD' ? '$' : code === 'CNY' ? '¥' : code + ' '
      return prefix + n.toFixed(2)
    }
    // Gift credit follows the amount it is added to, so it does not repeat the
    // currency symbol: "¥51.43+3.23", not "¥51.43+¥3.23".
    function fmtAmount(v) {
      var n = quotaNumber(v)
      return n === null ? '—' : n.toFixed(2)
    }

    // Reuses the local peak indicator's official schedule. Beijing is UTC+8;
    // UTC date arithmetic keeps the result independent of browser timezones.
    // Calendar coverage is explicit: an unknown year's weekday holiday must
    // never silently become a confirmed peak window.
    // Only the year on screen and the next one: the panel shows today and its next
    // switch, so a past year is dead weight that still has to be read and reviewed.
    var PEAK_HOLIDAYS = {
      2026: [
        ['01-01', '01-03', '元旦'], ['02-15', '02-23', '春节'],
        ['04-04', '04-06', '清明节'], ['05-01', '05-05', '劳动节'],
        ['06-19', '06-21', '端午节'], ['09-25', '09-27', '中秋节'],
        ['10-01', '10-07', '国庆节'],
      ],
      // The fetched calendar wins whenever it is published; this floor keeps the
      // offline reading correct instead of "unknown" for the whole year.
      2027: [
        ['01-01', '01-03', '元旦'], ['02-05', '02-13', '春节'],
        ['04-03', '04-05', '清明节'], ['05-01', '05-05', '劳动节'],
        ['06-09', '06-09', '端午节'], ['09-15', '09-15', '中秋节'],
        ['10-01', '10-07', '国庆节'],
      ],
    }
    function isDeepseekBilling(model) {
      return !!model && ['deepseek', 'deepseek-official', 'deepseek-account'].indexOf(String(model.provider || '').toLowerCase()) !== -1
    }
    function peakCountdown(seconds) {
      if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '—'
      var total = Math.floor(seconds), days = Math.floor(total / 86400)
      var pad = function (n) { return String(n).padStart(2, '0') }
      return (days ? days + 'd ' : '') + pad(Math.floor(total / 3600) % 24) + ':' + pad(Math.floor(total / 60) % 60) + ':' + pad(total % 60)
    }
    // Make-up workdays (调休上班的周末). DeepSeek's wording keeps every weekend
    // off-peak, so they only earn a note in the details.
    var PEAK_MAKEUP_DAYS = {
      2026: ['01-04', '02-14', '02-28', '05-09', '09-20', '10-10'],
      2027: ['01-31', '02-14', '05-08', '09-26', '10-09'],
    }
    // Holiday calendar for one Beijing year: the Host's fetched holiday-cn
    // copy when published, else the built-in ranges, else null (unknown year).
    var fetchedCalendars = typeof WeakMap === 'function' ? new WeakMap() : null
    function peakCalendar(year, schedule) {
      var fetched = schedule && schedule.holidays && schedule.holidays[year]
      if (fetched && fetched.published && Array.isArray(fetched.off)) {
        var cached = fetchedCalendars && fetchedCalendars.get(fetched)
        if (!cached) {
          var off = new Set(fetched.off), work = new Set(fetched.work || []), names = fetched.names || {}
          cached = { source: 'fetched', holiday: function (date) { return off.has(date) ? names[date] || t('peakHolidayUnnamed') : null }, makeup: function (date) { return work.has(date) } }
          if (fetchedCalendars) fetchedCalendars.set(fetched, cached)
        }
        return cached
      }
      var ranges = PEAK_HOLIDAYS[year]
      if (!ranges) return null
      return { source: 'builtin',
        holiday: function (date) { var hit = ranges.find(function (range) { return date.slice(5) >= range[0] && date.slice(5) <= range[1] }); return hit ? hit[2] : null },
        makeup: function (date) { return (PEAK_MAKEUP_DAYS[year] || []).indexOf(date.slice(5)) !== -1 } }
    }
    function deepseekPeakStatus(now, schedule) {
      if (now === undefined) now = Date.now()
      var unknown = { isPeak: null, calendarKnown: false, holiday: null, now: now, beijingDate: '', beijingTime: '',
        dayProgressPercent: 0, windows: [], nextSwitchAt: null, remainingSec: null }
      if (typeof now !== 'number' || !Number.isFinite(now)) return unknown
      var shifted = new Date(now + 8 * 3600000)
      if (!Number.isFinite(shifted.getTime())) return unknown
      var date = shifted.toISOString().slice(0, 10), year = shifted.getUTCFullYear()
      var calendar = peakCalendar(year, schedule), weekend = shifted.getUTCDay() === 0 || shifted.getUTCDay() === 6
      var holiday = calendar && calendar.holiday(date)
      var seconds = shifted.getUTCHours() * 3600 + shifted.getUTCMinutes() * 60 + shifted.getUTCSeconds()
      var windows = schedule && schedule.windows || [[9, 12], [14, 18]]
      var inside = windows.some(function (window) { return seconds >= window[0] * 3600 && seconds < window[1] * 3600 })
      var isPeak = weekend || holiday || !inside ? false : calendar ? true : null
      var rule = schedule && schedule.rule
      var result = { isPeak: isPeak, calendarKnown: !!calendar, holiday: holiday || null, weekend: weekend, now: now,
        makeupWorkday: !!(calendar && weekend && calendar.makeup(date)), calendarSource: calendar ? calendar.source : null,
        ruleChanged: !!(rule && (rule.status === 'changed' || rule.status === 'unreadable')),
        // Wording and numbers are separate readings of the same page: a price cut
        // leaves the sentence intact, which is why this is not folded into ruleChanged.
        ratesChanged: !!(rule && rule.rates && rule.rates.status === 'changed'),
        ratesUnreadable: !!(rule && rule.rates && (rule.rates.status === 'unreadable' || rule.rates.status === 'implausible')),
        rateChanges: (rule && rule.rates && rule.rates.changes) || [],
        ruleCheckedAt: quotaNumber(rule && rule.checkedAt),
        beijingDate: date, beijingTime: shifted.toISOString().slice(11, 19), dayProgressPercent: seconds / 864,
        windows: calendar && !weekend && !holiday ? windows : [], nextSwitchAt: null, remainingSec: null }
      if (isPeak === null) return result
      var dayStart = Date.UTC(year, shifted.getUTCMonth(), shifted.getUTCDate()) - 8 * 3600000
      if (isPeak) result.nextSwitchAt = dayStart + windows.find(function (window) { return seconds >= window[0] * 3600 && seconds < window[1] * 3600 })[1] * 3600000
      else {
        for (var offset = 0; offset <= 16 && result.nextSwitchAt === null; offset++) {
          var day = new Date(dayStart + offset * 86400000 + 8 * 3600000)
          var nextCalendar = peakCalendar(day.getUTCFullYear(), schedule)
          if (!nextCalendar) break
          var dow = day.getUTCDay()
          if (dow === 0 || dow === 6 || nextCalendar.holiday(day.toISOString().slice(0, 10))) continue
          for (var hour of windows.map(function (window) { return window[0] })) {
            var start = dayStart + offset * 86400000 + hour * 3600000
            if (start > now) { result.nextSwitchAt = start; break }
          }
        }
      }
      if (result.nextSwitchAt !== null) result.remainingSec = Math.max(0, Math.ceil((result.nextSwitchAt - now) / 1000))
      return result
    }
    // Host-fetched holiday calendar + official-rule check, loaded once per
    // page and again after 6 h. Absent or failed: the built-in data applies.
    var peakSchedule = { data: null, loadedAt: 0, loading: false, listeners: [] }
    function loadPeakSchedule() {
      if (peakSchedule.loading || Date.now() - peakSchedule.loadedAt < 6 * 3600000) return
      peakSchedule.loading = true
      fetch('/statusline/api/peak-schedule').then(function (response) { return response.json() }).then(function (result) {
        if (result && result.ok && result.data && typeof result.data === 'object') {
          peakSchedule.data = result.data
          peakSchedule.loadedAt = Date.now()
          peakSchedule.listeners.slice().forEach(function (listener) { listener(result.data) })
        }
      }).catch(function () { /* built-in calendar applies */ }).finally(function () {
        peakSchedule.loading = false
      })
    }
    function usePeakSchedule(enabled) {
      var pair = React.useState(peakSchedule.data)
      React.useEffect(function () {
        if (!enabled) return undefined
        var listener = pair[1]
        peakSchedule.listeners.push(listener)
        listener(peakSchedule.data)
        loadPeakSchedule()
        return function () { peakSchedule.listeners = peakSchedule.listeners.filter(function (fn) { return fn !== listener }) }
      }, [enabled])
      return pair[0]
    }
    // Re-render clock. Every second while a countdown is on screen; when
    // slow, only at the next peak/off-peak switch (at most every 60 s).
    function usePeakClock(enabled, slow) {
      var pair = React.useState(Date.now())
      React.useEffect(function () {
        if (!enabled) return undefined
        pair[1](Date.now())
        if (!slow) {
          var timer = setInterval(function () { pair[1](Date.now()) }, 1000)
          return function () { clearInterval(timer) }
        }
        var handle = null
        var schedule = function () {
          var now = Date.now(), next = deepseekPeakStatus(now, peakSchedule.data).nextSwitchAt
          handle = setTimeout(function () { pair[1](Date.now()); schedule() }, next === null ? 60000 : Math.min(60000, Math.max(1000, next - now + 50)))
        }
        schedule()
        return function () { clearTimeout(handle) }
      }, [enabled, !!slow])
      return enabled ? pair[0] : Date.now()
    }
    function peakTone(status) { return status.isPeak === null ? 'unknown' : status.isPeak ? 'peak' : 'off' }
    function peakLocalTime(at) {
      var lang = activeLocale()
      return new Date(at).toLocaleString(lang.indexOf('zh') === 0 ? 'zh-CN' : lang)
    }
    // Status word plus "next switch" text, shared by the header chip and the footer dot.
    function peakSummary(status, countdown) {
      var label = t(status.isPeak === null ? 'peakUnknown' : status.isPeak ? 'peakStatus' : 'offPeakStatus')
      var next = status.nextSwitchAt !== null
        ? countdown !== false ? t(status.isPeak ? 'peakToOff' : 'peakToPeak') + ' ' + peakCountdown(status.remainingSec) : t('peakNextSwitch') + ': ' + peakLocalTime(status.nextSwitchAt)
        : t('peakCalendarUnknown')
      return { label: label, next: next }
    }
    function PeakPanel(props) {
      var status = props.status, now = props.now, summary = peakSummary(status, props.countdown)
      var segments = [], cursor = 0
      status.windows.forEach(function (window, index) {
        if (window[0] > cursor) segments.push(React.createElement('span', { key: 'off' + index, style: { width: (window[0] - cursor) / 24 * 100 + '%', background: 'var(--dsw-alias-state-success-primary)' } }))
        segments.push(React.createElement('span', { key: 'peak' + index, title: window[0] + ':00–' + window[1] + ':00', style: { width: (window[1] - window[0]) / 24 * 100 + '%', background: 'var(--dsw-alias-state-warn-label)' } }))
        cursor = window[1]
      })
      segments.push(React.createElement('span', { key: 'tail', style: { width: (24 - cursor) / 24 * 100 + '%', background: !status.calendarKnown && !status.weekend ? 'var(--dsw-alias-label-tertiary)' : 'var(--dsw-alias-state-success-primary)' } }))
      var timeline = React.createElement('div', { className: 'slp-peak-timeline', title: t('peakRule'), 'aria-label': t('peakBeijing') + ' 00:00–24:00' }, segments,
        React.createElement('span', { className: 'slp-peak-cursor', style: { left: Math.min(99.5, status.dayProgressPercent) + '%' } }))
      if (props.compact) {
        // Footer popover: status + countdown, the day bar, one clock line; the full rule lives in the bar tooltip.
        var note = status.holiday ? tf('peakHoliday', { name: status.holiday }) : status.makeupWorkday ? t('peakMakeupDay') : status.weekend ? t('peakWeekend') : null
        return React.createElement('div', { className: 'slp-panel slp-peak-panel slp-peak-compact ' + (props.className || ''), role: 'region', 'aria-label': t('peakTitle'), style: props.style },
          React.createElement('strong', { 'data-peak': peakTone(status) }, summary.label + ' · ' + summary.next),
          timeline,
          React.createElement('p', null, t('peakBeijing') + ' ' + status.beijingTime.slice(0, 5) + ' · ' + t('peakLocal') + ' ' + new Date(now).toTimeString().slice(0, 5)),
          note ? React.createElement('p', null, note) : null,
          status.ruleChanged ? React.createElement('p', { className: 'slp-peak-alert' }, t('peakRuleChanged')) : null,
          status.ratesChanged ? React.createElement('p', { className: 'slp-peak-alert', 'data-alert': 'rates' }, tf('peakRatesChanged', { list: peakRatesLine(status) })) : null,
          status.ratesUnreadable ? React.createElement('p', { className: 'slp-peak-alert', 'data-alert': 'rates' }, t('peakRatesUnreadable')) : null,
          peakRatesStaleDays(status, now) !== null ? React.createElement('p', { className: 'slp-peak-source' }, tf('peakRatesStale', { n: peakRatesStaleDays(status, now) })) : null,
          React.createElement('a', { className: 'slp-peak-link', href: 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/', target: '_blank', rel: 'noopener noreferrer' }, t('peakOfficialShort')))
      }
      return React.createElement('div', { className: 'slp-panel slp-peak-panel ' + (props.className || 'slp-panel-down'), role: 'region', 'aria-label': t('peakTitle'), style: props.style },
        React.createElement('strong', null, t('peakTitle')),
        React.createElement('p', null, t('peakRule')),
        timeline,
        status.holiday ? React.createElement('p', null, tf('peakHoliday', { name: status.holiday })) : null,
        status.makeupWorkday ? React.createElement('p', null, t('peakMakeupDay')) : status.weekend ? React.createElement('p', null, t('peakWeekend')) : null,
        status.ruleChanged ? React.createElement('p', { className: 'slp-peak-alert' }, t('peakRuleChanged')) : null,
        status.ratesChanged ? React.createElement('p', { className: 'slp-peak-alert', 'data-alert': 'rates' }, tf('peakRatesChanged', { list: peakRatesLine(status) })) : null,
        status.ratesUnreadable ? React.createElement('p', { className: 'slp-peak-alert', 'data-alert': 'rates' }, t('peakRatesUnreadable')) : null,
        peakRatesStaleDays(status, now) !== null ? React.createElement('p', { className: 'slp-peak-source' }, tf('peakRatesStale', { n: peakRatesStaleDays(status, now) })) : null,
        status.calendarSource ? React.createElement('p', { className: 'slp-peak-source' }, t(status.calendarSource === 'fetched' ? 'peakSourceFetched' : 'peakSourceBuiltin')) : null,
        React.createElement('p', null, t('peakBeijing') + ': ' + status.beijingDate + ' ' + status.beijingTime + ' (UTC+8)'),
        React.createElement('p', null, t('peakLocal') + ': ' + peakLocalTime(now)),
        React.createElement('p', null, summary.next),
        status.nextSwitchAt !== null && props.countdown !== false ? React.createElement('p', null, t('peakNextSwitch') + ': ' + peakLocalTime(status.nextSwitchAt)) : null,
        React.createElement('a', { className: 'slp-peak-link', href: 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/', target: '_blank', rel: 'noopener noreferrer' }, t('peakOfficial')))
    }
    // What the built-in card says versus what the page says, in one line each.
    // The path (flash · peak · miss) is precise on purpose: this line is aimed at
    // someone deciding whether to edit the card.
    function fmtYuan(v) {
      var n = Number(v)
      if (!Number.isFinite(n)) return String(v)
      return String(Math.round(n * 1000) / 1000)
    }
    function peakRatesLine(status) {
      return (status.rateChanges || []).slice(0, 2).map(function (change) {
        if (change.what === 'discount') return tf('peakRateDiscount', { from: fmtYuan(change.from), to: fmtYuan(change.to) })
        return tf('peakRateItem', { what: String(change.what).split('.').join(' · '), from: fmtYuan(change.from), to: fmtYuan(change.to) })
      }).join('; ')
    }
    function peakRatesStaleDays(status, now) {
      var at = quotaNumber(status.ruleCheckedAt)
      if (at === null || !(at > 0)) return null
      var days = Math.floor((now - at) / 86400000)
      return days >= 7 ? days : null
    }
    function DeepseekPeakChip(props) {
      var visible = usePageVisible(props.enabled !== false)
      var dismiss = useDismissiblePanel()
      usePeakClock(props.enabled !== false && visible, props.countdown === false && !dismiss.open)
      var schedule = usePeakSchedule(props.enabled !== false)
      useResetAnchorSignal(props.enabled !== false && visible)
      var now = Date.now()
      if (props.enabled === false || !visible) return null
      var status = deepseekPeakStatus(now, schedule), summary = peakSummary(status, props.countdown)
      var color = status.isPeak === null ? 'var(--dsw-alias-label-tertiary)' : status.isPeak ? 'var(--dsw-alias-state-warn-label)' : 'var(--dsw-alias-state-success-primary)'
      var title = summary.label + ' · ' + summary.next + ' · ' + t('peakBeijing') + ' ' + status.beijingDate + ' ' + status.beijingTime
      // Last-resort reset anchor: after every quota chip in document order.
      return React.createElement('span', { className: 'slp-quota-root', ref: dismiss.rootRef, onBlur: dismiss.onBlur, 'data-slp-reset-kind': '', 'data-slp-reset-last': 'true', 'data-slp-quota-ready': 'true' },
        React.createElement('button', Object.assign({ className: 'slp-quota-trigger slp-peak-trigger', type: 'button', 'data-peak': peakTone(status),
          style: { color: color }, 'aria-expanded': dismiss.open, onClick: function () { closeResetDrawer(); dismiss.toggle() } }, dismiss.titleProps(title, String(status.isPeak) + '|' + summary.label)),
          React.createElement('span', { className: 'slp-peak-dot', 'aria-hidden': true }), summary.label,
          props.countdown !== false && status.remainingSec !== null ? React.createElement('span', { className: 'slp-peak-countdown' }, peakCountdown(status.remainingSec)) : null),
        dismiss.open ? React.createElement(AnchoredPanel, { dismiss: dismiss }, React.createElement(PeakPanel, { status: status, now: now, countdown: props.countdown })) : null)
    }
    // Sidebar footer dot: visible without any session. A plain span, not an
    // <svg>: dsh-ui-tweaks recolours footer svgs to the grey label token.
    // Yellow = peak, green = off-peak, grey = calendar not covered. The panel
    // is fixed-positioned above the button so a clipping container cannot hide it.
    function PeakFooterDot() {
      useLocaleRevision()
      var config = useConfigSnapshot()
      var enabled = !!(config && config.enabled !== false && config.showPeakDot !== false)
      var visible = usePageVisible(enabled)
      var dismiss = useDismissiblePanel()
      // Closed, nothing on screen counts down: wake only at the next switch.
      usePeakClock(enabled && visible, !dismiss.open)
      var hover = React.useState(0)
      var anchor = React.useState(null)
      var schedule = usePeakSchedule(enabled)
      React.useEffect(function () {
        if (!enabled && dismiss.open) dismiss.setOpen(false)
      }, [enabled, dismiss.open])
      if (!enabled) return null
      var now = Date.now()
      var status = deepseekPeakStatus(now, schedule), summary = peakSummary(status, true)
      var hasAlert = !!(status.ruleChanged || status.ratesChanged || status.ratesUnreadable)
      var title = summary.label + ' · ' + summary.next + (status.ruleChanged ? ' · ' + t('peakRuleChangedShort') : '')
      // Closed, this clock sleeps until the next switch, so entry re-renders to
      // read a current countdown; the hover time in the key takes that fresh
      // text before the tooltip shows, then holds it while the open panel ticks.
      var titled = dismiss.titleProps(title, [status.isPeak, summary.label, hasAlert, hover[0]].join('|'))
      return React.createElement('span', { className: 'slp-quota-root slp-peak-foot', ref: dismiss.rootRef, onBlur: dismiss.onBlur },
        React.createElement('button', { type: 'button', className: 'dsh-sidebar-footer-action slp-peak-dot-btn', 'data-peak': peakTone(status), 'data-alert': hasAlert ? 'true' : undefined,
          title: titled.title, 'aria-label': title, 'aria-expanded': dismiss.open,
          onPointerEnter: function (event) { titled.onPointerEnter(event); hover[1](Date.now()) },
          onPointerLeave: titled.onPointerLeave,
          onClick: function (event) {
            var box = event.currentTarget.getBoundingClientRect(), height = window.innerHeight
            anchor[1](Number.isFinite(height) && box ? { left: Math.max(8, box.left), bottom: Math.max(8, height - box.top + 8) } : null)
            dismiss.setOpen(function (open) { return !open })
          } },
          React.createElement('span', { className: 'slp-peak-dot-lg', 'aria-hidden': true })),
        dismiss.open ? React.createElement(PeakPanel, { status: status, now: now, countdown: true, compact: true, className: 'slp-panel-fixed',
          style: anchor[0] ? { left: anchor[0].left + 'px', bottom: anchor[0].bottom + 'px' } : undefined }) : null)
    }
