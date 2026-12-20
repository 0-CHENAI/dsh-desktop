import { readFileSync, existsSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { parse } from 'yaml'
import { describe, expect, it } from 'vitest'
import { resolveVitestConfig, WINDOWS_COMPLETE_EXCLUDES, WINDOWS_SERIAL_SUITES } from '../vitest.config'

const release = parse(readFileSync('.github/workflows/release.yml', 'utf8'))
const ci = parse(readFileSync('.github/workflows/ci.yml', 'utf8'))
const nativeJobs = ['windows-x64']
function enabled(expression, target, event = 'workflow_dispatch', ref = 'refs/heads/test') {
  return runInNewContext(expression, {
    github: { event_name: event, ref }, inputs: { target, prerelease_tag: '' },
    startsWith: (value, prefix) => value.startsWith(prefix)
  })
}

describe('fork release CI after the v0.16 migration', () => {
  it('preserves the existing dispatch and release identity instead of importing parent signing inputs', () => {
    expect(Object.keys(release.on.workflow_dispatch.inputs)).toEqual(['target', 'prerelease_tag', 'version'])
    expect(release.on.workflow_dispatch.inputs.target.default).toBe('windows')
    expect(release.on.workflow_dispatch.inputs.target.options).toEqual(['windows'])
    expect(release.jobs['macos-apple-silicon']).toBeUndefined()
    expect(release.on.pull_request).toBeUndefined()
    expect(release.concurrency['cancel-in-progress']).toBe(false)
    expect(readFileSync('.github/workflows/release.yml', 'utf8')).not.toContain('DESKTOP_CSC_LINK')
  })

  it('installs the published Windows CUA payload instead of rebuilding it', () => {
    const steps = release.jobs['windows-x64'].steps
    expect(steps.some(item => item.name === 'Prepare same-version Windows CUA native payload')).toBe(false)
    expect(steps.some(item => item.uses === 'actions/setup-dotnet@v4')).toBe(false)
    expect(steps.findIndex(item => item.run === 'npm run build')).toBeGreaterThan(steps.findIndex(item => item.run?.startsWith('npm ci')))
  })

  it('schedules the Windows x64 build for dispatch, main push, and release tags without running on PRs', () => {
    expect(enabled(release.jobs['windows-x64'].if, 'windows')).toBe(true)
    expect(enabled(release.jobs['windows-x64'].if, 'windows', 'pull_request')).toBe(false)
    expect(enabled(release.jobs['windows-x64'].if, 'windows', 'push', 'refs/heads/main')).toBe(true)
    expect(enabled(release.jobs['windows-x64'].if, 'windows', 'push', 'refs/tags/v1.0.0')).toBe(true)
  })

  it('retains complete tests, type checks and native client acceptance before packaging', () => {
    for (const name of nativeJobs) {
      const steps = release.jobs[name].steps
      const commands = steps.map(step => step.run || '').join('\n')
      expect(commands).toContain('vitest run --mode windows-parallel')
      expect(commands).toContain('vitest run --mode windows-serial')
      expect(commands).toContain('npm run typecheck')
      expect(commands).toContain('npm run build')
      expect(commands).toContain('node scripts/check-desktop-profile.cjs')
      expect(steps.some(step => step.run === 'npm ci')).toBe(true)
      for (const step of steps.filter(step => step.uses === 'actions/setup-node@v4')) {
        expect(step.with['node-version']).toBe(24)
      }
    }
  })

  it('keeps publication downstream of the successful Windows build and signing', () => {
    expect(release.jobs['sign-windows'].needs).toBe('windows-x64')
    for (const name of ['publish', 'publish-main', 'publish-prerelease']) {
      const windows = name === 'publish-main' ? 'windows-x64' : 'sign-windows'
      expect(release.jobs[name].needs).toEqual([windows])
      expect(release.jobs[name].if).not.toContain('macos-apple-silicon')
      expect(release.jobs[name].if).toContain(`needs.${windows}.result == 'success'`)
    }
  })

  it('uses moved verification scripts which actually exist', () => {
    for (const workflow of [release, ci]) for (const job of Object.values(workflow.jobs)) {
      for (const step of job.steps || []) for (const match of (step.run || '').matchAll(/\bnode (scripts\/[\w/.-]+\.(?:mjs|cjs))/g)) {
        expect(existsSync(match[1]), match[1]).toBe(true)
      }
    }
  })

  it('restores runtime and packaging caches before mutating package-lock.json and skips PR-duplicated tests on main pushes', () => {
    const steps = release.jobs['windows-x64'].steps
    const versionStep = steps.findIndex(step => step.run?.includes('next-release-version.mjs --apply'))
    const runtimeCache = steps.findIndex(step => step.name === 'Cache native Office and PPT build inputs')
    const packagingCache = steps.findIndex(step => step.name === 'Cache Windows packaging tools')
    expect(versionStep).toBeGreaterThan(0)
    expect(runtimeCache).toBeGreaterThanOrEqual(0)
    expect(packagingCache).toBeGreaterThanOrEqual(0)
    expect(runtimeCache).toBeLessThan(versionStep)
    expect(packagingCache).toBeLessThan(versionStep)
    expect(steps[packagingCache].with.path).toContain('~/.nuget/packages')
    expect(steps[packagingCache].with.path).toContain('~/AppData/Local/electron-builder/Cache')

    for (const stepName of [
      'Run Windows test suite (parallel then serial)',
      'Check recovery UI on native Windows at three display scales',
      'Check Windows titlebar layout and button clicks'
    ]) {
      const step = steps.find(item => item.name === stepName)
      expect(step?.if, stepName).toBeTruthy()
      expect(enabled(step.if, 'windows', 'push', 'refs/heads/main'), `${stepName} on main push`).toBe(false)
      expect(enabled(step.if, 'windows', 'push', 'refs/tags/v1.0.0'), `${stepName} on tag`).toBe(true)
      expect(enabled(step.if, 'windows', 'workflow_dispatch', 'refs/heads/main'), `${stepName} on dispatch`).toBe(true)
    }

    const smoke = steps.find(item => item.name === 'Smoke test packaged Windows Harness and real client')
    expect(enabled(smoke.if, 'windows', 'push', 'refs/heads/main')).toBe(true)

    const devUpload = steps.find(item => item.with?.name === 'windows-x64-dev')
    expect(devUpload?.with?.['retention-days']).toBe(1)
  })

  it('retains native client verification and does not permanently exclude Windows tests', () => {
    expect(readFileSync('.github/workflows/ci.yml', 'utf8')).toContain('node scripts/check-desktop-profile.cjs')
    expect(readFileSync('.github/workflows/release.yml', 'utf8')).toContain('dist-dev\\win-unpacked\\DSH Desktop Dev.exe')
    expect(WINDOWS_COMPLETE_EXCLUDES).toEqual([])
    const parallel = resolveVitestConfig('windows-parallel').test
    const serial = resolveVitestConfig('windows-serial').test
    expect(parallel.fileParallelism).toBe(true)
    expect(serial.fileParallelism).toBe(false)
    expect(serial.include).toEqual(WINDOWS_SERIAL_SUITES)
    for (const pattern of WINDOWS_SERIAL_SUITES) expect(parallel.exclude).toContain(pattern)
  })
})
