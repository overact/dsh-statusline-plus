    // ---------------- 小组件 ----------------
    // A native tooltip whose text changes while shown is hidden and redrawn, so
    // a ticking countdown made it blink. While hovered, keep the text until
    // `key` (the state, never the clock) changes: a new fetch, an error or a
    // peak switch still shows at once. The next hover reads it fresh. `slot`
    // names the element when one component has several tooltips.
    function useHeldTitle() {
      var hoverTitle = React.useRef({})
      return function titleProps(live, key, slot) {
        slot = slot || 'trigger'
        var held = hoverTitle.current[slot]
        if (held && held.key !== key) held = hoverTitle.current[slot] = { key: key, text: live }
        return { title: held ? held.text : live,
          onPointerEnter: function () { hoverTitle.current[slot] = { key: key, text: live } },
          onPointerLeave: function () { delete hoverTitle.current[slot] } }
      }
    }
    function useDismissiblePanel() {
      var pair = React.useState(false)
      var open = pair[0]
      var setOpen = pair[1]
      var rootRef = React.useRef(null)
      var panelRef = React.useRef(null)
      function inside(node) {
        return [rootRef.current, panelRef.current].some(function (part) { return part && typeof part.contains === 'function' && part.contains(node) })
      }

      React.useEffect(function () {
        if (!open) return undefined
        // Keep details inside the viewport and the conversation's scroll
        // container. Only an open panel measures layout, on mount/resize.
        var clippedParents = [], scrollers = []
        // Edge fade on a scrolling body: only the edges with hidden content fade.
        function fadeEdges() {
          scrollers.forEach(function (node) {
            var top = node.scrollTop > 2, bottom = node.scrollTop + node.clientHeight < node.scrollHeight - 2
            var fade = top && bottom ? 'both' : top ? 'top' : bottom ? 'bottom' : null
            if (fade) { if (node.getAttribute('data-fade') !== fade) node.setAttribute('data-fade', fade) } else if (node.hasAttribute('data-fade')) node.removeAttribute('data-fade')
          })
        }
        function trackScrollers() {
          var root = panelRef.current || rootRef.current
          var found = root && typeof root.querySelectorAll === 'function' ? Array.from(root.querySelectorAll('.slp-panel-scroll')) : []
          found.forEach(function (node) {
            if (scrollers.indexOf(node) !== -1) return
            scrollers.push(node)
            node.addEventListener('scroll', fadeEdges, { passive: true })
            if (resize) resize.observe(node)
          })
          fadeEdges()
        }
        function fitPanel() {
          trackScrollers()
          var root = rootRef.current
          var panel = root && typeof root.querySelector === 'function' && root.querySelector('.slp-panel')
          if (!panel || typeof panel.getBoundingClientRect !== 'function') return
          // A fixed panel (the footer peak popover) already owns its placement
          // and a design max-width; fitting it to the viewport would replace
          // that cap with a wider one and let a long status line stretch it.
          if (typeof getComputedStyle === 'function' && getComputedStyle(panel).position === 'fixed') return
          var left = 12, right = document.documentElement.clientWidth - 12
          if (typeof getComputedStyle === 'function') {
            for (var parent = root.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
              if (!/^(auto|scroll|hidden|clip)$/.test(getComputedStyle(parent).overflowX)) continue
              if (clippedParents.indexOf(parent) === -1) clippedParents.push(parent)
              var bounds = parent.getBoundingClientRect()
              if (bounds.width <= 0) continue
              left = Math.max(left, bounds.left + 12)
              right = Math.min(right, bounds.right - 12)
            }
          }
          panel.style.maxWidth = Math.max(0, right - left) + 'px'
          panel.style.right = ''
          var box = panel.getBoundingClientRect()
          // The opening animation scales around the center; fit its final size.
          var inset = ((panel.offsetWidth || box.width) - box.width) / 2
          var shift = box.right + inset > right ? box.right + inset - right : box.left - inset < left ? box.left - inset - left : 0
          panel.style.right = shift + 'px'
        }
        var resize = typeof ResizeObserver === 'function' ? new ResizeObserver(fitPanel) : null
        fitPanel()
        if (resize && rootRef.current) {
          resize.observe(rootRef.current)
          clippedParents.forEach(function (parent) { resize.observe(parent) })
        }
        if (typeof window.addEventListener === 'function') window.addEventListener('resize', fitPanel)
        function onDown(e) {
          if (rootRef.current && e.target && typeof rootRef.current.contains === 'function' && !inside(e.target)) setOpen(false)
        }
        function onKey(e) {
          if (e.key === 'Escape') {
            e.stopPropagation()
            // Focus inside the closing panel returns to its trigger instead of the page.
            var root = rootRef.current, active = typeof document !== 'undefined' ? document.activeElement : null
            if (root && active && typeof root.contains === 'function' && inside(active)) {
              var trigger = root.querySelector('button')
              if (trigger && trigger !== active && typeof trigger.focus === 'function') trigger.focus()
            }
            setOpen(false)
          }
        }
        function onVis() {
          if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
            setOpen(false)
          }
        }
        if (typeof document !== 'undefined' && document.addEventListener) {
          document.addEventListener('pointerdown', onDown)
          document.addEventListener('keydown', onKey)
          document.addEventListener('visibilitychange', onVis)
        }
        return function () {
          if (resize) resize.disconnect()
          scrollers.forEach(function (node) { node.removeEventListener('scroll', fadeEdges) })
          if (typeof window.removeEventListener === 'function') window.removeEventListener('resize', fitPanel)
          if (typeof document !== 'undefined' && document.removeEventListener) {
            document.removeEventListener('pointerdown', onDown)
            document.removeEventListener('keydown', onKey)
            document.removeEventListener('visibilitychange', onVis)
          }
        }
      }, [open])

      var onBlur = function (e) {
        if (rootRef.current && e.relatedTarget && typeof rootRef.current.contains === 'function' && !inside(e.relatedTarget)) setOpen(false)
      }

      var titleProps = useHeldTitle()

      return {
        open: open,
        setOpen: setOpen,
        toggle: function () { setOpen(function (value) { return !value }) },
        rootRef: rootRef,
        panelRef: panelRef,
        onBlur: onBlur,
        titleProps: titleProps,
      }
    }
    // The header actions slot is clipped and faded by its Host, whose contract
    // says overlays must portal. Focus moves in because the panel's controls
    // are no longer next to the trigger in tab order; Escape returns it.
    var ANCHOR_MEASURE = { visibility: 'hidden', left: 0, top: 0 }
    // Host primitives 0.2.2-rc.2 removed useAnchoredPosition without a public
    // replacement; calling the missing hook threw on click and the Host hid the
    // whole chip. Use the Host's hook when it exists, else this one. Header
    // chips sit at the top of the window, so the panel always opens below its
    // anchor and shrinks to the space left instead of flipping above.
    function useBelowAnchorPosition(options) {
      var pair = React.useState(null)
      var position = pair[0], setPosition = pair[1]
      var anchorRef = options.anchorRef, panelRef = options.panelRef, gap = options.gap, margin = options.margin
      React.useLayoutEffect(function () {
        if (!options.open) { setPosition(null); return undefined }
        var anchor = anchorRef.current, panel = panelRef.current
        var win = anchor && anchor.ownerDocument && anchor.ownerDocument.defaultView
        if (!anchor || !panel || !win) return undefined
        var root = anchor.ownerDocument.documentElement
        var previous = ['--dsh-anchored-max-width', '--dsh-anchored-max-height'].map(function (name) { return [name, panel.style.getPropertyValue(name)] })
        var active = true, frame = 0, lastMaxW = null, lastMaxH = null
        function place() {
          if (!active) return
          var rect = anchor.getBoundingClientRect()
          var width = root.clientWidth || win.innerWidth, height = root.clientHeight || win.innerHeight
          var top = Math.max(margin, rect.bottom + gap)
          var maxW = Math.max(0, width - margin * 2) + 'px'
          var maxH = Math.max(0, height - top - margin) + 'px'
          if (maxW !== lastMaxW) { panel.style.setProperty('--dsh-anchored-max-width', maxW); lastMaxW = maxW }
          if (maxH !== lastMaxH) { panel.style.setProperty('--dsh-anchored-max-height', maxH); lastMaxH = maxH }
          var left = Math.max(margin, Math.min(rect.left, width - margin - panel.offsetWidth))
          setPosition(function (current) { return current && current.left === left && current.top === top ? current : { left: left, top: top } })
        }
        function schedulePlace() {
          if (!active || frame) return
          frame = win.requestAnimationFrame(function () { frame = 0; place() })
        }
        function onScroll(event) {
          var target = event && event.target
          // Ignore scrolls of unrelated inner containers (e.g. streaming chat transcript).
          if (target && target !== anchor.ownerDocument && target !== win && typeof target.contains === 'function' && !target.contains(anchor)) return
          schedulePlace()
        }
        place()
        win.addEventListener('scroll', onScroll, true)
        win.addEventListener('resize', schedulePlace)
        var observer = typeof ResizeObserver === 'function' ? new ResizeObserver(schedulePlace) : null
        if (observer) {
          observer.observe(anchor)
          observer.observe(panel)
          if (anchor.parentElement) observer.observe(anchor.parentElement)
        }
        return function () {
          active = false
          if (frame) win.cancelAnimationFrame(frame)
          if (observer) observer.disconnect()
          win.removeEventListener('scroll', onScroll, true)
          win.removeEventListener('resize', schedulePlace)
          previous.forEach(function (entry) { panel.style.setProperty(entry[0], entry[1]) })
        }
      }, [options.open, anchorRef, panelRef, gap, margin])
      return position
    }
    var useAnchoredPosition = typeof Primitives.useAnchoredPosition === 'function' ? Primitives.useAnchoredPosition : useBelowAnchorPosition
    function AnchoredPanel(props) {
      var dismiss = props.dismiss
      var position = useAnchoredPosition({ open: true, anchorRef: dismiss.rootRef, panelRef: dismiss.panelRef, gap: 6, margin: 12 })
      var placed = !!position
      React.useEffect(function () {
        if (placed && dismiss.panelRef.current) dismiss.panelRef.current.focus({ preventScroll: true })
      }, [placed])
      return ReactDOM.createPortal(React.createElement(Primitives.MenuSurface, { ref: dismiss.panelRef, className: 'slp-anchored', phase: 'enter', tabIndex: -1, style: position || ANCHOR_MEASURE }, props.children), document.body)
    }

    // ---- Shared quota chip pieces ----
    // Every quota chip behaves the same: click opens details without touching
    // the cache, so the footer shows the last real fetch age; the explicit
    // Refresh button in the panel is what forces a new query.
    function useQuotaPanel(onPanelOpen) {
      var dismiss = useDismissiblePanel()
      // A ref, not the render closure: two clicks before a re-render must
      // toggle twice instead of "opening" twice.
      var openRef = React.useRef(false)
      openRef.current = dismiss.open
      dismiss.toggle = function () {
        var opening = !openRef.current
        openRef.current = opening
        // The drawer and the details panel both hang under the same chip; opening
        // one over the other would stack two panels on top of each other.
        if (opening) closeResetDrawer()
        dismiss.setOpen(opening)
      }
      // The chip above owns the clock; it ticks fast only while this panel is open.
      React.useEffect(function () { if (onPanelOpen) onPanelOpen(dismiss.open) }, [dismiss.open])
      return dismiss
    }
    // Reset countdown relative to the fetch time, so cached data keeps counting down.
    function liveReset(sec, fetchedAt, now) {
      sec = quotaNumber(sec)
      if (sec === null || sec <= 0) return 0
      var at = quotaNumber(fetchedAt)
      if (at === null) return sec
      return Math.max(0, sec - Math.floor(((now === undefined ? Date.now() : now) - at) / 1000))
    }
    // One number per window, read the same way in chip, tooltip and details:
    // consumed ('used') or remaining ('left'). Bars fill by the shown number;
    // colour always tracks consumption so a nearly exhausted quota stays red.
    function quotaMetric(used, remaining, mode) {
      used = clampPct(used)
      var left = quotaNumber(remaining) === null ? 100 - used : clampPct(remaining)
      var shown = mode === 'left' ? left : used
      return { used: used, shown: shown, word: tf(mode === 'left' ? 'quotaLeftPct' : 'quotaUsedPct', { p: shown }) }
    }
    function windowDurationMinutes(win) {
      if (!win) return null
      var minutes = quotaNumber(win.minutes)
      if (minutes !== null && minutes > 0) return minutes
      var text = String(win.short || win.label || '').trim()
      var match = /^(\d+(?:\.\d+)?)\s*([hdw])$/i.exec(text)
      if (!match) return null
      var value = Number(match[1])
      if (!Number.isFinite(value) || value <= 0) return null
      var unit = match[2].toLowerCase()
      return Math.round(value * (unit === 'h' ? 60 : unit === 'd' ? 1440 : 10080))
    }
    function windowTimePct(win, resetSec) {
      var minutes = windowDurationMinutes(win)
      var reset = quotaNumber(resetSec)
      if (minutes === null || minutes <= 0) return null
      if (reset === null || reset <= 0) return null
      var windowSec = minutes * 60
      if (reset >= windowSec) return null
      var pct = ((windowSec - reset) / windowSec) * 100
      return Math.round(Math.max(0, Math.min(100, pct)) * 10) / 10
    }
    function chipSegment(key, label, metric, resetSec, title, hold, timePct, mode) {
      var text = title || (label ? label + ': ' : '') + metric.word
      var hasMark = typeof timePct === 'number' && Number.isFinite(timePct)
      var markPos = hasMark ? (mode === 'left' ? Math.round((100 - timePct) * 10) / 10 : timePct) : null
      // The reset countdown in the text ticks; the key is what it reports.
      return React.createElement('span', Object.assign({ key: key, className: 'slp-seg' },
        hold ? hold(text, String(metric.used), 'seg:' + key) : { title: text }),
        label ? React.createElement('span', { className: 'slp-seg-label' }, label) : null,
        React.createElement('span', { className: 'slp-codex-fill' },
          React.createElement('span', { className: 'slp-codex-bar', style: { width: metric.shown + '%', background: pctColor(metric.used) } }),
          hasMark ? React.createElement('span', { className: 'slp-codex-time-mark', 'aria-hidden': 'true', style: { left: markPos + '%' } }) : null),
        React.createElement('span', { className: 'slp-codex-pct' }, metric.shown + '%'),
        resetSec > 0 ? React.createElement('span', { className: 'slp-codex-reset' }, fmtResetShort(resetSec)) : null)
    }
    function windowPace(win, resetSec) {
      if (!win) return null
      var minutes = windowDurationMinutes(win)
      var used = quotaNumber(win.usedPercent)
      var reset = quotaNumber(resetSec)
      if (minutes === null || minutes <= 0) return null
      if (used === null || used < 0 || used > 100) return null
      if (reset === null || reset <= 0) return null
      var windowSec = minutes * 60
      if (reset >= windowSec) return null
      var elapsedSec = windowSec - reset
      var elapsedPct = (elapsedSec / windowSec) * 100
      if (elapsedPct < 5 || elapsedPct > 99) return null
      var delta = Math.round(used - elapsedPct)
      var status = delta >= 8 ? 'fast' : delta <= -8 ? 'slow' : 'on-track'
      var etaSec = null
      if (used > 0 && used < 100 && delta >= 5) {
        var proj = Math.round(elapsedSec * (100 - used) / used)
        if (proj > 0 && proj < reset) etaSec = proj
      }
      return { elapsedPct: Math.round(elapsedPct), delta: delta, status: status, etaSec: etaSec }
    }
    function panelBar(key, label, metric, resetSec, pace, mode, timePct) {
      var color = pctColor(metric.used)
      var markPct = typeof timePct === 'number' && Number.isFinite(timePct) ? timePct : (pace ? pace.elapsedPct : null)
      var title = label + ': ' + metric.word
      if (pace) title += ' · ' + tf('quotaPaceTitle', { e: pace.elapsedPct, d: (pace.delta > 0 ? '+' : '') + pace.delta })
      else if (markPct !== null) title += ' · ' + tf('quotaTimeElapsed', { e: Math.round(markPct) })
      var paceParts = []
      if (pace && pace.status !== 'on-track') paceParts.push(tf(pace.delta > 0 ? 'quotaPaceFast' : 'quotaPaceSlow', { d: (pace.delta > 0 ? '+' : '') + pace.delta }))
      if (pace && pace.etaSec !== null) paceParts.push(tf('quotaPaceEta', { r: fmtResetHours(pace.etaSec) }))
      var showPace = paceParts.length > 0
      var markPos = markPct !== null ? (mode === 'left' ? Math.round((100 - markPct) * 10) / 10 : markPct) : null
      var bar = React.createElement('div', { className: 'slp-bar', key: showPace ? undefined : key, title: title },
        React.createElement('span', { className: 'slp-bar-swatch', style: { background: color } }),
        React.createElement('span', { className: 'slp-bar-label', title: label }, label),
        React.createElement('span', { className: 'slp-bar-track' },
          React.createElement('span', { className: 'slp-bar-fill', style: { width: metric.shown + '%', background: color } }),
          markPos !== null ? React.createElement('span', { className: 'slp-bar-pace-mark', 'aria-hidden': 'true', style: { left: markPos + '%' } }) : null),
        React.createElement('span', { className: 'slp-bar-val' },
          React.createElement('span', { className: 'slp-bar-pct' }, metric.shown + '%'),
          resetSec > 0 ? ' · ' : null,
          resetSec > 0 ? React.createElement('span', { className: 'slp-bar-reset' }, fmtResetShort(resetSec)) : null))
      if (!showPace) return bar
      return React.createElement('div', { className: 'slp-bar-group', key: key },
        bar,
        React.createElement('div', { className: 'slp-bar-pace', 'data-pace': pace.status }, paceParts.join(' · ')))
    }
    // Names the path the numbers took, so a wrong figure can be traced to it.
    var QUOTA_SOURCES = { magpie: 'quotaSourceMagpie', cpa: 'quotaSourceCpa', official: 'quotaSourceOfficial', direct: 'quotaSourceDirect', host: 'quotaSourceHost' }
    function QuotaSource(props) {
      var key = QUOTA_SOURCES[props.source]
      if (!key) return null
      return React.createElement('span', { className: 'slp-quota-source', title: t(key + 'Title') }, tf('quotaSourceLabel', { source: t(key) }))
    }
    function PanelFoot(props) {
      return React.createElement('div', { className: 'slp-panel-foot' },
        React.createElement('span', { className: 'slp-panel-meta' },
          React.createElement(QuotaSource, { source: props.source }),
          React.createElement(QuotaFreshness, { data: { fetchedAt: props.fetchedAt, dataAsOf: props.dataAsOf, readWarning: props.readWarning }, ttlMs: props.ttlMs, staleError: props.staleError, now: props.now })),
        props.refresh ? React.createElement('button', { type: 'button', className: 'slp-link-btn',
          disabled: !!props.refreshing, 'aria-busy': props.refreshing ? 'true' : undefined,
          onClick: function (e) { e.stopPropagation(); props.refresh() } }, t(props.refreshing ? 'refreshing' : 'refreshNow')) : null)
    }
    function percentMode(props) { return props && props.mode === 'left' ? 'left' : 'used' }
    // percentRows: the panel lists percentages, so its heading names how they read.
    function quotaPanel(title, body, props, fetchedAt, percentRows) {
      // Title and footer stay put; only a long body (many accounts) scrolls.
      var status = quotaState(props, props.now)
      var statusText = status.state === 'stale' ? t('quotaRefreshFailed') : quotaStatusText(status)
      return React.createElement('div', { className: 'slp-panel slp-panel-down', role: 'dialog', 'aria-label': title },
        React.createElement('p', { className: 'slp-panel-title' }, title,
          percentRows ? React.createElement('span', { className: 'slp-panel-mode' }, t(percentMode(props) === 'left' ? 'quotaModeLeft' : 'quotaModeUsed')) : null),
        React.createElement('div', { className: 'slp-panel-scroll' }, body),
        // Every details panel lists current resets, if there are any.
        React.createElement(ResetPanelSection, { kind: resetKindOfName(props.kind || (props.provider && props.provider.id)) }),
        statusText ? React.createElement('p', { className: 'slp-panel-status', 'data-state': status.state },
          (status.reason ? quotaReasonDetail(status.reason) + ' · ' : '') + statusText) : null,
        status.reason ? React.createElement('p', { className: 'slp-panel-advice', 'data-state': status.state }, quotaAdvice(status.reason)) : null,
        React.createElement(PanelFoot, { source: props.data && props.data.source, fetchedAt: fetchedAt, dataAsOf: props.data && props.data.dataAsOf, readWarning: props.data && props.data.readWarning, ttlMs: props.ttlMs, staleError: props.staleError, now: props.now, refreshing: props.refreshing, refresh: props.refresh }))
    }
    // Chip button + details panel. The freshness tooltip and a "!" for a
    // failed refresh (still showing the last good data) are added here.
    function quotaShell(dismiss, props, label, title, segments, panel, nameClass) {
      var fresh = props.data ? quotaFreshness(props.data, props.ttlMs, props.staleError, props.now) : null
      var status = quotaState(props, props.now)
      var statusText = status.state === 'retrying' || status.state === 'exhausted' ? quotaStatusText(status) : ''
      return React.createElement('span', { className: 'slp-quota-root', ref: dismiss.rootRef, onBlur: dismiss.onBlur },
        React.createElement('button', Object.assign({ type: 'button', className: 'slp-quota-trigger', 'aria-expanded': dismiss.open, 'aria-haspopup': 'dialog', 'data-state': status.state,
          onClick: dismiss.toggle }, dismiss.titleProps([title, fresh && fresh.title, statusText, t('clickDetails')].filter(Boolean).join(' · '),
            [status.state, status.attempt, props.staleError || '', props.data && props.data.fetchedAt].join('|'))),
          React.createElement('span', { className: 'slp-quota-name' + (nameClass ? ' ' + nameClass : '') }, label), segments,
          props.staleError ? React.createElement('span', { className: 'slp-err', 'aria-hidden': true }, '!') : null,
          // The "!" is visual only; screen readers get the reason as text.
          props.staleError ? React.createElement('span', { className: 'slp-sr' }, quotaReasonShort(props.staleError) + ', ' + t('quotaShowingLast')) : null),
        dismiss.open ? React.createElement(AnchoredPanel, { dismiss: dismiss }, panel) : null)
    }
    // No matching subscription: a readable message instead of silently hiding the
    // chip. `detail` keeps the underlying reason in the tooltip for diagnosis
    // without turning the chip into a different subscription's quota.
    // It is a status, not a reading: after 10 s it fades out and is removed, so a
    // stale "not found" never becomes a permanent, oversized header sentence.
    var UNAVAILABLE_FADE_MS = 10000
    function useAutoDismiss(ms) {
      var pair = React.useState(false), gone = pair[0], setGone = pair[1]
      React.useEffect(function () {
        var timer = setTimeout(function () { setGone(true) }, ms)
        return function () { clearTimeout(timer) }
      }, [ms])
      return gone
    }
    function QuotaUnavailable(props) {
      var gone = useAutoDismiss(UNAVAILABLE_FADE_MS)
      useResetAnchorSignal(gone)
      if (gone) return null
      // A reset drawer may slide out of it: it is the header's subscription chip.
      return React.createElement('span', { className: 'slp-quota-root slp-chip-metric slp-chip-fade', 'data-slp-reset-kind': '', 'data-slp-quota-ready': 'true' },
        React.createElement('span', { className: 'slp-quota-trigger slp-quota-muted', 'data-state': 'error', role: 'status',
          title: props.detail ? props.title + ' · ' + props.detail : props.title }, props.title))
    }
    function quotaUnavailable(title, detail, key) {
      return React.createElement(QuotaUnavailable, { key: key, title: title, detail: detail })
    }
    // Errors stay clickable for an immediate retry and say what happens next
    // (countdown, or "retries used"); loading is inert.
    function quotaPlaceholder(label, title, retry, recovery, hold) {
      if (!retry) return React.createElement('span', { className: 'slp-quota-root' },
        React.createElement('span', { className: 'slp-quota-trigger slp-quota-muted', 'data-state': 'loading', role: 'status', title: title }, label + ' …'))
      var status = recovery ? quotaState(recovery, recovery.now) : null
      var reason = status && status.reason
      var statusText = status ? quotaStatusText(status) : ''
      var next = status && status.state === 'retrying' ? tf('quotaRetryInShort', { s: fmtRetryIn(status.retryInSec) })
        : status && status.state === 'exhausted' ? t('quotaRetryExhaustedShort') : null
      var content = reason ? [label + ' ', React.createElement('span', { key: 'reason', className: 'slp-quota-reason' }, quotaReasonShort(reason)),
        next ? ' · ' : null, next ? React.createElement('span', { key: 'next', className: 'slp-quota-retry' }, next) : null] : label + ' ' + t('quotaUnknownShort')
      // The retry countdown ticks every second; the key is the retry state. The
      // raw Host code stays in the tooltip after the readable reason.
      var text = [[title, reason ? '(' + reason + ')' : ''].filter(Boolean).join(' '), statusText, t('clickRetry')].filter(Boolean).join(' · ')
      var titled = hold ? hold(text, [status && status.state, status && status.attempt, reason].join('|')) : { title: text }
      return React.createElement('span', { className: 'slp-quota-root' },
        React.createElement('button', Object.assign({ type: 'button', className: 'slp-quota-trigger' + (reason ? '' : ' slp-quota-muted'), 'data-state': reason ? status.state : 'error',
          'data-retry-exhausted': status && status.state === 'exhausted' ? 'true' : undefined,
          onClick: function () { retry() } }, titled), content))
    }
    function apiSessionModel(sessionId, signal) {
      if (!sessionId) return Promise.resolve({ ok: false, error: 'session-not-found' })
      return fetch('/statusline/api/session-model', { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: sessionId }), signal: signal,
      }).then(function (response) { return response.json() }).catch(function () { return { ok: false, error: 'network' } })
    }
    // Native status maps key a session by its bare or `session-` prefixed id.
    function sessionStatusOf(statuses, sessionId) {
      return statuses && typeof statuses.get === 'function' && (statuses.get(sessionId) || statuses.get('session-' + sessionId))
    }
    // One descriptor per subscription kind. The chip, the model rail, the reset
    // drawer, the settings list and the labels all read this table, so a new
    // kind (or an alias such as Magpie's `agy-cli`) is one entry instead of
    // parallel lists that can drift.
    var SUBSCRIPTIONS = {
      codex: {
        name: 'Codex', short: 'codexShort', title: 'codexDetailTitle',
        color: 'var(--dsw-alias-state-success-primary)', setting: 'showCodexQuota', showDefault: true,
        model: /^codex[\/-]/i, provider: /codex|chatgpt/i, alias: /codex|chatgpt|openai/, reset: true, resetAuto: true,
      },
      antigravity: {
        name: 'Antigravity', sentence: 'Agy', short: 'antigravityShort', title: 'antigravityDetailTitle', unknown: 'antigravityUnknown',
        color: 'color-mix(in oklab, var(--dsw-alias-state-business-primary) 55%, var(--dsw-alias-state-error-primary))',
        setting: 'showAntigravityQuota', showDefault: true,
        model: /^(?:antigravity|agy)(?:[\/-]|$)/i, provider: /(?:antigravity|agy)(?:[\/-]|$)/i,
        alias: /antigravity|^agy(?:[\/-]|$)/, reset: true, resetAuto: true,
      },
      claude: {
        name: 'Claude',
        color: 'color-mix(in oklab, var(--dsw-alias-state-error-primary) 55%, var(--dsw-alias-state-warn-primary))',
        setting: 'showClaudeQuota', showDefault: true,
        model: /^claude\//i, provider: /claude/i, alias: /claude|anthropic/, reset: true, resetAuto: true,
      },
      opencode: {
        name: 'OpenCode', short: 'opencodeShort', title: 'detailTitle',
        color: 'color-mix(in oklab, var(--dsw-alias-state-success-primary) 45%, var(--dsw-alias-state-business-primary))',
        setting: 'showOpenCodeQuota', showDefault: true,
        model: /^opencode[\/-]/i, provider: /opencode/i, alias: /opencode/,
      },
      // Notices only: no quota reader and no model detection, so auto never asks about it.
      grok: {
        name: 'Grok', color: 'var(--dsw-alias-label-primary)', alias: /grok|xai|x-ai/,
        reset: true, resetAuto: false, quota: false,
      },
    }
    var SUBSCRIPTION_KINDS = Object.keys(SUBSCRIPTIONS)
    var QUOTA_SUBSCRIPTION_KINDS = SUBSCRIPTION_KINDS.filter(function (kind) { return SUBSCRIPTIONS[kind].quota !== false })
    var RESET_KINDS = SUBSCRIPTION_KINDS.filter(function (kind) { return SUBSCRIPTIONS[kind].reset })
    var RESET_AUTO_KINDS = RESET_KINDS.filter(function (kind) { return SUBSCRIPTIONS[kind].resetAuto })
    // A chip or Magpie id names a subscription, sometimes through an alias
    // (`agy-cli` is Antigravity, `anthropic` is Claude).
    function subscriptionKindOf(name) {
      var s = String(name || '').toLowerCase()
      for (var i = 0; i < SUBSCRIPTION_KINDS.length; i++) {
        if (SUBSCRIPTIONS[SUBSCRIPTION_KINDS[i]].alias.test(s)) return SUBSCRIPTION_KINDS[i]
      }
      return ''
    }
    // A gateway may expose subscription models under a neutral provider name
    // (magpie serves `antigravity/gemini-3.8-flash` as `magpie-workbuddy`), so
    // the model prefix is as authoritative as the billing provider.
    // Model ID first, provider second: the gateway namespace is the strongest
    // signal, and a neutral provider (magpie-workbuddy) must not hide it.
    // Magpie's local agy CLI is the same subscription under `agy-cli/`.
    function primarySubscriptionKind(model) {
      if (!model) return null
      var provider = String(model.provider || ''), id = String(model.model || '')
      for (var i = 0; i < SUBSCRIPTION_KINDS.length; i++) {
        var sub = SUBSCRIPTIONS[SUBSCRIPTION_KINDS[i]]
        if (sub.model && sub.model.test(id)) return SUBSCRIPTION_KINDS[i]
      }
      for (var j = 0; j < SUBSCRIPTION_KINDS.length; j++) {
        var subByProvider = SUBSCRIPTIONS[SUBSCRIPTION_KINDS[j]]
        if (subByProvider.provider && subByProvider.provider.test(provider)) return SUBSCRIPTION_KINDS[j]
      }
      return null
    }
    // A subscription we have no dedicated reader for may still be in the user's
    // Magpie, whatever it is called: its name is the model namespace, or a gateway
    // provider such as magpie-workbuddy without the gateway part.
    function magpieSubscriptionHint(model) {
      if (!model) return ''
      var namespace = /^([\w.-]{1,64})\//.exec(String(model.model || ''))
      if (namespace) return namespace[1].toLowerCase()
      if (!looksLikeSubscription(model)) return ''
      var provider = String(model.provider || '').toLowerCase().replace(/^(magpie|cpa)(-|$)/, '')
      return /^[\w.-]{1,64}$/.test(provider) ? provider : ''
    }
    // Only show "Subscription not found" when the model looks like a gateway
    // subscription; DeepSeek and other API-key models simply have no chip.
    function looksLikeSubscription(model) {
      if (!model) return false
      var provider = String(model.provider || '')
      var id = String(model.model || '')
      return /magpie|cpa|codex|antigravity|opencode|workbuddy/i.test(provider) ||
        /^(codex|antigravity|opencode|workbuddy)[\/-]/i.test(id)
    }
    // Built-ins match only the billing provider; custom sources retain substring/prefix matching.
    function providerMatchesModel(provider, model) {
      if (!provider || !model) return false
      var mp = String(model.provider || '').toLowerCase()
      var mm = String(model.model || '').toLowerCase()
      if (!mp && !mm) return false
      // A stored profile may predate a built-in alias and carry its own
      // providerExact list. The signed-in DeepSeek account is still a billing
      // route of the DeepSeek source, so it must not depend on that old list.
      if (provider.id === 'deepseek' && mp === 'deepseek-account') return true
      var exact = provider.match && provider.match.providerExact
      if (Array.isArray(exact) && exact.length) {
        return exact.some(function (name) { return name && String(name).toLowerCase() === mp })
      }
      var subs = (provider.match && provider.match.providerSub) || []
      for (var i = 0; i < subs.length; i++) {
        var s = String(subs[i] || '').toLowerCase()
        if (s && (mp.indexOf(s) !== -1 || mm.indexOf(s) !== -1)) return true
      }
      var prefixes = (provider.match && provider.match.modelPrefix) || []
      for (var j = 0; j < prefixes.length; j++) {
        var p = String(prefixes[j] || '').toLowerCase()
        if (p && mm.indexOf(p) === 0) return true
      }
      return false
    }
