    var GIT_ERROR_TEXT = { 'git-not-found': 'gitErrNotFound', 'git-unsafe-repo': 'gitErrUnsafe', 'git-too-many-files': 'gitErrTooMany',
      'git-timeout': 'gitErrTimeout', 'git-invalid-cwd': 'gitErrInvalidCwd', 'git-failed': 'gitErrFailed', network: 'gitErrNetwork' }
    // One slow answer is common on a busy disk or a network mount, so these need a
    // second failure before the chip reports them.
    var GIT_TRANSIENT_ERRORS = ['git-timeout', 'network']
    var GIT_TRANSIENT_RETRY_MS = 16000 // Just past the Host's 15 s error cache.
    function gitErrorText(error) {
      return Object.prototype.hasOwnProperty.call(GIT_ERROR_TEXT, error) ? t(GIT_ERROR_TEXT[error]) : null
    }
    function gitErrorVisible(error, failures) {
      return gitErrorText(error) !== null && (GIT_TRANSIENT_ERRORS.indexOf(error) === -1 || failures >= 2)
    }
    var GIT_BADGE_TEXT = { staged: 'S', unstaged: 'M', both: 'SM', untracked: '?', conflict: '!' }
    function unwrapWorkspacePath(value) {
      if (typeof value === 'string') return value || null
      if (Array.isArray(value)) {
        for (var i = 0; i < value.length; i++) {
          var item = unwrapWorkspacePath(value[i])
          if (item) return item
        }
        return null
      }
      if (value && typeof value === 'object') {
        if (typeof value.path === 'string' && value.path) return value.path
        if (typeof value.cwd === 'string' && value.cwd) return value.cwd
      }
      return null
    }
    // Linked worktree badge data. DSH 0.4 reports the session's active worktree
    // through `sessionWorktree`; older Hosts used `forgeWorktree`, and the
    // `worktree` creation log remains the last fallback.
    function worktreeInfoOf(sessionWorktree, forgeWorktree, worktreeLog, resolvedCwd, repoRoot) {
      if (sessionWorktree && typeof sessionWorktree === 'object' &&
          typeof sessionWorktree.path === 'string' && sessionWorktree.path) {
        return { branch: sessionWorktree.branch || null, baseCommit: sessionWorktree.baseCommit || null }
      }
      if (forgeWorktree && forgeWorktree.linked === true) {
        return { branch: forgeWorktree.branch || null, baseCommit: forgeWorktree.commit || null }
      }
      if (Array.isArray(worktreeLog)) {
        for (var i = worktreeLog.length - 1; i >= 0; i--) {
          var entry = worktreeLog[i]
          var wt = entry && entry.worktree
          if (wt && wt.path && ((resolvedCwd && (resolvedCwd === wt.path || resolvedCwd.indexOf(wt.path + '/') === 0)) || repoRoot === wt.path)) {
            return { branch: wt.branch || null, baseCommit: wt.baseCommit || null }
          }
        }
      }
      return null
    }
    // git 状态行：非仓库或取不到路径时不展示；是仓库却读不了时显示 ⎇ ? 并可重试；点击展开详情面板并刷新
    function GitLine(props) {
      var dismiss = useDismissiblePanel()
      var data = props.data
      if (props.execHost && props.execHost.id && (!data || !data.isRepo)) {
        return React.createElement('span', { className: 'slp-group slp-git' },
          React.createElement('span', { className: 'slp-git-branch slp-muted', title: tf('gitExecHostTitle', { host: props.execHost.id }) }, '⚙ ' + props.execHost.id))
      }
      var path = props.path ? React.createElement('span', { key: 'p', className: 'slp-git-path', title: props.fullPath || props.path }, props.path) : null
      if ((!data || !data.isRepo) && props.errorVisible) {
        return React.createElement('span', { className: 'slp-group slp-git' },
          React.createElement('button', { type: 'button', className: 'slp-git-trigger', title: gitErrorText(props.error) + ' · ' + t('gitRetry'),
            style: { opacity: props.busy && props.manual ? 0.6 : 1 }, onClick: function () { props.refresh(true) } },
            path, React.createElement('span', { key: 'br', className: 'slp-git-branch slp-muted' }, '⎇ ?')))
      }
      if (!data || !data.isRepo) return null
      var children = []
      // 智能截断的仓库路径（showCwd 开启时显示；完整路径放 title）
      if (path) children.push(path)
      var branch = data.branch || t('gitBranchNone')
      if (data.ahead > 0) branch += ' ↑' + data.ahead
      if (data.behind > 0) branch += ' ↓' + data.behind
      children.push(React.createElement('span', { key: 'br', className: 'slp-git-branch', title: branch }, '⎇ ' + branch))
      if (props.worktree) {
        children.push(React.createElement('span', { key: 'wt', className: 'slp-git-wt', title: t('gitWorktreeTitle') }, t('gitWorktreeBadge')))
      }
      var c = data.counts || {}
      if (c.staged > 0) children.push(React.createElement('span', { key: 's', className: 'slp-git-staged' }, t('gitStaged') + ' ' + c.staged))
      if (c.unstaged > 0) children.push(React.createElement('span', { key: 'u', className: 'slp-git-unstaged' }, t('gitUnstaged') + ' ' + c.unstaged))
      if (data.untrackedUnknown) children.push(React.createElement('span', { key: 'ut', title: t('gitUntrackedUnknown') }, '??'))
      else if (c.untracked > 0) children.push(React.createElement('span', { key: 'ut', title: t('gitUntracked') }, '?' + c.untracked))
      if (c.conflict > 0) children.push(React.createElement('span', { key: 'c', className: 'slp-git-conflict' }, t('gitConflict') + ' ' + c.conflict))
      var lineStats = data.lineStats || {}
      if (Number(lineStats.added) > 0) children.push(React.createElement('span', { key: 'la', className: 'slp-git-added', title: t('gitDiffTitle') + ' · +' + lineStats.added }, '+' + compactCount(lineStats.added)))
      if (Number(lineStats.deleted) > 0) children.push(React.createElement('span', { key: 'ld', className: 'slp-git-deleted', title: t('gitDiffTitle') + ' · -' + lineStats.deleted }, '-' + compactCount(lineStats.deleted)))
      if (data.lineStatsError) children.push(React.createElement('span', { key: 'unknown', title: t('gitLinesUnknown') }, '+/− ?'))
      if (props.stale) children.push(React.createElement('span', { key: 'stale', className: 'slp-err', title: t('gitStale') + (gitErrorText(props.error) ? ' · ' + gitErrorText(props.error) : '') }, '!'))
      var titleExtra = c.untracked > 0 ? ' · ' + t('gitUntracked') + ' ' + c.untracked : ''
      var panel = null
      if (dismiss.open) {
        var entries = Array.isArray(data.fileEntries) && data.fileEntries.length
          ? data.fileEntries
          : (Array.isArray(data.files) ? data.files.map(function (p) { return { path: p, kind: 'unstaged', xy: 'M' } }) : [])
        var locationText = data.remote ? data.remote.host + ':' + data.remote.root : (props.fullPath || data.repoRoot || '')
        var baseCommit = props.worktree && typeof props.worktree.baseCommit === 'string' && props.worktree.baseCommit
          ? props.worktree.baseCommit.slice(0, 7) : null
        var hasLineStats = !!(data.lineStats && (Number.isFinite(Number(data.lineStats.added)) || Number.isFinite(Number(data.lineStats.deleted))))
        panel = React.createElement('div', { className: 'slp-panel slp-git-panel', role: 'region', 'aria-label': t('gitPanelTitle') },
          React.createElement('div', { className: 'slp-git-head' },
            React.createElement('strong', null, '⎇ ' + branch,
              props.worktree ? React.createElement('span', { className: 'slp-git-wt', title: t('gitWorktreeTitle') }, ' ' + t('gitWorktreeBadge')) : null),
            React.createElement('button', { type: 'button', className: 'slp-link-btn',
              onClick: function () { if (typeof props.refresh === 'function') props.refresh(true) } }, t('refreshNow'))),
          locationText || baseCommit ? React.createElement('p', { className: 'slp-panel-note slp-git-meta', title: locationText || undefined },
            locationText + (baseCommit ? (locationText ? ' · ' : '') + baseCommit : '')) : null,
          hasLineStats ? React.createElement('p', { className: 'slp-panel-note slp-git-stats', title: t('gitDiffTitle') },
            React.createElement('span', { className: 'slp-git-added' }, '+' + (Number(lineStats.added) || 0)),
            ' / ',
            React.createElement('span', { className: 'slp-git-deleted' }, '-' + (Number(lineStats.deleted) || 0))) : null,
          React.createElement('div', { className: 'slp-git-files' },
            entries.length
              ? entries.map(function (entry, idx) {
                  var kind = entry.kind || 'unstaged'
                  return React.createElement('div', { key: (entry.path || '') + ':' + idx, className: 'slp-git-file' },
                    React.createElement('span', { className: 'slp-git-badge', 'data-kind': kind, title: entry.xy || kind }, GIT_BADGE_TEXT[kind] || 'M'),
                    React.createElement('span', { className: 'slp-git-file-path', title: entry.path || '' }, entry.path || ''))
                })
              : (!data.untrackedUnknown ? React.createElement('p', { className: 'slp-panel-note' }, t('gitClean')) : null),
            data.untrackedUnknown ? React.createElement('p', { className: 'slp-panel-note' }, t('gitUntrackedUnknown')) : null))
      }
      return React.createElement('span', { className: 'slp-group slp-git', ref: dismiss.rootRef, onBlur: dismiss.onBlur },
        React.createElement('button', {
          type: 'button',
          className: 'slp-git-trigger',
          title: t('gitTitle') + titleExtra,
          'aria-expanded': dismiss.open,
          style: { opacity: props.busy && props.manual ? 0.6 : 1 },
          onClick: function () {
            var opening = !dismiss.open
            dismiss.toggle()
            if (opening && typeof props.refresh === 'function') props.refresh(true)
          },
        }, children),
        panel
      )
    }

    var childBaselineIds = new WeakMap()
    function childIds(state) {
      var ids = state && state.ids
      if (!Array.isArray(ids)) return null
      var cached = childBaselineIds.get(ids)
      if (!cached) { cached = new Set(ids); childBaselineIds.set(ids, cached) }
      return cached
    }
    function childRunning(child, state, statuses, ids, records) {
      var status = statuses && typeof statuses.get === 'function' && statuses.get(child.id)
      if (status && typeof status.running === 'boolean') return status.running
      var summary = state && state.byId && state.byId[child.id]
      if (summary && ids && ids.has(child.id) && typeof summary.running === 'boolean') return summary.running
      // External children have no child Session at all, so the parent's own
      // settlement record is the only durable source: no settlement yet means
      // the activation is still live.
      var record = records && typeof records.get === 'function' ? records.get(child.id) : null
      return record && typeof record.settledAt === 'number' ? false : record ? true : null
    }
    // One character per child, with no model/timing reads or JSON allocation.
    function childRunningKey(catalog, state, statuses, records) {
      var ids = childIds(state), key = ''
      for (var child of catalog) {
        var running = childRunning(child, state, statuses, ids, records)
        key += running === true ? '1' : running === false ? '0' : '?'
      }
      return key
    }
    function childActivityRows(catalog, state, statuses, records) {
      var ids = childIds(state)
      return (Array.isArray(catalog) ? catalog : []).map(function (child) {
        var summary = state && state.byId && state.byId[child.id]
        // byId also contains synthetic catalog rows whose default false is
        // not a Host observation. Only ids members carry a real baseline.
        var running = childRunning(child, state, statuses, ids, records)
        var projection = state && state.projectionsBySession && state.projectionsBySession[child.id]
        var values = Object.assign({}, summary && summary.projectionValues, projection && projection.values)
        var usedModel = values.modelSelection && values.modelSelection.lastUsed
        var identity = values.subagent
        var record = records && typeof records.get === 'function' ? records.get(child.id) : null
        return { id: child.id, label: child.label || child.name || child.id, running: typeof running === 'boolean' ? running : null,
          mode: child.mode === 'one-shot' || child.mode === 'continuable' || child.mode === 'external' ? child.mode : identity && identity.mode || 'unknown',
          model: usedModel && typeof usedModel.model === 'string' ? usedModel.model : null,
          effort: usedModel && typeof usedModel.reasoningEffort === 'string' && usedModel.reasoningEffort ? usedModel.reasoningEffort : null,
          timing: values.subagentTiming || null, createdAt: child.createdAt || 0,
          recordedAt: record && typeof record.createdAt === 'number' ? record.createdAt : null,
          settledAt: record && typeof record.settledAt === 'number' ? record.settledAt : null }
      })
    }
    function childElapsed(row, now) {
      var timing = row.timing
      if (timing && typeof timing.settledMs === 'number' && Number.isFinite(timing.settledMs) && timing.settledMs >= 0) {
        var elapsed = timing.settledMs, active = timing.active
        if (active) {
          var end = row.running === true ? now : active.through
          if (!Number.isFinite(end) || !Number.isFinite(active.since)) return null
          elapsed += Math.max(0, end - active.since)
        }
        return Math.floor(elapsed / 1000)
      }
      // No child-session timing: fall back to the parent's catalog and
      // settlement record, which is all an external child ever has.
      if (typeof row.recordedAt !== 'number' || !Number.isFinite(row.recordedAt)) return null
      var stop = row.running === true ? now : row.settledAt
      if (typeof stop !== 'number' || !Number.isFinite(stop) || stop < row.recordedAt) return null
      return Math.floor((stop - row.recordedAt) / 1000)
    }
    function ActivityRow(props) {
      var catalog = typeof props.useProjection === 'function' ? props.useProjection('subagentCatalog') : null
      var settlement = typeof props.useProjection === 'function' ? props.useProjection('statuslineSubagents') : null
      var list = Array.isArray(catalog) ? catalog : []
      // Direct-child discovery and settlement from the parent's own log. It is
      // the only source for children without a Session (external backends).
      var records = new Map()
      if (settlement && Array.isArray(settlement.children)) {
        for (var record of settlement.children) records.set(record.id, record)
      }
      var dismiss = useDismissiblePanel(), visible = usePageVisible(true)
      // Status counters remain live while collapsed; hidden pages and collapsed
      // details do not walk models, efforts, or timing projections.
      var runningKey = typeof props.useSessions === 'function' ? props.useSessions(function (state) {
        return visible ? childRunningKey(list, state, null, records) : ''
      }) : ''
      var statusKey = typeof props.useSessionStatus === 'function' ? props.useSessionStatus(function (statuses) {
        return visible ? childRunningKey(list, null, statuses, null) : ''
      }) : null
      var lifecycle = React.useRef(null), repaint = React.useState(0)[1], wallNow = Date.now()
      if (!lifecycle.current || lifecycle.current.sessionId !== props.sessionId) lifecycle.current = { sessionId: props.sessionId, stops: new Map() }
      var stops = lifecycle.current.stops, present = new Set(), nextAt = null, rows = []
      var active = 0, stopped = 0, unknown = 0
      if (visible) {
        list.forEach(function (child, index) {
          var flag = statusKey && statusKey[index] !== '?' ? statusKey[index] : runningKey && runningKey[index]
          var running = flag === '1' ? true : flag === '0' ? false : null, faded = false
          present.add(child.id)
          // Progress includes expired detail rows; fading must not change N/N.
          if (running === true) active++
          else if (running === false) stopped++
          else unknown++
          if (props.preview || running !== false) stops.delete(child.id)
          else {
            // The fade window belongs to the *stop*, not to this mount. Using the
            // mount time made every session switch, remount or transient "running"
            // flap replay the 5s fade plus 15s removal for children that settled
            // hours ago — the chip appearing out of nowhere and then leaving.
            if (!stops.has(child.id)) {
              var record = records.get(child.id)
              var settledAt = record && typeof record.settledAt === 'number' ? record.settledAt : null
              stops.set(child.id, settledAt === null ? wallNow : Math.min(wallNow, settledAt))
            }
            var stoppedAt = stops.get(child.id), age = Math.max(0, wallNow - stoppedAt)
            if (age >= 15000) return
            faded = age >= 5000
            var boundary = stoppedAt + (faded ? 15000 : 5000)
            nextAt = nextAt === null ? boundary : Math.min(nextAt, boundary)
          }
          rows.push(Object.assign({}, child, { running: running, faded: faded }))
        })
        stops.forEach(function (_, id) { if (!present.has(id)) stops.delete(id) })
      }
      // One deadline timer, even with many children. Hidden tabs retain absolute
      // stop times but do no work; resuming a child clears its old deadline.
      React.useEffect(function () {
        if (props.preview || !visible || nextAt === null) return undefined
        var timer = setTimeout(function () { repaint(function (n) { return n + 1 }) }, Math.max(0, nextAt - Date.now()))
        return function () { clearTimeout(timer) }
      }, [visible, nextAt, props.preview, props.sessionId])
      var now = usePeakClock(!props.preview && visible && dismiss.open && active > 0)
      // Running agents first, followed by recent agents; only visible details
      // need cold-session timing reads.
      var shown = dismiss.open && visible ? rows.slice().reverse().sort(function (a, b) { return Number(b.running === true) - Number(a.running === true) || (b.createdAt || 0) - (a.createdAt || 0) }).slice(0, 12) : []
      // External children have no Session to refresh; asking for one only
      // creates a failed projection load for an id the Host cannot resolve.
      var idsKey = JSON.stringify(shown.filter(function (row) { return row.mode !== 'external' }).map(function (row) { return row.id }))
      var detailsKey = typeof props.useSessions === 'function' ? props.useSessions(function (state) {
        return visible && dismiss.open ? JSON.stringify(childActivityRows(shown, state, null, records)) : ''
      }) : visible && dismiss.open ? JSON.stringify(childActivityRows(shown, null, null, records)) : ''
      if (detailsKey) {
        var details = JSON.parse(detailsKey)
        shown = shown.map(function (row, index) { return Object.assign({}, details[index], { running: row.running, faded: row.faded }) })
      }
      React.useEffect(function () {
        if (props.preview || !visible || !dismiss.open || !CTX) return undefined
        var sessions
        try { sessions = CTX.get('sessions') } catch (_) { return undefined }
        if (!sessions || typeof sessions.refreshProjections !== 'function') return undefined
        JSON.parse(idsKey).forEach(function (id) { Promise.resolve(sessions.refreshProjections(id)).catch(function () {}) })
        return undefined
      }, [visible, dismiss.open, idsKey, props.preview])
      var hasActivity = visible && Array.isArray(catalog) && rows.length > 0
      React.useEffect(function () {
        if (!hasActivity && dismiss.open) dismiss.setOpen(false)
      }, [hasActivity, dismiss.open])
      if (!hasActivity) return null
      var label = tf('activitySummary', { stopped: stopped, total: list.length }) + (unknown ? ' · ?' + unknown : '')
      return React.createElement('span', { className: 'slp-group slp-activity', ref: dismiss.rootRef, onBlur: dismiss.onBlur },
        React.createElement('button', { type: 'button', className: 'slp-activity-trigger', style: { opacity: rows.every(function (row) { return row.faded }) ? 0.6 : 1, transition: "opacity var(--slp-ui) var(--slp-ease)" }, 'data-peek': tf('activitySummaryTitle', { active: active, stopped: stopped, unknown: unknown }), 'aria-label': tf('activitySummaryTitle', { active: active, stopped: stopped, unknown: unknown }), 'aria-expanded': dismiss.open,
          onClick: dismiss.toggle }, label),
        dismiss.open ? React.createElement('div', { className: 'slp-panel slp-activity-panel slp-subagent-panel', role: 'region', 'aria-label': t('activityTitle') },
          React.createElement('strong', null, 'Subagents'),
          React.createElement('p', { className: 'slp-subagent-summary' }, [active ? tf('activityRunning', { n: active }) : null,
            stopped ? tf('activityDone', { n: stopped }) : null, unknown ? tf('activityUnknown', { n: unknown }) : null].filter(Boolean).join(' · ')),
          shown.map(function (row) {
            var seconds = childElapsed(row, now)
            return React.createElement('div', { key: row.id, className: 'slp-activity-item', style: { opacity: row.faded ? 0.6 : 1, transition: "opacity var(--slp-ui) var(--slp-ease)" } },
              React.createElement('span', { className: 'slp-subagent-title', title: row.label }, row.label),
              row.model || row.effort ? React.createElement('div', { className: 'slp-subagent-model-row' },
                React.createElement('span', { className: 'slp-subagent-model', title: t('activityLastModel') + ': ' + (row.model || '—') }, row.model || '—'),
                row.effort ? React.createElement('span', { className: 'slp-subagent-effort', title: t('activityEffort') + ': ' + row.effort }, row.effort) : null) : null,
              React.createElement('div', { className: 'slp-subagent-state-row' },
                React.createElement('span', null,
                  React.createElement('span', { className: 'slp-subagent-status', 'data-running': row.running }, t(row.running === true ? 'activityRunningState' : row.running === false ? 'activityStoppedState' : 'activityUnknownState')),
                  ' · ' + t(row.mode === 'one-shot' ? 'activityOneShot' : row.mode === 'continuable' ? 'activityContinuable' : row.mode === 'external' ? 'activityExternal' : 'activityModeUnknown')),
                React.createElement('time', null, seconds === null ? '—' : peakCountdown(seconds))))
          }),
          rows.length > shown.length ? React.createElement('p', null, '+' + (rows.length - shown.length)) : null) : null)
    }
    function toolElapsed(row, now) {
      if (typeof row.startedAt !== 'number' || !Number.isFinite(row.startedAt)) return null
      var end = row.status === 'running' ? now : row.endedAt
      return typeof end === 'number' && Number.isFinite(end) && end >= row.startedAt ? Math.floor((end - row.startedAt) / 1000) : null
    }
    function ToolActivityRow(props) {
      var data = typeof props.useProjection === 'function' ? props.useProjection('statuslineToolActivity') : null
      var running = props.preview ? true : typeof props.useSessionStatus === 'function' ? props.useSessionStatus(function (statuses) {
        var status = sessionStatusOf(statuses, props.sessionId)
        return status && typeof status.running === 'boolean' ? status.running : null
      }) : null
      var dismiss = useDismissiblePanel(), visible = usePageVisible(true)
      var rows = data && Array.isArray(data.tools) ? data.tools : []
      var pending = running === true ? rows.filter(function (row) { return row.status === 'running' }) : []
      var now = usePeakClock(!props.preview && visible && dismiss.open && pending.length > 0)
      // Show while a tool runs, while a running session has not reported a count
      // yet, or while the panel is open; otherwise there is nothing to say.
      var show = pending.length > 0 || (running === true && data.activeCount === null) || dismiss.open
      if (!visible || !data || !show) return null
      if (!pending.length && !rows.length) return null
      var names = pending.slice(0, 2).map(function (row) { return row.name || '—' }).join(' · ')
      var extra = running !== true ? 0 : typeof data.activeCount === 'number' ? Math.max(0, data.activeCount - 2) : null
      var count = running === false ? 0 : running !== true || typeof data.activeCount !== 'number' ? null : data.activeCount
      var label = t('toolsLabel') + ' ' + (count === null ? '?' : count)
      var title = t('toolsTitle') + (names ? ': ' + names + (extra ? ' +' + extra : extra === null ? ' +?' : '') : '') + '\n' + t('toolsTimingHint')
      var shown = pending.concat(rows.filter(function (row) { return pending.indexOf(row) === -1 }).slice().reverse()).slice(0, 12)
      var statusLabels = { running: 'toolsRunning', completed: 'toolsCompleted', failed: 'toolsFailed', cancelled: 'toolsCancelled', 'not-started': 'toolsNotStarted', unknown: 'toolsUnknown', stopped: 'toolsStopped' }
      return React.createElement('span', { className: 'slp-group slp-tools', ref: dismiss.rootRef, onBlur: dismiss.onBlur },
        React.createElement('button', { type: 'button', className: 'slp-activity-trigger', 'data-peek': title, 'aria-label': label, 'aria-expanded': dismiss.open,
          onClick: dismiss.toggle }, label),
        dismiss.open ? React.createElement('div', { className: 'slp-panel slp-activity-panel', role: 'region', 'aria-label': t('toolsTitle') },
          React.createElement('strong', null, t('toolsTitle')),
          React.createElement('div', { className: 'slp-panel-scroll' }, shown.map(function (row) {
            var actual = running === true || row.status !== 'running' ? row : Object.assign({}, row, { status: running === false ? 'stopped' : 'unknown' })
            var seconds = toolElapsed(actual, props.preview ? row.startedAt + 12000 : now)
            return React.createElement('div', { key: row.callId, className: 'slp-activity-item' },
              React.createElement('span', { className: 'slp-tool-name', title: row.name || '' }, row.name || '—'),
              React.createElement('span', { className: actual.status === 'failed' ? 'slp-err' : '' }, t(statusLabels[actual.status] || 'toolsUnknown')),
              React.createElement('span', null, seconds === null ? '—' : peakCountdown(seconds)))
          })),
          data.truncated ? React.createElement('p', null, t('toolsIncomplete')) : null,
          rows.length > shown.length ? React.createElement('p', null, '+' + (rows.length - shown.length)) : null) : null)
    }
    function estimateMoney(value, symbol) {
      symbol = symbol || '¥'
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return '—'
      return symbol + value.toFixed(2)
    }
    // Each request has one tariff, so a bucket carries one amount per currency.
    var COST_CURRENCIES = [['Cny', '¥'], ['Usd', '$']]
    function costAmounts(bucket) {
      return COST_CURRENCIES.map(function (currency) { return { key: currency[0], symbol: currency[1], amount: bucket['amount' + currency[0]] } })
        .filter(function (item) { return typeof item.amount === 'number' })
    }
    function estimateCost(bucket, compact) {
      if (!bucket || !bucket.pricedMessages) return t('costUnknown')
      var parts = costAmounts(bucket).map(function (item) { return estimateMoney(item.amount, item.symbol) })
      if (!parts.length) return t('costUnknown')
      var text = parts.join(' + ')
      return text + (!compact && bucket.unpricedMessages ? ' (' + t('costPartial') + ')' : '')
    }
    // Average spend per hour across the session's request span; short spans swing too much.
    function costPerHour(data) {
      var span = data && data.activeTo - data.activeFrom
      if (!(span >= 5 * 60000) || !data.session || !data.session.pricedMessages) return null
      var parts = costAmounts(data.session).map(function (item) { return estimateMoney(item.amount / (span / 3600000), item.symbol) })
      return parts.length ? tf('costPerHour', { v: '≈' + parts.join(' + ') }) : null
    }
    function costReasons(bucket) {
      var labels = { 'unsupported-provider': 'costReasonProvider', 'unsupported-model': 'costReasonModel',
        'missing-or-invalid-usage': 'costReasonUsage', 'inconsistent-usage': 'costReasonInconsistent',
        'cache-write-rate-unknown': 'costReasonWrite', 'cache-read-rate-unknown': 'costReasonRead',
        'request-time-unknown': 'costReasonTime', 'historical-price-unknown': 'costReasonHistory',
        'tariff-window-unknown': 'costReasonTariff', 'missing-settlement': 'costReasonSettlement',
        'usage-overflow': 'costReasonOverflow', 'cost-overflow': 'costReasonOverflow', 'invalid-price': 'costReasonPrice' }
      return Object.keys(bucket.reasons || {}).map(function (reason) { return (labels[reason] ? t(labels[reason]) : t('costUnknown')) + ' ×' + bucket.reasons[reason] }).join(' · ')
    }
    function costBreakdownTables(bucket) {
      if (!bucket.breakdown) return null
      return COST_CURRENCIES.map(function (currency) {
        var total = bucket['amount' + currency[0]]
        if (typeof total !== 'number') return null
        var specs = [['input', 'costInput'], ['cache', 'costCache'], ['output', 'costOutput']]
        var items = specs.map(function (spec) {
          var part = bucket.breakdown[spec[0]], amount = part && part['amount' + currency[0]]
          return part && typeof amount === 'number' ? { spec: spec, part: part, amount: amount } : null
        })
        if (items.some(function (item) { return !item })) return null
        var shares = total > 0 ? largestRemainderPct(items.map(function (item) { return item.amount })) : null
        var segments = []
        var rows = items.map(function (item, index) {
          var spec = item.spec, part = item.part, amount = item.amount
          var cost = estimateMoney(amount, currency[1])
          var tokens = part['tokens' + currency[0]], tokenText = typeof tokens === 'number' ? tokens < 1000 ? (tokens / 1000) + 'K' : formatTokens(tokens) : '—'
          var percent = total > 0 ? amount / total * 100 : 0
          var share = shares ? shares[index] + '%' : '—'
          if (percent > 0) segments.push(React.createElement('span', { key: spec[0], className: 'slp-cost-segment slp-cost-tint', 'data-kind': spec[0], style: { width: percent + '%' } }))
          return React.createElement('tr', { key: spec[0] }, React.createElement('td', null,
            React.createElement('span', { className: 'slp-cost-label' },
              React.createElement('span', { className: 'slp-cost-swatch slp-cost-tint', 'data-kind': spec[0], 'aria-hidden': true }), t(spec[1]))),
            React.createElement('td', { className: 'slp-cost-tokens', title: typeof tokens === 'number' ? String(tokens) + ' tokens' : t('costTokensPending') }, tokenText),
            React.createElement('td', null, cost), React.createElement('td', null, share))
        })
        return React.createElement('div', { key: currency[0] },
          React.createElement('div', { className: 'slp-cost-bar', 'aria-hidden': true }, segments),
          React.createElement('table', { className: 'slp-cost-table', 'aria-label': t('costTitle') + ' ' + currency[1] },
            React.createElement('thead', null, React.createElement('tr', null,
              ['costKind', 'costTokens', 'costAmount', 'costShare'].map(function (label) { return React.createElement('th', { key: label, scope: 'col' }, t(label)) }))),
            React.createElement('tbody', null, rows)))
      })
    }
    // Today's total across sessions. It is not part of the projection: the Host
    // reads it from the logs and caches it for a minute, so an open panel asks at
    // most that often.
    // `active` is the panel's open state: the figure is one line inside that panel,
    // and a Host refresh walks the session corpus (a log whose file was touched
    // today is replayed whole). Asking while the panel is shut spent that work on
    // a line nobody could read, every minute, for the life of the page.
    function subagentCostSummary(catalog, sessionsState) {
      var list = Array.isArray(catalog) ? catalog : []
      var projections = sessionsState && sessionsState.projectionsBySession
      if (!list.length || !projections) return null
      var count = 0, cny = 0, usd = 0, hasCny = false, hasUsd = false
      for (var i = 0; i < list.length; i++) {
        var child = list[i]
        if (!child || !child.id) continue
        var entry = projections[child.id]
        var metrics = entry && entry.values && entry.values.statuslineMetrics && entry.values.statuslineMetrics.session
        if (!metrics || !(metrics.pricedMessages > 0)) continue
        count++
        if (typeof metrics.amountCny === 'number' && Number.isFinite(metrics.amountCny)) { cny += metrics.amountCny; hasCny = true }
        if (typeof metrics.amountUsd === 'number' && Number.isFinite(metrics.amountUsd)) { usd += metrics.amountUsd; hasUsd = true }
      }
      return count > 0 ? { count: count, amountCny: hasCny ? cny : null, amountUsd: hasUsd ? usd : null } : null
    }
    function budgetProgress(today, config) {
      if (!today || !config) return []
      var out = []
      var specs = [['Cny', '¥', 'cnyUnits', 'dailyBudgetCny'], ['Usd', '$', 'usdUnits', 'dailyBudgetUsd']]
      for (var i = 0; i < specs.length; i++) {
        var key = specs[i][0], symbol = specs[i][1], unitsKey = specs[i][2], limitKey = specs[i][3]
        var limit = Number(config[limitKey])
        if (!(Number.isFinite(limit) && limit > 0)) continue
        var spent = (Number(today[unitsKey]) || 0) / 100000000
        var pct = Math.round(spent / limit * 100)
        var level = pct >= 100 ? 'over' : pct >= 80 ? 'warn' : 'ok'
        out.push({ key: key, symbol: symbol, spent: spent, limit: limit, pct: pct, level: level })
      }
      return out
    }
    function useTodaySpend(active) {
      var pair = React.useState(null)
      var visible = usePageVisible(active === true)
      React.useEffect(function () {
        if (!visible) return undefined
        var alive = true
        var controller = null
        // Nothing to ask when the page has no fetch (tests, an embedded host).
        if (typeof fetch !== 'function') return undefined
        var load = function () {
          if (controller) controller.abort()
          controller = typeof AbortController === 'function' ? new AbortController() : null
          fetch('/statusline/api/today-spend?days=7', { headers: { accept: 'application/json' }, signal: controller ? controller.signal : undefined })
            .then(function (response) { return response.json() })
            .then(function (body) { if (alive && body && body.ok && body.data && body.data.supported) pair[1](body.data) })
            .catch(function () { /* the per-session figure still stands */ })
        }
        load()
        var timer = setInterval(load, 60000)
        return function () { alive = false; clearInterval(timer); if (controller) controller.abort() }
      }, [visible])
      return pair[0]
    }
    // The figure stays one line: the caveats are a tooltip, not a suffix, because a
    // wrapped second line in this panel is the expensive part, not the sentence.
    function todayCostText(today) {
      if (!today) return null
      var parts = []
      if (today.cnyUnits) parts.push(estimateMoney(today.cnyUnits / 100000000, '¥'))
      if (today.usdUnits) parts.push(estimateMoney(today.usdUnits / 100000000, '$'))
      if (!parts.length) return null
      var text = tf('costToday', { amount: parts.join(' + '), n: today.counted })
      // The unpriced count is short enough to belong on the line; it is the one
      // caveat worth reading without hovering.
      return today.unpriced ? text + ' · ' + tf('costTodayUnpriced', { n: today.unpriced }) : text
    }
    function todayCostDetail(today) {
      if (!today) return null
      var parts = []
      if (today.skipped) parts.push(tf('costTodayUnreadDetail', { n: today.skipped }))
      if (today.unpriced) parts.push(tf('costTodayLowerBound'))
      return parts.length ? parts.join(' · ') : null
    }
    function CostRow(props) {
      var data = typeof props.useProjection === 'function' ? props.useProjection('statuslineMetrics') : null
      var catalog = typeof props.useProjection === 'function' ? props.useProjection('subagentCatalog') : null
      var dismiss = useDismissiblePanel()
      var subagentKey = typeof props.useSessions === 'function' ? props.useSessions(function (state) {
        if (!dismiss.open) return ''
        var summary = subagentCostSummary(catalog, state)
        return summary ? JSON.stringify(summary) : ''
      }) : ''
      var subagents = subagentKey ? JSON.parse(subagentKey) : null
      var today = useTodaySpend(dismiss.open)
      if (!data || !data.session || !(data.session.pricedMessages + data.session.unpricedMessages)) return null
      var coverage = tf('costPriced', { n: data.session.pricedMessages }) + (data.session.unpricedMessages ? ' · ' + tf('costUnpriced', { n: data.session.unpricedMessages }) : '')
      var panel = null
      if (dismiss.open) {
        var sources = data.session.sources || {}, official = sources.official, reference = sources.openrouter,
          fallback = sources.fallback, snapshotReference = sources['fallback-reference'],
          cnyFallback = sources['deepseek-fallback'] || !data.session.sources
        var vendors = data.session.vendors || {}, vendorNames = { openai: 'OpenAI', anthropic: 'Anthropic', google: 'Google',
          zai: 'Z.ai', moonshotai: 'Moonshot', deepseek: 'DeepSeek', xai: 'xAI', mistral: 'Mistral', qwen: 'Qwen',
          minimax: 'MiniMax', xiaomi: 'Xiaomi', meta: 'Meta', 'ant-ling': 'Ant Ling', openrouter: 'OpenRouter' }
        var details = [], perHour = costPerHour(data)
        if (official) {
          details.push(tf('costNative', { version: data.catalog && data.catalog.version || '—', time: data.catalog && data.catalog.generatedAt ? new Date(data.catalog.generatedAt).toLocaleString() : '—', n: official }))
        }
        if (reference) {
          details.push(tf('costReference', { n: reference }))
        }
        if (fallback) {
          details.push(tf('costFallback', { time: data.catalog && data.catalog.fallbackAsOf ? new Date(data.catalog.fallbackAsOf).toLocaleString() : '—', n: fallback }))
        }
        if (snapshotReference) {
          details.push(tf('costFallbackReference', { n: snapshotReference }))
        }
        if (cnyFallback) {
          details.push(tf('costAsOf', { time: data.pricingAsOf ? new Date(data.pricingAsOf).toLocaleString() : '—' }))
        }
        var vendorNote = Object.keys(vendors).sort(function (a, b) { return vendors[b] - vendors[a] || a.localeCompare(b) })
          .map(function (key) { return vendorNames[key] || key }).join(' · ')
        var subLine = null
        if (subagents) {
          var subParts = COST_CURRENCIES.map(function (currency) {
            var val = subagents['amount' + currency[0]]
            return typeof val === 'number' ? estimateMoney(val, currency[1]) : null
          }).filter(Boolean)
          var totalParts = COST_CURRENCIES.map(function (currency) {
            var a = data.session && typeof data.session['amount' + currency[0]] === 'number' ? data.session['amount' + currency[0]] : null
            var b = typeof subagents['amount' + currency[0]] === 'number' ? subagents['amount' + currency[0]] : null
            if (a === null && b === null) return null
            return estimateMoney((a || 0) + (b || 0), currency[1])
          }).filter(Boolean)
          if (subParts.length && totalParts.length) {
            subLine = React.createElement('p', { className: 'slp-panel-note slp-cost-subagents' },
              tf('costWithSubagents', { n: subagents.count, sub: '≈' + subParts.join(' + '), total: '≈' + totalParts.join(' + ') }))
          }
        }
        var budgets = budgetProgress(today, props.config)
        var budgetNodes = budgets.length ? budgets.map(function (item) {
          return React.createElement('div', { key: item.key, className: 'slp-cost-budget', 'data-level': item.level },
            React.createElement('span', { className: 'slp-cost-budget-label' },
              tf('costBudgetProgress', { spent: estimateMoney(item.spent, item.symbol), limit: estimateMoney(item.limit, item.symbol), pct: item.pct })),
            React.createElement('span', { className: 'slp-cost-budget-track', 'aria-hidden': true },
              React.createElement('span', { className: 'slp-cost-budget-fill', style: { width: Math.min(100, Math.max(0, item.pct)) + '%' } })))
        }) : null
        var sparkNode = null
        var history = today && Array.isArray(today.history) ? today.history : null
        if (history && history.length >= 2) {
          var hasCny = history.some(function (day) { return day && Number(day.cnyUnits) > 0 })
          var hasUsd = history.some(function (day) { return day && Number(day.usdUnits) > 0 })
          if (hasCny || hasUsd) {
            var primaryKey = hasCny ? 'cnyUnits' : 'usdUnits'
            var maxVal = history.reduce(function (m, day) {
              var v = day && Number(day[primaryKey]) > 0 ? Number(day[primaryKey]) : 0
              return Math.max(m, v)
            }, 0)
            sparkNode = React.createElement('div', { className: 'slp-cost-spark', role: 'img', 'aria-label': t('costSparkLabel') },
              history.map(function (day, idx) {
                var cnyU = day && Number(day.cnyUnits) > 0 ? Number(day.cnyUnits) : 0
                var usdU = day && Number(day.usdUnits) > 0 ? Number(day.usdUnits) : 0
                var primaryVal = primaryKey === 'cnyUnits' ? cnyU : usdU
                var amtParts = []
                if (cnyU > 0) amtParts.push(estimateMoney(cnyU / 100000000, '¥'))
                if (usdU > 0) amtParts.push(estimateMoney(usdU / 100000000, '$'))
                var amtText = amtParts.length ? amtParts.join(' + ') : estimateMoney(0, primaryKey === 'cnyUnits' ? '¥' : '$')
                var pct = maxVal > 0 ? (primaryVal > 0 ? Math.max(12, Math.round(primaryVal / maxVal * 100)) : 0) : 0
                var label = (day && day.date ? day.date : '') + ': ' + amtText
                return React.createElement('span', { key: (day && day.date) || idx, className: 'slp-cost-spark-bar',
                  'data-today': idx === history.length - 1 ? 'true' : undefined, title: label },
                  React.createElement('span', { style: { height: pct + '%' } }))
              }))
          }
        }
        panel = React.createElement('div', { className: 'slp-panel slp-cost-panel', role: 'region', 'aria-label': t('costTitle') },
          React.createElement('div', { className: 'slp-cost-head' }, React.createElement('strong', null, t('costTitle')), details.length ? hint(details.join('\n')) : null),
          React.createElement('div', { className: 'slp-cost-amount' }, '≈' + estimateCost(data.session, true)),
          data.current && data.current.pricedMessages > 0 ? React.createElement('p', { className: 'slp-panel-note slp-cost-turn' }, tf('costCurrentTurn', { amount: '≈' + estimateCost(data.current, true) })) : null,
          costBreakdownTables(data.session),
          subLine,
          perHour ? React.createElement('p', { className: 'slp-panel-note' }, perHour) : null,
          !data.session.breakdown && data.session.pricedMessages ? React.createElement('p', { className: 'slp-panel-note' }, t('costBreakdownPending')) : null,
          React.createElement('p', { className: 'slp-panel-note' }, coverage + (vendorNote ? tf('costSourceNote', { list: vendorNote }) : '')),
          todayCostText(today) ? React.createElement('p', { className: 'slp-panel-note slp-cost-today', 'data-sessions': String(today.counted),
            'data-complete': today.complete === false ? 'false' : 'true', title: todayCostDetail(today) || undefined }, todayCostText(today)) : null,
          budgetNodes,
          sparkNode,
          data.session.unpricedMessages ? React.createElement('p', { className: 'slp-panel-note slp-cost-reasons', title: costReasons(data.session) }, costReasons(data.session)) : null)
      }
      return React.createElement('span', { className: 'slp-group slp-cost', ref: dismiss.rootRef, onBlur: dismiss.onBlur },
        React.createElement('button', { className: 'slp-cost-trigger', type: 'button', 'aria-expanded': dismiss.open,
          'data-peek': t('costTitle') + ' · ' + coverage + (data.session.unpricedMessages ? ' · ' + costReasons(data.session) : ''),
          'aria-label': t('costTitle') + ' ' + coverage,
          onClick: dismiss.toggle },
          '≈' + estimateCost(data.session, true)),
        panel)
    }
    var MCP_FOCUS_THROTTLE_MS = 5000
    function McpAlertRow(props) {
      var config = props.config
      var enabled = !!(config && config.enabled !== false && config.showMcpAlert !== false)
      var visible = usePageVisible(enabled)
      var dismiss = useDismissiblePanel()
      var pair = React.useState(null)
      var loadRef = React.useRef(null)
      React.useEffect(function () {
        if (!visible || typeof fetch !== 'function') return undefined
        var alive = true
        var lastLoadAt = 0
        var controller = null
        var load = function (force) {
          var now = Date.now()
          if (!force && lastLoadAt > 0 && now - lastLoadAt < MCP_FOCUS_THROTTLE_MS) return
          lastLoadAt = now
          if (controller) controller.abort()
          controller = typeof AbortController === 'function' ? new AbortController() : null
          fetch('/statusline/api/mcp-status', { headers: { accept: 'application/json' }, signal: controller ? controller.signal : undefined })
            .then(function (response) { return response.json() })
            .then(function (body) { if (alive && body && body.ok && body.data) pair[1](body.data) })
            .catch(function () { /* zero-noise: stay hidden on transient fetch errors */ })
        }
        var onFocus = function () { load(false) }
        loadRef.current = function () { load(true) }
        load(true)
        window.addEventListener('focus', onFocus)
        var timer = setInterval(function () { load(true) }, 60000)
        return function () {
          alive = false
          loadRef.current = null
          clearInterval(timer)
          window.removeEventListener('focus', onFocus)
          if (controller) controller.abort()
        }
      }, [visible])
      var data = pair[0]
      var hasUnhealthy = enabled && !!data && !!data.supported && Array.isArray(data.unhealthy) && data.unhealthy.length > 0
      React.useEffect(function () {
        if (!hasUnhealthy && dismiss.open) dismiss.setOpen(false)
      }, [hasUnhealthy, dismiss.open])
      if (!hasUnhealthy) return null
      return React.createElement('span', { className: 'slp-group slp-mcp', ref: dismiss.rootRef, onBlur: dismiss.onBlur },
        React.createElement('button', { type: 'button', className: 'slp-mcp-trigger', 'aria-expanded': dismiss.open,
          'aria-label': tf('mcpAlertAria', { n: data.unhealthy.length }), title: t('mcpAlertTitle'),
          onClick: dismiss.toggle }, 'MCP !' + data.unhealthy.length),
        dismiss.open ? React.createElement('div', { className: 'slp-panel slp-mcp-panel', role: 'region', 'aria-label': t('mcpAlertTitle') },
          React.createElement('div', { className: 'slp-mcp-head' },
            React.createElement('strong', null, t('mcpAlertTitle')),
            React.createElement('button', { type: 'button', className: 'slp-link-btn',
              onClick: function () { if (loadRef.current) loadRef.current() } }, t('refreshNow'))),
          React.createElement('div', { className: 'slp-mcp-list' },
            data.unhealthy.map(function (entry, idx) {
              return React.createElement('div', { key: (entry && entry.name) || idx, className: 'slp-mcp-item' },
                React.createElement('span', { className: 'slp-mcp-name', title: entry && entry.name || '' }, entry && entry.name || '—'),
                React.createElement('span', { className: 'slp-mcp-state slp-err' }, entry && entry.state || 'unknown'),
                entry && entry.reason ? React.createElement('span', { className: 'slp-mcp-reason' }, entry.reason) : null)
            }))) : null)
    }

    function useWrapMarkers(node, enabled) {
      React.useEffect(function () {
        var row = node
        if (!enabled || !row) return undefined
        var root = row.closest('.slp-root')
        var dock = row.closest('[data-composer-dock]')
        var lastKey = null, ignoreMutations = 0
        var hiddenByOfficial = false, hiddenDockWidth = -1
        var breakNode = document.createElement('span')
        breakNode.className = 'slp-row-break'
        breakNode.setAttribute('aria-hidden', 'true')
        breakNode.style.display = 'none'
        var groups = function () { return Array.from(row.children).filter(function (child) { return child !== breakNode }) }
        var lineHeight = function () { return parseFloat(getComputedStyle(row).lineHeight) || 20 }
        // The official stats are siblings of the plugin root. A two-line native
        // area leaves no room for this row: hide the plugin rather than letting
        // it add a third line. A one-line native area leaves one plugin line.
        var officialHeight = function () {
          if (!dock || !root) return 0
          var tops = [], hasText = false
          var fallbackTop = Infinity, fallbackBottom = -Infinity
          var addTop = function (top) {
            if (!tops.some(function (seen) { return Math.abs(seen - top) <= 6 })) tops.push(top)
          }
          // The Host renders its stat pills into the same list slot as this row,
          // so they sit inside the display:contents anchor that also holds the
          // row, and DSH 0.3.0 wraps each pill in its own display:contents
          // [data-slot-item]. Step into the row's ancestors and into every box-less
          // wrapper, or only the context ring beside the anchor would count as
          // official content (a contents element has no client rects of its own).
          var official = []
          var collect = function (parent) {
            Array.from(parent.children).forEach(function (child) {
              if (child === root || root.contains(child)) return
              if (child.contains(root) || getComputedStyle(child).display === 'contents') collect(child)
              else official.push(child)
            })
          }
          collect(dock)
          official.forEach(function (child) {
            if (!child.getClientRects().length || getComputedStyle(child).display === 'none') return
            var childHasText = false
            var walker = document.createTreeWalker(child, 4)
            var text
            while ((text = walker.nextNode())) {
              if (!(text.nodeValue || '').trim()) continue
              var range = document.createRange()
              range.selectNodeContents(text)
              var rects = range.getClientRects()
              for (var i = 0; i < rects.length; i++) {
                if (rects[i].height > 0) { childHasText = true; hasText = true; addTop(rects[i].top) }
              }
            }
            if (!childHasText) {
              // An icon-only group has no text rect. Its box may be stretched to
              // the row height, so count only one line for it.
              var rect = child.getBoundingClientRect()
              if (rect.height > 0) {
                fallbackTop = Math.min(fallbackTop, rect.top)
                fallbackBottom = Math.max(fallbackBottom, rect.top + Math.min(rect.height, lineHeight()))
              }
            }
          })
          if (hasText) return Math.max(1, tops.length)
          if (Number.isFinite(fallbackTop)) return Math.max(1, Math.round((fallbackBottom - fallbackTop) / lineHeight()))
          return 0
        }
        var budget = function () {
          if (!dock || !root) return 2
          if (hiddenByOfficial) {
            // Do not un-hide on the row's own zero-width resize; wait for the
            // composer width to change. This breaks the hide/measure feedback.
            if (dock.clientWidth === hiddenDockWidth) return 0
            hiddenByOfficial = false
            root.removeAttribute('data-official-hidden')
          }
          var official = officialHeight()
          if (official >= 2) {
            hiddenByOfficial = true
            hiddenDockWidth = dock.clientWidth
            root.setAttribute('data-official-hidden', 'true')
            return 0
          }
          root.removeAttribute('data-official-hidden')
          return official === 1 ? 1 : 2
        }
        // Include text length so a changing value can reflow the row. Hiding an
        // item does not change this key, which keeps the ResizeObserver from
        // re-showing it in a loop.
        var key = function () {
          var parts = [row.clientWidth, dock ? dock.clientWidth : 0, hiddenByOfficial ? 'hidden' : 'shown']
          groups().forEach(function (child) { parts.push(child.className + ':' + (child.textContent || '').length) })
          return parts.join('|')
        }
        // A declared minColumns budget hides an item when the row cannot give it
        // that much room. One column is the advance of a digit in the row's own
        // font, measured rather than assumed. The decision reads the dock's width,
        // never the row's: hiding an item must not change the measurement that
        // hid it, or the row would oscillate on every resize.
        var measureCanvas = null
        var charAdvance = function () {
          var style = getComputedStyle(row)
          if (!measureCanvas) measureCanvas = document.createElement('canvas')
          var context = measureCanvas.getContext ? measureCanvas.getContext('2d') : null
          if (!context) return 8
          context.font = [style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily].join(' ')
          return context.measureText('0000').width / 4 || 8
        }
        var applyColumnBudget = function () {
          var basis = dock ? dock.clientWidth : row.clientWidth
          if (!basis) return
          var items = groups(), advance = null
          items.forEach(function (child) {
            var need = Number(child.getAttribute('data-min-columns') || 0)
            if (!(need > 0)) return
            if (advance === null) advance = charAdvance()
            if (basis >= need * advance) child.removeAttribute('data-budget')
            else child.setAttribute('data-budget', 'hidden')
          })
        }
        var topsOf = function (children) {
          var tops = []
          children.forEach(function (child) {
            // An empty dock item is display:none and must not start a line.
            if (!child.getClientRects().length) return
            var top = child.offsetTop
            if (!tops.some(function (seen) { return Math.abs(seen - top) <= 2 })) tops.push(top)
          })
          return tops.sort(function (a, b) { return a - b })
        }
        var mark = function () {
          var nextKey = key()
          if (nextKey === lastKey) return
          applyColumnBudget()
          var maxLines = budget()
          if (!maxLines) { row.setAttribute('data-lines', '0'); lastKey = key(); return }
          var children = groups()
          children.forEach(function (child) { child.removeAttribute('data-overflow') })
          if (breakNode) {
            breakNode.style.display = 'none'
            if (breakNode.parentNode === row) { ignoreMutations++; row.removeChild(breakNode) }
          }
          if (!row.clientWidth) { lastKey = key(); return }
          var tops = topsOf(children)
          if (tops.length > maxLines) {
            var cut = tops[maxLines]
            // Read all positions before writing `data-overflow` to avoid N forced reflows.
            var toHide = children.filter(function (child) {
              return child.getClientRects().length && child.offsetTop >= cut - 2
            })
            toHide.forEach(function (child) { child.setAttribute('data-overflow', 'true') })
            tops = topsOf(children)
          }
          // A lonely group on line two wastes most of the line. Move the last
          // group of line one down so both lines carry information.
          if (breakNode && maxLines === 2 && tops.length === 2) {
            var secondTop = tops[1] - 2
            var first = children.filter(function (child) { return child.getClientRects().length && child.offsetTop < secondTop })
            var second = children.filter(function (child) { return child.getClientRects().length && child.offsetTop >= secondTop })
            if (first.length > 1 && second.length === 1) {
              var target = first[first.length - 1]
              if (breakNode.nextSibling !== target) { ignoreMutations++; row.insertBefore(breakNode, target) }
              breakNode.style.display = 'block'
              var rebalanced = topsOf(children)
              if (rebalanced.length > 2) {
                breakNode.style.display = 'none'
                if (breakNode.parentNode === row) { ignoreMutations++; row.removeChild(breakNode) }
              } else {
                tops = rebalanced
              }
            }
          }
          row.setAttribute('data-lines', String(Math.min(maxLines, tops.length)))
          // Batch geometric reads before attribute writes to avoid interleaved reflows.
          var metrics = children.map(function (child) {
            if (child === breakNode || !child.getClientRects().length) return null
            return child.offsetTop + child.offsetHeight / 2
          })
          var current = null
          children.forEach(function (child, idx) {
            var center = metrics[idx]
            if (center === null) { child.removeAttribute('data-line-start'); return }
            var start = current === null || Math.abs(center - current) > 2 ? 'true' : 'false'
            if (child.getAttribute('data-line-start') !== start) child.setAttribute('data-line-start', start)
            current = center
          })
          lastKey = key()
        }
        var frameId = 0
        var scheduleMark = function () {
          if (frameId) return
          if (typeof requestAnimationFrame === 'function') {
            frameId = requestAnimationFrame(function () { frameId = 0; mark() })
          } else {
            mark()
          }
        }
        var resize = typeof ResizeObserver === 'function' ? new ResizeObserver(function (entries) {
          // A native stats change can change the official line count without
          // changing this row's width, so re-evaluate when the dock resizes.
          if (dock && entries.some(function (entry) { return entry.target === dock })) lastKey = null
          scheduleMark()
        }) : null
        var observe = function () {
          lastKey = null
          mark()
          if (resize) {
            resize.disconnect()
            resize.observe(row)
            groups().forEach(function (child) { resize.observe(child) })
            if (dock) resize.observe(dock)
          }
        }
        var mutation = typeof MutationObserver === 'function' ? new MutationObserver(function () {
          if (ignoreMutations) { ignoreMutations--; return }
          observe()
        }) : null
        observe()
        // A re-declared budget arrives as an attribute change on an existing node,
        // which a childList-only observer never sees. Only that attribute is
        // watched: the row writes data-overflow/data-budget itself and must not
        // wake its own observer.
        if (mutation) mutation.observe(row, { childList: true, attributes: true, attributeFilter: ['data-min-columns'] })
        return function () {
          if (frameId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frameId)
          if (resize) resize.disconnect()
          if (mutation) mutation.disconnect()
          if (breakNode.parentNode) breakNode.parentNode.removeChild(breakNode)
          if (root) root.removeAttribute('data-official-hidden')
        }
      }, [enabled, node])
    }

    // 上下文压力组：读取 dock 槽位提供的官方投影
    function ContextProjection(props) {
      var pressure = null, usage = null, metrics = null
      if (typeof props.useProjection === 'function') {
        try { pressure = props.useProjection('contextPressure') } catch (e) { pressure = null }
        // Optional: older Hosts lack token-meter's usage projection.
        try { usage = contextUsage(props.useProjection('tokenUsage')) } catch (e) { usage = null }
        try { metrics = props.useProjection('statuslineMetrics') } catch (e) { metrics = null }
      }
      var used = pressure && (pressure.projectedTokens !== undefined ? pressure.projectedTokens : pressure.pressureTokens)
      var windowSize = pressure && pressure.contextWindow
      var usedN = Number(used)
      var windowN = Number(windowSize)
      if (!Number.isFinite(usedN) || !Number.isFinite(windowN) || windowN <= 0) return null
      var pct = clampPct(usedN / windowN * 100)
      return React.createElement(ContextRow, { enabled: true, usedTokens: usedN, contextWindow: windowN, pct: pct, usage: usage,
        compactions: metrics && Number.isSafeInteger(metrics.compactions) ? metrics.compactions : 0,
        cacheMisses: metrics && metrics.session && Number.isSafeInteger(metrics.session.cacheMisses) ? metrics.session.cacheMisses : null })
    }

    // Native push, coalesced to at most 5 UI updates/sec for one integer; no polling.
    function useLiveTps(sessionId, enabled) {
      var visible = usePageVisible(enabled)
      var pair = React.useState(null), setResult = pair[1]
      var retained = React.useRef(null)
      React.useEffect(function () {
        if (!visible || !sessionId || typeof EventSource !== 'function') return undefined
        var alive = true, timer = null, pending = null, lastPaint = -Infinity
        if (!retained.current || retained.current.sessionId !== sessionId) retained.current = null
        setResult(retained.current)
        function paint() {
          timer = null
          if (!alive || !pending) return
          lastPaint = performance.now()
          var next = pending
          pending = null
          setResult(function (old) {
            if (old && old.sessionId === sessionId && old.phase === next.phase && old.tokensPerSecond === next.tokensPerSecond && old.estimated === next.estimated && old.held === next.held) return old
            return next
          })
        }
        function receive(data) {
          var rate = data.tokensPerSecond
          var valid = typeof rate === 'number' && Number.isFinite(rate) && rate >= 0
          if (valid) data.tokensPerSecond = Math.round(rate)
          var previous = retained.current
          data.held = !valid && !!previous && typeof previous.tokensPerSecond === 'number'
          if (data.held) {
            data.tokensPerSecond = previous.tokensPerSecond
            data.estimated = previous.estimated
          }
          retained.current = data
          pending = data
          var remaining = 200 - (performance.now() - lastPaint)
          if (timer === null) {
            if (remaining <= 0) paint()
            else timer = setTimeout(paint, remaining)
          }
        }
        // Native Agent IDs use session-UUID while UI scope IDs may be bare UUID.
        // Request the native spelling so a page refresh also fixes older hosts;
        // newer hosts normalize both spellings internally.
        var uuid = sessionId.match(/^(?:session-)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i)
        var requestId = uuid ? 'session-' + uuid[1].toLowerCase() : sessionId
        var source = new EventSource('/statusline/api/tps?sessionId=' + encodeURIComponent(requestId))
        source.onmessage = function (event) {
          if (!alive) return
          try {
            var data = JSON.parse(event.data)
            if (data.sessionId !== requestId) return
            data.sessionId = sessionId
            receive(data)
          } catch (_) { /* a malformed event is not a speed measurement */ }
        }
        source.onerror = function () {
          if (alive) receive({ sessionId: sessionId, phase: 'unavailable', tokensPerSecond: null })
        }
        return function () { alive = false; if (timer !== null) clearTimeout(timer); source.close() }
      }, [visible, sessionId])
      return visible && pair[0] && pair[0].sessionId === sessionId ? pair[0] : null
    }
    function TpsRow(props) {
      var live = useLiveTps(props.sessionId, !props.preview)
      var data = props.preview ? { tokensPerSecond: 302, estimated: false, phase: 'completed' } : live
      var rate = data && data.tokensPerSecond
      var available = typeof rate === 'number' && Number.isFinite(rate) && rate >= 0
      // Like cost and context, stay out of the row until there is a real reading.
      if (!available) return null
      var phase = data.phase
      var label = data.held ? t('tpsPrevious') : 'TPS'
      var text = label + ' ' + (data.estimated ? '≈' : '') + formatRate(rate) + ' tok/s'
      var status = phase === 'unavailable' ? t('tpsUnavailable') : phase === 'completed' ? t('tpsCompleted') : phase === 'interrupted' ? t('tpsInterrupted') : phase === 'streaming' ? t('tpsStreaming') : ''
      if (data.held) status += (status ? ' · ' : '') + t('tpsHeld')
      else if (phase === 'completed' || phase === 'interrupted') status += (status ? ' · ' : '') + t('tpsAverage')
      status += (status ? ' · ' : '') + t(data.estimated ? 'tpsEstimated' : 'tpsMeasured')
      return React.createElement('span', { className: 'slp-tps slp-group' + (data.held ? ' slp-muted' : ''), title: status }, text)
    }

    // Real row and preview share component construction and order. Preview hooks
    // only read local samples; they never acquire a session or a quota resource.
    // `extensions` lists loaded dock items ({ id, label }); `renderExtension(id)`
    // draws one. An extension with a built-in id takes that built-in's place,
    // shown under the built-in's switch.
    function dockComponents(config, props, gitProps, extensions, renderExtension) {
      var loaded = {}
      ;(extensions || []).forEach(function (item) { loaded[item.id] = item })
      var factories = {
        git: function () { return gitProps && gitProps.hidden ? null : React.createElement(GitLine, Object.assign({ key: 'git' }, gitProps)) },
        context: function () { return React.createElement(ContextProjection, { key: 'context', useProjection: props.useProjection }) },
        tps: function () { return React.createElement(TpsRow, { key: 'tps', sessionId: props.sessionId, preview: props.preview }) },
        cost: function () { return React.createElement(CostRow, { key: 'cost', useProjection: props.useProjection, useSessions: props.useSessions, config: props.config || config }) },
        activity: function () { return React.createElement(ActivityRow, { key: 'activity', useProjection: props.useProjection, useSessions: props.useSessions, useSessionStatus: props.useSessionStatus, sessionId: props.sessionId, preview: props.preview }) },
        tools: function () { return React.createElement(ToolActivityRow, { key: 'tools', useProjection: props.useProjection, useSessionStatus: props.useSessionStatus, sessionId: props.sessionId, preview: props.preview }) },
      }
      return layoutOrder(config.componentOrder, extensions).filter(function (id) { return (COMPONENTS[id] || loaded[id]) && componentEnabled(config, id) }).map(function (id) {
        return loaded[id] && renderExtension ? renderExtension(id) : factories[id] ? factories[id]() : null
      }).filter(Boolean)
    }
    // Loaded dock extensions, live: plugins may register before or after this
    // one, and leave. Needs a Host whose slots service lists and watches entries;
    // an older Host has none and shows only built-ins.
    var dockSlots = null
    function dockSlotsCapable(slots) {
      return !!slots && typeof slots.entriesOfSlot === 'function' && typeof slots.subscribe === 'function' && typeof slots.getVersion === 'function'
    }
    var warnedDockIds = {}
    // One cell is about one digit in the row's font. The cap bounds how much of
    // the row one plugin can claim; 0 turns it off. The defaults are generous
    // enough that a normal chip is never clipped, and they are documented in
    // docs/extending/README.md as a contract, not an internal constant.
    var DOCK_MAX_CELLS_DEFAULT = 24, DOCK_MAX_CELLS_LIMIT = 48, DOCK_MIN_COLUMNS_LIMIT = 400, DOCK_DETAIL_LIMIT = 160
    function dockCellBudget(value) {
      if (value === undefined || value === null) return DOCK_MAX_CELLS_DEFAULT
      if (value === 0 || value === false || value === 'off') return 0
      var n = Number(value)
      if (!Number.isFinite(n)) return DOCK_MAX_CELLS_DEFAULT
      return Math.max(1, Math.min(DOCK_MAX_CELLS_LIMIT, Math.round(n)))
    }
    function dockMinColumns(value) {
      var n = Number(value)
      if (!Number.isFinite(n) || n <= 0) return 0
      return Math.min(DOCK_MIN_COLUMNS_LIMIT, Math.round(n))
    }
    function dockDetail(value) {
      if (typeof value !== 'string') return ''
      return value.trim().slice(0, DOCK_DETAIL_LIMIT)
    }
    function dockExtensionsOf(slots) {
      var seen = {}
      return slots.entriesOfSlot(DOCK_ITEM_SLOT).map(function (entry) {
        var options = entry && entry.options || {}, id = options.id
        if (!(COMPONENTS[id] || isExtensionId(id))) {
          if (!warnedDockIds[id]) { warnedDockIds[id] = true; console.warn('[statusline-plus] ignoring dock item "' + id + '": use a namespaced id like "my-plugin.item"') }
          return null
        }
        if (seen[id]) return null
        seen[id] = true
        // A label runs in this plugin's render, outside the item's Host guard, so a
        // throwing one falls back to the id instead of taking the row down.
        var label = options.label
        if (typeof label === 'function') { try { label = label() } catch (e) { label = null } }
        return { id: id, label: typeof label === 'string' && label ? label : id,
          maxCells: dockCellBudget(options.maxCells), minColumns: dockMinColumns(options.minColumns), detail: dockDetail(options.detail) }
      }).filter(Boolean)
    }
    // The Host's renderSlot is stable per entry and its outlet follows the slot
    // itself, so a row re-render (every streamed step) skips other plugins' items.
    // Built on first use, so loading the bundle needs nothing beyond the hooks.
    var NO_OWNER_PROPS = {}, dockExtensionItem = null
    function DockExtensionItem() {
      return dockExtensionItem || (dockExtensionItem = React.memo(function DockExtensionItem(props) {
        return props.renderSlot(DOCK_ITEM_SLOT, NO_OWNER_PROPS, { only: props.id })
      }))
    }
    function useDockExtensions() {
      var slots = dockSlots, pair = React.useState(function () { return slots ? slots.getVersion(DOCK_ITEM_SLOT) : 0 })
      React.useEffect(function () {
        if (!slots) return undefined
        var sync = function () { pair[1](slots.getVersion(DOCK_ITEM_SLOT)) }
        var unsubscribe = slots.subscribe(DOCK_ITEM_SLOT, sync)
        sync() // a registration between render and subscribe
        return unsubscribe
      }, [slots])
      // The row re-renders on every streamed step; read the slot and run label
      // functions again only when registrations or the language change.
      return React.useMemo(function () { return slots ? dockExtensionsOf(slots) : [] }, [slots, pair[0], currentLang()])
    }
    function LayoutPreview(props) {
      var pair = React.useState(null), width = React.useState('auto')
      useWrapMarkers(pair[0], props.config.enabled !== false)
      var now = Date.now(), sample = {
        contextPressure: { projectedTokens: 127000, contextWindow: 1000000 },
        tokenUsage: { uncachedInputTokens: 12000, cacheReadTokens: 112000, cacheWriteTokens: 12000, outputTokens: 5600 },
        statuslineMetrics: { current: { pricedMessages: 2, unpricedMessages: 0, amountCny: 0.048 }, session: { pricedMessages: 8, unpricedMessages: 0, cacheMisses: 2, amountCny: 0.316,
          breakdown: { input: { amountCny: 0.1, tokensCny: 12000 }, cache: { amountCny: 0.06, tokensCny: 124000 }, output: { amountCny: 0.156, tokensCny: 5600 } } }, pricingAsOf: '2026-10-02T04:24:12Z' },
        subagentCatalog: [{ id: 'sample-worker', label: 'Worker', mode: 'continuable', createdAt: 2 }, { id: 'sample-reviewer', label: 'Reviewer', mode: 'one-shot', createdAt: 1 }],
        statuslineToolActivity: { activeCount: 1, tools: [{ callId: 'sample-call', name: 'read_file', status: 'running', startedAt: now - 12000, endedAt: null }], truncated: false },
      }
      var sampleSessions = { byId: {}, projectionsBySession: {
        'sample-worker': { values: { subagentTiming: { settledMs: 12000 }, modelSelection: { lastUsed: { model: 'deepseek-flash', reasoningEffort: 'high' }, next: null } } },
        'sample-reviewer': { values: { subagentTiming: { settledMs: 8000 } } },
      } }
      var extensions = useDockExtensions()
      var groups = props.config.enabled === false ? [] : dockComponents(props.config, { preview: true,
        useProjection: function (key) { return sample[key] || null },
        useSessions: function (select) { return select(sampleSessions) },
        useSessionStatus: function (select) { return select(new Map([['sample-worker', { running: true }], ['sample-reviewer', { running: false }]])) },
      }, { data: { isRepo: true, branch: 'main', counts: { staged: 0, unstaged: 1, untracked: 0, conflict: 0 } }, path: props.config.showCwd === false ? null : 'project/demo', fullPath: '/sample/project/demo', refresh: function () {} },
      extensions, function (id) {
        // Extensions need a live session; the preview marks their place by name.
        var item = extensions.find(function (entry) { return entry.id === id })
        return React.createElement('span', { key: id, className: 'slp-group slp-ext-sample', title: tf('layoutExtensionTitle', { id: id }) }, item ? item.label : id)
      })
      return React.createElement('div', { className: 'slp-layout-block' },
        React.createElement('div', { className: 'slp-subhead' },
          React.createElement('span', { className: 'slp-subhead-title' }, t('layoutPreview'), hint(t('layoutPreviewHint'))),
          React.createElement('span', { className: 'slp-segmented', role: 'group' }, ['auto', '320'].map(function (value) {
            return React.createElement('button', { type: 'button', key: value, className: 'slp-btn slp-btn-sm', 'aria-pressed': width[0] === value,
              onClick: function () { width[1](value) } }, t(value === 'auto' ? 'layoutPreviewAuto' : 'layoutPreviewNarrow'))
          }))),
        React.createElement('div', { className: 'slp-preview', style: width[0] === '320' ? { width: '320px' } : null, role: 'region', 'aria-label': t('layoutPreview') },
          groups.length ? React.createElement('div', { className: 'slp-row', ref: pair[1] }, groups) : React.createElement('span', { className: 'slp-muted' }, t('layoutPreviewEmpty'))))
    }
    function LayoutEditor(props) {
      var extensions = useDockExtensions(), loaded = {}
      extensions.forEach(function (item) { loaded[item.id] = item })
      // Built-ins and loaded extensions; an unloaded extension keeps its saved place unseen.
      var shown = layoutOrder(props.config.componentOrder, extensions)
      var order = shown.filter(function (id) { return COMPONENTS[id] || loaded[id] }), preset = matchingPreset(props.config)
      return React.createElement('div', { className: 'slp-layout-editor' },
        React.createElement('div', { className: 'slp-subhead' },
          React.createElement('span', { className: 'slp-subhead-title' }, t('layoutPresets'), hint(t('layoutHint'))),
          React.createElement('span', { className: 'slp-segmented', role: 'group', 'aria-label': t('layoutPresets') }, ['balanced', 'native', 'minimal', 'activity'].map(function (id) {
            return React.createElement('button', { type: 'button', key: id, className: 'slp-btn slp-btn-sm', 'aria-pressed': preset === id,
              onClick: function () { props.onChange(layoutPreset(id)) } }, t(id === 'native' ? 'layoutNative' : id === 'minimal' ? 'layoutMinimal' : id === 'activity' ? 'layoutActivity' : 'layoutBalanced'))
          }), preset === 'custom' ? React.createElement('span', { className: 'slp-preset-custom' }, t('layoutCustom')) : null)),
        // The component list is the most-used control, so it is always visible.
        React.createElement('ol', { className: 'slp-order-list', 'aria-label': t('layoutOrder'),
          onPointerMove: moveOrderDrag,
          onPointerUp: function (event) { finishOrderDrag(event, props.config, props.onChange, shown) },
          onPointerCancel: function (event) { clearOrderDrag(event.currentTarget) },
          onLostPointerCapture: function (event) { clearOrderDrag(event.currentTarget) },
          onKeyDown: function (event) { if (event.key === 'Escape' && event.currentTarget.slpOrderDrag) { event.preventDefault(); event.stopPropagation(); clearOrderDrag(event.currentTarget) } },
        }, order.map(function (id, index) {
          var builtIn = COMPONENTS[id], extension = loaded[id]
          var name = builtIn ? t(builtIn.label) : extension.label
          function move(delta) { var other = order[index + delta]; if (other === undefined) return; props.onChange({ componentOrder: reorderComponent(shown, id, other, delta > 0) }) }
          function toggle(on) {
            if (builtIn) { var patch = {}; patch[builtIn.field] = on; props.onChange(patch); return }
            var hidden = (props.config.hiddenComponents || []).filter(function (item) { return item !== id })
            props.onChange({ hiddenComponents: on ? hidden : hidden.concat(id) })
          }
          return React.createElement('li', { className: 'slp-order-item', key: id, 'data-component': id },
            React.createElement('button', { type: 'button', className: 'slp-drag-handle', 'aria-label': tf('layoutDrag', { name: name }), title: t('layoutDragHint'),
              onPointerDown: function (event) { startOrderDrag(event, id) },
              onKeyDown: function (event) { if (event.key === 'ArrowUp' || event.key === 'ArrowDown') { event.preventDefault(); event.stopPropagation(); clearOrderDrag(event.currentTarget.closest('.slp-order-list')); move(event.key === 'ArrowUp' ? -1 : 1) } },
            }, '⋮⋮'),
            React.createElement('label', { className: 'slp-check' },
              React.createElement('input', { type: 'checkbox', name: builtIn ? builtIn.field : 'hiddenComponents', checked: componentEnabled(props.config, id), 'aria-label': name,
                onChange: function (event) { toggle(event.target.checked) } }),
              React.createElement('span', { className: 'slp-check-text' }, name),
              // Where an item comes from: another plugin, or another plugin standing in for a built-in.
              extension ? React.createElement('span', { className: 'slp-ext-tag', title: tf('layoutExtensionTitle', { id: id }) }, t(builtIn ? 'layoutReplaced' : 'layoutExtension')) : null),
            id === 'context' ? hint(t('setNativeContextHint')) : null,
            React.createElement('span', { className: 'slp-order-actions' },
              React.createElement('button', { type: 'button', className: 'slp-btn slp-btn-icon', 'aria-label': tf('layoutUp', { name: name }), disabled: index === 0, onClick: function () { move(-1) } }, '↑'),
              React.createElement('button', { type: 'button', className: 'slp-btn slp-btn-icon', 'aria-label': tf('layoutDown', { name: name }), disabled: index === order.length - 1, onClick: function () { move(1) } }, '↓')))
        })),
        React.createElement(LayoutPreview, { config: props.config }))
    }

    // ---------------- 主面板（composer.dock 多行） ----------------
    function StatusPanel(props) {
      useLocaleRevision()
      // The dock is mounted only in a started conversation, so this is the
      // public signal the model button uses to drop its quota rail.
      usePaintEffect(function () {
        setComposerStarted(true)
        return function () { setComposerStarted(false) }
      }, [])
      var config = useConfigSnapshot()
      var probe = React.useState(null), narrow = React.useState(null)
      var hideOnNarrow = !!(config && config.enabled !== false && config.hideBottomOnNarrow)
      React.useEffect(function () {
        if (!hideOnNarrow || !probe[0]) { narrow[1](null); return undefined }
        // The slot can be display:contents and the dock shrinks to its contents.
        // Measure its sibling input card so suppressing the row cannot latch it.
        var dock = probe[0].closest('[data-composer-dock]')
        var target = (dock && dock.parentElement && dock.parentElement.querySelector('[data-composer-card]')) || dock || probe[0].parentElement
        if (!target) return undefined
        // Store only the threshold boolean so continuous resize pixels do not re-render the dock.
        var measure = function () {
          var isNarrow = target.getBoundingClientRect().width <= 480
          narrow[1](function (prev) { return prev === isNarrow ? prev : isNarrow })
        }
        var observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null
        if (observer) observer.observe(target)
        window.addEventListener('resize', measure)
        measure()
        return function () { if (observer) observer.disconnect(); window.removeEventListener('resize', measure) }
      }, [hideOnNarrow, probe[0]])
      if (!config || config.enabled === false) return null
      // Wait for measurement before starting live resources. The hidden probe
      // survives suppression so sidebar/container resizes can restore the row.
      var suppressed = hideOnNarrow && (narrow[0] === null || narrow[0] === true)
      var panel = suppressed ? null : React.createElement(LiveStatusPanel, Object.assign({}, props, { config: config }))
      return hideOnNarrow ? React.createElement(React.Fragment, null,
        React.createElement('span', { ref: probe[1], 'aria-hidden': true, style: { display: 'none' } }), panel) : panel
    }

    function LiveStatusPanel(props) {
      var config = props.config
      var rowNode = React.useState(null)
      useWrapMarkers(rowNode[0], !!(config && config.enabled))
      var [gitState, setGitState] = React.useState({ busy: false, data: null, error: null })
      // git 刷新状态引用：避免定时器/step 回调捕获过期闭包
      var gitCwdRef = React.useRef(null)
      var gitInflightRef = React.useRef(null) // 在途请求对应的 session/cwd/request
      var gitLastRef = React.useRef(null)
      var gitFailuresRef = React.useRef({ key: null, count: 0 })
      var gitTimerRef = React.useRef(null)
      var stepSessionRef = React.useRef(null)
      var stepBaselineRef = React.useRef(null)

      // Subscribe to the official global workspace hook projected to this session's
      // primitive path string so unrelated workspace updates do not re-render the dock.
      var wsCwd = null
      if (typeof props.useWorkspaces === 'function') {
        try {
          wsCwd = props.useWorkspaces(function (x) {
            return props.workspacePathOf ? unwrapWorkspacePath(props.workspacePathOf(props.sessionId, x)) : null
          })
        } catch (e) { wsCwd = null }
      }

      // 解析当前会话工作区路径：配置显式指定 > Host 当前工作目录 > 会话摘要 > workspace 兜底。
      // workingDirectory 投影跟随 working_directory 工具的 cd；会话摘要的 cwd 是最初目录。
      var workingCwd = null, execHost = null, worktreeLog = null, forgeWorktree = null, sessionWorktree = null
      if (typeof props.useProjection === 'function') {
        try { workingCwd = props.useProjection('workingDirectory') } catch (e) { workingCwd = null }
        try { execHost = props.useProjection('workingDirectoryHost') } catch (e) { execHost = null }
        try { worktreeLog = props.useProjection('worktree') } catch (e) { worktreeLog = null }
        try { sessionWorktree = props.useProjection('sessionWorktree') } catch (e) { sessionWorktree = null }
        try { forgeWorktree = props.useProjection('forgeWorktree') } catch (e) { forgeWorktree = null }
      }
      var remoteExecHost = !!(execHost && execHost.id && !(config && config.gitCwd))
      // The Host's ContextMeter renders nothing until the token meter reports
      // both pressure and a context window. Read the same projection so the row
      // can wait for the first usage sample instead of showing a lone TPS.
      var contextPressure = null
      if (typeof props.useProjection === 'function') {
        try { contextPressure = props.useProjection('contextPressure') } catch (e) { contextPressure = null }
      }
      var sessionCwdFromList = null
      if (typeof props.useSessions === 'function' && props.sessionId) {
        try {
          sessionCwdFromList = props.useSessions(function (x) {
            var summary = x && x.byId ? x.byId[props.sessionId] : null
            return summary && summary.cwd ? summary.cwd : null
          })
        } catch (e) { sessionCwdFromList = null }
      }
      var sessionCwd = null
      if (config && config.gitCwd) sessionCwd = config.gitCwd
      if (!sessionCwd && typeof workingCwd === 'string' && workingCwd) sessionCwd = workingCwd
      if (!sessionCwd && sessionCwdFromList) sessionCwd = sessionCwdFromList
      var resolvedCwd = sessionCwd || wsCwd || null
      // Keep the ref in sync only after the current render has resolved the
      // workspace. The old ordering wrote the previous render's value here,
      // so the initial Git request was silently skipped.
      gitCwdRef.current = resolvedCwd || null

      var refreshGitRef = React.useRef(null)
      var pageVisible = usePageVisible(!!(config && config.enabled && config.showGit))
      var refreshGit = function (force, trailing) {
        var cwd = gitCwdRef.current
        var sessionId = props.sessionId || null
        if (!cwd || !pageVisible || !config || !config.enabled || !config.showGit || remoteExecHost) return
        var key = sessionId + '\0' + cwd
        var previous = gitInflightRef.current
        if (previous && previous.key === key) {
          if (trailing) previous.pending = true
          if (force) previous.pendingForce = true
          return
        }
        if (force && gitTimerRef.current !== null) { clearTimeout(gitTimerRef.current); gitTimerRef.current = null }
        var last = gitLastRef.current, remaining = last && last.key === key ? 1000 - (Date.now() - last.at) : 0
        if (!force && remaining > 0) {
          if (gitTimerRef.current === null) gitTimerRef.current = setTimeout(function () {
            gitTimerRef.current = null
            refreshGitRef.current(false, true)
          }, remaining)
          return
        }
        if (previous) previous.controller.abort()
        var request = { key: key, controller: new AbortController(), pending: false }
        gitInflightRef.current = request
        setGitState(function (old) {
          // Keep what is on screen while asking again, so a retry cannot make the chip blink.
          var same = old && old.cwd === cwd && old.sessionId === sessionId
          // Only a click dims the chip. A refresh that follows activity keeps the
          // chip at full strength, so an agent turn cannot make it flicker.
          return { busy: true, manual: force === true, data: same ? old.data : null, stale: same && old.stale, error: same ? old.error : null,
            errorVisible: same && old.errorVisible, cwd: cwd, sessionId: sessionId }
        })
        apiGit(cwd, sessionId, request.controller.signal, force).then(function (result) {
          if (gitInflightRef.current !== request) return
          var failures = gitFailuresRef.current
          failures.count = result.ok ? 0 : failures.key === key ? failures.count + 1 : 1
          failures.key = key
          var count = failures.count
          // Refreshes follow activity, so an idle session would otherwise never ask a second time.
          request.retryTransient = !result.ok && count === 1 && GIT_TRANSIENT_ERRORS.indexOf(result.error) !== -1
          setGitState(function (old) {
            var retained = old && old.cwd === cwd && old.sessionId === sessionId ? old.data : null
            return { busy: false, manual: false, data: result.ok ? result.data : retained,
              stale: !result.ok && !!retained, error: result.ok ? null : result.error,
              errorVisible: !result.ok && gitErrorVisible(result.error, count), cwd: cwd, sessionId: sessionId }
          })
        }).finally(function () {
          if (gitInflightRef.current !== request) return
          gitInflightRef.current = null
          gitLastRef.current = { key: key, at: Date.now() }
          if (request.pendingForce) refreshGitRef.current(true)
          else if (request.pending) refreshGitRef.current(false, true)
          else if (request.retryTransient && gitTimerRef.current === null) {
            gitTimerRef.current = setTimeout(function () {
              gitTimerRef.current = null
              refreshGitRef.current(false, true)
            }, GIT_TRANSIENT_RETRY_MS)
          }
        })
      }
      refreshGitRef.current = refreshGit
      // 首次挂载 / 工作区或会话变化：立即拉取
      React.useEffect(function () {
        if (!config || config.enabled === false || !config.showGit || !resolvedCwd || !pageVisible || remoteExecHost) {
          // A momentarily unresolved directory must not blank a chip that already
          // shows this session's repository; only a real answer may replace it.
          // Remote execution hosts never display stale local repository state.
          setGitState(function (old) {
            if (remoteExecHost) return { busy: false, manual: false, data: null, error: null }
            var sameSession = old && (old.sessionId === (props.sessionId || null) || !old.sessionId)
            return sameSession && old.data ? Object.assign({}, old, { busy: false, manual: false })
              : { busy: false, manual: false, data: null, error: t('gitNoWorkspace') }
          })
          return undefined
        }
        refreshGit()
        return function () {
          if (gitInflightRef.current) gitInflightRef.current.controller.abort()
          gitInflightRef.current = null
          if (gitTimerRef.current !== null) clearTimeout(gitTimerRef.current)
          gitTimerRef.current = null
          gitLastRef.current = null
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [config && config.enabled, config && config.showGit, props.sessionId, resolvedCwd, pageVisible, remoteExecHost])

      // 窗口重新获得焦点时立即补一次刷新（切走期间工作区可能已变化）。切回标签页
      // 由上面依赖 pageVisible 的 effect 负责；这里读 ref，始终用最新一次渲染的刷新函数。
      React.useEffect(function () {
        if (!config || config.enabled === false || !config.showGit) return undefined
        var onFocus = function () { refreshGitRef.current() }
        window.addEventListener('focus', onFocus)
        return function () {
          window.removeEventListener('focus', onFocus)
        }
      }, [config && config.enabled, config && config.showGit])

      // 会话 step 结束（sessionStats.steps 投影在 step/end 时 +1）时刷新：
      // agent 的 bash 操作常改动工作区，step 后立即补一次让 git 信息保持及时
      var stepStats = props.useProjection ? props.useProjection('sessionStats') : null
      var stepCount = stepStats && typeof stepStats.steps === 'number' ? stepStats.steps : null
      // 首条消息结算前不显示 Git：让它在 context / cost 出现的同一时刻进场，
      // 而不是新会话里孤零零地先占一行。挂载时仍会预取，首次显示无需再等。
      var metrics = props.useProjection ? props.useProjection('statuslineMetrics') : null
      var settledMessages = metrics && metrics.session
        ? (metrics.session.pricedMessages || 0) + (metrics.session.unpricedMessages || 0) : 0
      var gitHidden = !!metrics && settledMessages === 0
      React.useEffect(function () {
        if (!config || config.enabled === false || !config.showGit || !resolvedCwd || !pageVisible || remoteExecHost) return undefined
        if (stepCount === null) return undefined
        var newSession = stepSessionRef.current !== props.sessionId
        stepSessionRef.current = props.sessionId
        if (newSession) {
          // 新会话（含挂载）：重建基线；立即补一次刷新，覆盖会话切换后 steps 未归零的情况
          // （与挂载拉取的重复请求由 gitInflightRef 合并，不会发两个）
          stepBaselineRef.current = stepCount
          refreshGit()
          return undefined
        }
        if (stepCount <= stepBaselineRef.current) return undefined
        stepBaselineRef.current = stepCount
        refreshGit(false, true)
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [config && config.enabled, config && config.showGit, stepCount, resolvedCwd, props.sessionId, pageVisible, remoteExecHost])

      // A dragged order shows at once and is saved; the Host's answer then
      // replaces it, and a refused write puts the saved order back.
      var pendingOrder = React.useState(null)
      var savedOrder = JSON.stringify(componentOrder(config && config.componentOrder))
      React.useEffect(function () { pendingOrder[1](null) }, [savedOrder])
      // Extensions render through the declared child slot; without it (an older
      // Host) the row has only built-ins.
      var extensions = useDockExtensions()
      if (typeof props.renderSlot !== 'function') extensions = []
      var shownOrder = layoutOrder(pendingOrder[0] || (config && config.componentOrder), extensions)
      useDockDrag(rowNode[0], shownOrder, function (next) {
        pendingOrder[1](next)
        apiSetConfig({ componentOrder: next }).then(function (result) { if (!result.ok) pendingOrder[1](null) })
      })

      if (!config || config.enabled === false) return null
      // A new session knows its window but has no usage yet: the official meter
      // is still hidden, so hide the row too and let both enter on the first
      // usage sample. A Host without the projection keeps the old behaviour.
      var officialVisible = contextPressure == null || contextPressure.contextWindow === undefined ||
        (contextPressure.projectedTokens !== undefined ? contextPressure.projectedTokens : contextPressure.pressureTokens) !== undefined
      if (!officialVisible) return null
      // 所有启用的信息组放进同一个 flex 行：放得下就一行，
      // 放不下时 flex-wrap 把整组依次换到下一行，不硬性拆分多行。
      // The answer belongs to this session's directory. A state recorded before
      // the session bound still describes the same directory, and an unresolved
      // directory keeps the last answer instead of blanking the chip.
      var sameGitSession = gitState.sessionId === (props.sessionId || null) || !gitState.sessionId
      var currentGit = sameGitSession && (gitState.cwd === resolvedCwd || !resolvedCwd) ? gitState : {}
      var cwdShown = currentGit.data && currentGit.data.repoRoot || sessionCwd || resolvedCwd
      // SSH repos: label by host + remote path, not the local anchor directory name
      var remoteRepo = currentGit.data && currentGit.data.remote
      var pathShown = remoteRepo ? remoteRepo.host + ':' + formatPathSegs(remoteRepo.root, 2) : cwdShown && formatPathSegs(cwdShown, 2)
      var pathFull = remoteRepo ? remoteRepo.host + ':' + remoteRepo.root : cwdShown
      var worktreeInfo = worktreeInfoOf(sessionWorktree, forgeWorktree, worktreeLog, resolvedCwd,
        currentGit.data && currentGit.data.repoRoot)
      var groups = dockComponents(pendingOrder[0] ? Object.assign({}, config, { componentOrder: pendingOrder[0] }) : config, props, {
          hidden: gitHidden,
          data: currentGit.data,
          busy: currentGit.busy,
          manual: currentGit.manual,
          stale: currentGit.stale,
          error: currentGit.error,
          errorVisible: currentGit.errorVisible,
          execHost: remoteExecHost ? execHost : null,
          worktree: worktreeInfo,
          refresh: function () { refreshGit(true) },
          path: config.showCwd && pathShown ? pathShown : null,
          fullPath: pathFull,
      }, extensions, function (id) {
        // The Host's per-entry guard keeps a crashing extension to its own item.
        return React.createElement(DockExtensionItem(), { key: id, id: id, renderSlot: props.renderSlot })
      })
      if (groups.length === 0) return null
      var extensionById = {}
      extensions.forEach(function (item) { if (item) extensionById[item.id] = item })
      // Each component sits in an item named by its id, which the drag reads.
      return React.createElement('div', { className: 'slp-root' },
        React.createElement('div', { className: 'slp-row', ref: rowNode[1], key: 'r-main' }, groups.map(function (group) {
          var ext = extensionById[group.key]
          var wrapper = { key: group.key, className: 'slp-dock-item', 'data-component': group.key }
          // A declared budget is applied by the row rather than trusted to the
          // item: only the row knows how much room is actually there.
          if (ext && ext.maxCells) {
            wrapper.className += ' slp-budgeted'
            wrapper.style = { maxWidth: ext.maxCells + 'ch' }
          }
          if (ext && ext.minColumns) wrapper['data-min-columns'] = ext.minColumns
          if (ext && ext.detail) wrapper.title = ext.detail
          return React.createElement('span', wrapper, group)
        }), React.createElement(McpAlertRow, { key: 'mcp', config: config }))
      )
    }
