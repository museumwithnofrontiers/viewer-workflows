// Regression test for the scope migration silently breaking propagation.
//
// propagate.mjs discovers a site's platform dependencies by filtering its
// package.json for names starting with SCOPE. When every site's manifest
// moved from `@metanull/*` to `@museumwnf/*` (milestone M1) but SCOPE stayed
// `@metanull`, that filter matched nothing on any site: propagateTo()
// returned `{ status: 'skipped' }` everywhere and the whole run exited 0 — a
// silent no-op reporting success, not a crash.
//
// The fixture below mirrors metanull/islamicart's package.json dependencies
// on origin/main (confirmed 2026-09-15) — the shape every one of the seven
// sites shares after the museumwnf migration. If SCOPE ever drifts from the
// scope sites actually declare again, the second test below fails loudly
// instead of the tool silently doing nothing in production.

import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  buildSiteList,
  PINNED_TARGETS,
  existingBranchAction,
  parseTarget,
  templateRanges,
  templateTargets,
  expandPackageName,
  scaffoldedOnly,
  scopedDeps,
  MERGE_ON_GREEN,
  familyOf,
  mergesOnGreen,
  parseArgs,
} from './propagate.mjs'
import {
  GIT_IDENTITY_ENV as IDENTITY_VARIABLES,
  SITE_TEMPLATES,
  SCOPE,
  gitIdentityArgs,
  hasLocalGitIdentity,
  ownerFromRemoteUrl,
  resolveGitIdentity,
  resolveOwner,
} from './gh-lib.mjs'

// Mirrors metanull/islamicart's package.json dependencies block.
const SITE_PACKAGE_JSON = {
  name: 'islamicart',
  private: true,
  version: '0.0.0',
  dependencies: {
    '@museumwnf/islamicart-data': '^1.0.35',
    '@museumwnf/viewer-core': '^1.15.0',
    '@museumwnf/viewer-i18n': '^3.1.1',
    '@museumwnf/viewer-layout': '^2.12.0',
    vue: '^3.5.0',
    'vue-router': '^5.0.0',
  },
  devDependencies: {
    eslint: '^10.9.1',
    vite: '^8.2.2',
  },
}

function withFixture(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'propagate-test-'))
  try {
    writeFileSync(join(dir, 'package.json'), JSON.stringify(SITE_PACKAGE_JSON))
    fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('SCOPE is the scope sites actually declare', () => {
  assert.equal(SCOPE, '@museumwnf')
})

test('scopedDeps finds every platform/data dependency a real site declares', () => {
  withFixture((dir) => {
    assert.deepEqual(scopedDeps(dir), [
      '@museumwnf/islamicart-data',
      '@museumwnf/viewer-core',
      '@museumwnf/viewer-i18n',
      '@museumwnf/viewer-layout',
    ])
  })
})

test('scopedDeps ignores dependencies outside SCOPE', () => {
  withFixture((dir) => {
    const deps = scopedDeps(dir)
    assert.ok(!deps.includes('vue'))
    assert.ok(!deps.includes('eslint'))
  })
})

test('regression check: the old @metanull scope finds nothing on a real site', () => {
  // This is the exact failure mode the bug produced: propagateTo() treats an
  // empty list as "no dependencies to update" and reports status 'skipped'
  // instead of updating anything, on every one of the seven sites.
  withFixture((dir) => {
    assert.deepEqual(scopedDeps(dir, '@metanull'), [])
  })
})

test('expandPackageName qualifies a bare name with SCOPE', () => {
  assert.equal(expandPackageName('viewer-core'), '@museumwnf/viewer-core')
})

test('expandPackageName leaves an already-scoped name untouched', () => {
  assert.equal(expandPackageName('@other/pkg'), '@other/pkg')
})

// resolveGitIdentity() / gitIdentityArgs() — regression tests for the tool's own git commit
// failing in the documented container: `node:lts-alpine` + git + gh, mounting only the repo,
// has no ~/.gitconfig and no GIT_AUTHOR_*/GIT_COMMITTER_* env, so the first `git
// commit` used to die with "Author identity unknown" on every site propagateTo() touched,
// since the identity was never established up front, only discovered missing inside the
// per-site loop. These exercise only the precedence logic (env → local config → derived
// from the GitHub user); none of it shells out to git or the network, by construction —
// `hasLocalGitIdentity` (the one piece that does run `git config --get`) is deliberately
// not exported so the git check itself stays untested here and the injected boolean stands
// in for it. The one exception is the test of where hasLocalGitIdentity() looks, below:
// that is a question about git itself, answered against a throwaway repository.

const GIT_IDENTITY_ENV = {
  GIT_AUTHOR_NAME: 'A',
  GIT_AUTHOR_EMAIL: 'a@example.com',
  GIT_COMMITTER_NAME: 'A',
  GIT_COMMITTER_EMAIL: 'a@example.com',
}

const GH_USER = { login: 'phavelange', id: 12345 }

test('resolveGitIdentity: full GIT_AUTHOR_*/GIT_COMMITTER_* env wins, even over no local identity', () => {
  assert.equal(resolveGitIdentity(GH_USER, GIT_IDENTITY_ENV, false), null)
})

test('resolveGitIdentity: a partial env (missing GIT_COMMITTER_EMAIL) does not count as an identity', () => {
  const { GIT_COMMITTER_EMAIL, ...partial } = GIT_IDENTITY_ENV
  // Falls through to the local-config check, which here says yes — so still null, but for
  // the second reason, not the first. The next test isolates that the env check alone
  // requires the complete GIT_AUTHOR_*/GIT_COMMITTER_* set, not just some of it.
  assert.equal(resolveGitIdentity(GH_USER, partial, true), null)
  assert.deepEqual(resolveGitIdentity(GH_USER, partial, false), {
    name: 'phavelange',
    email: '12345+phavelange@users.noreply.github.com',
  })
})

test('resolveGitIdentity: existing local git config wins over deriving one, when env is unset', () => {
  assert.equal(resolveGitIdentity(GH_USER, {}, true), null)
})

// Regression: the tools commit in fresh clones under tmpdir(), which never see the
// repository-local config of the checkout they run from. Reading that config counted it
// as an identity, none was derived, and every sweep.mjs commit failed in the container.
test('hasLocalGitIdentity: a repository-local identity of the working directory does not count', () => {
  const dir = mkdtempSync(join(tmpdir(), 'identity-'))
  const globalConfig = join(dir, 'gitconfig')
  writeFileSync(globalConfig, '')
  const saved = { cwd: process.cwd(), global: process.env.GIT_CONFIG_GLOBAL, nosystem: process.env.GIT_CONFIG_NOSYSTEM }
  try {
    process.env.GIT_CONFIG_GLOBAL = globalConfig
    process.env.GIT_CONFIG_NOSYSTEM = '1'
    const repo = join(dir, 'checkout')
    execFileSync('git', ['init', '-q', repo])
    execFileSync('git', ['config', 'user.name', 'Local'], { cwd: repo })
    execFileSync('git', ['config', 'user.email', 'local@example.com'], { cwd: repo })
    process.chdir(repo)
    assert.equal(hasLocalGitIdentity(repo), true, 'the checkout itself has one')
    assert.equal(hasLocalGitIdentity(), false, 'a fresh clone elsewhere does not')
    writeFileSync(globalConfig, '[user]\n\tname = Global\n\temail = global@example.com\n')
    assert.equal(hasLocalGitIdentity(), true, 'a global identity reaches every clone')
  } finally {
    process.chdir(saved.cwd)
    for (const [key, value] of [['GIT_CONFIG_GLOBAL', saved.global], ['GIT_CONFIG_NOSYSTEM', saved.nosystem]]) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(dir, { recursive: true, force: true })
  }
})

test('resolveGitIdentity: derives login + id into the conventional GitHub no-reply address', () => {
  assert.deepEqual(resolveGitIdentity(GH_USER, {}, false), {
    name: 'phavelange',
    email: '12345+phavelange@users.noreply.github.com',
  })
})

test('resolveGitIdentity: throws one clear error, not a git failure, when nothing is available', () => {
  assert.throws(() => resolveGitIdentity({}, {}, false), /No git commit identity is available/)
  assert.throws(() => resolveGitIdentity(null, {}, false), /No git commit identity is available/)
})

test('resolveGitIdentity: throws when the GitHub user is missing a login or id', () => {
  assert.throws(() => resolveGitIdentity({ login: 'x' }, {}, false), /No git commit identity/)
  assert.throws(() => resolveGitIdentity({ id: 1 }, {}, false), /No git commit identity/)
})

test('gitIdentityArgs: null identity (git already has one) injects nothing', () => {
  assert.deepEqual(gitIdentityArgs(null), [])
})

test('gitIdentityArgs: a derived identity becomes per-invocation -c flags, not global config', () => {
  assert.deepEqual(
    gitIdentityArgs({ name: 'phavelange', email: '12345+phavelange@users.noreply.github.com' }),
    ['-c', 'user.name=phavelange', '-c', 'user.email=12345+phavelange@users.noreply.github.com']
  )
})

// resolveOwner() / ownerFromRemoteUrl() / buildSiteList() — regression tests for the estate's
// owner being derived from whoever happens to be authenticated (`gh api user`'s login)
// instead of from the estate itself. That bug had two consequences: (1) it already resolves
// wrong for any collaborator whose own account does not own the sites, and (2) after the
// estate moves from the personal account `metanull` to the org `museumwithnofrontiers`, it
// resolves wrong for *everyone* — and discoverSites() used to report that as "0 website(s)"
// and exit 0, a silent no-op that looks exactly like a successful propagation. resolveOwner()
// fixes the source (never the operator's login); buildSiteList() fixes the reporting (zero
// matches throws instead of returning an empty list).

function withGitRemote(url, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'propagate-owner-test-'))
  try {
    execFileSync('git', ['init', '--quiet'], { cwd: dir })
    if (url) execFileSync('git', ['remote', 'add', 'origin', url], { cwd: dir })
    fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('resolveOwner: --owner wins outright, without touching git at all', () => {
  assert.equal(
    resolveOwner('museumwithnofrontiers', '/does/not/exist/not-a-checkout'),
    'museumwithnofrontiers'
  )
})

test('resolveOwner: falls back to the `origin` remote of the given checkout — a property of the estate', () => {
  withGitRemote('https://github.com/museumwithnofrontiers/viewer-workflows.git', (dir) => {
    assert.equal(resolveOwner(null, dir), 'museumwithnofrontiers')
  })
})

test('resolveOwner: throws a clear, actionable error when there is no usable `origin` remote', () => {
  withGitRemote(null, (dir) => {
    assert.throws(() => resolveOwner(null, dir), /Could not determine the GitHub owner/)
  })
})

test('resolveOwner: throws when `origin` does not point at github.com', () => {
  withGitRemote('https://gitlab.com/museumwithnofrontiers/viewer-workflows.git', (dir) => {
    assert.throws(() => resolveOwner(null, dir), /Could not parse a GitHub owner/)
  })
})

test('ownerFromRemoteUrl: HTTPS remote with .git suffix', () => {
  assert.equal(ownerFromRemoteUrl('https://github.com/metanull/viewer-workflows.git'), 'metanull')
})

test('ownerFromRemoteUrl: HTTPS remote without .git suffix', () => {
  assert.equal(ownerFromRemoteUrl('https://github.com/metanull/viewer-workflows'), 'metanull')
})

test('ownerFromRemoteUrl: SSH remote', () => {
  assert.equal(ownerFromRemoteUrl('git@github.com:metanull/viewer-workflows.git'), 'metanull')
})

test('ownerFromRemoteUrl: a non-GitHub remote yields null, not a wrong guess', () => {
  assert.equal(ownerFromRemoteUrl('https://gitlab.com/metanull/viewer-workflows.git'), null)
})

test('buildSiteList: keeps only repos whose template link matches owner/website-template, sorted', () => {
  const names = ['zebra-site', 'not-a-site', 'apple-site']
  const templates = {
    'zebra-site': 'museumwithnofrontiers/website-template',
    'not-a-site': '',
    'apple-site': 'museumwithnofrontiers/website-template',
  }
  const sites = buildSiteList('museumwithnofrontiers', names, (name) => templates[name])
  assert.deepEqual(sites, ['museumwithnofrontiers/apple-site', 'museumwithnofrontiers/zebra-site'])
})

test('buildSiteList: zero matches throws instead of returning an empty list — the actual bug', () => {
  // This is the failure mode from the PR description: discovery finding nothing used to
  // print "0 website(s)" and exit 0, indistinguishable from a real (if quiet) propagation.
  assert.throws(
    () => buildSiteList('metanull', ['some-repo', 'another-repo'], () => ''),
    /Discovered 0 websites under owner "metanull"/
  )
})

test('buildSiteList: the zero-match error names what it searched for and how to fix it', () => {
  assert.throws(
    () => buildSiteList('metanull', [], () => ''),
    /"metanull\/website-template", "metanull\/gallery-template", "metanull\/exhibition-template", "metanull\/minisite-template", "metanull\/baroqueart-minisite-template", "metanull\/sharinghistory-minisite-template".*--owner.*--repo/s
  )
})

test('buildSiteList: a site from any of the six templates is a website; another template is not', () => {
  const templates = {
    carpets: 'museumwithnofrontiers/gallery-template',
    'water-in-islam': 'museumwithnofrontiers/exhibition-template',
    islamicart: 'museumwithnofrontiers/website-template',
    'islamicart-the-mamluks': 'museumwithnofrontiers/minisite-template',
    'baroqueart-absolutism': 'museumwithnofrontiers/baroqueart-minisite-template',
    'sharinghistory-travelling': 'museumwithnofrontiers/sharinghistory-minisite-template',
    elsewhere: 'someone-else/gallery-template',
    unrelated: 'museumwithnofrontiers/some-other-template',
  }
  const sites = buildSiteList('museumwithnofrontiers', Object.keys(templates), (name) => templates[name])
  assert.deepEqual(sites, [
    'museumwithnofrontiers/baroqueart-absolutism',
    'museumwithnofrontiers/carpets',
    'museumwithnofrontiers/islamicart',
    'museumwithnofrontiers/islamicart-the-mamluks',
    'museumwithnofrontiers/sharinghistory-travelling',
    'museumwithnofrontiers/water-in-islam',
  ])
})

test('scaffoldedOnly: a site with no package-lock.json yet is skipped, and named', () => {
  const locked = new Set(['o/carpets', 'o/islamicart'])
  const { ready, skipped } = scaffoldedOnly(['o/carpets', 'o/new-gallery', 'o/islamicart'], (site) => locked.has(site))
  assert.deepEqual(ready, ['o/carpets', 'o/islamicart'])
  assert.deepEqual(skipped, ['o/new-gallery'])
})

// The branch the tool pushes is its own: a leftover on the site can only be a
// previous propagation. On sites without delete-branch-on-merge the branch of
// a merged pull request stays behind, and the next run's plain push was
// rejected with "fetch first" — on 2026-09-20 that was four of the seven sites
// twice in one day, each time fixed by deleting the branch by hand. The tool
// now replaces such a leftover, and only refuses when the earlier pull request
// is still open, since that one may be waiting on a person.

test('existingBranchAction: no open pull request on the branch → replace the leftover', () => {
  assert.deepEqual(existingBranchAction([]), { action: 'replace' })
})

test('existingBranchAction: an open pull request on the branch → skip, naming it', () => {
  const open = [{ url: 'https://github.com/museumwithnofrontiers/carpets/pull/70' }]
  assert.deepEqual(existingBranchAction(open), {
    action: 'skip',
    url: 'https://github.com/museumwithnofrontiers/carpets/pull/70',
  })
})

// ── Pins (the global search, inventory-app M15) ────────────────────────────

test('parseTarget: a bare owner/name is a website at its root, on a caret range', () => {
  assert.deepEqual(parseTarget('museumwithnofrontiers/carpets'), { repo: 'museumwithnofrontiers/carpets', dir: '.', exact: false })
})

test('parseTarget: owner/name:dir is a pin in that directory, on an exact version', () => {
  assert.deepEqual(parseTarget('museumwithnofrontiers/inventory-app:scripts/search'), {
    repo: 'museumwithnofrontiers/inventory-app', dir: 'scripts/search', exact: true,
  })
  assert.equal(parseTarget('o/r:./scripts/search/').dir, 'scripts/search')
})

test('parseTarget: refuses a directory that climbs out of the clone, or a malformed repository', () => {
  for (const spec of ['o/r:../x', 'o/r:a/../../b', 'o/r:', 'not-a-repo:dir', 'o/r/x:dir']) {
    assert.throws(() => parseTarget(spec), /--repo must be/, spec)
  }
})

test('PINNED_TARGETS no longer holds the global search pin, and every entry parses', () => {
  assert.ok(!PINNED_TARGETS.includes('museumwithnofrontiers/inventory-app:scripts/search'))
  for (const spec of PINNED_TARGETS) assert.equal(parseTarget(spec).exact, true)
})

test('templateRanges raises every published platform range and keeps the placeholder', () => {
  const text = JSON.stringify({
    name: '__SITE__',
    dependencies: {
      '@museumwnf/__DATASET__': '^1.0.0',
      '@museumwnf/viewer-core': '^2.21.0',
      '@museumwnf/viewer-layout': '^3.72.0',
      vue: '^3.5.0',
    },
  }, null, 2) + '\n'
  const next = templateRanges(text, { '@museumwnf/viewer-core': '2.23.1', '@museumwnf/viewer-layout': '3.77.0' })
  assert.deepEqual(JSON.parse(next).dependencies, {
    '@museumwnf/__DATASET__': '^1.0.0',
    '@museumwnf/viewer-core': '^2.23.1',
    '@museumwnf/viewer-layout': '^3.77.0',
    vue: '^3.5.0',
  })
  assert.ok(next.endsWith('\n'))
  assert.ok(next.includes('\n  "name"'))
})

test('templateRanges reports nothing to do when the ranges are current', () => {
  const text = JSON.stringify({ dependencies: { '@museumwnf/viewer-core': '^2.23.1' } })
  assert.equal(templateRanges(text, { '@museumwnf/viewer-core': '2.23.1' }), null)
})

test('templateTargets names the six site templates of the estate', () => {
  assert.deepEqual(templateTargets('museumwithnofrontiers'), [
    'museumwithnofrontiers/website-template',
    'museumwithnofrontiers/gallery-template',
    'museumwithnofrontiers/exhibition-template',
    'museumwithnofrontiers/minisite-template',
    'museumwithnofrontiers/baroqueart-minisite-template',
    'museumwithnofrontiers/sharinghistory-minisite-template',
  ])
})
// ── The propagation workflow (inventory-app M20 Story 4) ──────────────────

test('every site family has a merge policy, and only the site families', () => {
  assert.deepEqual(Object.keys(MERGE_ON_GREEN).sort(), [...SITE_TEMPLATES].sort())
})

test('mergesOnGreen follows the family policy, and --no-merge wins', () => {
  const policy = { 'gallery-template': true, 'exhibition-template': false }
  assert.equal(mergesOnGreen('gallery-template', true, policy), true)
  assert.equal(mergesOnGreen('exhibition-template', true, policy), false)
  assert.equal(mergesOnGreen('gallery-template', false, policy), false)
  // A pin, or a fork named with --repo: as before families existed.
  assert.equal(mergesOnGreen(null, true, policy), true)
  assert.equal(mergesOnGreen('toString', true, policy), true)
})

test('familyOf names a template by itself and a site by its template', () => {
  assert.equal(familyOf('museumwithnofrontiers/gallery-template'), 'gallery-template')
  assert.equal(familyOf('museumwithnofrontiers/carpets', 'museumwithnofrontiers/gallery-template'), 'gallery-template')
  assert.equal(familyOf('museumwithnofrontiers/carpets', ''), null)
  assert.equal(familyOf('museumwithnofrontiers/carpets', 'someone/other-template'), null)
})

test('parseArgs reads --wait as seconds and refuses anything else', () => {
  assert.equal(parseArgs(['--expect', 'viewer-core@5.0.0']).waitSeconds, 0)
  assert.equal(parseArgs(['--expect', 'viewer-core@5.0.0', '--wait', '900']).waitSeconds, 900)
  assert.throws(() => parseArgs(['--expect', 'viewer-core@5.0.0', '--wait', 'soon']), /--wait takes a number/)
  assert.throws(() => parseArgs(['--expect', 'viewer-core@5.0.0', '--wait']), /--wait takes a number/)
})

test('the four identity variables are the ones git reads', () => {
  assert.deepEqual([...IDENTITY_VARIABLES], ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL'])
})
