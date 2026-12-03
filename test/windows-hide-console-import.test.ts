import childProcess from 'node:child_process'
import { promisify } from 'node:util'
import { describe, expect, it, vi } from 'vitest'
import {
  applyWindowsHide,
  attachHiddenConsole,
  enforceWindowsChildProcessHide,
  HIDDEN_CONSOLE_ENV
} from '../build/windows-hide-console-import.mjs'

interface NativeCall {
  library: string
  name: string
  args: unknown[]
}

type NativeResult = boolean | number | null

const STD_INPUT_HANDLE = 0xFFFFFFF6
const STD_OUTPUT_HANDLE = 0xFFFFFFF5
const STD_ERROR_HANDLE = 0xFFFFFFF4

function fakeLoad(handlers: Record<string, NativeResult | ((call: number) => NativeResult)>, calls: NativeCall[]) {
  return (library: string) => ({
    func(name: string) {
      return (...args: unknown[]) => {
        calls.push({ library, name, args })
        const handler = handlers[name]
        const call = calls.filter(entry => entry.name === name).length
        if (typeof handler === 'function') return handler(call)
        if (handler === undefined) return true
        return handler
      }
    }
  })
}

function names(calls: NativeCall[]) {
  return calls.map(call => `${call.library}:${call.name}`)
}

describe('windows hidden console bootstrap', () => {
  it('allocates a hidden console and puts the original standard handles back', () => {
    const calls: NativeCall[] = []
    const env: NodeJS.ProcessEnv = {}
    expect(attachHiddenConsole({ load: fakeLoad({ AllocConsole: true, GetConsoleWindow: 7 }, calls), env, platform: 'win32' })).toBe(true)
    expect(env[HIDDEN_CONSOLE_ENV]).toBe('1')
    expect(names(calls)).toEqual([
      'kernel32.dll:GetStdHandle',
      'kernel32.dll:GetStdHandle',
      'kernel32.dll:GetStdHandle',
      'kernel32.dll:AllocConsole',
      'kernel32.dll:GetConsoleWindow',
      'user32.dll:ShowWindow',
      'kernel32.dll:SetStdHandle',
      'kernel32.dll:SetStdHandle',
      'kernel32.dll:SetStdHandle'
    ])
    expect(calls[0]?.args).toEqual([STD_INPUT_HANDLE])
    expect(calls[1]?.args).toEqual([STD_OUTPUT_HANDLE])
    expect(calls[2]?.args).toEqual([STD_ERROR_HANDLE])
    expect(calls[5]?.args).toEqual([7, 0])
    expect(calls[6]?.args).toEqual([STD_INPUT_HANDLE, true])
    expect(calls[7]?.args).toEqual([STD_OUTPUT_HANDLE, true])
    expect(calls[8]?.args).toEqual([STD_ERROR_HANDLE, true])
    expect(calls.some(call => call.name === 'AttachConsole')).toBe(false)
  })

  it('skips ShowWindow when the new console has no window', () => {
    const calls: NativeCall[] = []
    const env: NodeJS.ProcessEnv = {}
    expect(attachHiddenConsole({
      load: fakeLoad({ AllocConsole: true, GetConsoleWindow: null }, calls),
      env,
      platform: 'win32'
    })).toBe(true)
    expect(env[HIDDEN_CONSOLE_ENV]).toBe('1')
    expect(names(calls)).toEqual([
      'kernel32.dll:GetStdHandle',
      'kernel32.dll:GetStdHandle',
      'kernel32.dll:GetStdHandle',
      'kernel32.dll:AllocConsole',
      'kernel32.dll:GetConsoleWindow',
      'kernel32.dll:SetStdHandle',
      'kernel32.dll:SetStdHandle',
      'kernel32.dll:SetStdHandle'
    ])
  })

  it('restores standard handles when AllocConsole fails', () => {
    const calls: NativeCall[] = []
    const env: NodeJS.ProcessEnv = {}
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    expect(attachHiddenConsole({
      load: fakeLoad({ AllocConsole: false }, calls),
      env,
      platform: 'win32'
    })).toBe(false)
    expect(env[HIDDEN_CONSOLE_ENV]).toBeUndefined()
    expect(names(calls)).toEqual([
      'kernel32.dll:GetStdHandle',
      'kernel32.dll:GetStdHandle',
      'kernel32.dll:GetStdHandle',
      'kernel32.dll:AllocConsole',
      'kernel32.dll:SetStdHandle',
      'kernel32.dll:SetStdHandle',
      'kernel32.dll:SetStdHandle'
    ])
    expect(write).toHaveBeenCalledWith(expect.stringContaining('AllocConsole returned false'))
    write.mockRestore()
  })

  it('swallows a loader failure', () => {
    const env: NodeJS.ProcessEnv = {}
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    expect(attachHiddenConsole({
      load: () => { throw new Error('koffi missing') },
      env,
      platform: 'win32'
    })).toBe(false)
    expect(env[HIDDEN_CONSOLE_ENV]).toBeUndefined()
    expect(write).toHaveBeenCalledWith(expect.stringContaining('koffi missing'))
    write.mockRestore()
  })

  it('does nothing off Windows', () => {
    const env: NodeJS.ProcessEnv = {}
    expect(attachHiddenConsole({
      load: () => { throw new Error('should not load') },
      env,
      platform: 'darwin'
    })).toBe(false)
    expect(env[HIDDEN_CONSOLE_ENV]).toBeUndefined()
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
        ['tool.exe', [], { cwd: 'work', windowsHide: true }, cb],
        ['tool.exe', [], { cwd: 'work', windowsHide: false }, cb],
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
        ['tool.exe', [], { cwd: 'work', windowsHide: true }],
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
