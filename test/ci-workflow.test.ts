import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const projectRoot = path.resolve(import.meta.dirname, '..')

describe('pull request CI', () => {
  it('runs test, typecheck, build, and packaged smoke in one Windows job on PRs to main and test', async () => {
    const workflow = (
      await readFile(path.join(projectRoot, '.github', 'workflows', 'ci.yml'), 'utf8')
    ).replace(/\r\n/g, '\n')

    expect(workflow).toMatch(/^name: CI$/m)
    expect(workflow).toContain('pull_request:')
    expect(workflow).toMatch(
      /pull_request:\n(?:[ \t]+[^\n]+\n)*?[ \t]+branches:\n(?:[ \t]+-[ \t]+\S+\n)*?[ \t]+- main\n(?:[ \t]+-[ \t]+\S+\n)*?[ \t]+- test\n/
    )
    const config = parse(workflow) as {
      on: { push?: { branches?: string[] } }
      jobs: Record<string, { name: string; 'runs-on': string }>
    }
    // Avoid duplicating release.yml's full run when merging to main.
    expect(config.on.push?.branches).toEqual(['test'])
    // Consolidate check + native smoke into one Windows job matching Protect main's required check name.
    expect(Object.keys(config.jobs)).toEqual(['check'])
    expect(config.jobs.check?.name).toBe('Test and typecheck')
    expect(config.jobs.check?.['runs-on']).toBe('windows-latest')
    expect(workflow).toContain('npm ci')
    expect(workflow).toContain('vitest run --mode windows-parallel')
    expect(workflow).toContain('vitest run --mode windows-serial')
    expect(workflow).toContain('npm run typecheck')
    expect(workflow).toContain('npm run build')
    expect(workflow).toContain('node scripts/check-desktop-profile.cjs')
    expect(workflow).not.toContain('electron-builder')
  })
})


it('does not schedule GitHub-hosted macOS runners in CI or release workflows', async () => {
  for (const file of ['ci.yml', 'release.yml', 'ppt-font-layout.yml', 'chat-handoff.yml']) {
    const source = await readFile(path.join(projectRoot, '.github/workflows', file), 'utf8')
    expect(source, file).not.toMatch(/\bmacos-15(?:-intel)?\b/)
  }
})

it('builds once per native job while retaining two-phase tests and target gates', async () => {
  for (const file of ['ci.yml', 'release.yml']) {
    const workflow = parse(await readFile(path.join(projectRoot, '.github/workflows', file), 'utf8'))
    const jobs = file === 'ci.yml' ? ['check'] : ['windows-x64']
    for (const name of jobs) {
      const steps = workflow.jobs[name].steps as { run?: string; uses?: string; with?: { path?: string } }[]
      const runs = steps.map(step => step.run || '')
      expect(runs.filter(run => run.includes('npm run build'))).toHaveLength(1)
      expect(runs.some(run => /npm test|npm run package:/.test(run))).toBe(false)
      expect(steps.some(step => step.uses === 'actions/cache@v4' && step.with?.path?.includes('.build/office-downloads'))).toBe(true)
      const vitestIndex = runs.findIndex(
        run => run.includes('vitest run --mode windows-parallel') && run.includes('vitest run --mode windows-serial')
      )
      expect(vitestIndex).toBeGreaterThanOrEqual(0)
      expect(runs.indexOf('npm run typecheck')).toBeGreaterThanOrEqual(0)
      expect(runs.indexOf('npm run typecheck')).toBeLessThan(runs.indexOf('npm run build'))
      expect(runs.indexOf('npm run build')).toBeLessThan(vitestIndex)
      expect(runs.some(run => run.includes('verify-target.mjs'))).toBe(true)
      if (file === 'release.yml') {
        expect(runs.some(run => run.includes('electron-builder'))).toBe(true)
      }
    }
  }
})

it('keeps release packaging off pull requests and never interrupts active releases', async () => {
  const workflow = parse(await readFile(path.join(projectRoot, '.github/workflows/release.yml'), 'utf8'))
  expect(workflow.on.pull_request).toBeUndefined()
  expect(workflow.concurrency['cancel-in-progress']).toBe(false)
  expect(workflow.concurrency.group).toBe('desktop-release-${{ github.ref }}')
})

it('keeps specialized diagnostic workflows manual-only so PRs stay on one Windows runner', async () => {
  for (const file of ['chat-handoff.yml', 'ppt-font-layout.yml', 'windows-diagnostics.yml']) {
    const workflow = parse(await readFile(path.join(projectRoot, '.github/workflows', file), 'utf8'))
    expect(Object.keys(workflow.on), file).toEqual(['workflow_dispatch'])
  }
})
