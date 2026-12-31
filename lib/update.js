'use strict'
/**
 * Self-update: the installed version, the version the registry publishes, and
 * an in-place overlay install.
 *
 * The check asks the registry directly instead of a market plugin, so the
 * settings page can offer an update on any host that runs this plugin. The
 * install uses the host's own CLI or its own pnpm, else `pnpm` from PATH, as an
 * overlay, not a remove-then-install: unloading this plugin to replace it kills the
 * request that asked for the update. `hotApplyUpdate` in index.js then swaps the
 * new copy in through HMR; a profile without HMR loads it on the next start.
 */
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createCachedRefresh } from './cached-refresh.js'

export const PACKAGE_NAME = 'dsh-statusline-plus'
export const DEFAULT_REGISTRY = 'https://registry.npmjs.org'
const DEFAULT_TTL_MS = 60 * 1000
const FETCH_TIMEOUT_MS = 8000
const INSTALL_TIMEOUT_MS = 180000
const OUTPUT_LIMIT = 4000

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

/** The manifest of the copy that is actually running (installed or linked). */
export function readInstalled() {
  try {
    const manifest = readJson(fileURLToPath(new URL('../package.json', import.meta.url)))
    return {
      name: typeof manifest.name === 'string' ? manifest.name : PACKAGE_NAME,
      version: typeof manifest.version === 'string' ? manifest.version : null,
      engines: manifest.engines,
    }
  } catch (error) {
    return { name: PACKAGE_NAME, version: null, engines: undefined }
  }
}

/** The version this module was loaded from. A hot swap evaluates the module again; a cached copy can stay older, which `appliedVersion` covers. */
const LOADED_VERSION = readInstalled().version

/**
 * Where this copy lives.
 *
 * A profile install is `<DSH_HOME>/profiles/<profile>/node_modules/<name>`, so
 * the profile directory can be recovered from the running module's own path.
 * A linked checkout (development, or `dsh plugin add ./dir`) resolves to the
 * source tree instead; that copy is not the registry's to replace.
 */
export function resolveInstall() {
  const file = fileURLToPath(new URL('../package.json', import.meta.url))
  const parts = file.split(sep)
  const at = parts.lastIndexOf('profiles')
  if (at > 0 && parts[at + 2] === 'node_modules' && parts[at + 3] === PACKAGE_NAME) {
    return { linked: false, profile: parts[at + 1], dir: parts.slice(0, at + 2).join(sep) }
  }
  return { linked: true, profile: null, dir: null }
}

/** Numeric semver comparison; a release sorts above its own prereleases. */
export function compareVersions(left, right) {
  const parse = value => {
    const raw = String(value || '').trim().replace(/^v/i, '').split('+', 1)[0]
    const dash = raw.indexOf('-')
    const core = dash === -1 ? raw : raw.slice(0, dash)
    const pre = dash === -1 ? '' : raw.slice(dash + 1)
    const numbers = core.split('.').map(part => Number.parseInt(part, 10) || 0)
    return { numbers, pre: pre ? pre.split('.') : [] }
  }
  const a = parse(left)
  const b = parse(right)
  for (let index = 0; index < 3; index += 1) {
    const difference = (a.numbers[index] || 0) - (b.numbers[index] || 0)
    if (difference !== 0) return difference > 0 ? 1 : -1
  }
  if (a.pre.length === 0 && b.pre.length === 0) return 0
  if (a.pre.length === 0) return 1
  if (b.pre.length === 0) return -1
  const limit = Math.max(a.pre.length, b.pre.length)
  for (let index = 0; index < limit; index += 1) {
    if (index >= a.pre.length) return -1
    if (index >= b.pre.length) return 1
    const leftId = a.pre[index]
    const rightId = b.pre[index]
    if (leftId === rightId) continue
    const leftNum = /^\d+$/.test(leftId)
    const rightNum = /^\d+$/.test(rightId)
    if (leftNum && rightNum) return Number(leftId) > Number(rightId) ? 1 : -1
    if (leftNum !== rightNum) return leftNum ? -1 : 1
    return leftId > rightId ? 1 : -1
  }
  return 0
}

const hostPackageDirCache = new Map()
/** The DSH package directory the running Host was started from, or null. */
export function hostPackageDir(entry = process.argv[1]) {
  if (typeof entry !== 'string' || entry === '') return null
  if (hostPackageDirCache.has(entry)) return hostPackageDirCache.get(entry)
  let dir
  try { dir = dirname(realpathSync(entry)) } catch { return null }
  let found = null
  for (let depth = 0; depth < 4; depth += 1) {
    try {
      const pkg = readJson(join(dir, 'package.json'))
      if (pkg && pkg.name === '@deepseek-ai/dsh') { found = dir; break }
    } catch (error) { /* keep walking up */ }
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  if (hostPackageDirCache.size >= 16) hostPackageDirCache.clear()
  hostPackageDirCache.set(entry, found)
  return found
}

/**
 * The running DSH version, or null when it cannot be established.
 *
 * `@deepseek-ai/dsh-app-boot` carries the runtime version the compatibility
 * gate compares against, so reading it keeps this check in step with the gate
 * that would refuse the install.
 */
export function hostVersion() {
  const fromEnv = process.env.DSH_VERSION
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv.trim()
  // The package that owns the running bin is authoritative: a stale profile
  // dependency can still resolve an older app-boot after the global install.
  const dir = hostPackageDir(process.argv[1])
  if (dir) {
    try {
      const pkg = readJson(join(dir, 'package.json'))
      if (pkg && typeof pkg.version === 'string') return pkg.version
    } catch (error) { /* a host launched from somewhere else */ }
  }
  try {
    const required = createRequire(import.meta.url)
    return readJson(required.resolve('@deepseek-ai/dsh-app-boot/package.json')).version
  } catch (error) { /* not resolvable from this copy */ }
  return null
}

/**
 * Whether `range` admits `version`.
 *
 * Understands `>=`, `>`, `<=`, `<`, `^`, `~`, exact, space-separated
 * conjunctions and `||` disjunctions. If any disjunct evaluates to `true`,
 * returns `true`; if at least one is parseable (`false`) and none is `true`,
 * returns `false`; if all are unparseable, answers `null` — unknown, which
 * must not hide an update.
 */
function evaluateConjunction(conjunction, version) {
  const normalized = conjunction.trim().replace(/(>=|<=|>|<|\^|~|=)\s+/g, '$1')
  const terms = normalized.split(/\s+/).filter(Boolean)
  if (terms.length === 0) return null
  for (const term of terms) {
    const match = /^(>=|>|<=|<|\^|~|=)?v?(\d+)(?:\.(\d+)(?:\.(\d+)(-[0-9A-Za-z.-]+)?)?)?(?:\+[0-9A-Za-z.-]+)?$/.exec(term)
    if (match === null) return null
    const operator = match[1] || '='
    const major = Number(match[2])
    const hasMinor = match[3] !== undefined
    const hasPatch = match[4] !== undefined
    const minor = hasMinor ? Number(match[3]) : 0
    const patch = hasPatch ? Number(match[4]) : 0
    let satisfied
    if (!hasMinor) {
      if (operator === '>=') satisfied = compareVersions(version, `${major}.0.0`) >= 0
      else if (operator === '>') satisfied = compareVersions(version, `${major + 1}.0.0-0`) >= 0
      else if (operator === '<=') satisfied = compareVersions(version, `${major + 1}.0.0-0`) < 0
      else if (operator === '<') satisfied = compareVersions(version, `${major}.0.0-0`) < 0
      else satisfied = compareVersions(version, `${major}.0.0`) >= 0 && compareVersions(version, `${major + 1}.0.0-0`) < 0
    } else if (!hasPatch) {
      if (operator === '>=') satisfied = compareVersions(version, `${major}.${minor}.0`) >= 0
      else if (operator === '>') satisfied = compareVersions(version, `${major}.${minor + 1}.0-0`) >= 0
      else if (operator === '<=') satisfied = compareVersions(version, `${major}.${minor + 1}.0-0`) < 0
      else if (operator === '<') satisfied = compareVersions(version, `${major}.${minor}.0-0`) < 0
      else if (operator === '^') {
        const upper = major > 0 ? `${major + 1}.0.0-0` : `0.${minor + 1}.0-0`
        satisfied = compareVersions(version, `${major}.${minor}.0`) >= 0 && compareVersions(version, upper) < 0
      } else {
        satisfied = compareVersions(version, `${major}.${minor}.0`) >= 0 && compareVersions(version, `${major}.${minor + 1}.0-0`) < 0
      }
    } else {
      const target = `${major}.${minor}.${patch}${match[5] || ''}`
      const difference = compareVersions(version, target)
      if (operator === '>=') satisfied = difference >= 0
      else if (operator === '>') satisfied = difference > 0
      else if (operator === '<=') satisfied = difference <= 0
      else if (operator === '<') satisfied = difference < 0
      else if (operator === '^') {
        const upper = major > 0 ? `${major + 1}.0.0-0`
          : minor > 0 ? `0.${minor + 1}.0-0`
            : `0.0.${patch + 1}-0`
        satisfied = difference >= 0 && compareVersions(version, upper) < 0
      } else if (operator === '~') {
        const upper = `${major}.${minor + 1}.0-0`
        satisfied = difference >= 0 && compareVersions(version, upper) < 0
      } else satisfied = difference === 0
    }
    if (!satisfied) return false
  }
  return true
}

export function enginesAllow(range, version) {
  if (typeof range !== 'string' || range.trim() === '') return null
  if (typeof version !== 'string' || version.trim() === '') return null
  let sawFalse = false
  for (const part of range.trim().split(/\s*\|\|\s*/)) {
    const result = evaluateConjunction(part, version)
    if (result === true) return true
    if (result === false) sawFalse = true
  }
  return sawFalse ? false : null
}

/** The registry's `latest` manifest, bounded by its own deadline. */
export async function fetchLatest(options = {}) {
  const registry = String(options.registry || DEFAULT_REGISTRY).replace(/\/+$/, '')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || FETCH_TIMEOUT_MS)
  try {
    const response = await fetch(`${registry}/${PACKAGE_NAME}/latest`, {
      headers: { accept: 'application/json' },
      signal: options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal,
    })
    if (!response.ok) {
      response.body?.cancel?.().catch(() => {})
      throw new Error(`registry ${response.status}`)
    }
    const manifest = await response.json()
    if (manifest === null || typeof manifest !== 'object' || typeof manifest.version !== 'string') {
      throw new Error('registry manifest has no version')
    }
    return { version: manifest.version, engines: manifest.engines }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * What the settings page needs, cached for a minute.
 *
 * The page asks once per visit; the minute keeps a quick section switch from
 * asking the registry again, while a release published a moment ago still shows
 * up on the next visit.
 *
 * A registry failure is reported as `error` with the installed version intact:
 * the page hides the button instead of claiming the plugin is current.
 *
 * Only the registry's answer is cached. Everything that depends on the installed
 * copy is worked out on each call, because an install changes it inside the
 * minute. `installed` is what is on disk and `loaded` is what is running, so
 * `restartRequired` stays true until the new copy is really in use. A version
 * this process already reconciled through HMR (`appliedVersion`) needs no
 * restart even when the cached module that read the version is older.
 */
export function createUpdateChecker(options = {}) {
  const ttlMs = Number.isFinite(options.ttlMs) ? options.ttlMs : DEFAULT_TTL_MS
  const now = typeof options.now === 'function' ? options.now : Date.now
  const log = typeof options.log === 'function' ? options.log : () => {}
  const installedVersion = typeof options.installedVersion === 'function' ? options.installedVersion : () => readInstalled().version
  const appliedVersion = typeof options.appliedVersion === 'function' ? options.appliedVersion : () => null
  const loaded = options.loadedVersion === undefined ? LOADED_VERSION : options.loadedVersion
  // Tabs opening the page together share one registry read. It ignores any one
  // caller's signal, so a closing tab cannot fail it for the others; the read
  // has its own deadline.
  const registryCache = createCachedRefresh({ now, ttlMs, read: async () => {
    const at = now()
    return { latest: await fetchLatest({ registry: options.registry }), at }
  } })
  return async function check(input = {}) {
    const onDisk = installedVersion()
    const applied = appliedVersion()
    const installed = typeof applied === 'string' && (onDisk === null || compareVersions(applied, onDisk) > 0) ? applied : onDisk
    const install = resolveInstall()
    const host = hostVersion()
    const stamp = now()
    const pendingRestart = installed !== null && loaded !== null && compareVersions(installed, loaded) > 0
    const reconciled = typeof applied === 'string' && installed !== null && compareVersions(applied, installed) >= 0
    // HMR re-evaluates only modules whose files changed, so after a swap that
    // changed none of the host files (0.2.4 -> 0.2.5 changed only the browser
    // bundle) this module, and the version it read, stay the old copy. A version
    // this process swapped in is what is running: the unchanged modules are
    // byte-identical to it. Without this the settings title kept the old number
    // until the Host restarted.
    const running = typeof applied === 'string' && (loaded === null || compareVersions(applied, loaded) > 0) ? applied : loaded
    const local = {
      installed,
      loaded: running,
      restartRequired: pendingRestart && !reconciled,
      install,
      host,
    }
    let answer
    try {
      answer = await registryCache.read({ force: input.force === true })
    } catch (error) {
      log('update check failed: ' + ((error && error.message) || String(error)))
      return {
        latest: null,
        latestEngines: null,
        compatible: null,
        updateAvailable: false,
        checkedAt: new Date(stamp).toISOString(),
        error: 'registry',
        ...local,
      }
    }
    const { latest, at } = answer
    return {
      latest: latest.version,
      latestEngines: (latest.engines && latest.engines.dsh) || null,
      compatible: enginesAllow(latest.engines && latest.engines.dsh, host),
      updateAvailable: installed !== null && compareVersions(latest.version, installed) > 0,
      checkedAt: new Date(at).toISOString(),
      error: null,
      ...local,
    }
  }
}

/** The DSH CLI entry the running host was started from, when it can be identified. */
function hostCliEntry() {
  const entry = process.argv[1]
  if (typeof entry !== 'string' || entry === '') return null
  try {
    // A host started through the `dsh` command reports that symlink, not bin.js.
    const real = realpathSync(entry)
    if (!/@deepseek-ai[\\/]dsh[\\/]/.test(real)) return null
    return statSync(real).isFile() ? real : null
  } catch (error) {
    return null
  }
}

/**
 * The pnpm a host ships for its own plugin management, from `profileContext`.
 *
 * A desktop build runs it through its own executable, so the prefix arguments
 * and the environment are as necessary as the command. Absent on a host that
 * uses `pnpm` from PATH, or that predates this field.
 * @param {object} ctx plugin context.
 * @returns {{command: string, args: string[], env: object|undefined}|null} the package manager, or null.
 */
export function hostPackageManager(ctx) {
  let manager
  try {
    manager = typeof ctx?.get === 'function' ? ctx.get('profileContext')?.packageManager : undefined
  } catch (error) {
    return null
  }
  if (typeof manager?.command !== 'string' || manager.command === '') return null
  const args = Array.isArray(manager.args) ? manager.args.filter(arg => typeof arg === 'string') : []
  const env = manager.env !== null && typeof manager.env === 'object' ? manager.env : undefined
  return { command: manager.command, args, env }
}

/**
 * The installs to try, most specific first.
 *
 * Only an installer already on this machine is used. Fetching pnpm with `npx`
 * is deliberately absent: it installs an unpinned pnpm, and npm 12 can leave
 * that copy without its native entry, so the install fails before it starts.
 * @param {object} subprocess host subprocess service.
 * @param {string} profile profile name the running copy belongs to.
 * @param {string} version version to install.
 * @param {{command: string, args: string[], env: object|undefined}|null} [packageManager] the host's own pnpm.
 * @returns {Promise<Array<{label: string, argv: string[], env: (object|undefined)}>>} installs to attempt, in order.
 */
async function installPlans(subprocess, profile, version, packageManager) {
  const spec = `${PACKAGE_NAME}@${version}`
  const plans = []
  const entry = hostCliEntry()
  if (entry !== null && typeof profile === 'string' && profile !== '') {
    plans.push({ label: 'dsh plugin', argv: [process.execPath, entry, 'plugin', '--profile', profile, 'add', spec] })
  }
  if (packageManager) {
    plans.push({ label: 'host pnpm', argv: [packageManager.command, ...packageManager.args, 'add', spec], env: packageManager.env })
  }
  let resolved
  try {
    resolved = await subprocess.resolveExecutable('pnpm')
  } catch (error) {
    resolved = undefined
  }
  if (typeof resolved === 'string' && resolved !== '') {
    plans.push({ label: 'pnpm', argv: [resolved, 'add', spec] })
  }
  return plans
}

/** Run one installer and collect its output, without letting it outlive the deadline. */
async function runInstall(plan, input) {
  const { profileDir, subprocess, signal } = input
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), INSTALL_TIMEOUT_MS)
  try {
    let handle
    try {
      handle = subprocess.spawn({
        argv: plan.argv,
        cwd: profileDir,
        ...(plan.env ? { env: plan.env } : {}),
        stdio: {
          stdin: 'ignore',
          stdout: { collect: true, maxBytes: 262144 },
          stderr: { collect: true, maxBytes: 262144 },
        },
        graceMs: 500,
        signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
      })
    } catch (error) {
      return { exitCode: 127, output: String((error && error.message) || error), manager: plan.label, spawnFailed: true }
    }
    const outcome = await handle.done
    const stdout = handle.collected?.stdout?.readFrom(0)?.text || ''
    const stderr = handle.collected?.stderr?.readFrom(0)?.text || ''
    const output = `${stdout}\n${stderr}`.trim()
    return {
      exitCode: typeof outcome.exitCode === 'number' ? outcome.exitCode : 1,
      output: output.length > OUTPUT_LIMIT ? output.slice(-OUTPUT_LIMIT) : output,
      manager: plan.label,
    }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Install `version` over the running copy.
 *
 * This only puts the files on disk. Loading them is a separate step: see
 * `hotApplyUpdate` in index.js.
 */
export async function applyUpdate(input) {
  const { version, profileDir, profile, subprocess, signal, packageManager } = input || {}
  if (typeof profileDir !== 'string' || profileDir === '') throw new Error('no-profile')
  if (subprocess === undefined || subprocess === null) throw new Error('no-subprocess')
  const plans = await installPlans(subprocess, profile, version, packageManager)
  if (plans.length === 0) throw new Error('no-package-manager')
  let firstFailure = null
  for (const plan of plans) {
    const result = await runInstall(plan, { profileDir, subprocess, signal })
    if (result.exitCode === 0) return result
    // An installer that could not start at all is not an answer; a real failure is.
    if (firstFailure === null && result.spawnFailed !== true) firstFailure = result
  }
  return firstFailure || { exitCode: 127, output: 'no installer could run', manager: plans[plans.length - 1].label }
}
