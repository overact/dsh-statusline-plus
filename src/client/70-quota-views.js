    // A subscription with a reader of its own has a localized name and messages; any
    // other takes its name from the source or its Magpie row.
    var QUOTA_ERROR_SUFFIX = { auth: 'FailAuth', 'rate-limit': 'FailRate', network: 'FailNetwork', 'no-credential': 'FailNoCred' }
    function quotaErrorText(kind, error, provider) {
      if (kind === 'opencode') return t('quotaFail') + ': ' + error
      if (SUBSCRIPTIONS[kind] && SUBSCRIPTIONS[kind].short) return t(kind + (QUOTA_ERROR_SUFFIX[error] || 'Fail'))
      if (error === 'no-credential' && provider && provider.noApiKey) return t('subscriptionNotFound')
      if (error === 'signed-out') return t('providerFailSignedOut')
      if (error === 'no-account') return t('providerFailNoAccount')
      return t('provider' + (QUOTA_ERROR_SUFFIX[error] || 'Fail'))
    }
    function validWindows(target) {
      return (target && Array.isArray(target.windows) ? target.windows : []).filter(function (win) { return win && quotaNumber(win.usedPercent) !== null })
    }
    function windowLongLabel(win, windows, fallback) {
      if (win.label) return win.label
      // Only beside the Gemini group does the other group need its qualifier.
      if (win.group === 'third' && windows.some(function (other) { return other.group === 'gemini' })) return t(win.minutes === 300 ? 'antigravityThirdParty' : 'antigravityThirdPartyWeekly')
      return win.minutes ? minutesLabel(win.minutes, true) : fallback
    }
    // The chip shows the leading group's windows; the panel lists all of them.
    function chipWindowsOf(data, windows) {
      var group = windows.length ? windows[0].group : undefined
      var list = group ? windows.filter(function (win) { return win.group === group }) : windows
      return data.chipWindows ? list.slice(0, data.chipWindows) : list
    }
    function windowBars(target, fetchedAt, props, fallback) {
      var windows = validWindows(target)
      var mode = percentMode(props)
      return windows.map(function (win, index) {
        var reset = liveReset(win.resetInSec, fetchedAt, props.now)
        var timePct = windowTimePct(win, reset)
        var pace = windowPace(win, reset)
        return panelBar(win.id || index, windowLongLabel(win, windows, fallback), quotaMetric(win.usedPercent, win.remainingPercent, mode), reset, pace, mode, timePct)
      })
    }
    function accountRows(data, props, fallback) {
      return data.accounts.map(function (acct, idx) {
        var isCurrent = acct.fileName === data.selectedFileName && acct.status === 'available'
        var statusKey = acct.error ? 'antigravityStatusError' : acct.status === 'exhausted' ? 'antigravityStatusExhausted' : isCurrent ? 'antigravityStatusActive' : acct.status === 'available' ? 'antigravityStatusStandby' : 'antigravityStatusUnknown'
        var statusClass = isCurrent ? ' slp-acct-current' : acct.error || acct.status === 'exhausted' ? ' slp-err' : ''
        var head = [acct.email || acct.accountLabel || acct.fileName, '#' + (idx + 1)]
        if (acct.priority !== undefined && acct.priority !== null) head.push(tf('antigravityPriority', { n: acct.priority }))
        var warnText = magpieReadWarningText(acct.readWarning)
        var acctAsOf = quotaNumber(acct.dataAsOf)
        var acctFetched = quotaNumber(acct.fetchedAt || data.fetchedAt)
        var gapMs = acctAsOf !== null && acctFetched !== null ? Math.max(0, acctFetched - acctAsOf) : 0
        var asOfNote = acctAsOf !== null && acctAsOf > 0 && ((warnText && gapMs >= 60000) || gapMs >= 10 * 60 * 1000)
          ? tf('quotaAsOfAge', { age: fmtAge(((props.now === undefined ? Date.now() : props.now) - acctAsOf) / 1000) })
          : ''
        var acctNote = [warnText, asOfNote].filter(Boolean).join(' · ')
        return React.createElement('div', { key: acct.fileName || acct.email || String(idx), className: 'slp-acct' },
          React.createElement('div', { className: 'slp-acct-head' },
            React.createElement('span', null, head.filter(Boolean).join(' · ')),
            React.createElement('span', { className: 'slp-acct-state' + statusClass }, t(statusKey))),
          acct.error ? React.createElement('p', { key: 'err', className: 'slp-panel-note slp-err' }, t('antigravityFetchFail') + acct.error)
            : windowBars(acct, acct.fetchedAt || data.fetchedAt, props, fallback),
          !acct.error && acctNote ? React.createElement('p', { key: 'warn', className: 'slp-panel-note' + (acct.readWarning && acct.readWarning !== 'deferred' ? ' slp-warn' : '') }, acctNote) : null)
      })
    }
    function quotaNotes(data) {
      var notes = []
      if (data.plan) notes.push(tf('quotaPlan', { plan: data.plan }))
      if (data.activeLimit && String(data.activeLimit) !== 'none') notes.push(t('codexActiveLimit') + ': ' + data.activeLimit)
      if (data.credits && data.credits.unlimited) notes.push(t('codexCreditsUnlimited'))
      else if (data.credits && typeof data.credits.balance === 'number') notes.push(t('codexCredits') + ': $' + data.credits.balance)
      if (data.accountCount > 1 && !(Array.isArray(data.accounts) && data.accounts.length > 1)) notes.push(tf('magpieAccounts', { n: data.accountCount }))
      return notes
    }
    function windowsView(data, short, props) {
      var windows = validWindows(data)
      var mode = percentMode(props)
      var titles = [], segs = chipWindowsOf(data, windows).map(function (win, index) {
        var metric = quotaMetric(win.usedPercent, win.remainingPercent, mode)
        var reset = liveReset(win.resetInSec, data.fetchedAt, props.now)
        var timePct = windowTimePct(win, reset)
        var pace = windowPace(win, reset)
        var long = windowLongLabel(win, windows, short)
        var title = tf('providerWindowTitle', { label: long, v: metric.word })
        titles.push(title)
        if (pace) title += ' · ' + tf('quotaPaceTitle', { e: pace.elapsedPct, d: (pace.delta > 0 ? '+' : '') + pace.delta })
        else if (timePct !== null) title += ' · ' + tf('quotaTimeElapsed', { e: Math.round(timePct) })
        if (reset > 0) title += ' · ' + tf('providerResetTitle', { r: fmtResetHours(reset) })
        return chipSegment(win.id || index, win.short || win.label || (win.minutes ? minutesLabel(win.minutes) : ''), metric, reset, title, props.holdTitle, timePct, mode)
      })
      var manyAccounts = Array.isArray(data.accounts) && data.accounts.length > 1
      var rows = manyAccounts ? accountRows(data, props, short) : windowBars(data, data.fetchedAt, props, short)
      var notes = quotaNotes(data)
      if (data.geminiHidden) notes.push(t('antigravityGeminiHidden'))
      rows = rows.concat(notes.map(function (note, index) { return React.createElement('p', { key: 'note' + index, className: 'slp-panel-note' }, note) }))
      if (data.readWarning) {
        var readWarnText = magpieReadWarningText(data.readWarning)
        if (readWarnText) {
          titles.push(readWarnText)
          if (!manyAccounts) {
            rows.push(React.createElement('p', { key: 'read-warn', className: 'slp-panel-note' + (data.readWarning !== 'deferred' ? ' slp-warn' : '') }, readWarnText))
          }
        }
      }
      if (data.email) titles.unshift((data.priority !== undefined ? tf('antigravityPriority', { n: data.priority }) + ': ' : '') + data.email)
      return { segs: segs, rows: rows, titles: titles.concat(notes), manyAccounts: manyAccounts }
    }
    function balanceView(data, short) {
      var segs = [], rows = [], titles = []
      var allBalances = Array.isArray(data.balances) && data.balances.length ? data.balances : [data]
      // Platform reports an empty wallet for the unused currency. Hide zero
      // wallets when another currency is funded, but keep them when every
      // wallet is zero so a real empty balance still reads as ¥0.00.
      var fundedBalances = allBalances.filter(function (balance) {
        var remaining = quotaNumber(balance && balance.remaining)
        return remaining === null || remaining !== 0
      })
      var balances = fundedBalances.length ? fundedBalances : allBalances
      var redBelow = quotaNumber(data.redBelow)
      balances.forEach(function (balance, key) {
        if (!balance) return
        var remaining = quotaNumber(balance.remaining)
        var used = quotaNumber(balance.used)
        var currency = balance.currency || data.currency
        var granted = quotaNumber(balance.granted)
        var toppedUp = quotaNumber(balance.toppedUp)
        var showGift = granted !== null && granted > 0
        var isRed = data.isAvailable === false || (redBelow !== null && remaining !== null && remaining < redBelow)
        var text = remaining !== null ? fmtMoney(remaining, currency) : (used !== null ? tf('providerUsedShort', { u: fmtMoney(used, currency) }) : '—')
        var titleText = tf('providerBalanceTitle', { label: short + (currency ? ' (' + currency + ')' : ''), r: fmtMoney(remaining, currency) })
        if (used !== null) titleText += ' · ' + tf('providerUsedShort', { u: fmtMoney(used, currency) })
        if (toppedUp !== null) titleText += ' · ' + tf('providerToppedUp', { v: fmtMoney(toppedUp, currency) })
        if (showGift) titleText += ' · ' + tf('providerGranted', { v: fmtAmount(granted) })
        if (redBelow !== null) titleText += ' · ' + tf('providerRedBelowTitle', { v: fmtMoney(redBelow, currency) })
        titles.push(titleText)
        // The big number is the usable total; recharge and granted balances
        // stay on separate lines so a gift never looks like paid balance.
        // A zero gift has nothing to add, so it is omitted.
        var parts = []
        if (used !== null) parts.push(tf('providerUsedShort', { u: fmtMoney(used, currency) }))
        if (toppedUp !== null) parts.push(tf('providerToppedUp', { v: fmtMoney(toppedUp, currency) }))
        if (showGift) parts.push(tf('providerGranted', { v: fmtAmount(granted) }))
        rows.push(React.createElement('div', { key: key, className: 'slp-balance' },
          React.createElement('span', { className: 'slp-balance-amount' + (isRed ? ' slp-err' : '') }, text),
          currency ? React.createElement('span', { className: 'slp-balance-meta' }, currency + (remaining !== null ? ' · ' + t('providerTotal') : '')) : null,
          parts.map(function (part, index) {
            return React.createElement('p', { key: 'part' + index, className: 'slp-panel-note' }, part)
          })))
        // Keep the header compact: paid balance plus gift balance, e.g.
        // ¥51.43+3.23. The total stays in the title and the details panel.
        // Without a known paid/gift split, show the usable total unchanged.
        var chipText = toppedUp !== null && showGift
          ? fmtMoney(toppedUp, currency) + '+' + fmtAmount(granted)
          : text
        segs.push(React.createElement('span', { key: key, className: 'slp-seg' },
          React.createElement('span', {
            className: 'slp-seg-label',
            style: { color: isRed ? 'var(--dsw-alias-state-error-primary)' : undefined, fontWeight: isRed ? 600 : undefined },
          }, chipText)
        ))
      })
      if (redBelow !== null) rows.push(React.createElement('p', { key: 'red', className: 'slp-panel-note' }, tf('providerRedBelowTitle', { v: fmtMoney(redBelow, data.currency || balances[0] && balances[0].currency) })))
      if (typeof data.isAvailable === 'boolean') {
        titles.push(t(data.isAvailable ? 'providerAvailable' : 'providerUnavailable'))
        rows.push(React.createElement('p', { key: 'availability', className: 'slp-panel-note' }, t(data.isAvailable ? 'providerAvailable' : 'providerUnavailable')))
      }
      return { segs: segs, rows: rows, titles: titles }
    }
    // A gateway subscription can carry a long display name. Nine code points is
    // enough to identify it in the header; the details heading keeps the full
    // name. The clipped class fades the last few pixels instead of a hard cut.
    var QUOTA_NAME_MAX = 9
    function clipQuotaName(text) {
      var chars = Array.from(String(text === undefined || text === null ? '' : text))
      if (chars.length <= QUOTA_NAME_MAX) return { text: chars.join(''), clipped: false }
      return { text: chars.slice(0, QUOTA_NAME_MAX).join('').trimEnd(), clipped: true }
    }

    // Every quota chip: a wallet balance, or subscription windows in the shape
    // lib/quota-window.js describes. Click opens details; Refresh forces a query.
    function QuotaLine(props) {
      var dismiss = useQuotaPanel(props.onPanelOpen)
      var kind = SUBSCRIPTIONS[props.kind], provider = props.provider, data = props.data
      if (kind && !kind.short) kind = null
      // A generic Magpie row can still name a subscription this plugin knows
      // (`agy-cli` is Antigravity). Use its local name for the chip and panel;
      // unrelated ids keep Magpie's own label.
      var alias = !kind ? SUBSCRIPTIONS[subscriptionKindOf((data && data.id) || (provider && provider.id))] : null
      var short = kind ? t(kind.short) : alias && alias.short ? t(alias.short) : (data && data.label) || (provider && provider.label) || (provider && provider.id) || 'provider'
      // Unknown gateway subscription names can be arbitrarily long. Keep the
      // chip compact; a balance name and the details heading stay complete.
      var shown = !kind && !alias && data && data.style !== 'balance' ? clipQuotaName(short) : { text: short, clipped: false }
      var balance = data ? data.style === 'balance' : false
      var view = data ? (balance ? balanceView(data, short) : windowsView(data, short, Object.assign({}, props, { holdTitle: dismiss.titleProps }))) : null
      var hasTrigger = !props.error && !!view && (view.segs.length > 0 || !(kind && kind.unknown))
      React.useEffect(function () {
        if (!hasTrigger && dismiss.open) dismiss.setOpen(false)
      }, [hasTrigger, dismiss.open])
      if (props.error) return quotaPlaceholder(short, quotaErrorText(props.kind, props.error, provider), props.refresh, props, dismiss.titleProps)
      if (!data) return quotaPlaceholder(short, t('quotaLoading'))
      if (!view.segs.length && kind && kind.unknown) return quotaPlaceholder(short, t(kind.unknown), props.refresh)
      var label = shown.text
      if (view.manyAccounts && data.priority !== undefined) {
        var acctIndex = data.accounts.findIndex(function (account) { return account.fileName === data.selectedFileName })
        if (acctIndex !== -1) label += ' #' + (acctIndex + 1)
      }
      var heading = kind ? t(kind.title) : alias && alias.title ? t(alias.title) : short + ' · ' + t(balance ? 'setBalanceSource' : 'setSubscriptionSource')
      if (data.email && !view.manyAccounts) heading += ' (' + data.email + ')'
      return quotaShell(dismiss, props, label, view.titles.join(' · '), view.segs.length ? view.segs : React.createElement('span', { key: 'unknown' }, '—'),
        dismiss.open ? quotaPanel(heading, view.rows, props, data.fetchedAt, !balance) : null, shown.clipped ? 'slp-quota-name-clipped' : '')
    }
    // 当前会话模型查询（宿主读会话日志 request/header，10s 按会话缓存）。
    // 新会话不继承其他会话的模型；在宿主返回权威结果前保持 loading，
    // 避免把错误的 provider quota 请求到另一个会话上；
    // 同一会话在 step/turn 刷新时保持已解析的模型状态（stale-while-revalidate），
    // 避免头部芯片因短暂重置为 loading 导致卸载闪烁。
    function useSessionModel(sessionId, refreshKey, enabled) {
      var resolveInitial = function (sid) {
        if (!sid || !enabled) return { status: 'unknown', model: null, error: null, sessionId: sid }
        return { status: 'loading', model: null, error: null, sessionId: sid }
      }
      var [state, setState] = React.useState(function () { return resolveInitial(sessionId) })
      var prevSessionRef = React.useRef(sessionId)

      React.useEffect(function () {
        var alive = true
        var sessionChanged = prevSessionRef.current !== sessionId
        prevSessionRef.current = sessionId

        if (!enabled || !sessionId) {
          setState({ status: 'unknown', model: null, error: null, sessionId: sessionId })
          return function () { alive = false }
        }

        if (sessionChanged) {
          setState(resolveInitial(sessionId))
        }

        var controller = new AbortController()
        apiSessionModel(sessionId, controller.signal).then(function (result) {
          if (!alive) return
          if (result && result.ok) {
            setState(function (prev) {
              if (prev && prev.sessionId === sessionId && prev.status === 'resolved' && !prev.error) {
                var prevM = prev.model
                var nextM = result.data
                if (prevM === nextM) return prev
                if (prevM && nextM && prevM.model === nextM.model && prevM.provider === nextM.provider) {
                  return prev
                }
              }
              return { status: 'resolved', model: result.data || null, error: null, sessionId: sessionId }
            })
          } else {
            setState(function (prev) {
              if (!sessionChanged && prev && prev.sessionId === sessionId && prev.status === 'resolved') return prev
              return { status: 'unknown', model: null, error: (result && result.error) || 'network', sessionId: sessionId }
            })
          }
        })
        return function () { alive = false; controller.abort() }
      }, [sessionId, refreshKey, enabled])

      return state.sessionId === sessionId ? state : resolveInitial(sessionId)
    }

