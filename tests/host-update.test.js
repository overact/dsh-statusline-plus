'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

const { HOST_PACKAGE, hostPackageDir, resolveHostInstall, createHostUpdater, fetchVersionManifest, globalPrefix, updatePath } = require('../lib/host-update.js')
const { createRestartController, restartState } = require('../lib/restart.js')

/** A fake global npm root holding @deepseek-ai/dsh at `version`, plus its bin symlink. */
function globalRoot(version) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'slp-host-')))
  const root = join(base, 'lib', 'node_modules')
  const dir = join(root, '@deepseek-ai', 'dsh')
  mkdirSync(join(dir, 'lib'), { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: HOST_PACKAGE, version }))
  writeFileSync(join(dir, 'lib', 'bin.js'), '')
  mkdirSync(join(base, 'bin'))
  symlinkSync(join(dir, 'lib', 'bin.js'), join(base, 'bin', 'dsh'))
  return { base, root, dir, entry: join(base, 'bin', 'dsh') }
}

const supported = (dir, version, root = '/x') => async () => ({ supported: true, dir, root, version })
const noNodeConstraint = async version => ({ version, engines: null })

test('the Host package is found through the dsh symlink', () => {
  const host = globalRoot('0.2.2')
  assert.equal(hostPackageDir(host.entry), host.dir)
  assert.equal(hostPackageDir('/nonexistent/bin.js'), null)
  assert.equal(hostPackageDir(''), null)
})

test('only the global npm install of the running Host can update itself', async () => {
  const host = globalRoot('0.2.2')
  const exec = root => async () => root
  const ok = await resolveHostInstall({ entry: host.entry, npm: 'npm', exec: exec(host.root), access: () => {} })
  assert.deepEqual(ok, { supported: true, dir: host.dir, root: host.root, version: '0.2.2' })
  const other = globalRoot('0.2.2')
  assert.equal((await resolveHostInstall({ entry: host.entry, exec: exec(other.root), access: () => {} })).reason, 'not-global', 'a Host run from another copy')
  assert.equal((await resolveHostInstall({ entry: host.entry, exec: async () => { throw new Error('ENOENT') }, access: () => {} })).reason, 'no-npm')
  assert.equal((await resolveHostInstall({ entry: host.entry, exec: exec(host.root), access: () => { throw new Error('EACCES') } })).reason, 'not-writable', 'a root-owned prefix')
  assert.equal((await resolveHostInstall({ entry: '/usr/lib/electron/app.js', exec: exec(host.root), access: () => {} })).reason, 'not-npm-host', 'the desktop app')
})

test('an update is offered only for a newer version, and the answer is cached', async () => {
  let reads = 0
  const updater = createHostUpdater({ resolve: supported('/x', '0.2.2-rc.1'), latest: async () => { reads++; return { version: '0.2.2' } }, versionManifest: noNodeConstraint })
  assert.deepEqual(await updater.check(), { supported: true, installed: '0.2.2-rc.1', latest: '0.2.2', available: true })
  await updater.check()
  assert.equal(reads, 1)
  await updater.check({ force: true })
  assert.equal(reads, 2)
  const same = createHostUpdater({ resolve: supported('/x', '0.2.2'), latest: async () => ({ version: '0.2.2' }) })
  assert.equal((await same.check()).available, false)
  const older = createHostUpdater({ resolve: supported('/x', '0.2.2-rc.1'), latest: async () => ({ version: '0.2.1' }) })
  assert.equal((await older.check()).available, false, 'a prerelease ahead of latest is not downgraded')
})

test('a registry failure is unknown, not "up to date"', async () => {
  const updater = createHostUpdater({ resolve: supported('/x', '0.2.2'), latest: async () => { throw new Error('offline') } })
  assert.deepEqual(await updater.check(), { supported: true, installed: '0.2.2', latest: null, available: false, error: 'registry' })
  const unsupported = createHostUpdater({ resolve: async () => ({ supported: false, reason: 'not-global' }), latest: async () => { throw new Error('not asked') } })
  assert.deepEqual(await unsupported.check(), { supported: false, reason: 'not-global', available: false })
})

function tempPaths() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'slp-update-')))
  return { dir, job: join(dir, 'job.json'), spec: join(dir, 'spec.json'), log: join(dir, 'update.log') }
}

function fakeLaunch({ code = 0, output = '' } = {}) {
  const calls = []
  const launch = async (command, args) => { calls.push([command, ...args]); return { code, output } }
  return { calls, launch }
}

function fakeExec({ available = true } = {}) {
  return async (command, args) => {
    if (command === 'systemd-run' && args[0] === '--version') {
      if (!available) throw new Error('ENOENT')
      return 'systemd 259'
    }
    throw new Error('unexpected command: ' + command)
  }
}

test('an update starts one transient systemd helper for the offered version', async () => {
  const host = globalRoot('0.2.2-rc.1')
  const paths = tempPaths()
  const launch = fakeLaunch()
  const updater = createHostUpdater({
    resolve: supported(host.dir, '0.2.2-rc.1', host.root),
    latest: async () => ({ version: '0.2.2' }),
    versionManifest: noNodeConstraint,
    exec: fakeExec(),
    runCommand: launch.launch,
    paths,
  })
  assert.equal((await updater.start({ version: '9.9.9', unit: 'dsh-web.service' })).error, 'not-offered', 'a version the registry does not offer is refused, checked or not')
  assert.equal(launch.calls.length, 0)
  await updater.check()
  assert.equal((await updater.start({ version: '9.9.9', unit: 'dsh-web.service' })).error, 'not-offered', 'an arbitrary version is refused')
  writeFileSync(paths.log, 'old run\n')
  const started = await updater.start({ version: '0.2.2', unit: 'dsh-web.service', jobId: 'job-1', profile: { name: 'web', dir: host.dir } })
  assert.equal(started.ok, true)
  assert.equal(started.jobId, 'job-1')
  assert.equal(launch.calls.length, 1)
  const [command, ...args] = launch.calls[0]
  assert.equal(command, 'systemd-run')
  assert.ok(args.includes('--user'))
  assert.ok(args.includes('--no-block'))
  assert.ok(args.includes('--unit=statusline-update-job-1'))
  assert.equal(args[args.length - 1], paths.spec)
  const spec = JSON.parse(readFileSync(paths.spec, 'utf8'))
  assert.equal(spec.version, '0.2.2')
  assert.equal(spec.previousVersion, '0.2.2-rc.1')
  assert.equal(spec.unit, 'dsh-web.service')
  assert.equal(spec.profile, 'web')
  assert.equal(spec.reconcile, true)
  assert.equal(spec.root, host.root)
  assert.equal(spec.prefix, globalPrefix(host.root))
  assert.equal(globalPrefix('/home/u/.npm-global/lib/node_modules'), '/home/u/.npm-global')
  assert.equal(globalPrefix('/usr/local/lib/node_modules'), '/usr/local')
  const path = updatePath({ PATH: '/usr/bin', HOME: '/home/u' }, '/opt/node/bin/node')
  assert.ok(path.split(':').includes('/home/u/.local/bin'))
  assert.ok(path.split(':').includes('/opt/node/bin'))
  assert.ok(path.split(':').includes('/usr/bin'))
  assert.equal(updatePath({ PATH: '/a:/home/u/.local/bin', HOME: '/home/u' }, '/opt/node/bin/node').split(':').filter(item => item === '/home/u/.local/bin').length, 1)
  assert.match(spec.npm, /npm$/)
  assert.equal(updater.readJob().id, 'job-1')
  assert.equal(updater.readJob().phase, 'queued')
  assert.equal(readFileSync(paths.log, 'utf8'), '', 'the run log is truncated at start')
})

test('a process that has not checked yet checks before deciding, and refuses an offer that went stale', async () => {
  // A page keeps the offer it read at load. A restart (including the one that
  // ends an update) leaves the new process unchecked; it must not refuse a real
  // offer for that alone, and must refuse one that the update already installed.
  const host = globalRoot('0.2.2-rc.5')
  const launch = fakeLaunch()
  const fresh = createHostUpdater({
    resolve: supported(host.dir, '0.2.2-rc.5', host.root),
    latest: async () => ({ version: '0.3.0-rc.1' }),
    versionManifest: noNodeConstraint,
    exec: fakeExec(), runCommand: launch.launch, paths: tempPaths(),
  })
  const started = await fresh.start({ version: '0.3.0-rc.1', unit: 'dsh-web.service', jobId: 'job-2' })
  assert.equal(started.ok, true, 'the offered version starts without a prior check in this process')
  assert.equal(launch.calls.length, 1)
  const updated = globalRoot('0.3.0-rc.1')
  const after = fakeLaunch()
  const current = createHostUpdater({
    resolve: supported(updated.dir, '0.3.0-rc.1', updated.root),
    latest: async () => ({ version: '0.3.0-rc.1' }),
    exec: fakeExec(), runCommand: after.launch, paths: tempPaths(),
  })
  assert.equal((await current.start({ version: '0.3.0-rc.1', unit: 'dsh-web.service' })).error, 'not-offered', 'a stale page asking for the installed version')
  assert.equal(after.calls.length, 0, 'nothing is stopped or installed')
})

test('an unavailable helper or a failed launch is recorded, never guessed', async () => {
  const host = globalRoot('0.2.2-rc.1')
  const noHelper = createHostUpdater({
    resolve: supported(host.dir, '0.2.2-rc.1', host.root),
    latest: async () => ({ version: '0.2.2' }),
    versionManifest: noNodeConstraint,
    exec: fakeExec({ available: false }),
    runCommand: fakeLaunch().launch,
    paths: tempPaths(),
  })
  await noHelper.check()
  assert.equal((await noHelper.start({ version: '0.2.2', unit: 'dsh-web.service' })).error, 'no-systemd-run')

  const paths = tempPaths()
  const failing = createHostUpdater({
    resolve: supported(host.dir, '0.2.2-rc.1', host.root),
    latest: async () => ({ version: '0.2.2' }),
    versionManifest: noNodeConstraint,
    exec: fakeExec(),
    runCommand: fakeLaunch({ code: 1, output: 'unit refused' }).launch,
    paths,
  })
  await failing.check()
  const result = await failing.start({ version: '0.2.2', unit: 'dsh-web.service', jobId: 'job-2' })
  assert.equal(result.error, 'helper-start')
  assert.equal(failing.readJob().phase, 'failed')
  assert.equal(failing.readJob().error, 'helper-start')
  assert.match(failing.readJob().output, /unit refused/)
})

test('the start validates the unit and the newer installed version', async () => {
  let installed = '0.2.2-rc.1'
  const updater = createHostUpdater({
    resolve: async () => ({ supported: true, dir: '/x', root: '/x', version: installed }),
    latest: async () => ({ version: '0.2.2' }),
    versionManifest: noNodeConstraint,
    exec: fakeExec(),
    runCommand: fakeLaunch().launch,
    paths: tempPaths(),
  })
  await updater.check()
  assert.equal((await updater.start({ version: '0.2.2', unit: 'not a unit' })).error, 'no-unit')
  installed = '0.2.2'
  assert.equal((await updater.start({ version: '0.2.2', unit: 'dsh-web.service' })).error, 'not-newer')
})

const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve)) }
function systemctl() {
  const calls = []
  const spawn = (command, args) => {
    calls.push(args.join(' '))
    const child = new EventEmitter()
    setImmediate(() => child.emit('close', 0, null))
    return child
  }
  return { calls, spawn }
}

test('an update starts the helper and leaves systemctl to it; a refused start stays in the Host', async () => {
  Object.assign(restartState(), { seq: 0, phase: 'idle', reason: null })
  const none = systemctl()
  let started = null
  const controller = createRestartController({ ctx: { get: () => undefined }, unit: 'dsh-web.service', spawn: none.spawn, defer: fn => setImmediate(fn),
    hostUpdater: {
      check: async () => ({}),
      start: async options => { started = options; return { ok: true, jobId: 'job-1' } },
      readJob: () => ({ id: 'job-1', phase: 'queued' }),
    } })
  const requested = controller.request('update', { version: '0.2.2' })
  assert.equal(requested.ok, true)
  assert.equal(typeof requested.jobId, 'string')
  assert.equal(controller.status().phase, 'updating')
  assert.deepEqual(controller.status().job, { id: 'job-1', phase: 'queued' })
  assert.deepEqual(controller.request('reload'), { ok: false, error: 'in-progress' })
  await settle()
  assert.equal(started.version, '0.2.2')
  assert.equal(none.calls.length, 0, 'the Host does not run systemctl for an update')

  Object.assign(restartState(), { seq: 0, phase: 'idle', reason: null })
  const failing = createRestartController({ ctx: { get: () => undefined }, unit: 'dsh-web.service', spawn: none.spawn, defer: fn => setImmediate(fn),
    hostUpdater: { check: async () => ({}), start: async () => ({ ok: false, error: 'install-failed' }) } })
  failing.request('update', { version: '0.2.2' })
  await settle()
  assert.deepEqual({ phase: failing.status().phase, reason: failing.status().reason }, { phase: 'failed', reason: 'update-install-failed' })
})

test('no unit, no DSH update: it would need a restart nobody can perform', async () => {
  const controller = createRestartController({ ctx: { get: () => undefined }, unit: null, hostUpdater: { check: async () => ({ available: true }) } })
  assert.deepEqual(controller.request('update', { version: '0.2.2' }), { ok: false, error: 'update-unavailable' })
  assert.equal(await controller.updateStatus(), null)
})

test('engines.node blocks an incompatible DSH update and start refuses with node-incompatible', async () => {
  const launch = fakeLaunch()
  const blocked = createHostUpdater({
    resolve: supported('/x', '0.2.8', '/x'),
    latest: async () => ({ version: '0.3.0' }),
    versionManifest: async version => ({ version, engines: { node: '^24.22.3 || >=26.13.1' } }),
    nodeVersion: '22.19.0',
    exec: fakeExec(),
    runCommand: launch.launch,
    paths: tempPaths(),
  })
  assert.deepEqual(await blocked.check(), {
    supported: true,
    installed: '0.2.8',
    latest: '0.3.0',
    available: false,
    nodeIncompatible: true,
    requiredNode: '^24.22.3 || >=26.13.1',
    currentNode: '22.19.0',
  })
  assert.deepEqual(await blocked.start({ version: '0.3.0', unit: 'dsh-web.service' }), { ok: false, error: 'node-incompatible' })
  assert.equal(launch.calls.length, 0)

  const allowed = createHostUpdater({
    resolve: supported('/x', '0.2.8', '/x'),
    latest: async () => ({ version: '0.3.0' }),
    versionManifest: async version => ({ version, engines: { node: '^24.22.3 || >=26.13.1' } }),
    nodeVersion: '24.22.3',
  })
  assert.deepEqual(await allowed.check(), {
    supported: true,
    installed: '0.2.8',
    latest: '0.3.0',
    available: true,
  })

  const manifestFailed = createHostUpdater({
    resolve: supported('/x', '0.2.8', '/x'),
    latest: async () => ({ version: '0.3.0' }),
    versionManifest: async () => { throw new Error('offline') },
    nodeVersion: '22.19.0',
  })
  assert.deepEqual(await manifestFailed.check(), {
    supported: true,
    installed: '0.2.8',
    latest: '0.3.0',
    available: true,
  }, 'version manifest fetch failure gracefully allows the update')
})

test('fetchVersionManifest reads version and engines from the pinned manifest endpoint', async () => {
  const previous = global.fetch
  const seen = []
  global.fetch = async url => {
    seen.push(url)
    if (url.endsWith('/0.3.0')) {
      return { ok: true, status: 200, json: async () => ({ version: '0.3.0', engines: { node: '^24.22.3 || >=26.13.1' }, extra: true }) }
    }
    return { ok: false, status: 404, body: { cancel: async () => {} } }
  }
  try {
    assert.deepEqual(await fetchVersionManifest({ registry: 'https://registry.example/', version: '0.3.0' }), {
      version: '0.3.0',
      engines: { node: '^24.22.3 || >=26.13.1' },
    })
    assert.equal(seen[0], 'https://registry.example/@deepseek-ai/dsh/0.3.0')
    await assert.rejects(() => fetchVersionManifest({ registry: 'https://registry.example', version: '9.9.9' }), /registry 404/)
  } finally {
    global.fetch = previous
  }
})

test('start() rechecks after an expired failure cache, forwards proxy/DSH_HOME env, and retries transient systemd-run failures', async () => {
  const host = globalRoot('0.2.2-rc.1')
  const paths = tempPaths()
  const launch = fakeLaunch()
  let clock = 0
  let checks = 0
  let helperCalls = 0
  const prevHome = process.env.DSH_HOME
  const prevProxy = process.env.HTTPS_PROXY
  process.env.DSH_HOME = '/tmp/custom-dsh-home'
  process.env.HTTPS_PROXY = 'http://127.0.0.1:7890'
  try {
    const updater = createHostUpdater({
      resolve: supported(host.dir, '0.2.2-rc.1', host.root),
      latest: async () => { checks++; if (checks === 1) throw new Error('offline'); return { version: '0.2.2' } },
      versionManifest: noNodeConstraint,
      exec: async () => { helperCalls++; if (helperCalls === 1) throw new Error('timeout'); return 'systemd 259' },
      runCommand: launch.launch,
      now: () => clock,
      paths,
    })
    assert.equal((await updater.check()).error, 'registry')
    assert.equal(await updater.helperAvailable(), false)
    clock += 61000
    assert.equal(await updater.helperAvailable(), true, 'transient helper probe failure is not cached forever')
    const started = await updater.start({ version: '0.2.2', unit: 'dsh-web.service', jobId: 'job-env' })
    assert.equal(started.ok, true, 'expired failure cache is refreshed by start()')
    assert.equal(checks, 2)
    const spec = JSON.parse(readFileSync(paths.spec, 'utf8'))
    assert.equal(spec.env.DSH_HOME, '/tmp/custom-dsh-home')
    assert.equal(spec.env.HTTPS_PROXY, 'http://127.0.0.1:7890')
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prevHome
    if (prevProxy === undefined) delete process.env.HTTPS_PROXY; else process.env.HTTPS_PROXY = prevProxy
  }
})
