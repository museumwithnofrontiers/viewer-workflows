/**
 * Shared `gh`/`git` plumbing for the operator tools in this repository
 * (`propagate.mjs`, `new-website.mjs`).
 *
 * Extracted from `propagate.mjs`, which was the first tool to need it. Kept
 * here rather than duplicated so the two tools cannot drift apart on how
 * `gh` authentication, the estate's owner, and a disposable container's git
 * identity are resolved — three things every operator tool in this
 * repository needs and none of them should re-derive its own way.
 *
 * Nothing here prints or stores a token. `gh` itself may hold one (in the OS
 * keyring on an operator's own machine, or via `GH_TOKEN` in a container);
 * see the header of `propagate.mjs` and MAINTENANCE.md "Step 3, with the
 * tool" for the container invocation.
 */

import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'

export const SCOPE = '@museumwnf'

// The templates a website is created from: a product from `website-template`,
// a gallery or an exhibition from its family's template, a mini-site from
// `minisite-template`, a Discover Baroque Art mini-site from
// `baroqueart-minisite-template`, a Sharing History mini-site from
// `sharinghistory-minisite-template`. A repository of the estate's owner whose
// `template_repository` is one of these is a website. package-ci.yml's
// "Discover websites" lists the same six.
export const SITE_TEMPLATES = [
  'website-template',
  'gallery-template',
  'exhibition-template',
  'minisite-template',
  'baroqueart-minisite-template',
  'sharinghistory-minisite-template',
]


/** Whether `fullName` (a `template_repository`) is one of `owner`'s site templates. */
export function isSiteTemplate(owner, fullName) {
  return SITE_TEMPLATES.some((name) => fullName === `${owner}/${name}`)
}

// ── Shell helpers ──────────────────────────────────────────────────────────

export function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', ...opts }).trim()
}

export function gh(args, opts = {}) {
  return run('gh', args, opts)
}

// ── gh authentication ────────────────────────────────────────────────────

/**
 * Fail fast, with an actionable message, if `gh` cannot authenticate — and
 * make sure `git push` will use that same authentication.
 *
 * Without this, the first symptom of a missing/unreachable token used to
 * surface deep in a `git push` as a bare credential-helper error ("could not
 * read Username"), after everything before it had already run. `gh auth
 * setup-git` installs `gh` as git's credential helper for its hosts
 * (idempotent — safe to run on every invocation, on the operator's own
 * machine or in a fresh container alike), so a plain `git push` afterwards
 * authenticates the same way `gh pr create` does.
 */
export function ensureGhAuth() {
  try {
    gh(['auth', 'status'])
  } catch (error) {
    // A GitHub App installation token (the propagation workflow's) belongs to
    // no user, and `gh auth status` may refuse it. It reads its own installation.
    if (process.env.GH_TOKEN && isInstallationToken()) return setupGit()
    throw new Error(
      'gh is not authenticated (`gh auth status` failed).\n' +
      '  · On the operator\'s own machine: run `gh auth login`.\n' +
      '  · In a container: `gh auth login` on the host commonly stores the token in\n' +
      '    the OS keyring (e.g. Windows Credential Manager), which the container\n' +
      '    cannot reach — mounting ~/.config/gh alone carries no usable token then.\n' +
      '    Pass the token instead: docker run -e GH_TOKEN=$(gh auth token) ...\n' +
      String(error.stderr || error.message)
    )
  }
  setupGit()
}

function setupGit() {
  try {
    gh(['auth', 'setup-git'])
  } catch (error) {
    throw new Error(`gh auth setup-git failed: ${String(error.stderr || error.message)}`)
  }
}

/** Whether `gh` holds a GitHub App installation token: only such a token reads its installation's repositories. */
function isInstallationToken() {
  try {
    gh(['api', 'installation/repositories?per_page=1', '--silent'], { stdio: ['ignore', 'pipe', 'ignore'] })
    return true
  } catch {
    return false
  }
}

// ── Git commit identity ─────────────────────────────────────────────────

/** The variables that, all four set, give every commit its identity. */
export const GIT_IDENTITY_ENV = Object.freeze(['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL'])

/** Whether `git config` already resolves both `user.name` and `user.email` — a real
 * developer machine, or a container someone configured ahead of time. Config only:
 * GIT_AUTHOR_NAME/EMAIL and GIT_COMMITTER_NAME/EMAIL are environment overrides that
 * `git config --get` does not see, which is why resolveGitIdentity() below checks them as
 * a separate, higher-precedence step rather than folding them in here.
 *
 * Read from `cwd`, by default the system's temporary directory, outside any repository —
 * never from the directory the tool runs in. The tools commit in fresh clones under
 * tmpdir(), where only global and system config apply; the checkout of viewer-workflows
 * they run from may carry a repository-local `user.name`/`user.email` that those clones
 * never see. Reading it from there reported an identity, none was derived, and every
 * sweep.mjs commit in the documented container failed with "Author identity unknown". */
export function hasLocalGitIdentity(cwd = tmpdir()) {
  try {
    run('git', ['config', '--get', 'user.name'], { cwd, stdio: ['ignore', 'pipe', 'ignore'] })
    run('git', ['config', '--get', 'user.email'], { cwd, stdio: ['ignore', 'pipe', 'ignore'] })
    return true
  } catch {
    return false
  }
}

/**
 * Decide whether `git commit` already has an author identity to work with, and if not,
 * derive one — so a tool built on this module remains usable in a disposable container
 * that starts with neither (see `propagate.mjs`'s header and MAINTENANCE.md).
 *
 * Precedence, and why:
 *   1. GIT_AUTHOR_NAME/EMAIL + GIT_COMMITTER_NAME/EMAIL already set in the environment:
 *      git already reads these for every commit, and an operator who exported them on
 *      purpose should win over anything this tool would guess.
 *   2. `git config user.name`/`user.email` already resolve: leave them alone.
 *   3. Otherwise, derive one from the GitHub identity the caller already has to
 *      authenticate — `user`, typically the `gh api user` response fetched once in main()
 *      and reused here. `login` and the numeric `id` give the conventional GitHub no-reply
 *      address, so a commit made through this tool is attributed to whoever ran it rather
 *      than to an anonymous default, which matters because these commits land as PRs
 *      across the estate.
 *
 * Returns `null` when an identity already exists (cases 1–2, nothing to do), or
 * `{ name, email }` derived from the GitHub account (case 3). Throws, once, up front,
 * if none of the above can supply one, rather than letting `git commit` fail with the
 * same opaque error again later.
 */
export function resolveGitIdentity(user, env, hasLocalIdentity) {
  const hasEnvIdentity = GIT_IDENTITY_ENV.every((key) => env[key])
  if (hasEnvIdentity || hasLocalIdentity) return null

  if (!user?.login || !user?.id) {
    throw new Error(
      'No git commit identity is available, and none could be derived.\n' +
      '  · Set GIT_AUTHOR_NAME/GIT_AUTHOR_EMAIL and GIT_COMMITTER_NAME/GIT_COMMITTER_EMAIL, or\n' +
      '  · run `git config --global user.name`/`user.email` in this container, or\n' +
      '  · make sure `gh api user` returns a "login" and numeric "id" (it already must, for\n' +
      '    gh itself to be authenticated).'
    )
  }

  return { name: user.login, email: `${user.id}+${user.login}@users.noreply.github.com` }
}

/** `git -c user.name=... -c user.email=...` arguments to prepend to a single `commit`
 * invocation for a derived identity, or `[]` to change nothing when `identity` is `null`
 * (git already has one). Per-invocation rather than `git config --global`: this tool should
 * not reconfigure the machine or container it happens to run in. */
export function gitIdentityArgs(identity) {
  return identity ? ['-c', `user.name=${identity.name}`, '-c', `user.email=${identity.email}`] : []
}

/**
 * The one way every tool here establishes its commit identity, up front and reported:
 * resolveGitIdentity() over the environment, the git config a fresh clone sees, and `user`
 * (the `gh api user` response the caller already fetched), turned into the arguments for
 * each `git commit`. Shared so no tool resolves it its own way.
 */
export function establishGitIdentity(user, env = process.env) {
  console.log('Resolving a git commit identity')
  const identity = resolveGitIdentity(user, env, hasLocalGitIdentity())
  console.log(identity
    ? `  none found; committing as ${identity.name} <${identity.email}>`
    : '  using the existing git identity')
  return gitIdentityArgs(identity)
}

// ── Reporting a run ──────────────────────────────────────────────────────

/**
 * The end of a run over the estate, the same for every tool: the targets still
 * waiting on an earlier pull request, then the failures, each with its detail,
 * and exit code 1 when anything failed. Pending is not a failure: the site waits
 * on a person to merge or close the earlier pull request.
 */
export function reportPendingAndFailed(results) {
  const pending = results.filter((r) => r.status === 'pending')
  const failed = results.filter((r) => r.status === 'failed')
  if (pending.length) {
    console.log('\nPending (merge or close the earlier pull request, then rerun with --repo):')
    for (const p of pending) console.log(`  ${p.repo}: ${p.detail}`)
  }
  if (failed.length) {
    console.log('\nFailed:')
    for (const f of failed) console.log(`  ${f.repo}: ${f.detail}`)
    process.exit(1)
  }
}

// ── Owner resolution ─────────────────────────────────────────────────────

/**
 * The GitHub owner (user or org) a tool built on this module operates against.
 *
 * This must be a property of the estate — the account that currently owns
 * `website-template` and the sites created from it — never the login of
 * whoever happens to be running the tool. See `propagate.mjs`'s header
 * comment for the full history (this used to be `gh api user`'s login,
 * which already matched nothing for a collaborator whose own account does
 * not own the sites, and matched nothing for *everyone* the day the estate
 * moved from `metanull` to `museumwithnofrontiers`).
 *
 * Precedence:
 *   1. `--owner`, explicit and authoritative.
 *   2. The `origin` remote of the git checkout the tool is running from —
 *      see ownerFromRemoteUrl().
 */
export function resolveOwner(explicitOwner, cwd = process.cwd()) {
  if (explicitOwner) return explicitOwner

  let url
  try {
    url = run('git', ['remote', 'get-url', 'origin'], { cwd })
  } catch (error) {
    throw new Error(
      'Could not determine the GitHub owner to operate on: `git remote get-url origin`\n' +
      `failed in ${cwd}.\n` +
      '  · Pass --owner <login-or-org> explicitly, or\n' +
      '  · run this from within a checkout of viewer-workflows that has an `origin`\n' +
      `    remote pointing at GitHub.\n${String(error.stderr || error.message)}`
    )
  }

  const owner = ownerFromRemoteUrl(url)
  if (!owner) {
    throw new Error(
      `Could not parse a GitHub owner out of the \`origin\` remote "${url}".\n` +
      '  · Pass --owner <login-or-org> explicitly instead.'
    )
  }
  return owner
}

/**
 * Pulls the owner out of a GitHub remote URL, SSH or HTTPS alike:
 * "git@github.com:owner/repo.git" and "https://github.com/owner/repo" both give "owner".
 * Returns null for a remote that isn't a github.com URL at all.
 */
export function ownerFromRemoteUrl(url) {
  const match = url.match(/github\.com[:/]([^/]+)\//)
  return match ? match[1] : null
}

// ── Discovery ──────────────────────────────────────────────────────────────

/**
 * Filters candidate repo names down to the sites actually created from one of
 * `owner`'s site templates (`SITE_TEMPLATES`), sorted — or throws if none match.
 *
 * `getTemplate(name)` is injected rather than calling `gh` here directly, the
 * same way resolveGitIdentity() takes `hasLocalIdentity` instead of shelling
 * out to `git config` itself: it lets this decision logic — including the
 * zero-match failure below — be tested without a network call or a real `gh`.
 *
 * Throws when nothing matches, rather than returning an empty list: a
 * propagation that touches zero sites must never report success (that used
 * to be exactly what happened whenever `owner` was wrong, e.g. pointed at an
 * account that no longer holds the estate) — it must fail loudly enough that
 * the operator can see it, right there, before the run declares victory.
 */
export function buildSiteList(owner, names, getTemplate) {
  const expected = SITE_TEMPLATES.map((name) => `"${owner}/${name}"`).join(', ')
  const sites = names
    .filter((name) => isSiteTemplate(owner, getTemplate(name)))
    .map((name) => `${owner}/${name}`)

  if (!sites.length) {
    throw new Error(
      `Discovered 0 websites under owner "${owner}" (searched ${names.length} of its ` +
      `repositories for a template_repository among ${expected}).\n` +
      '  · This is almost always a wrong owner, not an empty estate — e.g. the estate\n' +
      '    moved to a different account/org and this ran against the old one.\n' +
      '  · Pass --owner <login-or-org> explicitly, or --repo <owner/name> to target\n' +
      '    sites directly, bypassing discovery entirely.'
    )
  }

  return sites.sort()
}

/**
 * Every website, derived from the template link GitHub records permanently.
 *
 * The same rule drives package-ci.yml's downstream matrix, so the set of
 * repositories validated before a release and the set updated after it cannot
 * drift apart. There is no list to maintain.
 *
 * Blind spot, accepted knowingly: this finds repositories OWNED by `owner`
 * that still carry the link. A site created by fork or transferred in is
 * invisible — pass it with --repo.
 *
 * Each site comes with the template it was created from (its bare name, e.g.
 * `gallery-template`): that link is the estate's only record of a site's
 * family, which is what sweep.mjs selects sites by. propagate.mjs uses the
 * repositories alone.
 */
export function discoverWebsites(owner) {
  console.log(`Discovering websites created from ${SITE_TEMPLATES.map((name) => `${owner}/${name}`).join(', ')}`)

  const names = gh([
    'api', `users/${owner}/repos?per_page=100&type=owner`, '--paginate',
    '--jq', '.[] | select(.archived == false) | .name',
  ]).split('\n').filter(Boolean)

  const templates = new Map()
  const templateOf = (name) => {
    if (!templates.has(name)) {
      templates.set(name, gh(['api', `repos/${owner}/${name}`, '--jq', '.template_repository.full_name // ""']))
    }
    return templates.get(name)
  }
  const sites = buildSiteList(owner, names, templateOf)
  const { ready, skipped } = scaffoldedOnly(sites, hasLockFile)
  for (const site of skipped) console.log(`  skipped, not yet scaffolded: ${site}`)
  return ready.map((repo) => ({ repo, template: templateOf(repo.split('/')[1]).split('/')[1] }))
}

/**
 * A site whose scaffold pull request has not merged yet carries the template's
 * tree without a `package-lock.json` on its default branch: there is nothing
 * to bump there yet, and package-ci.yml leaves it out of its downstream matrix
 * for the same reason (museumwithnofrontiers/viewer-workflows#30). Skipped
 * sites are named, so the drop is visible.
 *
 * `hasLockFile(site)` is injected, as `getTemplate` is in buildSiteList().
 */
export function scaffoldedOnly(sites, hasLockFile) {
  const ready = []
  const skipped = []
  for (const site of sites) (hasLockFile(site) ? ready : skipped).push(site)
  return { ready, skipped }
}

export function hasLockFile(site) {
  try {
    gh(['api', `repos/${site}/contents/package-lock.json`, '--silent'], { stdio: ['ignore', 'pipe', 'ignore'] })
    return true
  } catch {
    return false
  }
}
