    // ---------------- 设置页（settings.section） ----------------
    var CRED_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/
    // Reset clears preferences only. Credential references, account files, the
    // repository override and source cards stay, so quotas keep working.
    var RESET_KEYS = ['enabled', 'hideBottomOnNarrow', 'cacheTtlMs', 'fetchTimeoutMs', 'showQuota', 'modelQuotaBar', 'modelQuotaRows', 'quotaAuto', 'quotaShowAll', 'quotaOnStep', 'quotaPercentMode', 'quotaSources',
      'codexQuotaOnTurn', 'antigravityQuotaOnTurn', 'resetAlerts', 'resetAlertKinds', 'resetAlertSeconds', 'showDeepseekPeak', 'deepseekPeakCountdown', 'showPeakDot', 'showRestartButton',
      'showGit', 'showCwd', 'showContext', 'showTps', 'showCost', 'dailyBudgetCny', 'dailyBudgetUsd', 'showMcpAlert', 'showActivity', 'showTools', 'componentOrder', 'hiddenComponents']
    var PROVIDER_ID_RE = /^[\w-]{1,64}$/
    var PROVIDER_PATH_RE = /^[A-Za-z0-9_]{1,64}(\.[A-Za-z0-9_]{1,64}){0,7}$/
    var PROVIDER_MATCH_RE = /^[\w@./+:-]{1,80}$/
    var PROVIDER_PARSE_MODES = ['deepseek-balance', 'openrouter-credits', 'kimi-usage', 'zai-quota']
    var FORBIDDEN_PROVIDER_IDS = ['__proto__', 'constructor', 'prototype']
    function isSafeProviderEndpointUrl(value) {
      if (typeof value !== 'string') return false
      var s = value.trim()
      if (!s || s.length > 2048 || value.length > 2048) return false
      var url
      try { url = new URL(s) } catch (e) { return false }
      if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || url.hash) return false
      var host = url.hostname.toLowerCase().replace(/\.+$/, '')
      if (!host || host === 'localhost' || host.endsWith('.localhost') ||
          host.endsWith('.local') || host.endsWith('.internal') ||
          /^0\./.test(host) || /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) ||
          /^169\.254\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
          host === '[::]' || host === '[::1]') return false
      if (host.charAt(0) === '[' && host.charAt(host.length - 1) === ']') {
        var bare = host.slice(1, -1).split('%')[0].toLowerCase()
        if (bare === '::' || bare === '::1' || bare.startsWith('fe8') || bare.startsWith('fe9') ||
            bare.startsWith('fea') || bare.startsWith('feb') || bare.startsWith('fc') || bare.startsWith('fd')) return false
        var mapped = /^::ffff:(?:0:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(bare)
        if (mapped) {
          var high = parseInt(mapped[1], 16), low = parseInt(mapped[2], 16)
          var ipv4 = [(high >> 8) & 255, high & 255, (low >> 8) & 255, low & 255].join('.')
          if (/^(0|127|10|169\.254)\./.test(ipv4) ||
              /^192\.168\./.test(ipv4) || /^172\.(1[6-9]|2\d|3[01])\./.test(ipv4)) return false
        }
      }
      return true
    }
    function cleanTemplateMatchList(value) {
      if (!Array.isArray(value)) return []
      var out = []
      for (var i = 0; i < value.length && i < 8; i++) {
        if (typeof value[i] !== 'string') continue
        var trimmed = value[i].trim()
        if (!trimmed || !PROVIDER_MATCH_RE.test(trimmed)) continue
        if (out.indexOf(trimmed) === -1) out.push(trimmed)
      }
      return out
    }
    function cleanTemplateParse(parseRaw) {
      var parse = {}
      if (!parseRaw || typeof parseRaw !== 'object' || Array.isArray(parseRaw)) return parse
      if (PROVIDER_PARSE_MODES.indexOf(parseRaw.mode) !== -1) parse.mode = parseRaw.mode
      var pathKeys = ['remainingPath', 'limitPath', 'usedPath']
      for (var i = 0; i < pathKeys.length; i++) {
        var key = pathKeys[i]
        var value = parseRaw[key]
        if (typeof value === 'string' && PROVIDER_PATH_RE.test(value)) parse[key] = value
      }
      if (typeof parseRaw.currency === 'string' && parseRaw.currency.trim()) parse.currency = parseRaw.currency.trim().slice(0, 8)
      var rawWindows = Array.isArray(parseRaw.windows) ? parseRaw.windows : []
      var windows = []
      for (var j = 0; j < rawWindows.length && j < 6; j++) {
        var win = rawWindows[j]
        if (!win || typeof win !== 'object' || Array.isArray(win)) continue
        if (typeof win.usedPercentPath !== 'string' || !PROVIDER_PATH_RE.test(win.usedPercentPath)) continue
        var item = {
          label: typeof win.label === 'string' && win.label.trim() ? win.label.trim().slice(0, 12) : 'win',
          usedPercentPath: win.usedPercentPath,
        }
        if (typeof win.resetInSecPath === 'string' && PROVIDER_PATH_RE.test(win.resetInSecPath)) item.resetInSecPath = win.resetInSecPath
        windows.push(item)
      }
      if (windows.length) parse.windows = windows
      return parse
    }
    function hasValidTemplateParse(parse) {
      var hasBalance = parse.mode === 'openrouter-credits' || parse.mode === 'deepseek-balance' ||
        parse.remainingPath !== undefined || parse.usedPath !== undefined
      var hasWindow = parse.mode === 'kimi-usage' || parse.mode === 'zai-quota' || !!parse.windows
      return hasBalance || hasWindow
    }
    function projectTemplateProvider(raw, strictEndpoints) {
      var id = typeof raw.id === 'string' ? raw.id.trim() : ''
      var label = typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim().slice(0, 40) : id
      var style = raw.style === 'windows' ? 'windows' : 'balance'
      var apiKeyEnv = typeof raw.apiKeyEnv === 'string' ? raw.apiKeyEnv.trim() : ''
      var matchRaw = raw.match && typeof raw.match === 'object' && !Array.isArray(raw.match) ? raw.match : {}
      var rawEndpoints = Array.isArray(raw.endpoints) ? raw.endpoints : []
      var endpoints = []
      for (var i = 0; i < rawEndpoints.length && i < 4; i++) {
        var ep = rawEndpoints[i]
        if (!ep || typeof ep !== 'object' || Array.isArray(ep)) continue
        if (strictEndpoints && !isSafeProviderEndpointUrl(ep.url)) return { error: 'setTplErrUrl' }
        if (ep.auth !== undefined && ep.auth !== 'bearer' && ep.auth !== 'raw') {
          if (strictEndpoints) return { error: 'setTplErrShape' }
          continue
        }
        var parse = cleanTemplateParse(ep.parse)
        if (strictEndpoints && !hasValidTemplateParse(parse)) return { error: 'setTplErrShape' }
        if (typeof ep.url !== 'string' || !ep.url.trim()) continue
        var entry = { url: ep.url.trim(), parse: parse }
        if (ep.auth === 'bearer' || ep.auth === 'raw') entry.auth = ep.auth
        endpoints.push(entry)
      }
      var clean = {
        id: id,
        label: label,
        style: style,
        apiKeyEnv: apiKeyEnv,
        enabled: raw.enabled === undefined ? true : !!raw.enabled,
        onTurn: !!raw.onTurn,
      }
      if (typeof raw.redBelow === 'number' && Number.isFinite(raw.redBelow) && raw.redBelow >= 0) clean.redBelow = raw.redBelow
      clean.match = {
        providerExact: cleanTemplateMatchList(matchRaw.providerExact),
        providerSub: cleanTemplateMatchList(matchRaw.providerSub),
        modelPrefix: cleanTemplateMatchList(matchRaw.modelPrefix),
      }
      clean.endpoints = endpoints
      return { value: clean }
    }
    function exportProviderTemplates(providers) {
      var list = Array.isArray(providers) ? providers : []
      var clean = []
      for (var i = 0; i < list.length; i++) {
        var raw = list[i]
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
        clean.push(projectTemplateProvider(raw, false).value)
      }
      return JSON.stringify(clean, null, 2)
    }
    function importProviderTemplates(jsonText, existingProviders) {
      if (typeof jsonText !== 'string') return { ok: false, error: 'setTplErrJson' }
      var parsed
      try { parsed = JSON.parse(jsonText) } catch (e) { return { ok: false, error: 'setTplErrJson' } }
      var list = Array.isArray(parsed) ? parsed : (parsed && typeof parsed === 'object' ? [parsed] : null)
      if (!list || list.length < 1 || list.length > 16) return { ok: false, error: 'setTplErrShape' }
      var validated = []
      for (var i = 0; i < list.length; i++) {
        var raw = list[i]
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'setTplErrShape' }
        var id = typeof raw.id === 'string' ? raw.id.trim() : ''
        if (!PROVIDER_ID_RE.test(id) || FORBIDDEN_PROVIDER_IDS.indexOf(id) !== -1) return { ok: false, error: 'setTplErrShape' }
        var apiKeyEnv = typeof raw.apiKeyEnv === 'string' ? raw.apiKeyEnv.trim() : ''
        if (!CRED_NAME_RE.test(apiKeyEnv)) return { ok: false, error: 'setTplErrCred' }
        if (!Array.isArray(raw.endpoints) || raw.endpoints.length < 1 || raw.endpoints.length > 4) return { ok: false, error: 'setTplErrShape' }
        var projected = projectTemplateProvider(raw, true)
        if (projected.error) return { ok: false, error: projected.error }
        if (!projected.value.endpoints.length) return { ok: false, error: 'setTplErrShape' }
        validated.push(projected.value)
      }
      var merged = Array.isArray(existingProviders) ? existingProviders.slice() : []
      var added = 0, updated = 0
      for (var j = 0; j < validated.length; j++) {
        var item = validated[j]
        var at = merged.findIndex(function (p) { return p && p.id === item.id })
        if (at !== -1) {
          merged[at] = item
          updated++
        } else if (merged.length < 16) {
          merged.push(item)
          added++
        }
      }
      return { ok: true, providers: merged, added: added, updated: updated }
    }
    // Unset (not set): the Host schema supplies defaults, so none are duplicated here.
    function apiResetConfig(keys) {
      return mutateSettings(keys.map(function (key) { return { op: 'unset', path: [key] } }))
    }
    // The update check runs on the Host: it reads the registry at most once a
    // minute and knows which profile the running copy belongs to.
    function apiVersion(force, signal) {
      return fetch('/statusline/api/version' + (force ? '?force=1' : ''), { signal: signal })
        .then(function (response) { return response.json() })
        .catch(function (error) {
          return { ok: false, error: error && error.name === 'AbortError' ? 'aborted' : 'network' }
        })
    }
    function apiApplyUpdate(version) {
      return fetch('/statusline/api/version', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ version: version }),
      }).then(function (response) { return response.json() })
        .catch(function () { return { ok: false, error: 'network' } })
    }
    // ⓘ hint: long explanations live in a hover/focus tooltip instead of paragraphs.
    function hint(text) {
      return React.createElement('span', { className: 'slp-hint', tabIndex: 0, role: 'img', 'aria-label': text, 'data-tip': text,
        onClick: function (event) { event.preventDefault(); event.stopPropagation() } }, 'ⓘ')
    }
    // Committed seconds for a number field, or null to restore the shown value.
    function parseSeconds(raw, min, max) {
      var text = String(raw === undefined || raw === null ? '' : raw).trim()
      if (!text) return null
      var n = Number(text)
      if (!Number.isFinite(n)) return null
      return Math.min(max, Math.max(min, Math.round(n)))
    }
    // The form state, debounced save, two-step reset and OpenCode test. The page
    // below only lays the form out; these lifetimes stay in one place.
    function useSettingsForm(config) {
      var [form, setForm] = React.useState(null)
      var [msg, setMsg] = React.useState(null)
      var [saveState, setSaveState] = React.useState({ kind: 'idle' })
      var [resetArmed, setResetArmed] = React.useState(false)
      var [resetting, setResetting] = React.useState(false)
      var resettingRef = React.useRef(false)
      var resetTimer = React.useRef(null)
      var saveTimer = React.useRef(null)
      var formRef = React.useRef(null)
      var savingRef = React.useRef(null)
      var dirtyPatch = React.useRef({})
      var alive = React.useRef(true)
      var testController = React.useRef(null)
      React.useEffect(function () {
        if (config) {
          var next = Object.assign({}, config, dirtyPatch.current)
          formRef.current = next
          setForm(next)
        }
      }, [config])
      React.useEffect(function () {
        alive.current = true
        return function () {
          alive.current = false
          if (testController.current) testController.current.abort()
          if (saveTimer.current) clearTimeout(saveTimer.current)
          if (resetTimer.current) clearTimeout(resetTimer.current)
          doSave()
        }
      }, [])
      function doSave() {
        if (savingRef.current) return savingRef.current
        var snapshot = Object.assign({}, dirtyPatch.current)
        if (!Object.keys(snapshot).length) return Promise.resolve({ ok: true, config: configSnapshot })
        if (alive.current) setSaveState({ kind: 'saving' })
        savingRef.current = apiSetConfig(snapshot).then(function (result) {
          savingRef.current = null
          if (result.ok) {
            Object.keys(snapshot).forEach(function (key) {
              if (dirtyPatch.current[key] === snapshot[key]) delete dirtyPatch.current[key]
            })
            if (alive.current) setSaveState({ kind: 'ok', at: new Date().toLocaleTimeString() })
            if (Object.keys(dirtyPatch.current).length) return doSave()
          } else {
            // Drop rejected snapshot keys so one invalid field cannot poison
            // subsequent edits to unrelated settings; the error banner stays visible.
            Object.keys(snapshot).forEach(function (key) {
              if (dirtyPatch.current[key] === snapshot[key]) delete dirtyPatch.current[key]
            })
            if (alive.current) setSaveState({ kind: 'err', error: result.error || 'network' })
            if (Object.keys(dirtyPatch.current).length) return doSave()
          }
          return result
        })
        return savingRef.current
      }
      var up = function (patch) {
        Object.assign(dirtyPatch.current, patch)
        formRef.current = Object.assign({}, formRef.current, patch)
        setForm(formRef.current)
        if (saveTimer.current) clearTimeout(saveTimer.current)
        saveTimer.current = setTimeout(function () { saveTimer.current = null; doSave() }, 700)
      }
      // Two-step reset: the first click arms the button for 4 s.
      var reset = function () {
        if (resettingRef.current) return
        if (resetTimer.current) clearTimeout(resetTimer.current)
        if (!resetArmed) {
          setResetArmed(true)
          resetTimer.current = setTimeout(function () { resetTimer.current = null; setResetArmed(false) }, 4000)
          return
        }
        resetTimer.current = null
        setResetArmed(false)
        resettingRef.current = true
        setResetting(true)
        // Drop pending edits to reset keys so a debounced save cannot restore them.
        RESET_KEYS.forEach(function (key) { delete dirtyPatch.current[key] })
        setSaveState({ kind: 'saving' })
        Promise.resolve(savingRef.current).then(function () { return apiResetConfig(RESET_KEYS) }).then(function (result) {
          resettingRef.current = false
          if (!alive.current) return
          setResetting(false)
          if (!result.ok) { setSaveState({ kind: 'err', error: result.error }); return }
          var next = Object.assign({}, formRef.current)
          RESET_KEYS.forEach(function (key) {
            if (result.config && Object.prototype.hasOwnProperty.call(result.config, key)) next[key] = result.config[key]
            else delete next[key]
          })
          formRef.current = next
          setForm(next)
          setSaveState({ kind: 'reset', at: new Date().toLocaleTimeString() })
        }, function () {
          resettingRef.current = false
          if (alive.current) { setResetting(false); setSaveState({ kind: 'err', error: 'network' }) }
        })
      }
      var test = function () {
        setMsg(null)
        // 先保存表单，再用保存后的配置测试，避免"先填值直接测试→报未配置"的假象
        doSave().then(function (r) {
          if (!alive.current) return
          if (!r.ok) {
            setMsg({ kind: 'err', text: (r.error || t('saveFail')) + t('needSaveFirst') })
            return
          }
          var nextForm = Object.assign({}, r.config, dirtyPatch.current)
          formRef.current = nextForm
          setForm(nextForm)
          if (testController.current) testController.current.abort()
          var controller = new AbortController()
          testController.current = controller
          apiUsage(true, controller.signal).then(function (r2) {
            if (!alive.current || testController.current !== controller) return
            var w = r2.ok && r2.data && Array.isArray(r2.data.windows) && r2.data.windows
            if (!w) { setMsg({ kind: 'err', text: (r2.ok ? '' : r2.error) || t('testFail') }); return }
            var pct = function (id) { var win = w.find(function (item) { return item.id === id }); return win ? win.usedPercent : '—' }
            setMsg({ kind: 'ok', text: tf('testOk', { r: pct('rolling'), w: pct('weekly'), m: pct('monthly') }) })
          })
        })
      }
      return { form: form, formRef: formRef, up: up, reset: reset, resetArmed: resetArmed, resetting: resetting, saveState: saveState, msg: msg, test: test }
    }

    // One registry read per settings visit, one install at a time, and the
    // swap/restart follow-up. The page only renders the button this returns.
    function useUpdateInstall({ canRestart, restartCaps, enabled = true }) {
      var [update, setUpdate] = React.useState({ kind: 'idle' })
      var [version, setVersion] = React.useState(null)
      var updateArmTimer = React.useRef(null)
      var alive = React.useRef(true)
      React.useEffect(function () {
        if (!enabled) return undefined
        var listening = true
        apiVersion(false).then(function (result) {
          if (!listening || !result || result.ok !== true || !result.data) return
          var data = result.data
          var running = typeof data.loaded === 'string' ? data.loaded : typeof data.installed === 'string' ? data.installed : null
          if (running) setVersion(running)
          if (data.install && data.install.linked) return
          if (!data.error && data.updateAvailable === true && data.compatible !== false) {
            setUpdate({ kind: 'available', installed: data.installed, latest: data.latest, instanceId: data.instanceId })
          } else if (data.restartRequired === true) {
            setUpdate({ kind: 'done', installed: data.loaded, latest: data.installed })
          } else if (!data.error && data.updateAvailable === true) {
            setUpdate({ kind: 'incompatible', installed: data.installed, latest: data.latest, engines: data.latestEngines, host: data.host })
          }
        })
        return function () { listening = false }
      }, [enabled])
      React.useEffect(function () {
        alive.current = true
        return function () {
          alive.current = false
          if (updateArmTimer.current) { clearTimeout(updateArmTimer.current); updateArmTimer.current = null }
        }
      }, [])
      function onUpdateClick(event) {
        if (update.kind === 'hot' || update.kind === 'pending') { window.location.reload(); return }
        // An install waiting for the next start can take it now, where the Host can restart.
        if (update.kind === 'done' && canRestart) { openRestartDialog(event.currentTarget, restartCaps); return }
        if (update.kind === 'error') { setUpdate(Object.assign({}, update, { kind: 'available' })); return }
        if (update.kind !== 'available') return
        var target = update.latest
        var bootId = update.instanceId
        setUpdate({ kind: 'applying', installed: update.installed, latest: target })
        apiApplyUpdate(target).then(function (result) {
          if (!alive.current) return
          if (!result || result.ok !== true) {
            setUpdate({ kind: 'error', installed: update.installed, latest: target,
              output: (result && (result.output || (result.error === 'no-package-manager' ? t('setUpdateNoManager') : result.error))) || 'install-failed' })
            return
          }
          setUpdate({ kind: 'verifying', installed: update.installed, latest: target })
          if (!bootId) { setUpdate({ kind: 'pending', installed: update.installed, latest: target }); return }
          waitForSwap(bootId, target, update.installed)
        })
      }
      function waitForSwap(bootId, latest, installed) {
        var deadline = Date.now() + 8000
        function tick() {
          if (!alive.current) return
          apiVersion(false).then(function (result) {
            if (!alive.current) return
            var data = result && result.ok === true ? result.data : null
            // A new instance id proves the host half was replaced. A release that
            // changed no host file keeps the id (HMR re-evaluates only changed
            // modules), so the Host reporting the target as loaded counts too.
            if (data && ((data.instanceId && data.instanceId !== bootId) || data.loaded === latest)) {
              setVersion(latest)
              setUpdate({ kind: 'hot', installed: installed, latest: latest })
              return
            }
            if (data && data.hotFailed) { setUpdate({ kind: 'done', installed: installed, latest: latest }); return }
            if (Date.now() >= deadline) { setUpdate({ kind: 'pending', installed: installed, latest: latest }); return }
            updateArmTimer.current = setTimeout(tick, 500)
          })
        }
        tick()
      }
      function updateButton() {
        if (update.kind === 'idle') return null
        if (update.kind === 'incompatible') {
          return React.createElement('span', {
            className: 'slp-update-note',
            title: tf('setUpdateIncompatibleTitle', { 0: update.installed, 1: update.host || '?', 2: update.latest }),
          }, tf('setUpdateIncompatible', { 0: update.latest, 1: update.engines }))
        }
        var busy = update.kind === 'applying' || update.kind === 'verifying'
        var labels = { applying: 'setUpdateApplying', verifying: 'setUpdateApplying', hot: 'setUpdateApplied', pending: 'setUpdatePending', error: 'setUpdateFailed' }
        var label = labels[update.kind] ? t(labels[update.kind])
          : update.kind === 'done' ? t(canRestart ? 'setUpdateRestartNow' : 'setUpdateRestart')
            : tf('setUpdateTo', { 0: update.latest })
        var title = update.kind === 'error'
          ? (update.output || t('setUpdateFailed'))
          : tf('setUpdateTitle', { 0: update.installed, 1: update.latest })
        return React.createElement('button', {
          type: 'button', name: 'update',
          className: 'slp-btn slp-btn-sm slp-update'
            + (update.kind === 'done' ? ' slp-ok' : '')
            + (update.kind === 'error' ? ' slp-err' : ''),
          disabled: busy || (update.kind === 'done' && !canRestart),
          title: title,
          onClick: onUpdateClick,
        },
          update.kind === 'available' ? React.createElement('span', { className: 'slp-update-dot', 'aria-hidden': true }) : null,
          label)
      }
      return { updateButton: updateButton, version: version }
    }

    // One line per problem, in Settings, where someone can act on it. Nothing is
    // shown when the two halves agree and every surface mounted.
    function HealthBanner() {
      var state = useHealth()
      var mismatch = state.wire !== null && state.wire !== undefined && state.wire !== WIRE_EXPECTED
      if (!mismatch && !state.faults.length) return null
      var lines = []
      if (mismatch) lines.push({ key: 'wire', text: tf('healthWire', { host: String(state.wire), client: String(WIRE_EXPECTED) }) })
      state.faults.forEach(function (fault) { lines.push({ key: fault.key + fault.at, text: tf('healthFault', { slot: fault.key, message: fault.message }) }) })
      return React.createElement('div', { className: 'slp-health', role: 'status', 'aria-live': 'polite' },
        React.createElement('strong', null, t('healthTitle')),
        React.createElement('ul', null, lines.map(function (line) { return React.createElement('li', { key: line.key }, line.text) })))
    }
    function SettingsPage(props) {
      useLocaleRevision()
      var embedded = !!(props && props.embedded)
      var config = useConfigSnapshot()
      var { form, formRef, up, reset, resetArmed, resetting, saveState, msg, test } = useSettingsForm(config)
      var [sourceOpen, setSourceOpen] = React.useState({})
      // Per-provider result of a "fill from DSH" lookup, keyed by provider id.
      var [fillNotes, setFillNotes] = React.useState({})
      var [tplOpen, setTplOpen] = React.useState(false)
      var [tplText, setTplText] = React.useState('')
      var [tplMsg, setTplMsg] = React.useState(null)
      var fillAlive = React.useRef(true)
      var fillControllers = React.useRef([])
      React.useEffect(function () {
        fillAlive.current = true
        return function () {
          fillAlive.current = false
          fillControllers.current.forEach(function (controller) { controller.abort() })
          fillControllers.current = []
        }
      }, [])
      var restartCaps = useRestartCaps(!embedded && !!(config && config.enabled !== false && config.showRestartButton !== false))
      var updateInstall = useUpdateInstall({ canRestart: !embedded && !!(restartCaps && restartCaps.full), restartCaps: restartCaps, enabled: !embedded })
      var updateButton = updateInstall.updateButton, version = updateInstall.version
      if (form === null) return React.createElement('div', { className: 'slp-skel', 'aria-busy': 'true' },
        React.createElement('span', { className: 'slp-sr' }, t('setLoading')),
        React.createElement('div', { className: 'slp-skel-row', style: { width: '100%' } }),
        React.createElement('div', { className: 'slp-skel-row', style: { width: '72%' } }),
        React.createElement('div', { className: 'slp-skel-row', style: { width: '88%' } }))
      var percentMode = form.quotaPercentMode === 'left' ? 'left' : 'used'
      function check(key, labelKey, fallback, hintText) {
        var box = React.createElement('label', { className: 'slp-check', key: key },
          React.createElement('input', { type: 'checkbox', name: key,
            checked: form[key] === undefined ? fallback : !!form[key],
            onChange: function (event) { var patch = {}; patch[key] = event.target.checked; up(patch) } }),
          React.createElement('span', { className: 'slp-check-text' }, t(labelKey)))
        return hintText ? React.createElement('span', { className: 'slp-check-row', key: key }, box, hint(hintText)) : box
      }
      function field(key, labelKey, options) {
        return React.createElement('label', { className: 'slp-field', key: key }, t(labelKey),
          React.createElement('input', Object.assign({ className: 'slp-input', type: 'text' }, options || {}, {
            name: key, value: form[key] === undefined || form[key] === null ? '' : String(form[key]),
            onChange: function (event) { var patch = {}; patch[key] = event.target.value; up(patch) } })))
      }
      // Seconds fields commit on blur/Enter. Saving per keystroke clamped
      // partial input (typing "30" became "15", then "150").
      function secondsField(key, labelKey, min, max, fallbackMs, hintText) {
        var stored = typeof form[key] === 'number' ? form[key] : fallbackMs
        var shown = Math.min(max, Math.max(min, Math.round(stored / 1000)))
        function commit(event) {
          var seconds = parseSeconds(event.target.value, min, max)
          event.target.value = String(seconds === null ? shown : seconds)
          if (seconds !== null && seconds * 1000 !== stored) { var patch = {}; patch[key] = seconds * 1000; up(patch) }
        }
        return React.createElement('label', { className: 'slp-field', key: key },
          React.createElement('span', { className: 'slp-field-label' }, t(labelKey), hintText ? hint(hintText) : null),
          React.createElement('input', { className: 'slp-input slp-input-num', type: 'number', name: key, min: min, max: max, step: 1,
            inputMode: 'numeric', key: key + ':' + shown, defaultValue: String(shown), onBlur: commit,
            onKeyDown: function (event) { if (event.key === 'Enter') event.currentTarget.blur() } }))
      }
      // Daily budget fields commit on blur/Enter; 0 or empty disables the alert.
      function budgetField(key, labelKey, symbol, hintText) {
        var stored = typeof form[key] === 'number' && Number.isFinite(form[key]) && form[key] > 0 ? form[key] : 0
        var shown = stored > 0 ? String(stored) : ''
        function commit(event) {
          var raw = String(event.target.value || '').trim()
          var next = 0
          if (raw !== '') {
            var parsed = Number(raw)
            if (!Number.isFinite(parsed) || parsed < 0) {
              event.target.value = shown
              return
            }
            next = Math.round(Math.min(100000, parsed) * 100) / 100
          }
          event.target.value = next > 0 ? String(next) : ''
          if (next !== stored) { var patch = {}; patch[key] = next; up(patch) }
        }
        return React.createElement('label', { className: 'slp-field', key: key },
          React.createElement('span', { className: 'slp-field-label' }, t(labelKey), ' ', symbol, hintText ? hint(hintText) : null),
          React.createElement('input', { className: 'slp-input slp-input-num', type: 'number', name: key, min: 0, max: 100000, step: 'any',
            inputMode: 'decimal', placeholder: '0', key: key + ':' + shown, defaultValue: shown, onBlur: commit,
            onKeyDown: function (event) { if (event.key === 'Enter') event.currentTarget.blur() } }))
      }
      function onExportTemplates() {
        var current = formRef.current && Array.isArray(formRef.current.providers) ? formRef.current.providers : (form.providers || [])
        var json = exportProviderTemplates(current)
        setTplText(json)
        setTplOpen(true)
        setTplMsg({ ok: true, text: t('setTplExported') })
        try {
          if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            var copied = navigator.clipboard.writeText(json)
            if (copied && typeof copied.catch === 'function') copied.catch(function () {})
          }
        } catch (e) { /* clipboard optional */ }
      }
      function onToggleTemplates() {
        setTplOpen(function (open) { return !open })
        setTplMsg(null)
      }
      function onApplyTemplates() {
        var current = formRef.current && Array.isArray(formRef.current.providers) ? formRef.current.providers : (form.providers || [])
        var result = importProviderTemplates(tplText, current)
        if (!result.ok) {
          setTplMsg({ ok: false, text: t(result.error) })
          return
        }
        up({ providers: result.providers })
        setTplMsg({ ok: true, text: tf('setTplImported', { added: result.added, updated: result.updated }) })
      }
      // Credential references are names, never keys: invalid input is refused
      // with a visible reason instead of a silently ignored keystroke.
      function credentialField(name, value, placeholder, save) {
        return React.createElement('label', { className: 'slp-field', key: name },
          React.createElement('span', { className: 'slp-field-label' }, t('setProviderCredential'), hint(t('setProviderHint'))),
          React.createElement('input', {
            className: 'slp-input slp-input-cred', type: 'text', autoComplete: 'off', spellCheck: false, pattern: '[A-Za-z_][A-Za-z0-9_]*',
            name: name, value: value || '', placeholder: placeholder,
            onChange: function (event) {
              var next = event.target.value, valid = !next || CRED_NAME_RE.test(next)
              if (typeof event.target.setCustomValidity === 'function') {
                event.target.setCustomValidity(valid ? '' : t('setCredInvalid'))
                if (!valid) event.target.reportValidity()
              }
              if (valid) save(next)
            } }))
      }
      function section(labelKey, children, hintText) {
        return React.createElement('section', { className: 'slp-settings-group', 'aria-label': t(labelKey), key: labelKey },
          React.createElement('h2', { className: 'slp-settings-heading' }, t(labelKey), hintText ? hint(hintText) : null), children)
      }
      // One segmented control: data attribute, label, current value, options, setter.
      function segmented(attr, labelKey, current, options, onPick) {
        return React.createElement('span', { className: 'slp-segmented slp-inline-seg', role: 'group', 'aria-label': t(labelKey) },
          options.map(function (pair) {
            var props = { type: 'button', key: pair[0] || 'none', className: 'slp-btn slp-btn-sm', 'aria-pressed': current === pair[0],
              onClick: function () { if (current !== pair[0]) onPick(pair[0]) } }
            props[attr] = pair[0] || 'none'
            return React.createElement('button', props, t(pair[1]))
          }))
      }
      // The user's pin for one subscription. None keeps the shared reading order.
      function sourcePin(id, options) {
        var pins = form.quotaSources && typeof form.quotaSources === 'object' ? form.quotaSources : {}
        var current = options.some(function (pair) { return pair[0] === pins[id] }) ? pins[id] : ''
        return React.createElement('span', { className: 'slp-check-row', key: 'source-pin' },
          React.createElement('span', { className: 'slp-check-text' }, t('setQuotaSource')),
          segmented('data-source', 'setQuotaSource', current, [['', 'setQuotaSourceAuto']].concat(options), function (value) {
            var next = Object.assign({}, pins)
            if (value) next[id] = value; else delete next[id]
            up({ quotaSources: next })
          }),
          hint(t('setQuotaSourceHint')))
      }
      var PIN_TOOLS = [['magpie', 'quotaSourceMagpie'], ['cpa', 'quotaSourceCpa'], ['official', 'quotaSourceOfficial']]
      var PIN_API = [['magpie', 'quotaSourceMagpie'], ['direct', 'quotaSourceDirect']]
      function account(id, name, children, enabled, onChange) {
        var isEnabled = enabled !== false
        return React.createElement('details', { className: 'slp-provider-card', key: id, 'data-source': id,
          open: sourceOpen[id] === true,
          onToggle: function (event) {
            var open = event.currentTarget.open
            setSourceOpen(function (previous) {
              if (previous[id] === open) return previous
              var next = Object.assign({}, previous); next[id] = open; return next
            })
          } },
          React.createElement('summary', { className: 'slp-source-heading' },
            React.createElement('span', { className: 'slp-source-title' }, name, React.createElement('span', { className: 'slp-provider-state' + (enabled === false ? '' : ' slp-source-enabled') }, ' · ' + t(enabled === false ? 'setSourceDisabled' : 'setSourceEnabled'))),
            React.createElement('label', { className: 'slp-source-switch',
              onClick: function (event) { event.stopPropagation() } },
              React.createElement('input', { type: 'checkbox', role: 'switch', name: 'source:' + id,
                checked: isEnabled, 'aria-label': name,
                onChange: function (event) {
                  var checked = event.target.checked
                  if (checked) setSourceOpen(function (previous) {
                    var next = Object.assign({}, previous); next[id] = true; return next
                  })
                  onChange(checked)
                } }),
              React.createElement('span', { className: 'slp-switch-track', 'aria-hidden': true }))),
          React.createElement('fieldset', { className: 'slp-source-fields slp-settings-body', disabled: !isEnabled }, children))
      }
      function branch(parent, children, disabled) {
        return React.createElement('div', { className: 'slp-setting-branch' }, parent,
          React.createElement('fieldset', { className: 'slp-dependent slp-setting-children', disabled: !!disabled }, children))
      }
      var providerCards = (Array.isArray(form.providers) ? form.providers : []).map(function (p, idx) {
        if (!p || typeof p !== 'object') return null
        var cardKey = p.id || String(idx)
        function patchProvider(patch) {
          var currentList = formRef.current && Array.isArray(formRef.current.providers) ? formRef.current.providers : (form.providers || [])
          var targetIdx = p.id ? currentList.findIndex(function (item) { return item && item.id === p.id }) : idx
          if (targetIdx === -1 || !currentList[targetIdx]) return
          var next = currentList.slice()
          next[targetIdx] = Object.assign({}, currentList[targetIdx], patch)
          if (Object.prototype.hasOwnProperty.call(patch, 'redBelow') && patch.redBelow === undefined) delete next[targetIdx].redBelow
          up({ providers: next })
        }
        var note = fillNotes[cardKey] || null
        function noteFill(ok, text) {
          if (!fillAlive.current) return
          setFillNotes(function (prev) {
            var next = Object.assign({}, prev)
            next[cardKey] = { ok: ok, text: text }
            return next
          })
        }
        // What DSH already knows, filled into this form. It reads the Host's own
        // settings for the route; nothing is written back to the profile.
        function fillFromDsh() {
          var match = p.match || {}
          var route = (Array.isArray(match.providerExact) && match.providerExact[0]) || p.id || ''
          if (!route) { noteFill(false, t('setFillFromDshNone')); return }
          noteFill(true, t('setFillFromDshWait'))
          var controller = typeof AbortController === 'function' ? new AbortController() : null
          if (controller) fillControllers.current.push(controller)
          fetch('/statusline/api/provider-defaults', {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ route: route }),
            signal: controller ? controller.signal : undefined,
          }).then(function (response) { return response.json() }).then(function (body) {
            if (!fillAlive.current) return
            if (!body || !body.ok || !body.data) { noteFill(false, t('setFillFromDshNone')); return }
            var data = body.data, patch = {}
            if (data.apiKeyEnv) patch.apiKeyEnv = data.apiKeyEnv
            if (!Object.keys(patch).length) { noteFill(false, t('setFillFromDshNone')); return }
            patchProvider(patch)
            noteFill(true, tf('setFillFromDshDone', { v: data.apiKeyEnv }))
          }).catch(function () { noteFill(false, t('setFillFromDshNone')) }).finally(function () {
            if (controller) fillControllers.current = fillControllers.current.filter(function (c) { return c !== controller })
          })
        }
        return account(p.id || String(idx), p.label || p.id, [
          React.createElement('p', { className: 'slp-set-desc', key: 'kind' }, t(p.style === 'windows' ? 'setSubscriptionSource' : 'setBalanceSource')),
          p.id === 'deepseek' ? React.createElement('p', { className: 'slp-set-desc', key: 'account' }, t('setDeepseekAccountNote')) : null,
          p.style === 'windows' ? sourcePin(p.id, PIN_API) : null,
          credentialField('cred:' + (p.id || idx), p.apiKeyEnv, p.apiKeyEnv || 'API_KEY_REFERENCE',
            function (value) { patchProvider({ apiKeyEnv: value }) }),
          React.createElement('div', { className: 'slp-btns', key: 'fill' },
            React.createElement('button', { type: 'button', name: 'fillFromDsh', className: 'slp-btn slp-btn-sm',
              title: t('setFillFromDshHint'), onClick: fillFromDsh }, t('setFillFromDsh')),
            note ? React.createElement('span', { className: 'slp-msg ' + (note.ok ? 'slp-ok' : 'slp-err'), role: 'status' }, note.text) : null),
          (p.style || 'balance') === 'balance' ? React.createElement('label', { className: 'slp-field', key: 'red' },
            t('setProviderRedBelow'),
            React.createElement('input', {
              className: 'slp-input slp-input-num', type: 'number', min: 0, step: 'any',
              value: p.redBelow === undefined || p.redBelow === null ? '' : String(p.redBelow),
              placeholder: t('setProviderRedBelowPh'),
              onChange: function (e) {
                var raw = e.target.value
                if (raw === '' || !Number.isFinite(Number(raw)) || Number(raw) < 0) patchProvider({ redBelow: undefined })
                else patchProvider({ redBelow: Number(raw) })
              },
            })) : null,
        ], p.enabled, function (checked) { patchProvider({ enabled: checked }) })
      })
      // Reset notices: one row with Auto / On / Off; On lists the subscriptions.
      function resetAlertSetting() {
        var mode = form.resetAlerts === 'auto' || form.resetAlerts === 'on' || form.resetAlerts === 'off' ? form.resetAlerts : 'on'
        var kinds = Array.isArray(form.resetAlertKinds) ? form.resetAlertKinds : RESET_AUTO_KINDS
        // auto detects the first three from models; only Grok is a choice there.
        var listed = mode === 'on' ? RESET_KINDS : mode === 'auto' ? ['grok'] : []
        var seconds = typeof form.resetAlertSeconds === 'number' ? form.resetAlertSeconds : 5
        var row = React.createElement('span', { className: 'slp-check-row', key: 'reset-mode' },
          React.createElement('span', { className: 'slp-check-text' }, t('setResetAlerts')),
          segmented('data-reset-mode', 'setResetAlerts', mode, [['auto', 'setResetAlertsAuto'], ['on', 'setResetAlertsOn'], ['off', 'setResetAlertsOff']], function (value) {
            up({ resetAlerts: value })
          }),
          hint(t('setResetAlertsHint')))
        var children = [
          listed.length ? React.createElement('span', { className: 'slp-reset-kinds', key: 'kinds' }, listed.map(function (kind) {
            var box = React.createElement('label', { className: 'slp-check', key: kind },
              React.createElement('input', { type: 'checkbox', name: 'resetAlertKind:' + kind, checked: kinds.indexOf(kind) !== -1,
                onChange: function (event) {
                  var on = event.target.checked
                  up({ resetAlertKinds: RESET_KINDS.filter(function (item) { return item === kind ? on : kinds.indexOf(item) !== -1 }) })
                } }),
              React.createElement('span', { className: 'slp-check-text' }, SUBSCRIPTIONS[kind].name))
            // Grok: reset notices only, never detected from models, no quota read.
            return kind === 'grok' ? React.createElement('span', { className: 'slp-check-row', key: kind }, box, hint(t('setResetGrokHint'))) : box
          })) : null,
          React.createElement('label', { className: 'slp-field', key: 'reset-seconds' },
            React.createElement('span', { className: 'slp-field-label' }, t('setResetAlertSeconds')),
            React.createElement('input', { className: 'slp-input slp-input-num', type: 'number', name: 'resetAlertSeconds', min: 3, max: 60, step: 1,
              inputMode: 'numeric', key: 'reset-seconds:' + seconds, defaultValue: String(seconds),
              onBlur: function (event) {
                var next = parseSeconds(event.target.value, 3, 60)
                event.target.value = String(next === null ? seconds : next)
                if (next !== null && next !== seconds) up({ resetAlertSeconds: next })
              },
              onKeyDown: function (event) { if (event.key === 'Enter') event.currentTarget.blur() } })),
        ]
        return React.createElement('div', { className: 'slp-setting-branch', key: 'reset-alerts' }, row,
          React.createElement('fieldset', { className: 'slp-dependent slp-setting-children', disabled: mode === 'off' }, children))
      }
      var saveText = saveState.kind === 'saving' ? t('setAutoSaving')
        : saveState.kind === 'ok' ? tf('setAutoSavedAt', { time: saveState.at })
          : saveState.kind === 'reset' ? tf('setResetDone', { time: saveState.at }) : t(saveState.kind === 'err' ? 'setAutoSaveFail' : 'setAutoSaveHint')
      return React.createElement('div', { className: 'slp-set' + (embedded ? ' slp-set-embedded' : ''), 'data-embedded': embedded ? 'true' : undefined },
        React.createElement('div', { className: 'slp-set-head' },
          React.createElement('div', { className: 'slp-set-heading' },
            React.createElement('p', { className: 'slp-set-title' }, t('setTitle')),
            !embedded && version ? React.createElement('span', { className: 'slp-version', title: 'Statusline Plus v' + version, role: 'status' }, 'v' + version) : null),
          React.createElement('span', { className: 'slp-set-actions' },
            embedded ? null : updateButton(),
            React.createElement('span', { className: 'slp-save-state' + (saveState.kind === 'err' ? ' slp-err' : saveState.kind === 'ok' ? ' slp-ok' : ''), role: 'status', title: saveState.error || undefined }, saveText),
            React.createElement('button', { type: 'button', name: 'reset', className: 'slp-btn slp-btn-sm' + (resetArmed ? ' slp-btn-danger' : ''),
              disabled: resetting, 'aria-busy': resetting ? 'true' : undefined, 'data-armed': resetArmed ? 'true' : undefined,
              title: t('setResetHint'), onClick: reset }, t(resetArmed ? 'setResetConfirm' : 'setReset')))),
        embedded ? null : React.createElement('p', { className: 'slp-set-desc' }, t('setDesc')),
        React.createElement(HealthBanner, null),
        React.createElement('div', { className: 'slp-master' }, check('enabled', 'setEnabled', true, t('setEnabledHint'))),
        React.createElement('fieldset', { className: 'slp-dependent', disabled: form.enabled === false },
          section('setGroupDisplay', React.createElement('div', null,
            check('hideBottomOnNarrow', 'setHideBottomOnNarrow', false, t('setHideBottomOnNarrowHint')),
            React.createElement(LayoutEditor, { config: form, onChange: up }))),
          section('setGroupHeader', React.createElement('div', { className: 'slp-settings-grid' },
            branch(check('showQuota', 'setShowQuota', true), [
              check('quotaAuto', 'setQuotaAuto', true, t('setQuotaAutoHint')),
              check('quotaShowAll', 'setQuotaShowAll', false, t('setQuotaShowAllHint')),
              check('modelQuotaBar', 'setModelQuotaBar', true, t('setModelQuotaBarHint')),
              check('modelQuotaRows', 'setModelQuotaRows', true, t('setModelQuotaRowsHint')),
              React.createElement('span', { className: 'slp-check-row', key: 'step-refresh' },
                React.createElement('label', { className: 'slp-check' },
                  React.createElement('input', { type: 'checkbox', name: 'quotaOnStep', checked: quotaRefreshOnStep(form),
                    onChange: function (event) { up({ quotaOnStep: event.target.checked }) } }),
                  React.createElement('span', { className: 'slp-check-text' }, t('setQuotaOnStep'))),
                hint(t('setQuotaOnStepHint'))),
              React.createElement('span', { className: 'slp-check-row', key: 'percent-mode' },
                React.createElement('span', { className: 'slp-check-text' }, t('setPercentMode')),
                segmented('data-mode', 'setPercentMode', percentMode, [['used', 'quotaModeUsed'], ['left', 'quotaModeLeft']], function (value) {
                  up({ quotaPercentMode: value })
                }),
                hint(t('setPercentModeHint')))], form.showQuota === false),
            React.createElement('div', { className: 'slp-setting-branch', key: 'peak' },
              check('showPeakDot', 'setShowPeakDot', true),
              branch(check('showDeepseekPeak', 'setShowDeepseekPeak', true),
                check('deepseekPeakCountdown', 'setPeakCountdown', true), form.showDeepseekPeak === false)),
            resetAlertSetting())),
          section('setGroupRestart', React.createElement('div', null,
            check('showRestartButton', 'setShowRestartButton', true, t('setShowRestartButtonHint')))),
          section('setGroupWorkspace', React.createElement('fieldset', { className: 'slp-dependent', disabled: form.showGit === false }, [
            check('showCwd', 'setShowCwd', true),
            field('gitCwd', 'setGitCwd', { placeholder: t('setGitCwdPh') })])),
          section('setGroupAlerts', React.createElement('div', { className: 'slp-settings-grid' }, [
            budgetField('dailyBudgetCny', 'setDailyBudgetCny', '¥', t('setDailyBudgetHint')),
            budgetField('dailyBudgetUsd', 'setDailyBudgetUsd', '$'),
            check('showMcpAlert', 'setShowMcpAlert', true, t('setShowMcpAlertHint'))])),
          section('setGroupSources', React.createElement('div', null, [
            React.createElement('fieldset', { key: 'list', className: 'slp-dependent slp-source-list', disabled: form.showQuota === false }, [
              providerCards,
              account('codex', 'Codex', [
                sourcePin('codex', PIN_TOOLS.concat([['dsh', 'setQuotaSourceDsh']])),
                field('codexAccount', 'setCodexAccount', { placeholder: 'codex-account.json', title: t('setCodexAccountHint') })], form.showCodexQuota, function (checked) { up({ showCodexQuota: checked }) }),
              account('claude', 'Claude', [
                React.createElement('p', { className: 'slp-set-desc', key: 'kind' }, t('setSubscriptionPinOnly')),
                React.createElement('p', { className: 'slp-set-desc', key: 'mac' }, t('setClaudeMacNote')),
                sourcePin('claude', PIN_TOOLS)], form.showClaudeQuota, function (checked) { up({ showClaudeQuota: checked }) }),
              account('antigravity', 'Antigravity', [
                sourcePin('antigravity', PIN_TOOLS),
                field('antigravityAccount', 'setAntigravityAccount', { placeholder: t('setAntigravityAccountHint') })], form.showAntigravityQuota, function (checked) { up({ showAntigravityQuota: checked }) }),
              account('opencode', 'OpenCode', [
                sourcePin('opencode', PIN_API),
                credentialField('apiKeyEnv', form.apiKeyEnv, t('setApiKeyEnvPh'), function (value) { up({ apiKeyEnv: value }) }),
                field('usageUrl', 'setUsageUrl', { placeholder: t('setUsageUrlPh') }),
                React.createElement('div', { className: 'slp-btns', key: 'test' },
                  React.createElement('button', { type: 'button', className: 'slp-btn', onClick: test }, t('setOpenCodeTest')),
                  msg ? React.createElement('span', { className: 'slp-msg ' + (msg.kind === 'ok' ? 'slp-ok' : 'slp-err'), role: 'status' }, msg.text) : null)],
              form.showOpenCodeQuota, function (checked) { up({ showOpenCodeQuota: checked }) })]),
            React.createElement('div', { key: 'templates', className: 'slp-tpl-box' },
              React.createElement('div', { className: 'slp-btns' },
                React.createElement('button', { type: 'button', name: 'tplExport', className: 'slp-btn slp-btn-sm', onClick: onExportTemplates }, t('setTplExport')),
                React.createElement('button', { type: 'button', name: 'tplImport', className: 'slp-btn slp-btn-sm', 'aria-expanded': tplOpen, onClick: onToggleTemplates }, t('setTplImport')),
                tplMsg ? React.createElement('span', { className: 'slp-msg ' + (tplMsg.ok ? 'slp-ok' : 'slp-err'), role: 'status' }, tplMsg.text) : null),
              tplOpen ? React.createElement('div', { key: 'panel' },
                React.createElement('textarea', {
                  className: 'slp-input slp-tpl-area', name: 'tplJson', rows: 6, spellCheck: false,
                  value: tplText, placeholder: '[{"id":"custom","apiKeyEnv":"CUSTOM_API_KEY","endpoints":[...]}]',
                  onChange: function (event) { setTplText(event.target.value) },
                }),
                React.createElement('div', { className: 'slp-btns' },
                  React.createElement('button', { type: 'button', name: 'tplApply', className: 'slp-btn slp-btn-sm', onClick: onApplyTemplates }, t('setTplApply')))) : null)]),
            t('setSourceStateHint')),
          React.createElement('details', { className: 'slp-settings-group slp-settings-fold' },
            React.createElement('summary', null, t('setGroupAdvanced')),
            React.createElement('div', { className: 'slp-settings-body slp-settings-grid' },
              secondsField('cacheTtlMs', 'setCacheTtl', 15, 3600, 60000, t('setCacheTtlHint')),
              secondsField('fetchTimeoutMs', 'setFetchTimeout', 1, 60, 10000)))))
    }
    function apply(ctx) {
      CTX = ctx
      settingsScope = ctx.configForms.get('statusline-plus')
      // Register this plugin's dictionaries with the Host locale service when it
      // exists. The service owns language selection and the fallback chain; the
      // plugin still supplies every translation. An older Host keeps STR below.
      var locale = null
      try { locale = ctx.get('locale') } catch (e) { locale = null }
      if (locale && typeof locale.register === 'function' && typeof locale.bind === 'function') {
        try {
          ctx.effect(function () { return locale.register(LOCALE_NS, STR) })
          translate = locale.bind(LOCALE_NS)
        } catch (e) { translate = null }
      }
      var updateConfig = function () { publishConfig(settingsScope.getSnapshot().value || null) }
      ctx.effect(function () {
        updateConfig()
        return settingsScope.subscribe(updateConfig)
      })
      var slots = ctx.get('slots')
      // Workspace path resolution is driven by the official useWorkspaces hook.
      var workspacePathOf = function (sessionId, snapshot) {
        if (!snapshot || !snapshot.items) return null
        var items = snapshot.items
        for (var i = 0; i < items.length; i++) {
          var w = items[i]
          if (w && w.sessionIds && sessionId && w.sessionIds.indexOf(sessionId) !== -1) return w.path || null
        }
        return null
      }

      var styleTag = document.createElement('style')
      styleTag.setAttribute('data-plugin', 'dsh-statusline-plus')
      styleTag.textContent = CSS
      document.head.appendChild(styleTag)

      // Which contract does this process speak? A mismatch means one half of the
      // pair was not reloaded, which used to show only as surfaces quietly
      // rendering less.
      try {
        fetch('/statusline/api/wire', { headers: { accept: 'application/json' } })
          .then(function (response) { return response.ok ? response.json() : null })
          .then(function (body) { if (body && body.ok) noteWire(body.wire) })
          .catch(function () { /* offline or an older Host: no banner */ })
      } catch (e) { /* no fetch in this Host */ }

      // The Host retires a slot entry that throws. Without this subscription the
      // only trace is a console error in a page nobody is looking at.
      if (slots && typeof slots.onEntryError === 'function') {
        ctx.effect(function () {
          var off = slots.onEntryError(function (key, registration, error) {
            var id = isOwnEntry(registration)
            if (!id) return
            var message = error && (error.message || String(error))
            noteFault(String(key), message)
            console.warn('[statusline-plus] "' + id + '" failed in ' + key + ': ' + message)
          })
          return function () { if (typeof off === 'function') off() }
        })
      }

      dockSlots = dockSlotsCapable(slots) ? slots : null
      var dockChildren = {}
      dockChildren[DOCK_ITEM_SLOT] = { kind: 'list', scope: 'session', inline: true }
      if (slots !== undefined) {
        // 输入框下方：紧凑单行优先，按组自然换行
        slots.inject('conversation.composer.dock', function () {
          return slots.register(
            Object.assign({ name: 'conversation.composer.dock', id: 'statusline-plus', order: 10, label: 'StatusLine' },
              // Other plugins' bottom-row components; see docs/extending/README.md.
              dockSlots ? { children: dockChildren } : {}),
            function (props) {
              // rc.6 的 composer.dock 插槽传 {session, input}（zone），sessionId 要从 session 对象取
              var sid = props.sessionId
              if (!sid && props.session) sid = props.session.sessionId || props.session.id
              return React.createElement(StatusPanel, {
                sessionId: sid,
                useSessions: typeof props.useSessions === 'function' ? props.useSessions : null,
                useWorkspaces: typeof props.useWorkspaces === 'function' ? props.useWorkspaces : null,
                useProjection: typeof props.useProjection === 'function' ? props.useProjection : null,
                useSessionStatus: typeof props.useSessionStatus === 'function' ? props.useSessionStatus : null,
                workspacePathOf: workspacePathOf,
                renderSlot: dockSlots && typeof props.renderSlot === 'function' ? props.renderSlot : null,
              })
            }
          )
        })
        // 会话头部标题行：紧凑额度 chip（session 作用域槽位注入 sessionId，用于按模型自动切换）
        slots.inject('conversation.session.header.actions', function () {
          return slots.register(
            { name: 'conversation.session.header.actions', id: 'statusline-plus-chip', order: 30, label: 'Quota' },
            function (props) {
              return React.createElement(ChipFold, null, React.createElement(HeaderChip, {
                sessionId: props && props.sessionId,
                useProjection: props && typeof props.useProjection === 'function' ? props.useProjection : null,
                useSessionStatus: props && typeof props.useSessionStatus === 'function' ? props.useSessionStatus : null,
              }))
            }
          )
        })
        // 重置提醒的第二个挂载点：侧栏收起或窄屏时会话头部仍在。只渲染 portal，不占位。
        slots.inject('conversation.session.header.actions', function () {
          return slots.register(
            { name: 'conversation.session.header.actions', id: 'statusline-plus-reset', order: 31, label: 'Reset notices' },
            function (props) { return React.createElement(ResetNoticeHost, { sessionId: props && props.sessionId }) }
          )
        })
        // 模型选择器：空会话的按钮，以及列表每一行的订阅额度细条
        slots.inject('conversation.input.model.label', function () {
          return slots.register(
            { name: 'conversation.input.model.label', id: 'statusline-plus-model-quota', order: 20, label: 'Model quota' },
            function (props) { return React.createElement(ModelQuotaLabel, props) }
          )
        })
        // 侧栏左下角：峰/谷指示点（无需打开会话）
        slots.inject('sidebar.footer.action', function () {
          return slots.register(
            { name: 'sidebar.footer.action', id: 'statusline-plus-peak', order: 1000, label: 'Peak' },
            function () { return React.createElement(PeakFooterDot, null) }
          )
        })
        // 订阅额度重置提醒：侧栏常驻挂载，无需打开会话；页面内只有一个实例轮询与显示
        slots.inject('sidebar.footer.action', function () {
          return slots.register(
            { name: 'sidebar.footer.action', id: 'statusline-plus-reset', order: 1002, label: 'Reset notices' },
            function () { return React.createElement(ResetNoticeHost, null) }
          )
        })
        // 侧栏左下角：重新加载 / 重启（宿主两者都不支持时不显示）
        slots.inject('sidebar.footer.action', function () {
          return slots.register(
            { name: 'sidebar.footer.action', id: 'statusline-plus-restart', order: 1001, label: 'Restart' },
            function () { return React.createElement(RestartFooterButton, null) }
          )
        })
        // 设置页
        slots.inject('settings.section', function () {
          return slots.register(
            { name: 'settings.section', id: 'statusline-plus', order: 30, label: 'StatusLine' },
            function () { return React.createElement(SettingsPage, null) }
          )
        })
        // 插件页（Plugins → dsh-statusline-plus）：与设置页共用同一份表单和
        // configForms 作用域，任一处保存后另一边通过 configSnapshot 同步更新。
        slots.inject('plugins.bundle.config', function () {
          return slots.register(
            { name: 'plugins.bundle.config', key: 'dsh-statusline-plus', order: 30 },
            function (props) {
              return props && props.view && props.view !== 'page' ? null : React.createElement(SettingsPage, { embedded: true })
            }
          )
        })
      } else {
        // 无 inject 声明时 slots 服务可能尚未就绪（ctx.get 返回 undefined 不抛错）——
        // 整个状态行会静默不注册。检查 package.json 的 dsh.client.inject。
        console.warn('[statusline-plus] slots service unavailable at apply time; check dsh.client.inject in package.json')
      }

      ctx.effect(function () {
        return function () {
          if (styleTag.parentNode) styleTag.parentNode.removeChild(styleTag)
          disposeRestart()
          disposeModelMenuScrolls()
        }
      })
    }

    module.exports = { name: 'dsh-statusline-plus', inject: ['slots', 'configForms'], apply: apply }
