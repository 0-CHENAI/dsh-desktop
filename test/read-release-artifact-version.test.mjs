import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { readReleaseArtifactVersion } from '../scripts/read-release-artifact-version.mjs'

const directories = []
function fixture(windows, mac) {
  const dir = mkdtempSync(join(tmpdir(), 'release-artifacts-'))
  directories.push(dir)
  writeFileSync(join(dir, 'latest.yml'), windows)
  if (mac !== undefined) writeFileSync(join(dir, 'latest-mac.yml'), mac)
  return dir
}
afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true })
})

it('uses the built Windows artifact version by default, including CRLF and quoted YAML scalars', () => {
  expect(readReleaseArtifactVersion(fixture('version: "0.1.7"\r\nfiles: []\r\n'))).toBe('0.1.7')
})
it('refuses mismatched builds when multiple manifests are explicitly verified', () => {
  const dir = fixture('version: 0.1.8\n', 'version: 0.1.7\n')
  expect(() => readReleaseArtifactVersion(dir, ['latest-mac.yml', 'latest.yml'])).toThrow('versions differ')
})
it.each(['files: []\n', 'version: 0.1.7\nversion: 0.1.8\n', 'version: 0.1.7-rc.1\n'])('refuses malformed manifests: %s', manifest => {
  expect(() => readReleaseArtifactVersion(fixture(manifest))).toThrow()
})
