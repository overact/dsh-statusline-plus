    // ---------------- Reload / restart ----------------
    // The flow, dialog and toast live at module scope on document.body: the
    // footer button and the settings page share one run, and the sidebar's
    // render cycle never touches them. Host side: lib/restart.js.
    var RESTART_API = '/statusline/api/restart'
    var RS_FAST_MS = 250, RS_MAX_MS = 1000, RS_SLOW_AFTER_MS = 15000, RS_DEADLINE_MS = 60000
    // A probe must always settle: a dead keep-alive connection during the bounce
    // would otherwise leave the poll loop waiting forever.
    var RS_PROBE_TIMEOUT_MS = 8000
    // The Host answers 401/403 while its connection auth is disposing on stop
    // or not ready after a restart. Only a sustained refusal means the page lost
    // its session.
    var RS_AUTH_GRACE_MS = 60000
    // The Host gives npm five minutes; then the restart itself.
    var RS_UPDATE_DEADLINE_MS = 15 * 60000
    var restartFlow = null
    var restartDialog = null
    var restartOpening = false
    var restartToastEl = null
    var restartListeners = []
    function notifyRestart() { for (var i = 0; i < restartListeners.length; i++) restartListeners[i]() }
    function apiRestartStatus(signal, withUpdate, timeoutMs) {
      var controller = new AbortController()
      var timer = null
      var abort = function () { controller.abort() }
      if (signal) {
        if (signal.aborted) controller.abort()
        else if (typeof signal.addEventListener === 'function') signal.addEventListener('abort', abort)
      }
      if (timeoutMs > 0) timer = setTimeout(abort, timeoutMs)
      var cleanup = function () {
        if (timer) clearTimeout(timer)
        if (signal && typeof signal.removeEventListener === 'function') signal.removeEventListener('abort', abort)
      }
      return fetch(RESTART_API + (withUpdate ? '?update=1' : ''), { cache: 'no-store', signal: controller.signal }).then(function (response) {
        return response.json().then(function (body) { return { status: response.status, body: body } },
          function () { return { status: response.status, body: null } })
      }).then(function (value) { cleanup(); return value }, function (error) { cleanup(); throw error })
    }
    /** Delay before the next status probe: fast while a reload normally finishes, then backing off. */
    function restartPollDelay(elapsedMs) {
      return elapsedMs < RS_SLOW_AFTER_MS ? RS_FAST_MS : RS_MAX_MS
    }
    // One Host job phase maps to the probe step (`restartStep`) and the visible
    // progress step (`restartProgressSteps`); an update error maps to the step
    // that failed and its sentence. Keeping both maps in one table stops the
    // status probe and the panel from disagreeing about the same job.
    var RESTART_STEPS = [['stop', 'rsStepStop'], ['install', 'rsStepInstall'], ['reconcile', 'rsStepReconcile'], ['start', 'rsStepStart']]
    var RESTART_PHASES = {
      queued: { step: 'stopping', ui: 'stop' }, stopping: { step: 'stopping', ui: 'stop' },
      installing: { step: 'updating', ui: 'install' }, reconciling: { step: 'reconciling', ui: 'reconcile' },
      starting: { step: 'starting', ui: 'start' }, verifying: { step: 'starting', ui: 'start' },
      healthy: { step: 'waiting', done: true }, 'rolling-back': { step: 'starting', ui: null, rollingBack: true },
      'rolled-back': { step: 'rolled-back', ui: null }, failed: { step: 'failed', ui: null },
    }
    var RESTART_ERRORS = {
      'install-failed': { ui: 'install', text: 'rsErrInstall' }, 'version-mismatch': { ui: 'install', text: 'rsErrInstall' },
      'node-incompatible': { ui: 'install', text: 'rsErrNodeIncompatible', stale: false },
      'profile-reconcile-failed': { ui: 'reconcile', text: 'rsErrReconcile' },
      'start-failed': { ui: 'start', text: 'rsErrStart' }, unhealthy: { ui: 'start', text: 'rsErrStart' },
      'rollback-failed': { ui: 'start', text: 'rsErrRollback' },
      'helper-start': { ui: 'stop', text: 'rsErrHelper' }, 'stop-failed': { ui: 'stop', text: 'rsErrStop' },
      // The Host refused before stopping anything: the page's offer was stale.
      'not-offered': { ui: 'stop', text: 'rsErrNotOffered', stale: true }, 'not-newer': { ui: 'stop', text: 'rsErrNotOffered', stale: true },
    }
    /**
     * What the page shows for one status probe of a run that started on process `pid`.
     * `expectedVersion` and `jobId` are used only by a DSH update: the new process
     * must report the requested version, and the job file follows the run across
     * the bounce.
     * @returns {{step: string, reason?: string}} step is one of waiting, booting,
     *   reloading, stopping, updating, reconciling, starting, done, failed,
     *   rolled-back, stale-version, manual, refused.
     */
    function restartStep(probe, pid, expectedVersion, jobId) {
      if (!probe) return { step: 'waiting' }
      if (probe.status === 401 || probe.status === 403) return { step: 'refused' }
      var data = probe.body && probe.body.data
      if (!data || typeof data !== 'object') return { step: 'booting' }
      var isUpdate = !!(expectedVersion || jobId)
      // A watcher that joined with 409 has no job id of its own; the Host's
      // current run id keeps a leftover job from the previous run out of it.
      var runId = jobId || (typeof data.jobId === 'string' && data.jobId !== '' ? data.jobId : null)
      var job = isUpdate && data.job && (!runId || data.job.id === runId) ? data.job : null
      // The run's own job names the version it installs; a stale page offer must
      // not fail an update another tab started to a newer version.
      var wanted = job && typeof job.version === 'string' && job.version !== '' ? job.version : expectedVersion
      var withJob = function (value) { if (job) value.job = job; return value }
      if (data.pid !== pid) {
        if (job && job.phase === 'rolled-back') {
          return withJob({ step: 'rolled-back', reason: job.error || 'update', previous: job.previousVersion || null })
        }
        // The runner keeps writing the job after the new process is up:
        // starting -> verifying -> healthy. Surface those phases instead of
        // reporting done as soon as the new Host answers.
        var newPhase = job ? RESTART_PHASES[job.phase] : null
        var phaseStep = function () {
          if (!newPhase || newPhase.step === 'waiting' || newPhase.step === 'done') return null
          return withJob(Object.assign({ step: newPhase.step }, newPhase.rollingBack ? { rollingBack: true } : {}))
        }
        if (data.ready === true && probe.status === 200) {
          if (wanted && !data.hostVersion && job && job.phase === 'failed') {
            return withJob({ step: 'failed', reason: job.error || 'update' })
          }
          if (wanted && typeof data.hostVersion !== 'string') {
            return withJob({ step: 'stale-version', actual: null, expected: wanted, reason: job && job.error || null })
          }
          if (wanted && data.hostVersion !== wanted) {
            return withJob({ step: 'stale-version', actual: data.hostVersion, expected: wanted, reason: job && job.error || null })
          }
          if (job && job.phase === 'failed') return withJob({ step: 'failed', reason: job.error || 'update' })
          var running = phaseStep()
          if (running) return running
          return withJob({ step: 'done' })
        }
        if (job && job.phase === 'failed') return withJob({ step: 'failed', reason: job.error || 'update' })
        var pending = phaseStep()
        if (pending) return pending
        return withJob({ step: 'booting' })
      }
      if (job) {
        var phase = RESTART_PHASES[job.phase]
        if (phase) {
          if (phase.step === 'rolled-back') return withJob({ step: 'rolled-back', reason: job.error || 'update', previous: job.previousVersion || null })
          if (phase.step === 'failed') return withJob({ step: 'failed', reason: job.error || 'update' })
          return withJob(Object.assign({ step: phase.step }, phase.rollingBack ? { rollingBack: true } : {}))
        }
      }
      if (data.phase === 'reloaded') return { step: 'done' }
      if (data.phase === 'failed') return { step: 'failed', reason: data.reason }
      if (data.phase === 'manual') return { step: 'manual', reason: data.reason }
      if (data.phase === 'confirm') return { step: 'confirm', reason: data.reason, active: typeof data.active === 'number' ? data.active : null }
      if (data.phase === 'restarting') return { step: 'stopping' }
      if (data.phase === 'updating') return { step: 'stopping' }
      return { step: 'reloading' }
    }
    /** Which step a fixed update error belongs to, for the progress panel. */
    function restartProgressErrorStep(job) {
      var hit = job && RESTART_ERRORS[job.error]
      return hit ? hit.ui : 'install'
    }
    /**
     * The four visible update steps and their state for one probe or job phase.
     * Pure so the client tests can pin the step map without a DOM.
     */
    function restartProgressSteps(job, step, offline) {
      var order = RESTART_STEPS.map(function (entry) { return entry[0] })
      var phase = job && typeof job.phase === 'string' ? job.phase : null
      var rule = phase ? RESTART_PHASES[phase] : null
      var active = 'install', failed = false, done = false
      // The terminal step wins over a healthy job: a stale version means the
      // start/verify step failed even though the service is up.
      if (step === 'stale-version') { failed = true; active = 'start' }
      else if (step === 'refused') { failed = true; active = '' }
      else if (step === 'failed' || (step === 'rolled-back' && !job)) { failed = true; active = restartProgressErrorStep(job) }
      // While the Host is unreachable the job file is stale; the stop has
      // completed, and the install runs without live progress.
      else if (offline) active = 'install'
      else if (rule) {
        if (rule.ui) active = rule.ui
        else if (rule.ui === null) { failed = true; active = restartProgressErrorStep(job) }
        if (rule.done) done = true
      } else if (step === 'stopping') active = 'stop'
      else if (step === 'updating') active = 'install'
      else if (step === 'reconciling') active = 'reconcile'
      else if (step === 'starting' || step === 'waiting' || step === 'booting') active = 'start'
      else if (step === 'done' || step === 'reloaded') done = true
      else if (step === 'failed' || step === 'rolled-back') {
        failed = true
        active = restartProgressErrorStep(job)
      }
      var activeIndex = order.indexOf(active)
      if (done && !failed) activeIndex = order.length
      var steps = order.map(function (id, index) {
        var state
        if (job && (job.reconcileSkipped || job.reconcile === false) && id === 'reconcile') state = 'skipped'
        else if (failed) state = index < activeIndex ? 'done' : index === activeIndex ? 'failed' : 'pending'
        else if (done) state = 'done'
        else state = index < activeIndex ? 'done' : index === activeIndex ? 'active' : 'pending'
        return { id: id, state: state }
      })
      return { steps: steps, active: active, failed: failed, done: done, skippedReconcile: !!(job && (job.reconcileSkipped || job.reconcile === false)) }
    }
    function rsEl(tag, attrs, children) {
      var node = document.createElement(tag)
      for (var key in attrs || {}) {
        if (!Object.prototype.hasOwnProperty.call(attrs, key)) continue
        if (key === 'text') node.textContent = attrs[key]
        else node.setAttribute(key, attrs[key])
      }
      for (var i = 0; children && i < children.length; i++) if (children[i]) node.appendChild(children[i])
      return node
    }
    function rsAction(label, variant, onClick) {
      var button = rsEl('button', { type: 'button', 'class': 'slp-rs-act', 'data-variant': variant || 'plain', text: label })
      button.addEventListener('click', onClick)
      return button
    }
    function restartToast(view) {
      if (typeof document === 'undefined' || !document.body) return
      if (!restartToastEl) {
        restartToastEl = rsEl('div', { 'class': 'slp-rs-toast', 'data-plugin': 'dsh-statusline-plus' }, [
          rsEl('div', { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' }, [
            rsEl('div', { 'class': 'slp-rs-toast-title' }), rsEl('div', { 'class': 'slp-rs-toast-detail' })]),
          rsEl('div', { 'class': 'slp-rs-actions' })])
        document.body.appendChild(restartToastEl)
      }
      if (restartToastEl.getAttribute('data-key') === view.key) return
      restartToastEl.setAttribute('data-key', view.key)
      var live = restartToastEl.firstChild, actions = restartToastEl.lastChild
      live.firstChild.textContent = view.title
      live.lastChild.textContent = view.detail || ''
      live.lastChild.hidden = !view.detail
      actions.textContent = ''
      for (var i = 0; view.actions && i < view.actions.length; i++) actions.appendChild(rsAction(view.actions[i][0], view.actions[i][1], view.actions[i][2]))
    }
    function closeRestartToast() {
      if (restartToastEl && restartToastEl.parentNode) restartToastEl.parentNode.removeChild(restartToastEl)
      restartToastEl = null
    }
    // The update flow keeps a modal progress panel instead of the small toast:
    // the Host stops for the whole install, so one static line looked hung.
    var restartProgress = null
    function shellQuote(value) { return "'" + String(value).replace(/'/g, "'\\''") + "'" }
    function copyText(text, button) {
      var done = function () { if (button) button.textContent = t('rsCopied') }
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          navigator.clipboard.writeText(text).then(done, function () {})
          return
        }
      } catch (error) { /* older browser */ }
      var area = document.createElement('textarea')
      area.value = text
      area.setAttribute('readonly', 'readonly')
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      try { document.execCommand('copy'); done() } catch (error) { /* selection is still visible */ }
      document.body.removeChild(area)
    }
    function restartProgressErrorText(job) {
      var hit = job && RESTART_ERRORS[job.error]
      return hit ? t(hit.text) : t('rsErrUnknown')
    }
    function createRestartProgress() {
      if (restartProgress || typeof document === 'undefined' || !document.body) return null
      var title = rsEl('h2', { id: 'slp-rs-progress-title', text: '' })
      var hint = rsEl('p', { id: 'slp-rs-progress-hint', 'class': 'slp-rs-progress-hint', text: '' })
      var list = rsEl('ol', { 'class': 'slp-rs-steps' })
      var steps = []
      for (var i = 0; i < RESTART_STEPS.length; i++) {
        var dot = rsEl('span', { 'class': 'slp-rs-step-dot', 'aria-hidden': 'true' })
        var label = rsEl('span', { 'class': 'slp-rs-step-text', text: t(RESTART_STEPS[i][1]) })
        var note = rsEl('span', { 'class': 'slp-rs-step-note' })
        note.hidden = true
        var item = rsEl('li', { 'class': 'slp-rs-step', 'data-step': RESTART_STEPS[i][0] }, [dot, label, note])
        list.appendChild(item)
        steps.push(item)
      }
      var bar = rsEl('div', { 'class': 'slp-rs-bar', role: 'progressbar', 'aria-label': t('rsProgressLabel') }, [rsEl('span')])
      var elapsed = rsEl('p', { 'class': 'slp-rs-elapsed', 'aria-hidden': 'true' })
      var detail = rsEl('p', { 'class': 'slp-rs-progress-detail', role: 'status', 'aria-live': 'polite' })
      var log = rsEl('p', { 'class': 'slp-rs-log' })
      log.hidden = true
      var actions = rsEl('div', { 'class': 'slp-rs-actions' })
      var node = rsEl('dialog', {
        'class': 'slp-rs-dialog slp-rs-progress', role: 'dialog',
        'aria-labelledby': 'slp-rs-progress-title', 'aria-describedby': 'slp-rs-progress-hint',
        'data-plugin': 'dsh-statusline-plus', tabindex: '-1',
      }, [title, hint, list, bar, elapsed, detail, log, actions])
      // A running update is not cancellable: npm must not be interrupted by a
      // stray Escape or backdrop click. The close actions appear on a result.
      node.addEventListener('cancel', function (event) { event.preventDefault() })
      document.body.appendChild(node)
      if (typeof node.showModal === 'function') node.showModal()
      try { node.focus() } catch (error) { /* focus is best effort */ }
      restartProgress = {
        node, title, hint, bar, elapsed, detail, log, actions, steps,
        actionKey: null,
      }
      return restartProgress
    }
    function closeRestartProgress() {
      var panel = restartProgress
      if (!panel) return
      restartProgress = null
      try { if (panel.node.open) panel.node.close() } catch (error) { /* already closed */ }
      if (panel.node.parentNode) panel.node.parentNode.removeChild(panel.node)
    }
    function restartProgressDetail(view, state) {
      if (state === 'running' && view.offline) return t('rsProgressOffline')
      if (state === 'rolled-back') {
        var previous = view.job && view.job.previousVersion ? view.job.previousVersion : (view.previous || '?')
        return tf('rsProgressRolledBack', { 0: previous }) + ' ' + restartProgressErrorText(view.job)
      }
      if (state === 'failed') return t('rsProgressFailed') + ' ' + restartProgressErrorText(view.job)
      if (state === 'stale') return (view.actual ? tf('rsProgressStale', { 0: view.actual, 1: view.expected || '?' }) : t('rsProgressNoVersion')) + ' ' + t('rsCheckExecStart')
      if (state === 'refused') return t('rsFailRequest')
      if (state === 'unknown') return t('rsProgressUnknown')
      return ''
    }
    function restartProgressActions(view, state) {
      if (state === 'running') return []
      if (state === 'done') return []
      var logPath = view.job && view.job.logPath ? view.job.logPath : ''
      var actions = []
      if (logPath) actions.push([t('rsCopyLog'), '', function (event) {
        copyText('tail -n 120 ' + shellQuote(logPath), event.currentTarget)
      }])
      var staleOffer = !!(view.job && RESTART_ERRORS[view.job.error] && RESTART_ERRORS[view.job.error].stale)
      // Retrying a stale offer only repeats the refusal; reloading checks again.
      if (state === 'unknown' || staleOffer) {
        actions.push([t('rsReloadNow'), 'primary', function () { window.location.reload() }])
      } else if (view.caps) {
        actions.push([t('rsRetryUpdate'), 'primary', function () {
          closeRestartProgress()
          runRestart('update', view.caps)
        }])
      }
      actions.push([t('rsDismiss'), '', closeRestartProgress])
      return actions
    }
    function updateRestartProgress(view) {
      var panel = restartProgress || createRestartProgress()
      if (!panel) return
      var model = restartProgressSteps(view.job, view.step, view.offline)
      var state = view.state || (model.failed ? 'failed' : model.done ? 'done' : 'running')
      var title = state === 'done' ? t('rsProgressDoneTitle')
        : state === 'rolled-back' ? t('rsProgressRolledBackTitle')
          : state === 'failed' || state === 'stale' || state === 'refused' ? t('rsProgressFailedTitle')
            : state === 'unknown' ? t('rsUnknownTitle')
              : tf('rsProgressTitle', { 0: view.version || '' })
      panel.title.textContent = title
      panel.hint.textContent = state === 'running' ? t('rsProgressHint') : state === 'done' ? t('rsProgressDoneHint') : t('rsProgressStoppedHint')
      panel.node.setAttribute('data-state', state)
      for (var i = 0; i < panel.steps.length; i++) {
        var item = panel.steps[i], step = model.steps[i]
        item.setAttribute('data-state', step.state)
        item.setAttribute('aria-current', step.state === 'active' ? 'step' : 'false')
        var note = item.querySelector ? item.querySelector('.slp-rs-step-note') : null
        if (note && step.id === 'reconcile') {
          note.textContent = step.state === 'skipped'
            ? (view.job && view.job.reconcileSkipped ? t('rsReconcileSkipped') : t('rsReconcileNotNeeded'))
            : ''
          note.hidden = step.state !== 'skipped'
        }
      }
      panel.bar.setAttribute('data-state', model.failed ? 'failed' : model.done ? 'done' : 'running')
      var seconds = Math.max(0, Math.floor((view.elapsed || 0) / 1000))
      panel.elapsed.textContent = tf('rsElapsed', { 0: String(seconds) })
      var detail = restartProgressDetail(view, state)
      panel.detail.textContent = detail
      panel.detail.hidden = detail === ''
      var logPath = view.job && view.job.logPath ? view.job.logPath : ''
      var showLog = !!logPath && (state === 'failed' || state === 'rolled-back' || state === 'stale' || state === 'unknown')
      panel.log.textContent = showLog ? tf('rsLogPath', { 0: logPath }) : ''
      panel.log.hidden = !showLog
      var actions = restartProgressActions(view, state)
      var key = state + '|' + (view.job && view.job.error || '') + '|' + logPath + '|' + (view.actual || '')
      if (panel.actionKey !== key) {
        panel.actionKey = key
        panel.actions.textContent = ''
        for (var a = 0; a < actions.length; a++) panel.actions.appendChild(rsAction(actions[a][0], actions[a][1], actions[a][2]))
      }
    }
    function stopRestartFlow() {
      var flow = restartFlow
      if (!flow) return
      restartFlow = null
      clearTimeout(flow.timer)
      clearTimeout(flow.deadline)
      if (flow.ticker) clearInterval(flow.ticker)
      flow.controller.abort()
      notifyRestart()
    }
    /**
     * Run a reload ('reload': hot first, the Host escalates when it must) or a
     * full restart ('restart'), then reload the page once the Host is ready.
     * A run is never resubmitted automatically; an unknown outcome stops checking.
     */
    function runRestart(mode, caps) {
      if (restartFlow) return
      var isUpdate = mode === 'update'
      var started = Date.now()
      var version = isUpdate && caps && caps.update ? caps.update.latest : null
      var flow = {
        controller: new AbortController(), timer: null, deadline: null, ticker: null,
        jobId: null, job: null, lastView: null, offline: false,
      }
      restartFlow = flow
      if (isUpdate) closeRestartProgress()
      notifyRestart()
      var unit = (caps && caps.unit) || 'dsh-web.service'
      var live = function () { return restartFlow === flow }
      var retry = function () { runRestart(mode, caps) }
      var finish = function (view) {
        if (!live()) return
        stopRestartFlow()
        restartToast(view)
      }
      var finishUpdate = function (view) {
        if (!live()) return
        var snapshot = {
          version: version || '',
          job: view.job || flow.job || null,
          step: view.step || 'updating',
          elapsed: Date.now() - started,
          state: view.state || 'failed',
          actual: view.actual || null,
          expected: version,
          caps: caps,
        }
        stopRestartFlow()
        updateRestartProgress(snapshot)
        // A refused stale offer: drop the update badge this page was still showing.
        var refusal = snapshot.job && RESTART_ERRORS[snapshot.job.error]
        if (refusal && refusal.stale && caps) publishRestartCaps(Object.assign({}, caps, { update: null }))
        if (snapshot.state === 'done') setTimeout(function () { window.location.reload() }, 500)
      }
      var show = function (step) {
        if (isUpdate) {
          var view = { version: version || '', job: flow.job, step: step, elapsed: Date.now() - started, state: 'running', caps: caps, offline: !!flow.offline }
          flow.lastView = view
          updateRestartProgress(view)
          return
        }
        if (step === 'updating') {
          // An install has its own pace; no "slow" notice and no reload offer mid-install.
          restartToast({ key: 'updating', title: tf('rsUpdating', { 0: version || (flow.job && flow.job.version) || '' }), detail: t('rsUpdatingHint') })
          return
        }
        var slow = Date.now() - started >= RS_SLOW_AFTER_MS
        var title = t({ reloading: 'rsReloading', stopping: 'rsStopping', waiting: 'rsWaiting', booting: 'rsBooting' }[step] || 'rsReloading')
        restartToast({ key: step + (slow ? ':slow' : ''), title: title, detail: slow ? t('rsSlow') : '',
          actions: slow ? [[t('rsReloadNow'), 'primary', function () { window.location.reload() }]] : [] })
      }
      var authSince = null
      var poll = function (pid) {
        if (!live()) return
        apiRestartStatus(flow.controller.signal, false, RS_PROBE_TIMEOUT_MS).then(function (probe) { return probe }, function () { return null }).then(function (probe) {
          if (!live()) return
          var next = restartStep(probe, pid, isUpdate ? version : null, flow.jobId)
          if (next.job) flow.job = next.job
          // A tab that joined another run keeps its own (possibly older) offer;
          // follow the version the running job actually installs.
          if (isUpdate && next.job && typeof next.job.version === 'string' && next.job.version !== '' && next.job.version !== version) version = next.job.version
          if (next.step === 'refused') {
            // The Host answers 401/403 while its connection auth is disposing on
            // stop or not ready after a restart. Keep following the bounce; only
            // a sustained refusal means this page really lost its session.
            if (authSince === null) authSince = Date.now()
            if (Date.now() - authSince < RS_AUTH_GRACE_MS) {
              flow.timer = setTimeout(function () { poll(pid) }, restartPollDelay(Date.now() - started))
              return
            }
          } else authSince = null
          if (isUpdate) flow.offline = next.step === 'waiting' || (next.step === 'booting' && !next.job)
          if (isUpdate && next.step === 'waiting') {
            // The Host is down, so the job file is not readable from here. The
            // stop has completed; show the install as the active indeterminate
            // step until the new Host answers with the runner's job.
            show('updating')
            flow.timer = setTimeout(function () { poll(pid) }, restartPollDelay(Date.now() - started))
            return
          }
          if (next.step === 'done') {
            if (isUpdate) { finishUpdate({ state: 'done', step: 'done', job: flow.job }); return }
            finish({ key: 'done', title: t('rsDone') })
            window.location.reload()
            return
          }
          if (isUpdate && (next.step === 'rolled-back' || next.step === 'stale-version')) {
            finishUpdate({ state: next.step === 'rolled-back' ? 'rolled-back' : 'stale', step: next.step, job: flow.job, actual: next.actual || null })
            return
          }
          if (next.step === 'refused') {
            if (isUpdate) { finishUpdate({ state: 'refused', step: 'refused', job: flow.job }); return }
            finish({ key: 'refused', title: t('rsFailTitle'), detail: t('rsFailRequest'), actions: [[t('rsDismiss'), '', closeRestartToast]] })
            return
          }
          if (next.step === 'failed') {
            if (isUpdate) {
              // A start that failed before writing a job still has the Host's
              // fixed code; label the failed step with it instead of "unknown".
              var failedJob = flow.job || { error: String(next.reason || '').replace(/^update-/, '') }
              finishUpdate({ state: 'failed', step: 'failed', job: failedJob })
              return
            }
            finish({ key: 'failed', title: t('rsFailTitle'), detail: tf(String(next.reason || '').indexOf('update-') === 0 ? 'rsFailUpdate' : 'rsFailSystemctl', { 0: unit }),
              actions: [[t('rsDismiss'), '', closeRestartToast], [t('rsRetry'), 'primary', retry]] })
            return
          }
          if (next.step === 'confirm') {
            if (isUpdate) { finishUpdate({ state: 'failed', step: 'updating', job: flow.job }); return }
            // The Host stopped short of interrupting work it may not own; the user decides.
            finish({ key: 'confirm', title: t('rsConfirmNeededTitle'),
              detail: next.active ? tf('rsConfirmNeededActive', { 0: next.reason || '?', 1: next.active }) : tf('rsConfirmNeeded', { 0: next.reason || '?' }),
              actions: [[t('rsLater'), '', closeRestartToast], [t('rsRestartNow'), 'danger', function () { runRestart('restart', caps) }]] })
            return
          }
          if (next.step === 'manual') {
            if (isUpdate) { finishUpdate({ state: 'failed', step: 'updating', job: flow.job }); return }
            finish({ key: 'manual', title: t('rsManualTitle'), detail: tf('rsManual', { 0: next.reason || '?' }), actions: [[t('rsDismiss'), '', closeRestartToast]] })
            return
          }
          show(next.step)
          flow.timer = setTimeout(function () { poll(pid) }, restartPollDelay(Date.now() - started))
        }).catch(function () {
          // An unexpected failure while rendering one probe must not freeze the
          // poll loop and leave the panel spinning forever.
          if (!live()) return
          if (flow.timer) clearTimeout(flow.timer)
          flow.timer = setTimeout(function () { poll(pid) }, restartPollDelay(Date.now() - started))
        })
      }
      show(isUpdate || mode === 'restart' ? 'stopping' : 'reloading')
      if (isUpdate) {
        flow.ticker = setInterval(function () {
          if (!live() || !flow.lastView) return
          var view = Object.assign({}, flow.lastView, { elapsed: Date.now() - started })
          flow.lastView = view
          updateRestartProgress(view)
        }, 1000)
      }
      // Independent of any request: a hung fetch must not keep the run open forever.
      flow.deadline = setTimeout(function () {
        if (isUpdate) {
          finishUpdate({ state: 'unknown', step: (flow.lastView && flow.lastView.step) || 'updating', job: flow.job })
          return
        }
        finish({ key: 'unknown', title: t('rsUnknownTitle'), detail: t('rsUnknown'),
          actions: [[t('rsDismiss'), '', closeRestartToast], [t('rsReloadNow'), 'primary', function () { window.location.reload() }]] })
      }, isUpdate ? RS_UPDATE_DEADLINE_MS : RS_DEADLINE_MS)
      // The baseline pid tells a new process from the old one still answering.
      apiRestartStatus(flow.controller.signal, false, RS_PROBE_TIMEOUT_MS).then(function (probe) {
        var pid = probe && probe.body && probe.body.data && probe.body.data.pid
        if (!pid) throw new Error('status')
        return fetch(RESTART_API, { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify(version ? { mode: mode, version: version } : { mode: mode }), signal: flow.controller.signal }).then(function (response) {
          // 409 in-progress: another tab already started one; watch it instead.
          if (response.ok === false && response.status !== 409) throw new Error('post')
          return response.json().catch(function () { return null }).then(function (body) {
            if (body && body.data && typeof body.data.jobId === 'string') flow.jobId = body.data.jobId
            return pid
          })
        })
      }).then(function (pid) {
        if (!live()) return
        poll(pid)
      }, function () {
        if (!live()) return
        if (isUpdate) { finishUpdate({ state: 'refused', step: 'refused' }); return }
        finish({ key: 'refused', title: t('rsFailTitle'), detail: t('rsFailRequest'),
          actions: [[t('rsDismiss'), '', closeRestartToast], [t('rsRetry'), 'primary', retry]] })
      })
    }
    /** Confirm first: Cancel holds the focus so a reflexive Enter never restarts. */
    function openRestartDialog(trigger, caps) {
      if (restartDialog || restartFlow || typeof document === 'undefined' || !document.body) return
      closeRestartProgress()
      // Ask for the running count now, not at mount: it changes by the minute.
      // A failed or timed-out probe still opens the dialog, with the cautious wording.
      var controller = typeof AbortController === 'function' ? new AbortController() : null
      var pending = {
        cancelled: false,
        close: function () {
          pending.cancelled = true
          if (controller) controller.abort()
          if (restartDialog === pending) restartDialog = null
          if (restartOpening) { restartOpening = false; notifyRestart() }
        },
      }
      restartDialog = pending
      restartOpening = true
      notifyRestart()
      // The same probe re-checks the update offer: the button's copy dates from
      // page load, and DSH may have been updated since (by another tab, or by
      // the update this page itself started before a restart).
      apiRestartStatus(controller ? controller.signal : undefined, true, RS_PROBE_TIMEOUT_MS).then(function (probe) {
        var data = probe && probe.body && probe.body.data
        var fresh = restartCapsOf(probe)
        if (fresh) publishRestartCaps(fresh)
        var nextCaps = caps
        if (fresh) {
          nextCaps = Object.assign({}, caps, { update: fresh.update })
          if (fresh.updateBlocked) nextCaps.updateBlocked = fresh.updateBlocked
          else delete nextCaps.updateBlocked
        }
        return { active: data && typeof data.active === 'number' ? data.active : null, caps: nextCaps }
      }, function () { return { active: null, caps: caps } }).then(function (result) {
        if (restartDialog === pending) restartDialog = null
        if (restartOpening) { restartOpening = false; notifyRestart() }
        // Unloaded or closed while asking: open nothing.
        if (!pending.cancelled) showRestartDialog(trigger, result.caps, result.active)
      })
    }
    function showRestartDialog(trigger, caps, active) {
      if (restartDialog || restartFlow || typeof document === 'undefined' || !document.body) return
      var dialog = null
      // Capture on window: the Host binds Esc (stop the turn), and it must not see
      // the key that only meant "cancel this dialog".
      var onEscape = function (event) {
        if (event.key !== 'Escape' && event.key !== 'Esc') return
        event.preventDefault()
        event.stopPropagation()
        close(null)
      }
      var close = function (mode) {
        if (!dialog) return
        var node = dialog
        dialog = null
        restartDialog = null
        window.removeEventListener('keydown', onEscape, true)
        if (node.open) node.close()
        if (node.parentNode) node.parentNode.removeChild(node)
        if (trigger && typeof trigger.focus === 'function' && trigger.isConnected !== false) trigger.focus()
        if (mode) runRestart(mode, caps)
      }
      var cancel = rsAction(t('rsCancel'), '', function () { close(null) })
      var buttons = [cancel]
      if (caps.full) buttons.push(rsAction(t('rsRestart'), 'danger', function () { close('restart') }))
      if (caps.update) buttons.push(rsAction(t('rsUpdate'), 'update', function () { close('update') }))
      buttons.push(rsAction(t('rsReload'), 'primary', function () { close('reload') }))
      dialog = rsEl('dialog', { 'class': 'slp-rs-dialog', role: 'alertdialog', 'aria-labelledby': 'slp-rs-title', 'aria-describedby': 'slp-rs-desc', 'data-plugin': 'dsh-statusline-plus' }, [
        rsEl('h2', { id: 'slp-rs-title', text: t('rsConfirmTitle') }),
        rsEl('p', { id: 'slp-rs-desc', text: t(caps.full ? 'rsConfirmBody' : 'rsConfirmBodySoft') }),
        caps.update ? rsEl('p', { 'class': 'slp-rs-update', text: tf('rsUpdateInfo', { 0: caps.update.latest, 1: caps.update.installed }) }) : null,
        !caps.update && caps.updateBlocked ? rsEl('p', { 'class': 'slp-rs-node-warn', role: 'note', text: tf('rsUpdateNodeBlocked', { 0: caps.updateBlocked.latest, 1: caps.updateBlocked.requiredNode || '?', 2: caps.updateBlocked.currentNode || '?' }) }) : null,
        caps.full && active !== 0 ? rsEl('p', { 'class': 'slp-rs-warn', role: 'note',
          text: active === null ? t('rsActiveUnknown') : tf('rsActive', { 0: active }) }) : null,
        rsEl('div', { 'class': 'slp-rs-actions' }, buttons)])
      // Esc fires `cancel`; a press both starting and ending on the backdrop cancels.
      dialog.addEventListener('cancel', function (event) { event.preventDefault(); close(null) })
      var downOnBackdrop = false
      dialog.addEventListener('mousedown', function (event) { downOnBackdrop = event.target === dialog })
      dialog.addEventListener('click', function (event) { if (downOnBackdrop && event.target === dialog) close(null); downOnBackdrop = false })
      restartDialog = { close: function () { close(null) } }
      document.body.appendChild(dialog)
      if (typeof dialog.showModal === 'function') dialog.showModal()
      cancel.focus()
      window.addEventListener('keydown', onEscape, true)
    }
    function disposeRestart() {
      stopRestartFlow()
      closeRestartProgress()
      if (restartDialog) restartDialog.close()
      closeRestartToast()
    }
    /** Reload/restart capability of the Host, asked once per mount; null until known or when unavailable. */
    /** Capabilities from one `restart?update=1` probe, or null when the Host offers no button. */
    function restartCapsOf(probe) {
      var data = probe && probe.body && probe.body.ok === true && probe.body.data
      if (!data || data.disabled || !(data.soft || data.full)) return null
      var update = data.full && data.update && data.update.available === true && data.update.latest && data.update.helper === true
        ? { latest: String(data.update.latest), installed: String(data.update.installed || '?') } : null
      var updateBlocked = data.full && data.update && data.update.nodeIncompatible === true && data.update.latest
        ? { latest: String(data.update.latest), requiredNode: String(data.update.requiredNode || ''), currentNode: String(data.update.currentNode || '') } : null
      var caps = { soft: !!data.soft, full: !!data.full, unit: data.unit || null, update: update }
      if (updateBlocked) caps.updateBlocked = updateBlocked
      return caps
    }
    // Every mounted button shows the newest answer, so a dialog that re-checked
    // also clears a stale update badge (another tab may have run the update).
    var restartCapsListeners = []
    function publishRestartCaps(caps) {
      restartCapsListeners.forEach(function (listener) { listener(caps) })
    }
    function useRestartCaps(enabled) {
      var pair = React.useState(null)
      React.useEffect(function () {
        if (!enabled) { pair[1](null); return undefined }
        var controller = new AbortController()
        var listener = function (caps) { if (caps) pair[1](caps) }
        restartCapsListeners.push(listener)
        apiRestartStatus(controller.signal, true).then(function (probe) {
          var caps = restartCapsOf(probe)
          if (caps) pair[1](caps)
        }, function () { /* an older Host or a failed probe: no button */ })
        return function () {
          controller.abort()
          restartCapsListeners = restartCapsListeners.filter(function (item) { return item !== listener })
        }
      }, [enabled])
      return pair[0]
    }
    function useRestartBusy() {
      var pair = React.useState(0)
      React.useEffect(function () {
        var listener = function () { pair[1](function (n) { return n + 1 }) }
        restartListeners.push(listener)
        return function () { restartListeners = restartListeners.filter(function (item) { return item !== listener }) }
      }, [])
      return restartFlow !== null || restartOpening
    }
    function RestartFooterButton() {
      useLocaleRevision()
      var config = useConfigSnapshot()
      var enabled = !!(config && config.enabled !== false && config.showRestartButton !== false)
      var caps = useRestartCaps(enabled)
      var busy = useRestartBusy()
      if (!enabled || !caps) return null
      var label = caps.update ? tf('rsUpdateTitle', { 0: caps.update.latest }) : t('rsTitle')
      return React.createElement('button', {
        type: 'button', className: 'dsh-sidebar-footer-action slp-rs-btn', title: label, 'aria-label': label,
        'data-update': caps.update && !busy ? 'true' : undefined,
        'aria-haspopup': 'dialog', 'aria-busy': busy ? 'true' : undefined,
        onClick: function (event) { if (!busy) openRestartDialog(event.currentTarget, caps) },
      }, React.createElement('svg', { className: 'slp-rs-power', viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', 'aria-hidden': true },
        React.createElement('path', { d: 'M12 2v8' }), React.createElement('path', { d: 'M6.3 6.3a8 8 0 1 0 11.4 0' })),
      caps.update && !busy ? React.createElement('span', { className: 'slp-rs-update-badge', 'data-update-badge': 'true', 'aria-hidden': true },
        React.createElement('svg', { viewBox: '0 0 12 12', width: 10, height: 10, fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' },
          React.createElement('path', { d: 'M6 10V2M2.6 5.4 6 2l3.4 3.4' }))) : null)
    }
