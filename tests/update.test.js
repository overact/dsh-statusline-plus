'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { dirname, join } = require('node:path')

const {
  PACKAGE_NAME, compareVersions, enginesAllow, readInstalled, resolveInstall, hostVersion,
  createUpdateChecker, applyUpdate, fetchLatest, hostPackageManager,
} = require('../lib/update.js')
process.env.SLP_TEST = '1'
const { __test } = require('../lib/index.js')
const { hotApplyUpdate } = __test

const manifest = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8'))

function withFetch(handler, run) {
  const previous = global.fetch
  const calls = []
  global.fetch = async (url, options) => { calls.push({ url, options }); return handler(url, options) }
  return Promise.resolve(run(calls)).finally(() => { global.fetch = previous })
}

function withHostVersion(version, run) {
  const previous = process.env.DSH_VERSION
  if (version === undefined) delete process.env.DSH_VERSION
  else process.env.DSH_VERSION = version
  return Promise.resolve(run()).finally(() => {
    if (previous === undefined) delete process.env.DSH_VERSION
    else process.env.DSH_VERSION = previous
  })
}

function registryResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body }
}

function fakeSubprocess(overrides = {}) {
  const runs = []
  return {
    runs,
    resolveExecutable: async name => (name === 'pnpm' ? '/usr/bin/pnpm' : null),
    spawn: options => {
      runs.push(options)
      return {
        done: Promise.resolve({ exitCode: overrides.exitCode === undefined ? 0 : overrides.exitCode, signal: null }),
        collected: {
          stdout: { readFrom: () => ({ text: overrides.stdout || '' }) },
          stderr: { readFrom: () => ({ text: overrides.stderr || '' }) },
        },
      }
    },
  }
}

test('versions compare numerically and a release outranks its own prerelease', () => {
  assert.equal(compareVersions('0.1.10', '0.1.9'), 1)
  assert.equal(compareVersions('0.1.9', '0.1.9'), 0)
  assert.equal(compareVersions('0.1.9', '0.1.10'), -1)
  assert.equal(compareVersions('1.0.0', '1.0.0-rc.1'), 1)
  assert.equal(compareVersions('1.0.0-rc.2', '1.0.0-rc.1'), 1)
  assert.equal(compareVersions('1.0.0-rc.10', '1.0.0-rc.2'), 1, 'numeric prerelease identifiers compare numerically')
  assert.equal(compareVersions('0.3.0-alpha.2', '0.3.0-alpha.1'), 1)
  assert.equal(compareVersions('1.0.0-rc.1', '1.0.0'), -1)
  assert.equal(compareVersions('', '0.0.1'), -1)
})

test('the engines gate understands this package range and reports unknown ranges', () => {
  assert.equal(enginesAllow('>=0.2.0-rc.2', '0.2.0-rc.2'), true, 'prerelease lower bound admits itself')
  assert.equal(enginesAllow('>=0.2.0-rc.2', '0.2.0-rc.1'), false)
  assert.equal(enginesAllow('>=0.2.0-rc.2', '0.2.1-rc.5'), true)
  assert.equal(enginesAllow('>=0.2.0-rc.2', '0.3.0-alpha.1'), true)
  assert.equal(enginesAllow('>=0.3.0-alpha.1', '0.3.0-alpha.1'), true)
  assert.equal(enginesAllow('>=0.2.0-rc.2', '0.1.9'), false)
  assert.equal(enginesAllow('^0.2.0', '0.2.5'), true)
  assert.equal(enginesAllow('^0.2.0', '0.3.0'), false, 'caret enforces minor upper bound on 0.x')
  assert.equal(enginesAllow('^1.2.0', '2.0.0'), false, 'caret enforces major upper bound on 1.x+')
  assert.equal(enginesAllow('>=0.2.0 <0.3.0', '0.2.1'), true)
  assert.equal(enginesAllow('>=0.2.0 <0.3.0', '0.3.0'), false)
  assert.equal(enginesAllow('workspace:*', '0.2.1'), null)
  assert.equal(enginesAllow(undefined, '0.2.1'), null)
  assert.equal(enginesAllow('>=0.2.0', null), null)
})

test('the engines gate supports || disjunctions, ~ ranges and prereleases', () => {
  assert.equal(enginesAllow('^24.22.3 || >=26.13.1', '24.22.3'), true)
  assert.equal(enginesAllow('^24.22.3 || >=26.13.1', '24.99.0'), true)
  assert.equal(enginesAllow('^24.22.3 || >=26.13.1', '26.13.1'), true)
  assert.equal(enginesAllow('^24.22.3 || >=26.13.1', '22.19.0'), false)
  assert.equal(enginesAllow('^24.22.3 || >=26.13.1', '25.0.0'), false)
  assert.equal(enginesAllow('^22.19.0 || >=24.0.0', '22.19.0'), true)
  assert.equal(enginesAllow('^22.19.0 || >=24.0.0', '24.0.0'), true)
  assert.equal(enginesAllow('^22.19.0 || >=24.0.0', '23.5.0'), false)
  assert.equal(enginesAllow('^22.19.0 || >=24.0.0', '22.18.9'), false)
  assert.equal(enginesAllow('~3.20.1', '3.20.1'), true)
  assert.equal(enginesAllow('~3.20.1', '3.20.9'), true)
  assert.equal(enginesAllow('~3.20.1', '3.20.0'), false)
  assert.equal(enginesAllow('~3.20.1', '3.21.0'), false)
  assert.equal(enginesAllow('~3.20.1', '3.21.0-rc.1'), false, 'tilde upper bound excludes prereleases of the next minor')
  assert.equal(enginesAllow('~0.2.3', '0.2.9'), true)
  assert.equal(enginesAllow('~0.2.3', '0.3.0'), false)
  assert.equal(enginesAllow('~1.2.3-beta.1', '1.2.3-beta.2'), true)
  assert.equal(enginesAllow('~1.2.3-beta.1', '1.2.3-alpha.1'), false)
  assert.equal(enginesAllow('~1.2.3-beta.1', '1.3.0-0'), false)
  assert.equal(enginesAllow('workspace:* || >=24.0.0', '24.1.0'), true)
  assert.equal(enginesAllow('workspace:* || >=24.0.0', '22.0.0'), false)
  assert.equal(enginesAllow('workspace:* || invalid', '24.0.0'), null)
  assert.equal(enginesAllow('>=24', '20.11.0'), false)
  assert.equal(enginesAllow('>=24', '24.0.0'), true)
  assert.equal(enginesAllow('>=22.12', '22.11.9'), false)
  assert.equal(enginesAllow('>=22.12', '22.12.0'), true)
  assert.equal(enginesAllow('^22', '22.5.0'), true)
  assert.equal(enginesAllow('^22', '23.0.0'), false)
  assert.equal(enginesAllow('~22.1', '22.1.4'), true)
  assert.equal(enginesAllow('~22.1', '22.2.0'), false)
  assert.equal(enginesAllow('>= 22.0.0', '22.0.0'), true)
  assert.equal(enginesAllow('>= 22.0.0', '21.9.9'), false)
  assert.equal(enginesAllow('^20.0.0 || >=22', '22.5.0'), true)
})

test('the running copy reports its own manifest and is recognised as a linked checkout', () => {
  const installed = readInstalled()
  assert.equal(installed.version, manifest.version)
  assert.equal(installed.name, PACKAGE_NAME)
  const install = resolveInstall()
  // Tests run from the source tree, which is not the registry's to replace.
  assert.equal(install.linked, true)
  assert.equal(install.dir, null)
})

test('the host version comes from the environment before anything else', async () => {
  await withHostVersion('9.9.9-test', () => {
    assert.equal(hostVersion(), '9.9.9-test')
  })
})

test('the host version falls back to the package that owns the running bin', () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'slp-host-version-')))
  const dir = join(base, '@deepseek-ai', 'dsh')
  mkdirSync(join(dir, 'lib'), { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.2.2-test' }))
  writeFileSync(join(dir, 'lib', 'bin.js'), '')
  const previous = process.argv[1]
  process.argv[1] = join(dir, 'lib', 'bin.js')
  try {
    assert.equal(hostVersion(), '0.2.2-test')
  } finally {
    process.argv[1] = previous
    rmSync(base, { recursive: true, force: true })
  }
})

test('an update is offered only when the registry is newer and the host admits it', async () => {
  await withHostVersion('0.2.1-rc.5', () => withFetch(
    () => registryResponse({ version: '99.0.0', engines: { dsh: '>=0.2.0-rc.2' } }),
    async calls => {
      const check = createUpdateChecker({ ttlMs: 60000 })
      const first = await check({})
      assert.equal(first.updateAvailable, true)
      assert.equal(first.compatible, true)
      assert.equal(first.latest, '99.0.0')
      assert.equal(first.installed, manifest.version)
      assert.equal(first.error, null)
      // A second read inside the window must not touch the registry again.
      const second = await check({})
      assert.equal(second.updateAvailable, true)
      assert.equal(calls.length, 1)
      // force bypasses the cache.
      await check({ force: true })
      assert.equal(calls.length, 2)
      assert.match(calls[0].url, /registry\.npmjs\.org\/dsh-statusline-plus\/latest$/)
    },
  ))
})

test('the default cache window is one minute', async () => {
  let clock = 0
  await withHostVersion('0.2.1-rc.5', () => withFetch(
    () => registryResponse({ version: '0.1.10', engines: { dsh: '>=0.2.0-rc.2' } }),
    async calls => {
      const check = createUpdateChecker({ now: () => clock })
      await check({})
      clock = 59_000
      await check({})
      assert.equal(calls.length, 1, 'inside the minute the registry is not asked again')
      clock = 61_000
      await check({})
      assert.equal(calls.length, 2, 'after the minute the next visit re-checks')
    },
  ))
})

test('an install inside the cache minute is not offered again, and waits for a restart', async () => {
  await withHostVersion('0.2.1-rc.5', () => withFetch(
    () => registryResponse({ version: '0.1.13', engines: { dsh: '>=0.2.0-rc.2' } }),
    async calls => {
      let clock = 0
      let onDisk = '0.1.12'
      const check = createUpdateChecker({ now: () => clock, installedVersion: () => onDisk, loadedVersion: '0.1.12' })
      const before = await check({})
      assert.equal(before.updateAvailable, true)
      assert.equal(before.restartRequired, false)
      onDisk = '0.1.13'
      clock = 30_000
      const after = await check({})
      assert.equal(calls.length, 1, 'the registry answer is still the cached one')
      assert.equal(after.updateAvailable, false, 'the version just installed is not an update')
      assert.equal(after.installed, '0.1.13')
      assert.equal(after.loaded, '0.1.12')
      assert.equal(after.restartRequired, true)
      clock = 61_000
      assert.equal((await check({})).restartRequired, true, 'a re-check does not lose the pending restart')
    },
  ))
})

test('a registry failure still reports a pending restart', async () => {
  await withHostVersion('0.2.1-rc.5', () => withFetch(
    () => { throw new Error('offline') },
    async () => {
      const result = await createUpdateChecker({ installedVersion: () => '0.1.13', loadedVersion: '0.1.12' })({})
      assert.equal(result.error, 'registry')
      assert.equal(result.restartRequired, true)
    },
  ))
})

test('a running copy matching the disk needs no restart, and an unknown version never claims one', async () => {
  await withHostVersion('0.2.1-rc.5', () => withFetch(
    () => registryResponse({ version: '0.1.13' }),
    async () => {
      assert.equal((await createUpdateChecker({ installedVersion: () => '0.1.13', loadedVersion: '0.1.13' })({})).restartRequired, false)
      assert.equal((await createUpdateChecker({ installedVersion: () => null, loadedVersion: '0.1.13' })({})).restartRequired, false)
      assert.equal((await createUpdateChecker({ installedVersion: () => '0.1.13', loadedVersion: null })({})).restartRequired, false)
    },
  ))
})

test('a version this process reconciled needs no restart, and a later install still does', async () => {
  await withHostVersion('0.2.1-rc.5', () => withFetch(
    () => registryResponse({ version: '0.1.13' }),
    async () => {
      let applied = null
      const check = createUpdateChecker({ installedVersion: () => '0.1.13', loadedVersion: '0.1.12', appliedVersion: () => applied })
      assert.equal((await check({})).restartRequired, true, 'the disk is ahead of the cached loaded version')
      applied = '0.1.13'
      assert.equal((await check({})).restartRequired, false, 'the hot swap already ran for this version')
      const newer = createUpdateChecker({ installedVersion: () => '0.1.14', loadedVersion: '0.1.12', appliedVersion: () => '0.1.13' })
      assert.equal((await newer({})).restartRequired, true, 'a newer install is not covered by the old swap')
      assert.equal((await newer({})).loaded, '0.1.13', 'the swapped-in version is what runs, not the newer one on disk')
    },
  ))
})

test('after a swap that changed no host module, the swapped-in version is reported as loaded', async () => {
  // HMR keeps unchanged modules, so the version this module read stays the old one.
  await withHostVersion('0.3.0-rc.1', () => withFetch(
    () => registryResponse({ version: '0.2.5' }),
    async () => {
      let applied = null
      const check = createUpdateChecker({ installedVersion: () => '0.2.5', loadedVersion: '0.2.4', appliedVersion: () => applied })
      assert.equal((await check({})).loaded, '0.2.4', 'nothing swapped yet')
      applied = '0.2.5'
      const result = await check({})
      assert.equal(result.loaded, '0.2.5')
      assert.equal(result.restartRequired, false)
      assert.equal(result.updateAvailable, false)
      const older = createUpdateChecker({ installedVersion: () => '0.2.5', loadedVersion: '0.2.5', appliedVersion: () => '0.2.4' })
      assert.equal((await older({})).loaded, '0.2.5', 'an older applied version never lowers the loaded one')
    },
  ))
})

test('a version the running host would refuse is not offered', async () => {
  await withHostVersion('0.2.0', () => withFetch(
    () => registryResponse({ version: '99.0.0', engines: { dsh: '>=0.2.1-rc.2' } }),
    async () => {
      const result = await createUpdateChecker({ ttlMs: 0 })({})
      assert.equal(result.compatible, false)
      assert.equal(result.updateAvailable, true, 'the version is newer; compatibility is a separate fact')
    },
  ))
})

test('an older or equal registry version is not an update', async () => {
  await withHostVersion('0.2.1-rc.5', () => withFetch(
    () => registryResponse({ version: manifest.version }),
    async () => {
      const result = await createUpdateChecker({ ttlMs: 0 })({})
      assert.equal(result.updateAvailable, false)
    },
  ))
})

test('a registry failure hides the button instead of claiming the copy is current', async () => {
  await withHostVersion('0.2.1-rc.5', () => withFetch(
    () => registryResponse({}, 503),
    async () => {
      const result = await createUpdateChecker({ ttlMs: 0 })({})
      assert.equal(result.error, 'registry')
      assert.equal(result.updateAvailable, false)
      assert.equal(result.installed, manifest.version)
    },
  ))
})

test('fetchLatest rejects a manifest without a version', async () => {
  await withFetch(() => registryResponse({ name: PACKAGE_NAME }), async () => {
    await assert.rejects(() => fetchLatest({}), /no version/)
  })
})

test('the overlay install runs pnpm in the profile directory', async () => {
  const subprocess = fakeSubprocess({ stdout: '+ dsh-statusline-plus 0.1.10' })
  const result = await applyUpdate({ version: '0.1.10', profileDir: '/profiles/web', subprocess })
  assert.equal(result.exitCode, 0)
  assert.match(result.output, /0\.1\.10/)
  assert.equal(subprocess.runs.length, 1)
  // argv[0] is the executable: the host runs a command line, not a shell.
  assert.deepEqual(subprocess.runs[0].argv, ['/usr/bin/pnpm', 'add', 'dsh-statusline-plus@0.1.10'])
  assert.equal(subprocess.runs[0].cwd, '/profiles/web')
})

test('a failing install keeps its diagnostics and its exit code', async () => {
  const subprocess = fakeSubprocess({ exitCode: 1, stderr: 'ERR_PNPM_FETCH_404' })
  const result = await applyUpdate({ version: '0.1.10', profileDir: '/profiles/web', subprocess })
  assert.equal(result.exitCode, 1)
  assert.match(result.output, /ERR_PNPM_FETCH_404/)
})

test('an install without a package manager or a profile is refused before spawning', async () => {
  const bare = { resolveExecutable: async () => { throw new Error('missing') }, spawn: () => { throw new Error('must not spawn') } }
  await assert.rejects(() => applyUpdate({ version: '0.1.10', profileDir: '/profiles/web', subprocess: bare }), /no-package-manager/)
  await assert.rejects(() => applyUpdate({ version: '0.1.10', profileDir: '', subprocess: bare }), /no-profile/)
  await assert.rejects(() => applyUpdate({ version: '0.1.10', profileDir: '/profiles/web' }), /no-subprocess/)
})


test('a hot apply reconciles the profile instead of asking for a restart', async () => {
  const calls = []
  const ctx = {
    get: name => name === 'hmr'
      ? { runExclusive: run => run(), reconcileProfile: async () => { calls.push('reconcile'); return { warnings: [], pending: [] } } }
      : undefined,
  }
  assert.deepEqual(await hotApplyUpdate(ctx), { applied: true })
  assert.deepEqual(calls, ['reconcile'])
})

test('a successful hot apply records the version for the next settings visit', async () => {
  const key = Symbol.for('dsh-statusline-plus.update')
  delete globalThis[key]
  const ctx = { get: () => ({ runExclusive: run => run(), reconcileProfile: async () => ({ warnings: [], pending: [] }) }) }
  assert.deepEqual(await hotApplyUpdate(ctx, '0.1.19'), { applied: true })
  assert.equal(globalThis[key].appliedVersion, '0.1.19')
  delete globalThis[key]
})

test('a new instance counts as applied even when reconcile also reports a restart reason', async () => {
  const instance = Symbol.for('dsh-statusline-plus.instance')
  const update = Symbol.for('dsh-statusline-plus.update')
  const previous = globalThis[instance]
  delete globalThis[update]
  globalThis[instance] = 'old'
  try {
    const ctx = { get: () => ({ runExclusive: run => run(), reconcileProfile: async () => {
      globalThis[instance] = 'new'
      return { warnings: [], restartReason: 'package-moved' }
    } }) }
    assert.deepEqual(await hotApplyUpdate(ctx, '0.1.19'), { applied: true })
    assert.equal(globalThis[update].appliedVersion, '0.1.19')
  } finally {
    if (previous === undefined) delete globalThis[instance]
    else globalThis[instance] = previous
    delete globalThis[update]
  }
})

test('a profile without HMR keeps the restart path', async () => {
  assert.deepEqual(await hotApplyUpdate({ get: () => undefined }), { applied: false, reason: 'no-hmr' })
  assert.deepEqual(await hotApplyUpdate({ get: () => ({ runExclusive: 1 }) }), { applied: false, reason: 'no-hmr' })
})

test('a reconcile that still needs a restart reports why', async () => {
  const ctx = { get: () => ({ runExclusive: run => run(), reconcileProfile: async () => ({ warnings: [], pending: [{ reason: 'native-addon' }] }) }) }
  assert.deepEqual(await hotApplyUpdate(ctx), { applied: false, reason: 'native-addon' })
  const direct = { get: () => ({ runExclusive: run => run(), reconcileProfile: async () => ({ warnings: [], restartReason: 'loader' }) }) }
  assert.deepEqual(await hotApplyUpdate(direct), { applied: false, reason: 'loader' })
})

test('a failing HMR lookup or reconcile falls back instead of failing the install', async () => {
  assert.deepEqual(await hotApplyUpdate({ get: () => { throw new Error('cannot get property "hmr" without inject') } }), { applied: false, reason: 'no-hmr' })
  const broken = { get: () => ({ runExclusive: run => run(), reconcileProfile: async () => { throw new Error('boom') } }) }
  const outcome = await hotApplyUpdate(broken)
  assert.equal(outcome.applied, false)
  assert.match(outcome.reason, /boom/)
})

test('the running host CLI is preferred, for its profile lock and compatibility check', async () => {
  const previous = process.argv[1]
  const root = mkdtempSync(join(tmpdir(), 'slp-cli-'))
  const entry = join(root, '@deepseek-ai', 'dsh', 'lib', 'bin.js')
  mkdirSync(dirname(entry), { recursive: true })
  writeFileSync(entry, '// dsh entry\n')
  process.argv[1] = entry
  try {
    const subprocess = fakeSubprocess()
    const result = await applyUpdate({ version: '0.1.10', profileDir: '/profiles/desktop', profile: 'desktop', subprocess })
    assert.equal(result.exitCode, 0)
    assert.equal(result.manager, 'dsh plugin')
    assert.deepEqual(subprocess.runs[0].argv, [
      process.execPath,
      realpathSync(entry),
      'plugin', '--profile', 'desktop', 'add', 'dsh-statusline-plus@0.1.10',
    ])
  } finally {
    process.argv[1] = previous
    rmSync(root, { recursive: true, force: true })
  }
})

test('a CLI started through a symlink is still the running host CLI', async t => {
  const previous = process.argv[1]
  const root = mkdtempSync(join(tmpdir(), 'slp-cli-'))
  const entry = join(root, '@deepseek-ai', 'dsh', 'lib', 'bin.js')
  const link = join(root, 'dsh')
  mkdirSync(dirname(entry), { recursive: true })
  writeFileSync(entry, '// dsh entry\n')
  try {
    symlinkSync(entry, link)
  } catch (error) {
    rmSync(root, { recursive: true, force: true })
    return t.skip('symlinks are not available here')
  }
  process.argv[1] = link
  try {
    const subprocess = fakeSubprocess()
    const result = await applyUpdate({ version: '0.1.10', profileDir: '/profiles/web', profile: 'web', subprocess })
    assert.equal(result.manager, 'dsh plugin')
    assert.equal(subprocess.runs[0].argv[1], realpathSync(entry))
  } finally {
    process.argv[1] = previous
    rmSync(root, { recursive: true, force: true })
  }
})

test('a desktop host installs with its own pnpm, prefix arguments and environment', async () => {
  const previous = process.argv[1]
  // A desktop host's entry is dsh-desktop-host, which is not the dsh CLI.
  process.argv[1] = join(tmpdir(), '@deepseek-ai', 'dsh-desktop-host', 'lib', 'index.js')
  try {
    const subprocess = fakeSubprocess()
    subprocess.resolveExecutable = async () => { throw new Error('not on PATH') }
    const env = { ELECTRON_RUN_AS_NODE: '1' }
    const packageManager = { command: 'C:/DSH/DeepSeek Harness.exe', args: ['--expose-internals', 'C:/DSH/pnpm.mjs'], env }
    const result = await applyUpdate({ version: '0.1.10', profileDir: 'C:/profiles/desktop', profile: 'desktop', subprocess, packageManager })
    assert.equal(result.exitCode, 0)
    assert.equal(result.manager, 'host pnpm')
    assert.deepEqual(subprocess.runs[0].argv, [
      'C:/DSH/DeepSeek Harness.exe', '--expose-internals', 'C:/DSH/pnpm.mjs', 'add', 'dsh-statusline-plus@0.1.10',
    ])
    assert.deepEqual(subprocess.runs[0].env, env)
  } finally {
    process.argv[1] = previous
  }
})

test('npx is never used to fetch an installer', async () => {
  const asked = []
  const subprocess = {
    resolveExecutable: async name => { asked.push(name); return name === 'npx' ? '/usr/bin/npx' : null },
    spawn: () => { throw new Error('must not spawn') },
  }
  await assert.rejects(() => applyUpdate({ version: '0.1.10', profileDir: '/profiles/web', subprocess }), /no-package-manager/)
  assert.deepEqual(asked, ['pnpm'])
})

test('the host package manager is read from profileContext, and absence is not an error', () => {
  const manager = { command: 'pnpm-host', args: ['--flag', 1], env: { A: '1' } }
  assert.deepEqual(hostPackageManager({ get: name => (name === 'profileContext' ? { packageManager: manager } : undefined) }), { command: 'pnpm-host', args: ['--flag'], env: { A: '1' } })
  assert.equal(hostPackageManager({ get: () => ({}) }), null)
  assert.equal(hostPackageManager({ get: () => undefined }), null)
  assert.equal(hostPackageManager({ get: () => { throw new Error('no inject') } }), null)
  assert.equal(hostPackageManager({}), null)
})

test('a CLI that cannot start falls through to pnpm', async () => {
  const previous = process.argv[1]
  const root = mkdtempSync(join(tmpdir(), 'slp-cli-'))
  const entry = join(root, '@deepseek-ai', 'dsh', 'lib', 'bin.js')
  mkdirSync(dirname(entry), { recursive: true })
  writeFileSync(entry, '// dsh entry\n')
  process.argv[1] = entry
  try {
    const runs = []
    const subprocess = {
      resolveExecutable: async name => (name === 'pnpm' ? '/usr/bin/pnpm' : null),
      spawn: options => {
        runs.push(options)
        if (runs.length === 1) throw new Error('spawn ENOENT')
        return {
          done: Promise.resolve({ exitCode: 0, signal: null }),
          collected: { stdout: { readFrom: () => ({ text: '' }) }, stderr: { readFrom: () => ({ text: '' }) } },
        }
      },
    }
    const result = await applyUpdate({ version: '0.1.10', profileDir: '/profiles/desktop', profile: 'desktop', subprocess })
    assert.equal(result.exitCode, 0)
    assert.equal(result.manager, 'pnpm')
    assert.equal(runs.length, 2)
  } finally {
    process.argv[1] = previous
    rmSync(root, { recursive: true, force: true })
  }
})

