# Maintaining the MWNF website platform

One flow, followed unconditionally. Everything below either serves it or is a
rule that keeps it honest.

## Three rules

**1. A credential is never named in a tracked file.**
All eleven platform packages (`viewer-core`, `viewer-layout`, `viewer-i18n`,
every `<dataset>-data` package) publish to the public npmjs registry, and CI
installs them like any other public dependency — no `registry-url`, no
`scope`, no `NODE_AUTH_TOKEN`, nothing for `actions/setup-node` to
authenticate. Publishing itself uses [trusted publishing](https://docs.npmjs.com/trusted-publishers/):
`package-release.yml` exchanges a GitHub Actions OIDC token for a
short-lived npm credential, so no npm token is stored anywhere either. The
propagation workflow mints a short-lived token from the propagation GitHub
App, whose id and private key are organisation secrets; run by hand, the tool
uses the operator's own `gh` login. Developers who need to publish by hand
authenticate from their own npmjs.com login (`npm login`). No personal token
is stored, and none of this is in a tracked file.

**2. Published packages are `1.x` or higher.**
Under `0.x`, `^0.2.0` admits only `0.2.y`, so a "minor" release falls outside
the declared range: `npm update` silently changes nothing and "minor is
additive" is not true. From `1.0.0` the ranges mean what everyone assumes.
Sites declare `^1.0.0` — never `*`, which is not a constraint at all and leaves
the manifest carrying no intent.

**3. Dependabot does not drive the `@museumwnf` platform packages, by choice.**
Nothing technical stops it — the packages are public on npmjs, so Dependabot
could read them like any other dependency. They stay out of
`dependabot-automerge.yml`'s auto-merge condition and out of the automated
flow deliberately: propagation is the one point in the release flow where a
human decides *when* a new version reaches sites (see "The flow" below), and
that decision runs through `tools/propagate.mjs`, not a Dependabot pull
request.

Dependabot still runs, and matters: it keeps **third-party** dependencies and
**GitHub Actions** current, both of which resolve fine.

## The flow

Identical for `viewer-core`, `viewer-layout`, `viewer-i18n` and every
`<dataset>-data` package. There is no second procedure.

| | Step | Gate |
|---|---|---|
| 1 | Open a PR on the package repository | Its CI builds **every** website against the packed tarball. This is the only cross-site check that exists — nothing downstream repeats it. |
| 2 | Merge, then release `vX.Y.Z` | A shared package: "Run workflow" on its **Release** workflow with the version (or publish a GitHub Release by hand). A data package: merging its data-packages pull request. `package-release.yml` (data-packages: `release.yml`) publishes to npmjs via trusted publishing — see the README's [Publishing to npmjs](README.md#publishing-to-npmjs). |
| 3 | **Propagate** | Starts by itself once the release has published: the release workflow calls `propagate.yml`. Run it by hand ("Run workflow" on **Propagate**) to propagate again or to choose the moment. |
| 4 | One PR per website, each running that site's own CI | Green merges itself, in every family whose `MERGE_ON_GREEN` is `true`. Red stops and waits for a person. |
| 5 | Merge deploys the site | |

Step 4 merging on green is safe *because* step 1 already built that exact
tarball against every site: a green site PR carries no new information. The
release decides **when** propagation happens; CI decides **whether** it
lands.

**Merge on green, per family.** `MERGE_ON_GREEN` in `tools/propagate.mjs`
holds one entry per family, the template the site was created from
(inventory-app#3098). Every family merges on green today. Set a family's entry
to `false`, through a pull request here and a new tag, to have its
propagation pull requests reviewed by a person instead.

### Step 3, as a workflow

`.github/workflows/propagate.yml` runs `tools/propagate.mjs` (inventory-app
M20 Story 4):

- **After a release.** data-packages' `release.yml` calls it with every
  version it has just published; the release workflow of viewer-core,
  viewer-layout and viewer-i18n calls it with the version it has just
  published. The tool waits up to 15 minutes for npm to serve each version.
- **By hand.** "Run workflow" on **Propagate** in this repository, with
  `expect` (space-separated `<package>@<version>`), optionally `repo` (only
  these targets) and `dry_run`.

Its token comes from the **propagation GitHub App**, installed on the
websites and the six templates with *Contents* and *Pull requests* write.
Its id and private key are the organisation secrets `PROPAGATION_APP_ID` and
`PROPAGATION_APP_KEY`, available to viewer-workflows, data-packages,
viewer-core, viewer-layout and viewer-i18n; callers pass them with
`secrets: inherit`. Pull requests opened and merged with an App token start
the sites' own CI and deploy, which pull requests made with a workflow token
would not. The commits carry the App's bot identity. Without the secrets, the
workflow prints a notice and propagates nothing.

A site reported `pending` still has an earlier propagation pull request open
(red CI, or waiting for review). Merge or close it, then "Run workflow" with
`repo` set to that site.

**Release in batches.** Every release now propagates by itself, and every
propagation can open a pull request, a CI run and a deploy on each of the 85
sites. One data-packages pull request carries every changed data package, so
its release propagates once. For the shared packages, merge the changes that
belong together and release once, rather than releasing after each pull
request.

### Step 3, with the tool

```bash
export GH_TOKEN=$(gh auth token)
docker run --rm -it \
  -e GH_TOKEN \
  -v "$PWD:/w" \
  -w /w node:lts-alpine sh -c "apk add --no-cache git github-cli >/dev/null && \
    node tools/propagate.mjs --expect viewer-core@1.0.0 --expect viewer-layout@1.0.0"
```

`GH_TOKEN` must be passed explicitly. `gh auth login` on the host commonly
stores the token in the OS keyring (e.g. Windows Credential Manager), which a
container cannot reach — mounting `~/.config/gh` alone carries no usable
token then. `gh auth token` reads the real token regardless of where `gh`
stores it. The tool itself runs `gh auth setup-git` on every invocation, so
once `gh` is authenticated (via `GH_TOKEN` or otherwise), `git push` inherits
the same credentials.

No `~/.npmrc` is mounted: the tool reads package versions off the public
npmjs registry, which needs no credential, and rule 1 above means nothing
else in this container needs one either. Mounting an operator's npm
credentials into a disposable container that nothing in it authenticates
with would be exposure for no benefit.

`-v "$PWD:/w"` must be a checkout of viewer-workflows itself — not an empty
directory — for two reasons: it is where `tools/propagate.mjs` is read from,
and its `origin` remote is where the tool reads the GitHub owner (user or org)
to search for sites under. That owner is deliberately never the operator's
own `gh` login — a collaborator's personal account does not own the sites,
and now that the estate has moved from `metanull` to `museumwithnofrontiers`,
no operator's login does either. Pass `--owner <login-or-org>` to override it
(e.g. running from a checkout whose remote does not point at the estate).

Add `--dry-run` first if you want to see what it would do. `--repo owner/name`
restricts it to one site; `--no-merge` opens the pull requests without enabling
auto-merge.

`--expect` is required on purpose. Run before the publish workflow has
finished and `latest` still resolves to the previous version: the tool would
bump nothing and exit 0, which looks exactly like success. `--expect` turns
that silent no-op into a refusal.

Discovering zero sites is also a hard error, for the same reason: it is what
an operator would see immediately after the org move if they ran the tool
from a stale checkout or without `--owner`, and it must never be
indistinguishable from a real, quiet propagation.

The branch it pushes, `chore/propagate-platform-packages`, belongs to the
tool. A site that does not delete branches on merge keeps that branch after
the pull request lands, and the next propagation finds it in the way. The tool
replaces such a leftover on its own. It only steps back, reporting the site as
`pending`, when a pull request is still **open** on that branch: an earlier
propagation waiting on a person is never overwritten. Merge or close that pull
request, then rerun with `--repo` for that site.

**Pins.** A run that discovers the sites also visits every entry of
`PINNED_TARGETS`: a directory of another repository that pins a `@museumwnf`
package at an exact version. There is none today: the global search's data no
longer comes from npm (inventory-app ADR 008). A pin keeps its own branch,
`chore/propagate-platform-packages-<dir>`. With `--repo`, name it as
`owner/name:dir`.

The commit identity comes from `GIT_AUTHOR_*`/`GIT_COMMITTER_*` if you pass
them (`-e GIT_AUTHOR_NAME=…` and so on), otherwise from the container's global
git config, otherwise it is derived from the `gh` login. A `user.name` set only
in the mounted checkout's own `.git/config` does not count: the commits are made
in fresh clones, which never see it. Pass the variables when the commits should
carry the same identity as your other commits. `sweep.mjs` and `new-website.mjs`
resolve it the same way, through the same helper (`establishGitIdentity()` in
`tools/gh-lib.mjs`).

### Step 3, by hand

The tool only removes repetition; the procedure stands without it. Per site:

```bash
gh repo clone museumwithnofrontiers/<site> && cd <site>
git checkout -b chore/propagate-platform-packages
npm install @museumwnf/viewer-core@latest @museumwnf/viewer-layout@latest
git commit -am "chore(deps): adopt the published @museumwnf packages"
gh pr create --fill && gh pr merge --auto --squash
```

Use `npm install …@latest`, not `npm update`: update only moves within the
declared range, so it does nothing when a release falls outside it.

### After the sites: the six templates

The templates the sites are created from — `website-template`,
`gallery-template`, `exhibition-template`, `minisite-template`,
`baroqueart-minisite-template` and `sharinghistory-minisite-template` — carry
no lockfile (their data package is a placeholder npm cannot resolve), so the
tool cannot `npm install` there. A run that discovers the sites visits them
last and raises their platform ranges in `package.json` alone to `^<latest>`
(`templateTargets`, `templateRanges`); the placeholder keeps its range. The
pull request it opens there has nothing to build, and merges at once. With
`--repo`, name a template like a site: a target without a lockfile is treated
as one.

What the tool does not carry is the rest: a file every site changed, a
pinned viewer-workflows version, a new major's code changes. Such a release
is followed, the same day, by the same change in each template it concerns.
A template that lags hands its next site an old platform.

Verify a template by instantiating it: replace its placeholders with its
reference site's own values (carpets for `gallery-template`, water-in-islam
for `exhibition-template`, The Umayyads for `minisite-template` with
inventory-app's `scripts/minisites/legacy-minisite.mjs --site`, Absolutism for
`baroqueart-minisite-template` with the same script, Travelling for
`sharinghistory-minisite-template` with
`scripts/minisites/sharinghistory-minisite.mjs --site`, any dataset
for `website-template`), install, and
run the checks. The family templates' smoke tests keep a few curatorial picks
as `TODO(dataset)` on purpose; those tests fail the same way before and after,
and nothing else may.

## Changing every site's own files: the sweep

Propagation moves a site to a published version and touches nothing else. A
change every site of a family must make in its own files — adopting a new
configuration factory, a shared test suite, dropping a file the templates no
longer need — is a **sweep**: a small module under `sweeps/` describing the
change, applied by `tools/sweep.mjs` to each site of the family, one pull
request per site, merged on green like a propagation. The module stays in
this repository afterwards, so what was done to the estate stays readable.
`sweeps/README.md` says how to write one.

A sweep that needs a new package version installs it itself (`ctx.install`);
release that version first. Make the same change in the family's template
the same day, as after a propagation.

Try it before the real run, with the container of "Step 3, with the tool":

```bash
node tools/sweep.mjs --change sweeps/<change>.mjs --dry-run --out /w/diffs
node tools/sweep.mjs --change sweeps/<change>.mjs --dry-run --verify --repo museumwithnofrontiers/<one-site>
node tools/sweep.mjs --change sweeps/<change>.mjs
```

`--dry-run` applies the change in throwaway clones and writes each site's
diff under `--out`; `--verify` also runs the site's install, lint, tests and
build, and is slow, so use it on a few sites. `--family <template>` narrows a
run to the sites created from that template; a module's own `families` is the
default. The branch is the module's own (`chore/sweep-<name>`): as with
propagation, a leftover branch with no open pull request is replaced, and an
open one is reported `pending` and left alone.

## Creating a website

`tools/new-website.mjs` scripts the mechanical part of the templates' READMEs,
"Admin — creating a new website": create the repository from the template of
its `--class` (`website-template` for a product, `gallery-template` or
`exhibition-template` for the DXA families — decision D5 —, `minisite-template`
for Discover Islamic Art's virtual exhibitions, `baroqueart-minisite-template`
for Discover Baroque Art's, `sharinghistory-minisite-template` for
Sharing History's), switch on the
settings every live site carries (Pages, the `main-requires-pr` ruleset,
classic branch protection with the four required checks, allow-auto-merge,
delete-branch-on-merge, CodeQL default setup, Dependabot security updates and
vulnerability alerts), then scaffold the first branch (replace the template's
placeholders, install `@museumwnf/<slug>-data@latest`, open the first PR).
A gallery or an exhibition also inherits its template's `bootstrap.yml`,
which fails until the `<TEMPLATE>_SETUP_COMPLETE` repository variable it reads
is set. The tool sets it last, as the templates' `scripts/setup-repo.sh` does,
and only when a fresh read finds every setting above in place; otherwise it
names what is missing and exits non-zero, and `--settings-only` finishes the
job. The run at creation still fails, as it precedes the settings; it passes
from the scaffold PR's merge on.

A gallery or an exhibition also needs its own colours: the family templates'
palettes are placeholders their install guard refuses (inventory-app#2046,
#2047), so `--palette <file.json>` is required for those two classes. One entry
per `__PALETTE_<NAME>__` placeholder of the template's `theme/tokens.css`
(the comment above them says where the legacy values are), keyed by `<NAME>`:

```json
{ "THEME_DARK": "#504819", "THEME_MEDIUM_DARK": "#6b612b",
  "THEME_MEDIUM": "#7e743e", "THEME_LIGHT": "#91864d", "BACKGROUND_COLOR": "#fffff0" }
```

The tool checks it against the template before creating anything.

A gallery or an exhibition can also be created without this tool: "Use this
template" on the family template's GitHub page, then its own
`scripts/setup-repo.sh`/`.ps1`, which apply the same settings. That makes the
settings two copies — `canonicalRuleset()`/`canonicalProtection()` here and the
family templates' setup scripts — so a change to one is a change to the
others.

```bash
export GH_TOKEN=$(gh auth token)
docker run --rm -it \
  -e GH_TOKEN \
  -v "$PWD:/w" \
  -w /w node:lts-alpine sh -c "apk add --no-cache git github-cli >/dev/null && \
    node tools/new-website.mjs --slug carpets --class gallery --namespace carpets --title 'Carpets' --palette carpets.json"
```

Same container, same credential rules and the same `-v "$PWD:/w"` checkout requirement as
"Step 3, with the tool" above — this tool shares `tools/gh-lib.mjs` with `propagate.mjs`,
including `resolveOwner()`, so it needs the same things for the same reasons. Add
`--dry-run` first to see what it would do without touching anything, or `--settings-only`
to re-apply the settings phase to a repository that already exists (idempotent: it probes
first and only changes what is missing). Requires `gh` authenticated as an operator with
**admin** rights on the target org — repository administration is not a permission
`GITHUB_TOKEN` can ever hold.

Two things stay by hand, on purpose, and are not this tool's job: the site's own content
decisions (a product's `dataset.config.js` and `theme/tokens.css` — website-template README step 6) once
the scaffold PR is open, and the inventory-app side of standing the site up (the texts PR
from `scripts/site-i18n`, the catalogue/sheet/theme, the `.new-architecture` submodule
pointer, and the discovery dry-run) — see inventory-app's
`docs/deployment/new-website.md` for that recipe.

## Which websites are consumers

Derived, never listed. A website is a repository created from one of the
six site templates — `website-template` for a product, `gallery-template`
and `exhibition-template` for the DXA families, `minisite-template`,
`baroqueart-minisite-template` and `sharinghistory-minisite-template` for
legacy's virtual exhibitions — and
GitHub records that
permanently as `template_repository`. Both `package-ci.yml`'s downstream
matrix and `tools/propagate.mjs` read it (the list is `SITE_TEMPLATES` in
`tools/gh-lib.mjs`, repeated in the workflow), so the set of sites validated
before a release and the set updated after it cannot drift apart.

A site whose scaffold pull request has not merged yet has no
`package-lock.json` on its default branch. Both skip it, and name it under
"skipped, not yet scaffolded": its downstream job could only fail at
`setup-node` and hold every package release back, while the scaffold itself
may be waiting on that release (#30).

This replaced a hand-written `dependents.json` kept in both package repos,
which had to be edited in two places for every new site and, until the
`Downstream (all)` fan-in job, also needed a matching branch-protection edit.

**Blind spot, accepted knowingly:** discovery finds repositories *owned by the
template's owner* that still carry the link. A site created by fork or
transferred in from elsewhere is invisible to both. The resolved list and its
count are printed on every CI run and every propagation, so an unexpected drop
is visible; pass such a site explicitly with `--repo`.

The "template's owner" itself must be a property of the estate in both places,
never of whoever is running the check. `package-ci.yml` gets it for free from
`github.repository_owner` — the repository the workflow is already running
in. Run by hand, `tools/propagate.mjs` runs on an operator's machine, which has no
equivalent built in, so it reads it from the `origin` remote of its own
checkout instead (or `--owner`, explicitly; `propagate.yml` passes it) — see `resolveOwner()` and the
"Step 3, with the tool" note above. Discovering zero sites is a hard error in
the tool for exactly this reason: a wrong owner must fail loudly, not report
an empty propagation as a success.

## Releasing viewer-workflows itself

Tags here are **immutable**. Release `vX.Y.Z` and stop; there is no moving
major tag. Consumers pin the exact version and Dependabot's `github-actions`
ecosystem — which is unaffected by rule 3, since it resolves against the GitHub
API rather than the npm registry — brings each repository a pull request that
runs its own CI before adopting the release. `v1` still exists, frozen at
v1.1.2, and nothing should newly reference it.

The reasoning is in the README's Versioning section.
