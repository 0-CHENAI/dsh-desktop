import childProcess from 'node:child_process'
import { promisify } from 'node:util'
import { describe, expect, it, vi } from 'vitest'
import {
  applyWindowsHide,
  attachHiddenConsole,
  enforceWindowsChildProcessHide,
  HIDDEN_CONSOLE_ENV
} from '../build/windows-hide-console-import.mjs'

const STD_HANDLES = [0xFFFFFFF6, 0xFFFFFFF5, 0xFFFFFFF4]

function nativeConsole({ hr = 0, result = 1, restoreFails = false, missing = false } = {}) {
  const originals = [410, 420, 430]
  const handles = [...originals]
  const calls: string[] = []
  let creationOptions: number[] | undefined
  let detached = false
  return {
    originals, handles, calls,
    get creationOptions() { return creationOptions },
    get detached() { return detached },
    load(library: string) {
      expect(library).toBe('kernel32.dll')
      const methods = {
        GetStdHandle: (id: number) => handles[STD_HANDLES.indexOf(id)],
        SetStdHandle(id: number, handle: number) {
          if (restoreFails && !detached && id === STD_HANDLES[1]) return 0
          handles[STD_HANDLES.indexOf(id)] = handle
          return 1
        },
        FreeConsole() {
          detached = true
          handles.fill(0)
          return 1
        },
        AllocConsoleWithOptions(options: Buffer, output: Buffer) {
          creationOptions = [options.readInt32LE(0), options.readInt32LE(4), options.readUInt16LE(8)]
          handles.fill(900)
          output.writeInt32LE(result)
          return hr
        }
      }
      return {
        func(name: string) {
          if (missing && name === 'AllocConsoleWithOptions') throw new Error('missing AllocConsoleWithOptions')
          const method = Object.entries(methods).find(([key]) => key === name)?.[1]
          if (!method) throw new Error(`unexpected native operation ${name}`)
          return (...args: unknown[]) => {
            calls.push(name)
            return Reflect.apply(method, undefined, args)
          }
        }
      }
    }
  }
}

describe('windows hidden console bootstrap', () => {
  it('creates a console without a window and restores all original standard handles', () => {
    const native = nativeConsole()
    const env: NodeJS.ProcessEnv = {}
    expect(attachHiddenConsole({ load: native.load, env, platform: 'win32' })).toBe(true)
    expect(native.creationOptions).toEqual([2, 0, 0])
    expect(native.handles).toEqual(native.originals)
    expect(native.detached).toBe(false)
    expect(env[HIDDEN_CONSOLE_ENV]).toBe('1')
  })

  it('does not claim or detach an existing console', () => {
    const native = nativeConsole({ result: 2 })
    const env = { [HIDDEN_CONSOLE_ENV]: '1' }
    expect(attachHiddenConsole({ load: native.load, env, platform: 'win32' })).toBe(false)
    expect(native.handles).toEqual(native.originals)
    expect(native.detached).toBe(false)
    expect(env[HIDDEN_CONSOLE_ENV]).toBeUndefined()
  })

  it.each([
    { options: { hr: -2147024891 }, diagnostic: 'HRESULT 0x80070005' },
    { options: { result: 0 }, diagnostic: 'Unexpected allocation result 0' },
    { options: { missing: true }, diagnostic: 'missing AllocConsoleWithOptions' },
    { options: { restoreFails: true }, diagnostic: 'SetStdHandle failed' }
  ])('leaves the marker unset and preserves handles after $diagnostic', ({ options, diagnostic }) => {
    const native = nativeConsole(options)
    const env = { [HIDDEN_CONSOLE_ENV]: '1' }
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    try {
      expect(attachHiddenConsole({ load: native.load, env, platform: 'win32' })).toBe(false)
      expect(native.handles).toEqual(native.originals)
      expect(native.detached).toBe(options.restoreFails === true)
      if (options.missing) expect(native.calls).toEqual([])
      expect(env[HIDDEN_CONSOLE_ENV]).toBeUndefined()
      expect(write).toHaveBeenCalledWith(expect.stringContaining(diagnostic))
    } finally {
      write.mockRestore()
    }
  })

  it('leaves the environment and native handles alone off Windows', () => {
    const native = nativeConsole()
    const env = { [HIDDEN_CONSOLE_ENV]: 'unchanged' }
    expect(attachHiddenConsole({ load: native.load, env, platform: 'darwin' })).toBe(false)
    expect(native.calls).toEqual([])
    expect(env[HIDDEN_CONSOLE_ENV]).toBe('unchanged')
  })
})

describe('applyWindowsHide', () => {
  it('adds windowsHide true when undefined', () => {
    expect(applyWindowsHide(undefined)).toEqual({ windowsHide: true })
    expect(applyWindowsHide({})).toEqual({ windowsHide: true })
    expect(applyWindowsHide({ cwd: 'dir' })).toEqual({ cwd: 'dir', windowsHide: true })
  })

  it('preserves explicit windowsHide value', () => {
    expect(applyWindowsHide({ windowsHide: false })).toEqual({ windowsHide: false })
    expect(applyWindowsHide({ windowsHide: true })).toEqual({ windowsHide: true })
  })

  it('passes non-object primitive options through unchanged so Node validates argument types', () => {
    expect(applyWindowsHide('invalid' as unknown)).toBe('invalid')
    expect(applyWindowsHide(42 as unknown)).toBe(42)
    expect(applyWindowsHide(true as unknown)).toBe(true)
    expect(applyWindowsHide(null as unknown)).toEqual({ windowsHide: true })
  })
})

describe('enforceWindowsChildProcessHide', () => {
  it('does not mutate global node:child_process on normal module import', () => {
    const marker = Symbol.for('dshDesktop.windowsChildProcessHidePatched')
    expect((childProcess as unknown as Record<symbol, unknown>)[marker]).toBeUndefined()
  })

  it('is idempotent across repeated calls and preserves primitive option errors', () => {
    const originalPlatform = process.platform
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    try {
      const execWithCustom = Object.assign(vi.fn(), { [promisify.custom]: vi.fn() })
      const execFileWithCustom = Object.assign(vi.fn(), { [promisify.custom]: vi.fn() })
      const cp = {
        spawn: vi.fn((_cmd, _args, opts) => {
          if (opts !== undefined && typeof opts !== 'object') throw Object.assign(new TypeError('ERR_INVALID_ARG_TYPE'), { code: 'ERR_INVALID_ARG_TYPE' })
          return {}
        }),
        spawnSync: vi.fn(),
        exec: execWithCustom,
        execSync: vi.fn(),
        execFile: execFileWithCustom,
        execFileSync: vi.fn(),
        fork: vi.fn()
      } as any
      const sync = vi.fn()
      enforceWindowsChildProcessHide(cp, sync)
      const snapshot = {
        spawn: cp.spawn,
        spawnSync: cp.spawnSync,
        exec: cp.exec,
        execCustom: cp.exec[promisify.custom],
        execSync: cp.execSync,
        execFile: cp.execFile,
        execFileCustom: cp.execFile[promisify.custom],
        execFileSync: cp.execFileSync,
        fork: cp.fork
      }
      enforceWindowsChildProcessHide(cp, sync)
      expect(sync).toHaveBeenCalledTimes(1)
      expect(cp.spawn).toBe(snapshot.spawn)
      expect(cp.spawnSync).toBe(snapshot.spawnSync)
      expect(cp.exec).toBe(snapshot.exec)
      expect(cp.exec[promisify.custom]).toBe(snapshot.execCustom)
      expect(cp.execSync).toBe(snapshot.execSync)
      expect(cp.execFile).toBe(snapshot.execFile)
      expect(cp.execFile[promisify.custom]).toBe(snapshot.execFileCustom)
      expect(cp.execFileSync).toBe(snapshot.execFileSync)
      expect(cp.fork).toBe(snapshot.fork)
      expect(() => cp.spawn('tool.exe', [], 'bad-options')).toThrow(/ERR_INVALID_ARG_TYPE/)
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    }
  })

  it('defaults execFile callback overloads without dropping callbacks or explicit options', () => {
    const record = vi.fn()
    const cp = { ...childProcess, execFile: new Proxy(childProcess.execFile, { apply: record }) }
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')
    if (!platform) throw new Error('process.platform is missing')
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    try {
      enforceWindowsChildProcessHide(cp, () => {})
    } finally {
      Object.defineProperty(process, 'platform', platform)
    }
    const callback = vi.fn()
    const options = { windowsHide: false, cwd: 'dir' }
    cp.execFile('tool.exe', callback)
    cp.execFile('tool.exe', options, callback)
    cp.execFile('tool.exe', ['arg'], callback)
    cp.execFile('tool.exe', ['arg'], options, callback)
    expect(record.mock.calls.map(call => call[2])).toEqual([
      ['tool.exe', [], { windowsHide: true }, callback],
      ['tool.exe', options, callback],
      ['tool.exe', ['arg'], { windowsHide: true }, callback],
      ['tool.exe', ['arg'], options, callback]
    ])
  })

  it('preserves promisified execFile output, child handles and failure diagnostics', async () => {
    const cp = { ...childProcess }
    const originalPlatform = process.platform
    try {
      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
      enforceWindowsChildProcessHide(cp, () => {})
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    }

    const run = promisify(cp.execFile)
    // Both overload families must reject malformed inputs before attempting a spawn.
    const invalidCalls = [['bad-argv'], [[], 'bad-options'], [[], []]]
    for (const args of invalidCalls) {
      const executable = 'dsh-invalid-arguments-must-not-spawn'
      expect(() => Reflect.apply(cp.execFile, cp, [executable, ...args, () => {}]))
        .toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
      await expect(async () => Reflect.apply(run, cp, [executable, ...args]))
        .rejects.toMatchObject({ code: 'ERR_INVALID_ARG_TYPE' })
    }

    const result = run(process.execPath, ['-e', 'console.log(JSON.stringify({ pages: 2 })); console.error("diagnostic")'])
    const { stdout, stderr } = await result
    expect(JSON.parse(stdout)).toEqual({ pages: 2 })
    expect(stderr.trim()).toBe('diagnostic')
    expect(result.child.pid).toBeGreaterThan(0)

    await expect(run(process.execPath, ['-e', 'process.stdout.write("partial"); process.stderr.write("failed"); process.exitCode = 7']))
      .rejects.toMatchObject({ code: 7, stdout: 'partial', stderr: 'failed' })
  })

  it('patches childProcess methods to inject windowsHide on Windows', () => {
    let capturedOptions: unknown
    const fakeCp = {
      spawn: vi.fn((_cmd, _args, opts) => { capturedOptions = opts; return {} }),
      spawnSync: vi.fn(),
      exec: vi.fn(),
      execSync: vi.fn(),
      execFile: vi.fn(),
      execFileSync: vi.fn(),
      fork: vi.fn()
    } as any

    const originalPlatform = process.platform
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    try {
      enforceWindowsChildProcessHide(fakeCp, () => {})
      fakeCp.spawn('codex.exe', ['--version'])
      expect(capturedOptions).toEqual({ windowsHide: true })

      fakeCp.spawn('codex.exe', ['--version'], { windowsHide: false })
      expect(capturedOptions).toEqual({ windowsHide: false })

      const cb = vi.fn()
      const execFileCalls: unknown[][] = []
      const realExecFileCp = {
        ...fakeCp,
        execFile: vi.fn((...callArgs: unknown[]) => { execFileCalls.push(callArgs); return {} })
      } as any
      enforceWindowsChildProcessHide(realExecFileCp, () => {})

      realExecFileCp.execFile('tool.exe', cb)
      realExecFileCp.execFile('tool.exe', { cwd: 'work' }, cb)
      realExecFileCp.execFile('tool.exe', { cwd: 'work', windowsHide: false }, cb)
      realExecFileCp.execFile('tool.exe', ['--flag'], cb)
      realExecFileCp.execFile('tool.exe', ['--flag'], { cwd: 'work' }, cb)
      realExecFileCp.execFile('tool.exe', undefined, { cwd: 'work' }, cb)
      expect(execFileCalls).toEqual([
        ['tool.exe', [], { windowsHide: true }, cb],
        ['tool.exe', { cwd: 'work', windowsHide: true }, cb],
        ['tool.exe', { cwd: 'work', windowsHide: false }, cb],
        ['tool.exe', ['--flag'], { windowsHide: true }, cb],
        ['tool.exe', ['--flag'], { cwd: 'work', windowsHide: true }, cb],
        ['tool.exe', [], { cwd: 'work', windowsHide: true }, cb]
      ])

      const promisifiedExecCalls: unknown[][] = []
      const promisifiedExecFileCalls: unknown[][] = []
      const customExec = Object.assign(vi.fn(), {
        [promisify.custom]: vi.fn((...callArgs: unknown[]) => {
          promisifiedExecCalls.push(callArgs)
          const p = Promise.resolve({ stdout: 'out', stderr: 'err' }) as Promise<{ stdout: string; stderr: string }> & { child: object }
          p.child = { pid: 101 }
          return p
        })
      })
      const customExecFile = Object.assign(vi.fn(), {
        [promisify.custom]: vi.fn((...callArgs: unknown[]) => {
          promisifiedExecFileCalls.push(callArgs)
          const p = Promise.resolve({ stdout: 'out', stderr: 'err' }) as Promise<{ stdout: string; stderr: string }> & { child: object }
          p.child = { pid: 202 }
          return p
        })
      })
      const customCp = { ...fakeCp, exec: customExec, execFile: customExecFile } as any
      enforceWindowsChildProcessHide(customCp, () => {})

      const execAsync = promisify(customCp.exec)
      const execPromise = execAsync('echo hi') as Promise<{ stdout: string; stderr: string }> & { child?: { pid: number } }
      expect(execPromise.child).toEqual({ pid: 101 })
      expect(promisifiedExecCalls).toEqual([['echo hi', { windowsHide: true }]])

      const execFileAsync = promisify(customCp.execFile)
      const efPromise1 = execFileAsync('tool.exe') as Promise<{ stdout: string; stderr: string }> & { child?: { pid: number } }
      expect(efPromise1.child).toEqual({ pid: 202 })
      execFileAsync('tool.exe', { cwd: 'work' })
      execFileAsync('tool.exe', ['--flag'])
      execFileAsync('tool.exe', ['--flag'], { cwd: 'work', windowsHide: false })
      expect(promisifiedExecFileCalls).toEqual([
        ['tool.exe', [], { windowsHide: true }],
        ['tool.exe', { cwd: 'work', windowsHide: true }],
        ['tool.exe', ['--flag'], { windowsHide: true }],
        ['tool.exe', ['--flag'], { cwd: 'work', windowsHide: false }]
      ])

      const nullArgCalls: Record<string, unknown[][]> = { spawn: [], spawnSync: [], execFileSync: [], fork: [] }
      const nullArgCp = {
        ...fakeCp,
        spawn: vi.fn((...a: unknown[]) => { nullArgCalls.spawn!.push(a); return {} }),
        spawnSync: vi.fn((...a: unknown[]) => { nullArgCalls.spawnSync!.push(a); return {} }),
        execFileSync: vi.fn((...a: unknown[]) => { nullArgCalls.execFileSync!.push(a); return '' }),
        fork: vi.fn((...a: unknown[]) => { nullArgCalls.fork!.push(a); return {} })
      } as any
      enforceWindowsChildProcessHide(nullArgCp, () => {})

      nullArgCp.spawn('tool.exe', undefined, { cwd: 'work' })
      nullArgCp.spawnSync('tool.exe', undefined, { encoding: 'utf8' })
      nullArgCp.execFileSync('tool.exe', undefined, { encoding: 'utf8' })
      nullArgCp.fork('worker.js', undefined, { silent: true })
      expect(nullArgCalls).toEqual({
        spawn: [['tool.exe', [], { cwd: 'work', windowsHide: true }]],
        spawnSync: [['tool.exe', [], { encoding: 'utf8', windowsHide: true }]],
        execFileSync: [['tool.exe', [], { encoding: 'utf8', windowsHide: true }]],
        fork: [['worker.js', [], { silent: true, windowsHide: true }]]
      })
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    }
  })
})
