// Every site takes the third-party updates Dependabot proposed and could not
// merge on its own (minor and major bumps wait for a human; see
// dependabot-automerge.yml), and closes the npm audit findings Dependabot's
// security job could not fix.
//
// The security job failed on every site: js-beautify 2.0.3 (latest, reached
// through @vue/test-utils) pins glob ^13 and editorconfig ^3, whose minimatch
// ~10.2 and glob 13 are still vulnerable, and no release of either fixes it.
// npm `overrides` lift them to the patched lines (glob 14.0.7, editorconfig
// 4.0.2 with minimatch 11.0.10) and cross-spawn to 7.1.2; `npm audit` then
// reports nothing, and the tests, lint and build pass.
//
// The direct bumps are pinned to the versions Dependabot proposed, which have
// already waited out the sites' 7-day cooldown, not to whatever is latest.
import { read, write } from './_shared.mjs'

export const branch = 'chore/sweep-2026-12-dependencies'
export const title = 'Third-party updates and npm audit fixes'
export const body = `
Takes the third-party bumps Dependabot proposed and left for a human (vue
3.5.46, vue-router 5.5.1, @vue/test-utils 2.6.0, eslint 10.15.0, jsdom
31.0.1), so its open pull requests close themselves.

Dependabot's security update for glob and minimatch could not run:
js-beautify 2.0.3, the latest, reached through @vue/test-utils, still pins
glob ^13 and editorconfig ^3 (minimatch ~10.2). npm \`overrides\` lift them
to glob 14.0.7, editorconfig 4.0.2 and minimatch 11.0.10, and cross-spawn to
7.1.2. \`npm audit\` reports no vulnerability; tests, lint and build pass.
`

export const BUMPS = {
  vue: '3.5.46',
  'vue-router': '5.5.1',
  '@vue/test-utils': '2.6.0',
  eslint: '10.15.0',
  jsdom: '31.0.1',
}

export const OVERRIDES = {
  glob: '^14.0.7',
  editorconfig: '^4.0.2',
  minimatch: '^11.0.10',
  'cross-spawn': '^7.1.2',
}

const lower = (a, b) => {
  const x = a.split('.').map(Number)
  const y = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0)
  return false
}

/** The `install` specs for the declared dependencies whose range starts below the bump. */
export function bumpSpecs(pkg) {
  const declared = { ...pkg.dependencies, ...pkg.devDependencies }
  return Object.entries(BUMPS)
    .filter(([dep, version]) => {
      const range = declared[dep]
      const m = range && /^\^(\d+\.\d+\.\d+)$/.exec(range)
      return m && lower(m[1], version)
    })
    .map(([dep, version]) => `${dep}@${version}`)
}

export async function apply({ dir, install }) {
  const pkg = JSON.parse(read(dir, 'package.json'))
  if (!pkg.devDependencies?.['@vue/test-utils']) return 'no @vue/test-utils: not the shape this sweep expects'
  const overrides = { ...pkg.overrides }
  for (const [dep, range] of Object.entries(OVERRIDES)) {
    if (overrides[dep] && overrides[dep] !== range) return `overrides.${dep} is already ${overrides[dep]}`
    overrides[dep] = range
  }
  pkg.overrides = overrides
  write(dir, 'package.json', JSON.stringify(pkg, null, 2) + '\n')
  // npm install with the overrides in place rewrites the lockfile; the
  // pinned specs save as ^<version>, locked at exactly that version.
  await install(...bumpSpecs(pkg))
}
