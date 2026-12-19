'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { resolve } = require('node:path')
const { pathToFileURL } = require('node:url')

const load = () => import(pathToFileURL(resolve(__dirname, '../scripts/release-check.mjs')).href)

test('README badge and CHANGELOG heading identify the current version', async () => {
  const { badgeVersion, hasChangelogHeading } = await load()
  assert.equal(badgeVersion('[![Version](https://img.shields.io/badge/version-0.1.6-blue)]'), '0.1.6')
  assert.equal(badgeVersion('no badge here'), null)
  assert.equal(hasChangelogHeading('# Notes\n\n## 0.1.6\n\n- fix\n', '0.1.6'), true)
  assert.equal(hasChangelogHeading('# Notes\n\n## v0.1.6\n', '0.1.6'), true)
  assert.equal(hasChangelogHeading('# Notes\n\n## 0.1.5\n', '0.1.6'), false)
})

test('release notes are the version section, without the next heading', async () => {
  const { changelogSection } = await load()
  const changelog = '# Release notes\n\n## Unreleased\n\n- later\n\n## 1.2.3\n\n- first\n- second\n\n### Detail\n\n- kept\n\n## 1.2.2\n\n- older\n'
  assert.equal(changelogSection(changelog, '1.2.3'), '- first\n- second\n\n### Detail\n\n- kept')
  assert.equal(changelogSection(changelog, '1.2.2'), '- older')
  assert.equal(changelogSection(changelog.replace(/\n/g, '\r\n'), '1.2.2'), '- older')
  assert.equal(changelogSection(changelog, '1.2'), null, 'a version prefix is not the version')
  assert.equal(changelogSection(changelog, '9.9.9'), null)
  assert.equal(changelogSection('## 1.0.0\n\n## 0.9.0\n\n- older\n', '1.0.0'), null, 'an empty section has no notes')
})

test('release assets require both names and one shared digest', async () => {
  const { releaseAssetNames, validateAssets } = await load()
  assert.deepEqual(releaseAssetNames('0.1.6'), ['dsh-statusline-plus-0.1.6.tgz', 'dsh-statusline-plus.tgz'])
  const digest = 'sha256:abc'
  assert.equal(validateAssets([
    { name: 'dsh-statusline-plus-0.1.6.tgz', digest },
    { name: 'dsh-statusline-plus.tgz', digest },
  ], '0.1.6').ok, true)
  assert.equal(validateAssets([
    { name: 'dsh-statusline-plus-0.1.6.tgz', digest },
  ], '0.1.6').ok, false)
  assert.equal(validateAssets([
    { name: 'dsh-statusline-plus-0.1.6.tgz', digest },
    { name: 'dsh-statusline-plus.tgz', digest: 'sha256:def' },
  ], '0.1.6').ok, false)
  assert.equal(validateAssets([
    { name: 'dsh-statusline-plus-0.1.6.tgz', digest: '' },
    { name: 'dsh-statusline-plus.tgz', digest: '' },
  ], '0.1.6').ok, false)
})

test('npm tags keep stable versions on latest and prereleases off it', async () => {
  const { validateNpmTags } = await load()
  assert.deepEqual(validateNpmTags('0.1.8', { latest: '0.1.8' }), { ok: true, detail: 'latest=0.1.8' })
  assert.equal(validateNpmTags('0.1.8', { latest: '0.1.7' }).ok, false)
  assert.equal(validateNpmTags('0.1.9', { latest: '0.1.8' }).ok, false)
  assert.equal(validateNpmTags('0.2.0-alpha.1', { latest: '0.1.8', alpha: '0.2.0-alpha.1' }).ok, true)
  assert.equal(validateNpmTags('0.2.0-alpha.1', { latest: '0.2.0-alpha.1', alpha: '0.2.0-alpha.1' }).ok, false)
  assert.equal(validateNpmTags('0.1.8', { latest: '0.1.7', beta: '0.1.8' }).detail, 'latest=0.1.7')
  assert.equal(validateNpmTags('0.1.9', null).ok, false)
  // npm 12 prints `npm view --json` results inside an array.
  assert.deepEqual(validateNpmTags('0.2.5', [{ latest: '0.2.5' }]), { ok: true, detail: 'latest=0.2.5' })
  assert.equal(validateNpmTags('0.2.5', [{ latest: '0.2.4', next: '0.2.5' }]).detail, 'latest=0.2.4')
  assert.equal(validateNpmTags('0.2.5', []).detail, 'no dist-tags returned')
  assert.equal(validateNpmTags('0.2.5', [{ latest: '0.2.5' }, { latest: '0.2.5' }]).ok, false)
})

test('repository slug accepts package and remote URL shapes', async () => {
  const { repoSlug } = await load()
  assert.equal(repoSlug({ repository: { url: 'git+https://github.com/overact/dsh-statusline-plus.git' } }), 'overact/dsh-statusline-plus')
  assert.equal(repoSlug({}, 'git@github.com:overact/dsh-statusline-plus.git'), 'overact/dsh-statusline-plus')
  assert.equal(repoSlug({ repository: { url: 'https://github.com/a/b' } }), 'a/b')
  assert.equal(repoSlug({}, 'https://example.com/a/b.git'), null)
})

test('release:check parses the npm wait option', async () => {
  const { parseArgs } = await load()
  assert.equal(parseArgs([]).wait, 0)
  assert.equal(parseArgs(['--wait']).wait, 300)
  assert.equal(parseArgs(['--wait=90']).wait, 90)
  assert.equal(parseArgs(['--wait=0']).wait, 0)
  assert.throws(() => parseArgs(['--wait=abc']), /non-negative/)
  assert.throws(() => parseArgs(['--wait=-5']), /non-negative/)
  assert.throws(() => parseArgs(['--wait=']), /non-negative/)
})

test('release:check explains npm processing delays instead of a bare failure', async () => {
  const { npmFailureDetail } = await load()
  assert.equal(npmFailureDetail('prerelease on latest', { releaseOk: true }), 'prerelease on latest')
  assert.equal(npmFailureDetail('version not published', { releaseOk: false }), 'version not published')
  assert.match(npmFailureDetail('version not published', { releaseOk: true }), /may still be processing.*--wait/)
  assert.match(npmFailureDetail('version not published', { releaseOk: true, waitedMs: 300000 }), /still not visible after 300s/)
})

test('release:check can wait for npm processing to finish', async () => {
  const { waitForNpmPublication } = await load()
  const sleeps = [], logs = []
  let reads = 0
  const ok = await waitForNpmPublication(() => {
    reads += 1
    return reads >= 3 ? { ok: true, detail: 'latest=0.2.8' } : { ok: false, detail: 'version not published' }
  }, { timeoutMs: 45000, intervalMs: 15000, sleep: async ms => { sleeps.push(ms) }, log: message => logs.push(message) })
  assert.deepEqual(ok, { ok: true, detail: 'latest=0.2.8', waitedMs: 30000 })
  assert.deepEqual(sleeps, [15000, 15000])
  assert.equal(reads, 3)
  assert.equal(logs.length, 1)

  const immediate = await waitForNpmPublication(() => ({ ok: true, detail: 'latest=0.2.8' }), {
    sleep: async () => { throw new Error('already visible must not sleep') },
    log: () => { throw new Error('already visible must not log') },
  })
  assert.deepEqual(immediate, { ok: true, detail: 'latest=0.2.8', waitedMs: 0 })

  const missed = await waitForNpmPublication(() => ({ ok: false, detail: 'version not published' }), {
    timeoutMs: 20000, intervalMs: 15000, sleep: async () => {},
  })
  assert.equal(missed.ok, false)
  assert.equal(missed.waitedMs, 20000)
})
