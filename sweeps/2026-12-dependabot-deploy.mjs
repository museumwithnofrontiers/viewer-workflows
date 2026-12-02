// A Dependabot pull request that auto-merges is merged with the workflow
// token, which starts no workflow: the site's Deploy never ran for it, and
// main drifted ahead of the live site (44 sites after the 2026-12
// dependencies sweep). viewer-workflows v1.15.0's dependabot-automerge.yml
// reports `enabled`, and the site's automerge.yml hands it to
// website-text-deploy.yml, which waits for the merge and starts deploy.yml,
// as ci.yml already does for a text-only merge.
import { read, write } from './_shared.mjs'

export const branch = 'chore/sweep-dependabot-deploy'
export const title = 'Deploy after a Dependabot auto-merge'
export const body = `
A Dependabot pull request that auto-merges is merged with the workflow token,
and GitHub starts no workflow for a push made with it, so Deploy never ran
and main drifted ahead of the live site. automerge.yml now starts the deploy
once the merge lands, through website-text-deploy.yml, as ci.yml already
does after a text-only merge (viewer-workflows v1.15.0).
`

export const VERSION = 'v1.15.0'
const REF = 'museumwithnofrontiers/viewer-workflows/.github/workflows'

// The file every site and template carried before this change.
const BEFORE = `name: Dependabot auto-merge
on:
  pull_request:
permissions:
  contents: write
  pull-requests: write
jobs:
  automerge:
    uses: ${REF}/dependabot-automerge.yml@v1.14.0
`

export const AFTER = `name: Dependabot auto-merge
on:
  pull_request:
permissions:
  contents: write
  pull-requests: write
jobs:
  automerge:
    uses: ${REF}/dependabot-automerge.yml@${VERSION}
  # The auto-merge is made with the workflow token, which starts no Deploy;
  # this starts it once the merge lands.
  deploy:
    needs: automerge
    if: needs.automerge.outputs.enabled == 'true'
    permissions:
      actions: write
      pull-requests: read
    uses: ${REF}/website-text-deploy.yml@${VERSION}
`

const FILE = '.github/workflows/automerge.yml'

export async function apply({ dir }) {
  const text = read(dir, FILE)
  if (text === AFTER) return undefined
  if (text !== BEFORE) return `${FILE} is not the template's v1.14.0 file`
  if (!/^\s*workflow_dispatch:/m.test(read(dir, '.github/workflows/deploy.yml'))) {
    return 'deploy.yml has no workflow_dispatch trigger'
  }
  write(dir, FILE, AFTER)
}
