    // ---------------- 头部 chip（session.header.actions） ----------------
    // The Host sizes this slot from its content (flex: 0 0 auto) inside a clipping
    // title cluster, so @container has no width to query here. Try each form from
    // fullest down and keep the first that clears the cluster's clip and fade.
    var FOLD_FADE_PX = 24
    function clipAncestor(node) {
      for (var parent = node.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        var overflow = getComputedStyle(parent).overflowX
        if (overflow === 'clip' || overflow === 'hidden') return parent
      }
      return null
    }
    function pickFoldLevel(apply, fits, maxLevel) {
      for (var level = 0; level < maxLevel; level++) {
        apply(level)
        if (fits()) return level
      }
      apply(maxLevel)
      return maxLevel
    }
    function ChipFold(props) {
      var ref = React.useRef(null)
      React.useLayoutEffect(function () {
        var root = ref.current, clip = root && clipAncestor(root)
        if (!clip || typeof ResizeObserver !== 'function') return
        function apply(level) {
          if (level) root.setAttribute('data-fold', String(level))
          else root.removeAttribute('data-fold')
        }
        function measure() {
          // Several subscriptions side by side need their names to stay readable.
          var maxLevel = root.querySelectorAll('.slp-quota-with-age').length > 1 ? 2 : 3
          pickFoldLevel(apply, function () { return root.getBoundingClientRect().right <= clip.getBoundingClientRect().right - FOLD_FADE_PX }, maxLevel)
        }
        measure()
        // Folding resizes the observed chip, so re-measure outside the observer
        // callback to avoid a "ResizeObserver loop" error on the page.
        var timer = null
        var observer = new ResizeObserver(function () {
          if (timer === null) timer = setTimeout(function () { timer = null; measure() }, 0)
        })
        observer.observe(clip)
        observer.observe(root)
        return function () { observer.disconnect(); if (timer !== null) clearTimeout(timer) }
      }, [])
      return React.createElement('span', { className: 'slp-fold', ref: ref }, props.children)
    }
    var CLAUDE_PROVIDER = { id: 'claude', label: SUBSCRIPTIONS.claude.name, noApiKey: true }
    function HeaderChip(props) {
      useLocaleRevision()
      var config = useConfigSnapshot()
      var anyEnabled = !!(config && config.enabled && (config.showQuota || config.showDeepseekPeak !== false))
      var visible = usePageVisible(anyEnabled)
      var stats = props.useProjection ? props.useProjection('sessionStats') : null
      var count = stats && typeof stats.steps === 'number' ? stats.steps : null
      var running = typeof props.useSessionStatus === 'function' ? props.useSessionStatus(function (statuses) {
        var status = sessionStatusOf(statuses, props.sessionId)
        return !!(status && status.running === true)
      }) : false
      // The native selection is the model the next request will use, known
      // before any request exists; the log lookup is only a fallback.
      var selection = props.useProjection ? props.useProjection('modelSelection') : null
      var selected = selection && (selection.next || selection.lastUsed)
      selected = selected && selected.provider ? { provider: selected.provider, model: selected.model } : null
      // Rises when a turn starts as well as when a step ends, so a new
      // session resolves its quota as the first step begins.
      var activity = (count || 0) * 2 + (running ? 1 : 0)
      var enabled = !!(anyEnabled && visible)
      var modelState = useSessionModel(props.sessionId, activity, enabled && !selected && (config.quotaAuto !== false || config.showDeepseekPeak !== false))
      if (!enabled) return null
      var model = selected || modelState.model
      if (selected) modelState = { status: 'resolved', model: selected }
      if (model) noteResetModel(model)
      var onStep = quotaRefreshOnStep(config)
      function makeResource(kind) { return { kind: kind, key: kind, onStep: onStep, cacheOnStep: true } }
      function sessionResource(resource) { resource.key += ':' + (props.sessionId || ''); return resource }
      var enabledKinds = enabledQuotaKinds(config)
      var quotaChip = null
      if (config.showQuota) {
        if (config.quotaShowAll) {
          var all = enabledKinds.map(makeResource).map(sessionResource)
          quotaChip = renderSubscriptionChips(all, config, activity, sessionResource({ kind: 'magpie', key: 'magpie:all', onStep: onStep, cacheOnStep: true }))
        } else if (config.quotaAuto === false) {
          if (quotaKindEnabled(config, 'opencode')) {
            quotaChip = React.createElement(QuotaChip, { resource: sessionResource(makeResource('opencode')), config: config, stepCount: activity })
          }
        } else if (modelState.status === 'resolved' && model) {
          var source = modelQuotaSource(model, config)
          if (source) {
            quotaChip = React.createElement(QuotaChip, {
              key: 'quota:' + (props.sessionId || '') + ':' + source.key,
              resource: sessionResource({ kind: source.kind, id: source.id, provider: source.provider,
                modelProvider: source.modelProvider, key: source.key, onStep: onStep, cacheOnStep: true }),
              config: config, stepCount: activity,
              subscriptionOnly: source.subscriptionOnly, quietAbsent: source.quietAbsent,
            })
          } else if (!primarySubscriptionKind(model) && looksLikeSubscription(model)) {
            // Only a subscription-looking model with no reader at all says "not
            // found"; a source that exists but is switched off shows nothing.
            // A new model gets a fresh 10 s status, not the previous one's remainder.
            quotaChip = quotaUnavailable(t('subscriptionNotFound'), null,
              'nf:' + String(model.provider || '') + '/' + String(model.model || ''))
          }
        }
      }
      // No matching source (or model still resolving): show nothing rather than a placeholder.
      if (config.showDeepseekPeak !== false && isDeepseekBilling(model)) return React.createElement('span', { className: 'slp-header-group' },
        quotaChip, React.createElement(DeepseekPeakChip, { countdown: config.deepseekPeakCountdown !== false }))
      return quotaChip
    }
    function QuotaChip(props) {
      var quota = useQuotaResource(props.resource, props.config, props.stepCount)
      useRetryClock(quota.retryAt)
      var panelOpen = React.useState(false)
      var now = useQuotaClock(!!quota.data, panelOpen[0] ? 1000 : QUOTA_CHIP_TICK_MS)
      var settled = !!(quota.data || quota.error)
      useResetAnchorSignal(settled)
      var kind = props.resource.kind
      // A model selects exactly one subscription. When its own source has no
      // usable credential or response, say so instead of carrying the chip over
      // to another enabled subscription (e.g. Codex for a Gemini model).
      // quietAbsent: having no such subscription is normal, so nothing shows until
      // there is data. A stopped Magpie says the same for a Magpie-only subscription.
      if (props.quietAbsent && !quota.data && (!quota.error || props.resource.kind === 'magpie' || QUOTA_ABSENT_ERRORS.indexOf(quota.error) !== -1)) return null
      if (props.subscriptionOnly && !quota.data && quota.error && QUOTA_ABSENT_ERRORS.indexOf(quota.error) !== -1) {
        return quotaUnavailable(t('subscriptionNotFound'), quotaReasonDetail(quota.error), 'nf:' + props.resource.key)
      }
      return React.createElement('span', { className: 'slp-quota-with-age', 'data-slp-quota-kind': kind,
        // Every quota chip can carry a reset drawer; '' when no feed matches it.
        'data-slp-reset-kind': resetKindOfName(kind === 'magpie' || kind === 'provider' ? props.resource.id : kind),
        'data-slp-quota-ready': settled ? 'true' : 'false' },
        React.createElement(QuotaLine, { kind: kind, onPanelOpen: panelOpen[1], provider: kind === 'claude' ? CLAUDE_PROVIDER : props.resource.provider, data: quota.data, error: quota.error, staleError: quota.staleError, retryExhausted: quota.retryExhausted,
          retryAt: quota.retryAt, retryAttempt: quota.retryAttempt,
          ttlMs: quotaTtlMs(props.config.cacheTtlMs), now: now, refreshing: quota.refreshing, refresh: quota.refresh,
          mode: props.config.quotaPercentMode === 'left' ? 'left' : 'used' }))
    }
    function renderSubscriptionChips(resources, config, stepCount, extras) {
      return React.createElement('span', { className: 'slp-header-group' },
        resources.map(function (resource) {
          return React.createElement(QuotaChip, { key: resource.key, resource: resource, config: config, stepCount: stepCount, quietAbsent: resource.kind === 'claude' })
        }),
        React.createElement(MagpieExtraChips, { key: 'magpie-extras', resource: extras, config: config, stepCount: stepCount }))
    }
    // Everything else in this user's Magpie. No dedicated reader, so no name list:
    // only the subscriptions with their own chips above are left out.
    var DEDICATED_SUBSCRIPTION_RE = new RegExp('^(?:' + QUOTA_SUBSCRIPTION_KINDS.join('|') + '|anthropic)')
    function MagpieExtraChips(props) {
      var quota = useQuotaResource(props.resource, props.config, props.stepCount)
      var list = quota.data && Array.isArray(quota.data.subscriptions) ? quota.data.subscriptions : []
      return list.filter(function (item) { return item && !DEDICATED_SUBSCRIPTION_RE.test(String(item.id)) }).map(function (item) {
        return React.createElement(MagpieExtraChip, { key: item.id, item: item, quota: quota, config: props.config })
      })
    }
    function MagpieExtraChip(props) {
      var item = props.item, quota = props.quota
      var panelOpen = React.useState(false)
      var now = useQuotaClock(true, panelOpen[0] ? 1000 : QUOTA_CHIP_TICK_MS)
      useResetAnchorSignal(true)
      return React.createElement('span', { className: 'slp-quota-with-age', 'data-slp-quota-kind': String(item.id || 'magpie'),
        'data-slp-reset-kind': resetKindOfName(item.id), 'data-slp-quota-ready': 'true' },
        React.createElement(QuotaLine, { onPanelOpen: panelOpen[1], provider: { id: item.id, label: item.label, noApiKey: true },
          data: Object.assign({}, item, { fetchedAt: quota.data.fetchedAt, source: quota.data.source }),
          ttlMs: quotaTtlMs(props.config.cacheTtlMs), now: now, refresh: quota.refresh,
          mode: props.config.quotaPercentMode === 'left' ? 'left' : 'used' }))
    }

    // ---------------- 订阅额度重置提醒（AIHOT） ----------------
    // Provider-wide resets announced by official accounts, not the user's own
    // rolling windows. The Host reads the feed (10 min, ETag) and picks what is
    // relevant now; this side holds one shared list. Two views read it: a drawer
    // that slides out of a header chip, and a box in every details panel.
    // "Got it" stops the drawer; the panels keep the notice. RESET_KINDS,
    // RESET_AUTO_KINDS and the names come from
    // SUBSCRIPTIONS above, so the reset feed and the chips cannot disagree.
    var RESET_POLL_MS = 10 * 60000
    var RESET_MIN_POLL_MS = 60000
    var RESET_LEAVE_MS = 200
    // The drawer may grow past its chip to keep the sentence on one line, up
    // to this many times the chip's width; beyond that it wraps.
    var RESET_STRETCH = 1.5
    // Chips announce themselves (mount, data arrives, unmount) so a waiting
    // drawer and an open one react to the header instead of polling or timing it.
    var resetAnchorStore = { revision: 0, listeners: [], pending: false }
    function noteResetAnchors() {
      if (resetAnchorStore.pending) return
      resetAnchorStore.pending = true
      // After the commit, so the DOM already shows the change.
      setTimeout(function () {
        resetAnchorStore.pending = false
        resetAnchorStore.revision++
        resetAnchorStore.listeners.slice().forEach(function (fn) { fn(resetAnchorStore.revision) })
      }, 0)
    }
    function useResetAnchorSignal(dep) {
      React.useEffect(function () { noteResetAnchors(); return noteResetAnchors }, [dep])
    }
    // The page has finished loading: the load event, web fonts, then one idle
    // moment so the session content renders first. Events, not a fixed delay.
    var resetPageReady = null
    function whenResetPageReady() {
      if (resetPageReady) return resetPageReady
      resetPageReady = new Promise(function (resolve) {
        if (document.readyState === 'complete') resolve()
        else window.addEventListener('load', function () { resolve() }, { once: true })
      }).then(function () {
        return document.fonts && document.fonts.ready ? document.fonts.ready.catch(function () {}) : null
      }).then(function () {
        return new Promise(function (resolve) {
          if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(function () { resolve() }, { timeout: 1500 })
          else setTimeout(resolve, 0)
        })
      })
      return resetPageReady
    }
    function useResetPageReady() {
      var pair = React.useState(false)
      React.useEffect(function () {
        var alive = true
        whenResetPageReady().then(function () { if (alive) pair[1](true) })
        return function () { alive = false }
      }, [])
      return pair[0]
    }
    function useResetAnchorRevision() {
      var pair = React.useState(resetAnchorStore.revision)
      React.useEffect(function () {
        var listener = pair[1]
        resetAnchorStore.listeners.push(listener)
        return function () { resetAnchorStore.listeners = resetAnchorStore.listeners.filter(function (fn) { return fn !== listener }) }
      }, [])
      return pair[0]
    }
    // A chip's subscription for reset purposes, by kind or by Magpie/provider id.
    // Only feed kinds qualify: an OpenCode chip stays unanchorable (`''`), and
    // the shared alias table makes `agy-cli` the same Antigravity subscription.
    function resetKindOfName(name) {
      var s = String(name || '').toLowerCase()
      for (var i = 0; i < RESET_KINDS.length; i++) {
        if (SUBSCRIPTIONS[RESET_KINDS[i]].alias.test(s)) return RESET_KINDS[i]
      }
      return ''
    }
    var RESET_ACK_KEY = 'statusline-plus:reset-ack'
    // One reset event is one notice, even while AIHOT refines it from announced
    // to confirmed: the subscription and event id identify it. The drawer and
    // "Got it" follow the event, so a confirmation never slides out again.
    function resetNoticeKey(notice) { return notice.kind + '|' + notice.id }
    var resetAckMemory = []
    function resetAcks() {
      try {
        var list = JSON.parse(window.localStorage.getItem(RESET_ACK_KEY) || '[]')
        return Array.isArray(list) ? list.filter(function (item) { return typeof item === 'string' }) : []
      } catch (e) { return resetAckMemory }
    }
    function ackResetNotice(notice) {
      var key = resetNoticeKey(notice)
      resetAckMemory = resetAcks().filter(function (item) { return item !== key }).concat([key]).slice(-64)
      try { window.localStorage.setItem(RESET_ACK_KEY, JSON.stringify(resetAckMemory)) } catch (e) { /* memory only */ }
    }
    // Unacknowledged notices slide out once per page, never on every poll or
    // session switch. The open drawer belongs to the session view it slid out
    // of, so leaving that view closes it.
    var resetShownThisPage = {}
    var resetViewSession = null
    var resetViewRevision = 0
    var resetViewListeners = []
    // The Host names a session bare or `session-` prefixed; both are one view.
    function resetViewKey(sessionId) {
      return sessionId ? String(sessionId).replace(/^session-/, '') : ''
    }
    function notifyResetView() {
      resetViewRevision++
      resetViewListeners.slice().forEach(function (fn) { fn(resetViewRevision) })
    }
    function enterResetView(sessionId) {
      var key = resetViewKey(sessionId)
      if (!key || key === resetViewSession) return
      var first = resetViewSession === null
      resetViewSession = key
      // The first session on the page is not a switch: a drawer that slid out
      // before the header mounted must stay.
      if (first) return
      notifyResetView()
    }
    function leaveResetView(sessionId) {
      var key = resetViewKey(sessionId)
      if (!key || key !== resetViewSession) return
      resetViewSession = null
      notifyResetView()
    }
    function useResetViewRevision() {
      var pair = React.useState(resetViewRevision)
      React.useEffect(function () {
        var listener = pair[1]
        resetViewListeners.push(listener)
        return function () { resetViewListeners = resetViewListeners.filter(function (fn) { return fn !== listener }) }
      }, [])
      return pair[0]
    }

    // The one shared list. The Host already filtered it to the 24 h windows.
    // The signature is the content, not just the event key: an announcement keeps
    // its id while AIHOT refines its time or scope.
    var resetStore = { notices: [], signature: '', listeners: [] }
    function publishResetNotices(list) {
      var signature = JSON.stringify(list)
      if (signature === resetStore.signature) return
      resetStore.notices = list
      resetStore.signature = signature
      resetStore.listeners.slice().forEach(function (fn) { fn(list) })
    }
    function useResetNotices() {
      var pair = React.useState(resetStore.notices)
      React.useEffect(function () {
        var listener = pair[1]
        resetStore.listeners.push(listener)
        listener(resetStore.notices)
        return function () { resetStore.listeners = resetStore.listeners.filter(function (fn) { return fn !== listener }) }
      }, [])
      return pair[0]
    }

    // Models the header has resolved in this page, so auto mode works even
    // where the Host's model catalog is unreachable.
    var resetModelKinds = {}
    // Set by the polling host: a subscription found only now is asked about now,
    // not at the next 10-minute poll.
    var resetPollNow = null
    function noteResetModel(model) {
      var kind = primarySubscriptionKind(model)
      if (!kind || RESET_AUTO_KINDS.indexOf(kind) === -1 || resetModelKinds[kind]) return
      resetModelKinds[kind] = true
      if (resetPollNow) setTimeout(resetPollNow, 0)
    }
    // The Host's catalog is the model list the picker shows, read through its
    // public remote API and kept for one poll interval.
    var resetCatalog = { kinds: null, loadedAt: 0, inflight: null }
    // DSH 0.3 moved the catalog from `remote.session.modelCatalog()` to
    // `remote.models.catalog()`; accept both so auto mode keeps working on
    // older and newer Hosts.
    function modelCatalogReader(ctx) {
      var source = ctx || CTX
      try {
        var remote = source && typeof source.get === 'function' ? source.get('remote') : null
        if (remote && remote.models && typeof remote.models.catalog === 'function') {
          return function () { return remote.models.catalog() }
        }
      } catch (e) { /* not provided */ }
      try {
        var models = source && typeof source.get === 'function'
          ? source.get('remote:models') || source.get('remote.models') : null
        if (models && typeof models.catalog === 'function') return function () { return models.catalog() }
      } catch (e) { /* not provided */ }
      try {
        var direct = source && typeof source.get === 'function'
          ? source.get('remote:session') || source.get('remote.session') : null
        if (direct && typeof direct.modelCatalog === 'function') return function () { return direct.modelCatalog() }
      } catch (e) { /* not provided */ }
      try {
        var legacy = source && typeof source.get === 'function' ? source.get('remote') : null
        if (legacy && legacy.session && typeof legacy.session.modelCatalog === 'function') {
          return function () { return legacy.session.modelCatalog() }
        }
      } catch (e) { /* not provided */ }
      return null
    }
    function resetKindsFromCatalog(result) {
      var value = result && result.ok === true ? result.value : result && Array.isArray(result.groups) ? result : null
      if (!value || !Array.isArray(value.groups)) return null
      var found = {}
      value.groups.forEach(function (group) {
        (group && Array.isArray(group.models) ? group.models : []).forEach(function (model) {
          var kind = primarySubscriptionKind({ provider: group.id, model: model && model.id })
          if (kind) found[kind] = true
        })
      })
      return RESET_AUTO_KINDS.filter(function (kind) { return found[kind] })
    }
    function catalogResetKinds() {
      if (resetCatalog.kinds && Date.now() - resetCatalog.loadedAt < RESET_POLL_MS) return Promise.resolve(resetCatalog.kinds)
      if (resetCatalog.inflight) return resetCatalog.inflight
      var read = modelCatalogReader()
      if (!read) return Promise.resolve(resetCatalog.kinds || [])
      resetCatalog.inflight = Promise.resolve().then(read).then(function (result) {
        var kinds = resetKindsFromCatalog(result)
        if (kinds === null) return resetCatalog.kinds || []
        resetCatalog.kinds = kinds
        resetCatalog.loadedAt = Date.now()
        return resetCatalog.kinds
      }).catch(function () { return resetCatalog.kinds || [] }).then(function (kinds) {
        resetCatalog.inflight = null
        return kinds
      })
      return resetCatalog.inflight
    }
    // auto: the subscriptions found among the models, plus Grok when ticked.
    // on: exactly the ticked ones. off: none, and nothing is requested.
    function resetAlertKinds(config) {
      var mode = config && config.enabled !== false ? config.resetAlerts || 'on' : 'off'
      if (mode === 'off') return Promise.resolve([])
      var picked = Array.isArray(config.resetAlertKinds) ? config.resetAlertKinds : RESET_AUTO_KINDS
      if (mode === 'on') return Promise.resolve(RESET_KINDS.filter(function (kind) { return picked.indexOf(kind) !== -1 }))
      return catalogResetKinds().then(function (kinds) {
        return RESET_KINDS.filter(function (kind) {
          return kind === 'grok' ? picked.indexOf('grok') !== -1 : kinds.indexOf(kind) !== -1 || resetModelKinds[kind]
        })
      })
    }
    function apiResetNotices(kinds) {
      return fetch('/statusline/api/reset-notices?kinds=' + encodeURIComponent(kinds.join(',')))
        .then(function (response) { return response.json() })
        .catch(function () { return { ok: false, error: 'network' } })
    }
    // Several slots mount the host (sidebar footer, every session header); only
    // the oldest live one polls and renders, so a page shows one drawer.
    var resetHosts = [], resetHostSeq = 0, resetHostListeners = []
    function useResetLeader() {
      var idRef = React.useRef(0)
      if (!idRef.current) idRef.current = ++resetHostSeq
      var pair = React.useState(false)
      React.useEffect(function () {
        var id = idRef.current
        function sync() { pair[1](resetHosts[0] === id) }
        resetHosts.push(id)
        resetHostListeners.push(sync)
        resetHostListeners.slice().forEach(function (fn) { fn() })
        return function () {
          resetHosts = resetHosts.filter(function (item) { return item !== id })
          resetHostListeners = resetHostListeners.filter(function (fn) { return fn !== sync })
          resetHostListeners.slice().forEach(function (fn) { fn() })
        }
      }, [])
      return pair[0]
    }
    // One open drawer at a time, and a chip click retracts it. The drawer's own
    // exit animation is what "retract" means, so the chip asks the mounted drawer
    // to leave instead of unmounting it from the host: a sudden disappearance read
    // as a glitch next to the panel sliding in.
    var resetDrawerClose = null
    function closeResetDrawer() {
      if (typeof resetDrawerClose === 'function') resetDrawerClose()
    }
    function ResetNoticeHost(props) {
      var sessionId = props && props.sessionId
      React.useEffect(function () {
        enterResetView(sessionId)
        return function () { leaveResetView(sessionId) }
      }, [sessionId])
      var config = useConfigSnapshot()
      var leader = useResetLeader()
      var active = !!(leader && config && config.enabled !== false && (config.resetAlerts || 'on') !== 'off')
      var visible = usePageVisible(active)
      var notices = useResetNotices()
      var showing = React.useState(null)
      // The drawer belongs to the session view it slid out of. A switch closes
      // it, and its notices stay marked as shown, so the new session does not
      // get the same drawer again.
      var view = useResetViewRevision()
      var viewRef = React.useRef(view)
      React.useEffect(function () {
        if (view === viewRef.current) return
        viewRef.current = view
        showing[1](null)
      }, [view])
      var configRef = React.useRef(config)
      configRef.current = config
      var modeKey = config ? [config.resetAlerts || 'on', (config.resetAlertKinds || []).join(',')].join('|') : ''
      React.useEffect(function () {
        if (!leader) return undefined
        if (!active) { publishResetNotices([]); return undefined }
        if (!visible) return undefined
        var alive = true, timer = 0, seq = 0
        // Ask again just after the Host's own next read of the feed, so a
        // change shows within one interval rather than two stacked ones.
        function schedule(result) {
          clearTimeout(timer)
          var data = result && result.ok === true ? result.data : null
          var wait = data && typeof data.nextCheckAt === 'number' && typeof result.serverNow === 'number'
            ? data.nextCheckAt - result.serverNow + 2000 : RESET_POLL_MS
          timer = setTimeout(poll, Math.min(RESET_POLL_MS + 2000, Math.max(RESET_MIN_POLL_MS, wait)))
        }
        function poll() {
          var id = ++seq
          resetAlertKinds(configRef.current).then(function (kinds) {
            if (!alive || id !== seq) return null
            if (!kinds.length) { publishResetNotices([]); return null }
            return apiResetNotices(kinds)
          }).then(function (result) {
            if (!alive || id !== seq) return
            if (result && result.ok === true && result.data && Array.isArray(result.data.notices)) {
              publishResetNotices(result.data.notices.filter(function (notice) { return notice && typeof notice.id === 'string' && SUBSCRIPTIONS[notice.kind] && SUBSCRIPTIONS[notice.kind].reset }))
            }
            schedule(result)
          })
        }
        var pollNow = function () { if (alive) { clearTimeout(timer); poll() } }
        resetPollNow = pollNow
        poll()
        return function () {
          alive = false
          clearTimeout(timer)
          if (resetPollNow === pollNow) resetPollNow = null
        }
      }, [leader, active, visible, modeKey])
      // The next drawer: every notice not acknowledged and not yet shown on this
      // page, together in one drawer (one line each, one "Got it"), once a
      // header chip can carry it. Until then it waits for chips to announce
      // themselves; the details panels list the notices meanwhile.
      var anchors = useResetAnchorRevision()
      var pageReady = useResetPageReady()
      React.useEffect(function () {
        if (!active || !visible || !pageReady || showing[0]) return
        var acks = resetAcks()
        var pending = notices.filter(function (notice) {
          var key = resetNoticeKey(notice)
          return !resetShownThisPage[key] && acks.indexOf(key) === -1
        })
        if (!pending.length || !resetAnchor(resetKindsOf(pending))) return
        pending.forEach(function (notice) { resetShownThisPage[resetNoticeKey(notice)] = true })
        showing[1](pending)
      }, [active, visible, pageReady, notices, showing[0], anchors])
      if (!active || !showing[0]) return null
      var group = showing[0]
      return React.createElement(ResetDrawer, {
        key: group.map(resetNoticeKey).join(','), notices: group,
        seconds: typeof config.resetAlertSeconds === 'number' ? config.resetAlertSeconds : 5,
        onAck: function () { group.forEach(ackResetNotice) },
        onDone: function () { showing[1](null) },
      })
    }
    function pad2(n) { return (n < 10 ? '0' : '') + n }
    function resetClock(ms) {
      var date = new Date(ms)
      return pad2(date.getHours()) + ':' + pad2(date.getMinutes())
    }
    // "今天 13:35" / "明天 09:00" / "11/24 13:35", in the viewer's time zone.
    function resetDay(ms) {
      var day = new Date(ms), today = new Date()
      var diff = Math.round((new Date(day.getFullYear(), day.getMonth(), day.getDate()) - new Date(today.getFullYear(), today.getMonth(), today.getDate())) / 86400000)
      if (diff === 0) return t('resetToday')
      if (diff === 1) return t('resetTomorrow')
      if (diff === -1) return t('resetYesterday')
      return (day.getMonth() + 1) + '/' + day.getDate()
    }
    function resetTime(ms) { return resetDay(ms) + ' ' + resetClock(ms) }
    // One sentence a user can read without knowing the feed: the subscription
    // in its colour, the time phrase in bold, then the action.
    // "Codex 已于今天 09:23 重置额度", "Codex 预计明天 18:00 前重置额度".
    // `brief` (the drawer) leaves the estimate note to the panel and the tooltip.
    function resetSentenceParts(notice, brief) {
      var credit = notice.type === 'reset_credit'
      var when, note = '', key
      if (notice.phase === 'confirmed') {
        when = tf('resetDoneAt', { time: resetTime(notice.at) })
        key = credit ? 'resetCreditDone' : 'resetDirectDone'
      } else {
        var w = notice.window
        key = credit ? 'resetCreditSoon' : 'resetDirectSoon'
        if (!w) when = t('resetTimeUnknown')
        else {
          var sameDay = new Date(w.from).toDateString() === new Date(w.through).toDateString()
          var range = w.from === w.through ? resetTime(w.from) : resetTime(w.from) + '–' + (sameDay ? resetClock(w.through) : resetTime(w.through))
          if (w.precision === 'estimate') { when = tf('resetEstimate', { time: range }); note = t('resetEstimateNote') }
          else if (w.precision === 'approximate') when = tf('resetAbout', { time: resetTime(w.from) })
          else if (w.precision === 'deadline') when = tf('resetBefore', { time: resetTime(w.through) })
          // A date-only promise is a Beijing calendar day.
          else if (w.precision === 'date') { var bj = new Date(w.from + 8 * 3600000); when = tf('resetOnDate', { time: (bj.getUTCMonth() + 1) + '/' + bj.getUTCDate() }) }
          else when = tf('resetAt', { time: range })
        }
      }
      return { template: t(key), name: SUBSCRIPTIONS[notice.kind] ? (SUBSCRIPTIONS[notice.kind].sentence || SUBSCRIPTIONS[notice.kind].name) : notice.kind, when: when, note: brief ? '' : note }
    }
    function resetSentence(notice, brief) {
      var parts = resetSentenceParts(notice, brief)
      return parts.template.split('{name}').join(parts.name).split('{when}').join(parts.when) + parts.note
    }
    function resetSentenceNodes(notice, brief) {
      var parts = resetSentenceParts(notice, brief), out = []
      parts.template.split(/(\{name\}|\{when\})/).forEach(function (piece, i) {
        if (piece === '{name}') out.push(React.createElement('span', { key: i, className: 'slp-reset-name', style: { color: planColor(notice.kind) } }, parts.name))
        else if (piece === '{when}') out.push(React.createElement('b', { key: i, className: 'slp-reset-time' }, parts.when))
        else if (piece) out.push(piece)
      })
      if (parts.note) out.push(parts.note)
      return out
    }
    // Every details panel: one rounded box, one flowing line per notice (own
    // subscription first), acknowledged or not. The sentence is the AIHOT link;
    // only the original post keeps a word of its own. Nothing current, no box.
    function ResetPanelSection(props) {
      var own = props.kind
      var notices = useResetNotices().slice().sort(function (a, b) { return (a.kind === own ? 0 : 1) - (b.kind === own ? 0 : 1) })
      if (!notices.length) return null
      return React.createElement('div', { className: 'slp-reset-section', role: 'group', 'aria-label': t('resetSectionTitle'), 'data-reset-section': own || 'all' },
        notices.map(function (notice) {
          var sentence = resetSentenceNodes(notice)
          return React.createElement('p', { key: resetNoticeKey(notice), className: 'slp-reset-line', 'data-notice': notice.phase, 'data-kind': notice.kind },
            React.createElement('span', { className: 'slp-reset-main' },
              notice.url
                ? React.createElement('a', { className: 'slp-reset-text slp-reset-src', href: notice.url, target: '_blank', rel: 'noopener noreferrer', title: t('resetSourceTitle') },
                    sentence, React.createElement('span', { className: 'slp-reset-arrow', 'aria-hidden': true }, ' ↗'))
                : React.createElement('span', { className: 'slp-reset-text' }, sentence),
              notice.scope ? React.createElement('span', { className: 'slp-reset-scope' }, ' · ' + notice.scope) : null),
            notice.postUrl ? React.createElement('a', { className: 'slp-reset-link', href: notice.postUrl, target: '_blank', rel: 'noopener noreferrer' }, t('resetPost')) : null)
        }))
    }
    // The chip a drawer slides out of: the notice's own subscription when it is
    // in the header (waiting while it loads), otherwise whichever subscription
    // chip the header shows, "Subscription not found" included, then the
    // DeepSeek peak chip. No chip, no drawer: the details panels still list it.
    function resetKindsOf(notices) {
      var kinds = []
      notices.forEach(function (notice) { if (kinds.indexOf(notice.kind) === -1) kinds.push(notice.kind) })
      return kinds
    }
    // `kinds`: the drawer's subscriptions; a chip of any of them is its own.
    function resetAnchor(kinds) {
      var nodes = document.querySelectorAll('[data-slp-reset-kind]')
      var own = null, other = null, last = null
      for (var i = 0; i < nodes.length; i++) {
        var rect = nodes[i].getBoundingClientRect()
        if (!(rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < window.innerHeight / 2)) continue
        var ready = nodes[i].getAttribute('data-slp-quota-ready') === 'true'
        if (kinds.indexOf(nodes[i].getAttribute('data-slp-reset-kind')) !== -1) { if (!own || ready) own = nodes[i] }
        else if (ready && nodes[i].hasAttribute('data-slp-reset-last')) last = last || nodes[i]
        else if (ready && !other) other = nodes[i]
      }
      if (own) return own.getAttribute('data-slp-quota-ready') === 'true' ? own : null
      return other || last
    }
    // A drawer, not a floating card: a clipped frame sits on the chip's bottom
    // edge and the sheet slides down out of it. Never shown without a chip.
    function ResetDrawer(props) {
      useLocaleRevision()
      var notices = props.notices
      var kinds = resetKindsOf(notices)
      var kindsKey = kinds.join(',')
      var noticesKey = notices.map(function (notice) { return resetNoticeKey(notice) + ':' + notice.phase }).join(',')
      var phase = React.useState('in')
      var pausedState = React.useState(false)
      var place = React.useState(null)
      var paused = React.useRef(false)
      var remaining = React.useRef(Math.max(3, props.seconds) * 1000)
      var startedAt = React.useRef(0)
      var timer = React.useRef(0)
      var boxRef = React.useRef(null)
      var watch = React.useRef(null)
      var onDone = props.onDone
      // Placement follows events, not frames: the chip resizing, its header
      // reflowing, the window resizing, scrolling, or a chip coming or going.
      // The frame has 6px side padding for the shadow. The sheet starts at the
      // chip's left edge, is at least as wide as the chip and at most
      // RESET_STRETCH times it (within the window). If the chip leaves the
      // header (a faded "not found"), the drawer moves to another or collapses.
      var anchors = useResetAnchorRevision()
      React.useLayoutEffect(function () {
        var anchor = null, observer = null
        function measure() {
          if (!anchor || !anchor.isConnected) anchor = resetAnchor(kinds)
          var rect = anchor ? anchor.getBoundingClientRect() : null
          if (!rect || !(rect.width > 0)) { leave(); return }
          var width = Math.round(rect.width), room = (document.documentElement.clientWidth || window.innerWidth) - Math.round(rect.left) - 8
          var next = { top: rect.bottom + 2, left: Math.round(rect.left) - 6, width: width, cap: Math.max(width, Math.floor(Math.min(width * RESET_STRETCH, room))) }
          place[1](function (current) {
            return current && current.top === next.top && current.left === next.left && current.width === next.width && current.cap === next.cap ? current : next
          })
        }
        measure()
        if (typeof ResizeObserver === 'function') {
          observer = new ResizeObserver(measure)
          if (anchor) { observer.observe(anchor); if (anchor.parentElement) observer.observe(anchor.parentElement) }
        }
        window.addEventListener('resize', measure)
        window.addEventListener('scroll', measure, true)
        return function () {
          if (observer) observer.disconnect()
          window.removeEventListener('resize', measure)
          window.removeEventListener('scroll', measure, true)
        }
      }, [kindsKey, anchors])
      // One line when the sentence and "Got it" fit in the cap. Otherwise only
      // the button moves to a second line; the sentence wraps only when it
      // alone is wider than the cap. A wrapped sheet would keep the full cap
      // width, so it is shrunk to its widest line.
      var where = place[0]
      React.useLayoutEffect(function () {
        var box = boxRef.current, sheet = box && box.querySelector('.slp-reset-sheet')
        if (!sheet || !where) return
        sheet.style.width = ''
        var texts = sheet.querySelectorAll('.slp-reset-text'), ack = sheet.querySelector('.slp-reset-ack')
        var last = texts[texts.length - 1]
        if (!last || !ack || ack.getBoundingClientRect().top < last.getBoundingClientRect().bottom - 4) return
        // The text's own line boxes, not the paragraph (which spans the float).
        var left = sheet.getBoundingClientRect().left, right = 0, range = document.createRange()
        for (var n = 0; n < texts.length; n++) {
          range.selectNodeContents(texts[n])
          var rects = range.getClientRects()
          for (var i = 0; i < rects.length; i++) right = Math.max(right, rects[i].right)
        }
        var pad = parseFloat(getComputedStyle(sheet).paddingRight) || 0
        sheet.style.width = Math.max(where.width, Math.ceil(right - left + pad)) + 'px'
      }, [where, noticesKey, currentLang()])
      function unwatch() {
        if (!watch.current) return
        document.removeEventListener('pointermove', watch.current, true)
        window.removeEventListener('blur', watch.current)
        watch.current = null
      }
      var left = React.useRef(false)
      function leave() {
        if (left.current) return
        left.current = true
        clearTimeout(timer.current)
        unwatch()
        pausedState[1](false)
        phase[1]('out')
        // Unmounted when the exit animation ends, not by a timer started before
        // it: a timer can remove the sheet a frame or two early, which reads as
        // a jump. The timer only backs up a missed animationend.
        timer.current = setTimeout(onDone, reducedMotion() ? 0 : RESET_LEAVE_MS + 120)
      }
      function exited(event) {
        if (event.animationName !== 'slp-drawer-out' || !left.current) return
        clearTimeout(timer.current)
        onDone()
      }
      function run() {
        if (left.current) return
        clearTimeout(timer.current)
        startedAt.current = Date.now()
        timer.current = setTimeout(leave, remaining.current)
      }
      React.useEffect(function () {
        run()
        return function () { clearTimeout(timer.current); unwatch() }
      }, [])
      // A header chip retracts the drawer when it is clicked (the chip's details
      // panel would otherwise open underneath it). Same exit as the timer and
      // "Got it": the sheet slides back up, then the host unmounts it.
      React.useEffect(function () {
        resetDrawerClose = leave
        return function () { if (resetDrawerClose === leave) resetDrawerClose = null }
      }, [])
      // Reading pauses the countdown; leaving resumes it with what was left.
      // pointerleave alone is not enough: it never fires when the pointer leaves
      // the window, or when the drawer moves from under a still pointer. While
      // paused, a move outside it or the window losing focus resumes it too.
      function pause() {
        if (paused.current || phase[0] === 'out') return
        paused.current = true
        pausedState[1](true)
        clearTimeout(timer.current)
        remaining.current = Math.max(1500, remaining.current - (Date.now() - startedAt.current))
        watch.current = function (event) {
          var box = boxRef.current
          if (event.type === 'blur' || !box || !box.contains(event.target)) resume(event)
        }
        document.addEventListener('pointermove', watch.current, true)
        window.addEventListener('blur', watch.current)
      }
      function resume(event) {
        if (!paused.current || phase[0] === 'out') return
        if (event && event.type === 'blur' && event.target !== window && boxRef.current && boxRef.current.contains(event.relatedTarget)) return
        // Keyboard focus inside holds the drawer until it moves out.
        if (event && event.type === 'pointermove' && boxRef.current && boxRef.current.contains(document.activeElement)) return
        unwatch()
        paused.current = false
        pausedState[1](false)
        run()
      }
      var style = where ? { top: where.top + 'px', left: where.left + 'px', width: (where.cap + 12) + 'px' } : { visibility: 'hidden', top: 0, left: 0 }
      return ReactDOM.createPortal(React.createElement('div', {
        ref: boxRef, className: 'slp-reset-drawer', role: 'status', 'aria-live': 'polite',
        'data-phase': phase[0], 'data-paused': pausedState[0] ? 'true' : undefined, 'data-kind': kindsKey, 'data-count': notices.length, 'data-notice-id': notices.map(function (notice) { return notice.id }).join(','),
        style: style, onPointerEnter: pause, onPointerLeave: resume, onFocus: pause, onBlur: resume, onAnimationEnd: exited,
        onKeyDown: function (event) {
          if (event.key === 'Escape' || event.key === 'Esc') {
            event.preventDefault()
            event.stopPropagation()
            leave()
          }
        },
      },
        // The Host's menu material: the same translucent fill, blur and edge as
        // the details panel, in both themes.
        React.createElement('div', { className: 'slp-reset-sheet', 'data-menu-material': 'translucent', style: where ? { minWidth: where.width + 'px' } : undefined },
          // One line per notice, then one "Got it" for all of them, floating
          // right on the last line when there is room (see the width effect).
          React.createElement('p', { className: 'slp-reset-line slp-reset-row' },
            notices.map(function (notice, index) {
              var title = [resetSentence(notice), notice.scope, notice.url ? t('resetSourceTitle') : ''].filter(Boolean).join(' · ')
              // The sentence is the source link: no separate "AIHOT" word to wrap.
              return [index ? React.createElement('br', { key: 'br' + index }) : null,
                notice.url
                  ? React.createElement('a', { key: resetNoticeKey(notice), className: 'slp-reset-text slp-reset-src', href: notice.url, target: '_blank', rel: 'noopener noreferrer', title: title, 'data-notice': notice.phase },
                      resetSentenceNodes(notice, true), React.createElement('span', { className: 'slp-reset-arrow', 'aria-hidden': true }, '\u00a0↗'))
                  : React.createElement('span', { key: resetNoticeKey(notice), className: 'slp-reset-text', title: title, 'data-notice': notice.phase }, resetSentenceNodes(notice, true))]
            }),
            React.createElement('button', { type: 'button', className: 'slp-reset-ack', title: t('resetAckHint'),
              onClick: function () { props.onAck(); leave() } }, t('resetAck'))))), document.body)
    }
