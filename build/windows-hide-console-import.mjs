import childProcess from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

/**
 * Set only after this preload creates a windowless console and restores stdio.
 */
export const HIDDEN_CONSOLE_ENV = 'DSH_DESKTOP_HIDDEN_CONSOLE'

const PATCHED_CHILD_PROCESS = Symbol.for('dshDesktop.windowsChildProcessHidePatched')

/**
 * Add the Windows no-console flag (CREATE_NO_WINDOW) without overriding an explicit choice.
 * Non-object primitive values are passed through unchanged so Node preserves ERR_INVALID_ARG_TYPE.
 * @template T
 * @param {T} options
 * @returns {T}
 */
export function applyWindowsHide(options) {
  if (options === undefined || options === null) {
    return /** @type {T} */ ({ windowsHide: true })
  }
  if (typeof options !== 'object') {
    return options
  }
  if (options.windowsHide !== undefined) {
    return options
  }
  return { ...options, windowsHide: true }
}

// Insert a default only in a valid options slot. Leave malformed arguments
// intact so Node can reject them before starting the executable.
function execFileArgsWithHide(callArgs) {
  const [file, args, options, ...tail] = callArgs
  if (typeof args === 'function') return [file, [], applyWindowsHide(), args]
  if (args != null && !Array.isArray(args)) {
    if (typeof args !== 'object') return callArgs
    return [file, applyWindowsHide(args), ...callArgs.slice(2)]
  }
  if (typeof options === 'function') return [file, args, applyWindowsHide(), options]
  if (options != null && (typeof options !== 'object' || Array.isArray(options))) return callArgs
  return [file, args ?? [], applyWindowsHide(options), ...tail]
}

/**
 * Intercept child_process methods so that console-subsystem binaries
 * (such as Codex's codex.exe, powershell.exe, or cmd.exe) spawned without explicit
 * windowsHide default to CREATE_NO_WINDOW on Windows, preventing console window flashing.
 *
 * @param {typeof childProcess} [cp]
 * @param {typeof syncBuiltinESMExports} [sync]
 */
export function enforceWindowsChildProcessHide(cp = childProcess, sync = syncBuiltinESMExports) {
  if (process.platform !== 'win32') return
  if (cp[PATCHED_CHILD_PROCESS] === true) return
  Object.defineProperty(cp, PATCHED_CHILD_PROCESS, { value: true, configurable: true })

  const originalSpawn = cp.spawn
  const originalSpawnSync = cp.spawnSync
  const originalExec = cp.exec
  const originalExecSync = cp.execSync
  const originalExecFile = cp.execFile
  const originalExecFileSync = cp.execFileSync
  const originalFork = cp.fork

  cp.spawn = function patchedSpawn(command, args, options) {
    if (Array.isArray(args)) {
      return originalSpawn.call(this, command, args, applyWindowsHide(options))
    }
    if (args == null) {
      return originalSpawn.call(this, command, [], applyWindowsHide(options))
    }
    return originalSpawn.call(this, command, [], applyWindowsHide(args))
  }

  cp.spawnSync = function patchedSpawnSync(command, args, options) {
    if (Array.isArray(args)) {
      return originalSpawnSync.call(this, command, args, applyWindowsHide(options))
    }
    if (args == null) {
      return originalSpawnSync.call(this, command, [], applyWindowsHide(options))
    }
    return originalSpawnSync.call(this, command, [], applyWindowsHide(args))
  }

  cp.exec = function patchedExec(command, options, callback) {
    if (typeof options === 'function') {
      return originalExec.call(this, command, applyWindowsHide(undefined), options)
    }
    return originalExec.call(this, command, applyWindowsHide(options), callback)
  }
  if (typeof originalExec[promisify.custom] === 'function') {
    const originalExecPromisified = originalExec[promisify.custom]
    Object.defineProperty(cp.exec, promisify.custom, {
      configurable: true,
      value: function patchedExecPromisified(command, options) {
        return originalExecPromisified.call(this, command, applyWindowsHide(options))
      }
    })
  }

  cp.execSync = function patchedExecSync(command, options) {
    return originalExecSync.call(this, command, applyWindowsHide(options))
  }

  cp.execFile = function patchedExecFile(...callArgs) {
    return originalExecFile.apply(this, execFileArgsWithHide(callArgs))
  }

  // Node's custom adapter preserves both output streams and the Promise's child handle.
  const promiseExecFile = originalExecFile[promisify.custom]
  if (typeof promiseExecFile === 'function') {
    Object.defineProperty(cp.execFile, promisify.custom, {
      value(...callArgs) {
        return promiseExecFile.apply(this, execFileArgsWithHide(callArgs))
      },
      configurable: true
    })
  }

  cp.execFileSync = function patchedExecFileSync(file, args, options) {
    if (Array.isArray(args)) {
      return originalExecFileSync.call(this, file, args, applyWindowsHide(options))
    }
    if (args == null) {
      return originalExecFileSync.call(this, file, [], applyWindowsHide(options))
    }
    return originalExecFileSync.call(this, file, [], applyWindowsHide(args))
  }

  cp.fork = function patchedFork(modulePath, args, options) {
    if (Array.isArray(args)) {
      return originalFork.call(this, modulePath, args, applyWindowsHide(options))
    }
    if (args == null) {
      return originalFork.call(this, modulePath, [], applyWindowsHide(options))
    }
    return originalFork.call(this, modulePath, [], applyWindowsHide(args))
  }

  if (typeof sync === 'function') {
    sync()
  }
}

// ALLOC_CONSOLE_OPTIONS contains a 32-bit mode, a Win32 BOOL and a WORD.
// NO_WINDOW creates a console session without creating a window to hide.
const ALLOC_CONSOLE_MODE_NO_WINDOW = 2
const ALLOC_CONSOLE_RESULT_NEW_CONSOLE = 1
const ALLOC_CONSOLE_RESULT_EXISTING_CONSOLE = 2

const STD_HANDLES = [0xFFFFFFF6, 0xFFFFFFF5, 0xFFFFFFF4]

/**
 * @param {{
 *   load?: (library: string) => { func: Function },
 *   env?: NodeJS.ProcessEnv,
 *   platform?: NodeJS.Platform,
 *   resourcesPath?: string
 * }} [options]
 * @returns {boolean} true when this preload created a windowless console.
 */
export function attachHiddenConsole(options = {}) {
  const platform = options.platform ?? process.platform
  if (platform !== 'win32') return false
  const env = options.env ?? process.env
  delete env[HIDDEN_CONSOLE_ENV]
  if (options.load === undefined) {
    enforceWindowsChildProcessHide()
  }

  try {
    const loadLibrary = options.load ?? resolveKoffiLoad(options.resourcesPath ?? process.resourcesPath)
    if (!allocateWindowlessConsole(loadLibrary('kernel32.dll'))) return false
    env[HIDDEN_CONSOLE_ENV] = '1'
    return true
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    process.stderr.write(`[windows-hide-console] windowless console initialization failed (${detail})\n`)
    return false
  }
}

/** @param {{ func: Function }} kernel32 */
function allocateWindowlessConsole(kernel32) {
  // Resolve every function before changing process state. Older Windows has no
  // AllocConsoleWithOptions export. Leave it console-less and keep windowsHide.
  const allocate = kernel32.func('AllocConsoleWithOptions', 'int32', ['const void *', 'void *'])
  const getStdHandle = kernel32.func('GetStdHandle', 'void *', ['uint32'])
  const setStdHandle = kernel32.func('SetStdHandle', 'int32', ['uint32', 'void *'])
  const freeConsole = kernel32.func('FreeConsole', 'int32', [])
  const previous = STD_HANDLES.map(id => getStdHandle(id))
  const options = Buffer.alloc(12)
  options.writeInt32LE(ALLOC_CONSOLE_MODE_NO_WINDOW, 0)
  const result = Buffer.alloc(4)
  let created = false
  try {
    const hr = allocate(options, result)
    if (hr !== 0) throw new Error(`AllocConsoleWithOptions HRESULT 0x${(hr >>> 0).toString(16)}`)
    const kind = result.readInt32LE(0)
    if (kind === ALLOC_CONSOLE_RESULT_EXISTING_CONSOLE) return false
    if (kind !== ALLOC_CONSOLE_RESULT_NEW_CONSOLE) throw new Error(`Unexpected allocation result ${kind}`)
    created = true
    return true
  } finally {
    const failed = restoreStdHandles(setStdHandle, previous)
    if (failed.length > 0) {
      const detachFailed = created && !freeConsole()
      // Detaching can affect the process handles. Reapply all originals.
      const retry = created ? restoreStdHandles(setStdHandle, previous) : failed
      throw new Error(`SetStdHandle failed for ${failed.join(', ')} (remaining: ${retry.length}; detach failed: ${detachFailed})`)
    }
  }
}

/**
 * @param {Function} setStdHandle
 * @param {unknown[]} handles
 */
function restoreStdHandles(setStdHandle, handles) {
  return STD_HANDLES.filter((id, index) => !setStdHandle(id, handles[index]))
}

/**
 * @param {string | undefined} resourcesPath
 * @returns {(library: string) => { func: Function }}
 */
function resolveKoffiLoad(resourcesPath) {
  const anchor = findKoffiAnchor(resourcesPath)
  return createRequire(anchor)('koffi').load
}

/**
 * Dev walks up from `build/` to the repository `node_modules`. Packaged builds
 * keep this file in `resources/` and dependencies in `resources/app.asar`.
 * @param {string | undefined} resourcesPath
 * @returns {string}
 */
function findKoffiAnchor(resourcesPath) {
  let dir = dirname(fileURLToPath(import.meta.url))
  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = join(dir, 'node_modules', 'koffi', 'package.json')
    if (existsSync(candidate)) return candidate
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  if (typeof resourcesPath === 'string' && resourcesPath.length > 0) {
    for (const root of ['app.asar', 'app']) {
      const candidate = join(resourcesPath, root, 'package.json')
      if (existsSync(candidate)) return candidate
    }
  }
  throw new Error('koffi was not found')
}

function loadedAsConsoleBootstrap() {
  const argv = process.execArgv
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? ''
    const next = argv[index + 1] ?? ''
    if (arg === '--import' && next.includes('windows-hide-console-import')) return true
    if (arg.startsWith('--import=') && arg.includes('windows-hide-console-import')) return true
  }
  return false
}

// `--import` evaluates this file before the entry. Unit tests import the
// module directly and must not mutate global child_process or attach a console.
if (loadedAsConsoleBootstrap()) {
  if (process.platform === 'win32') enforceWindowsChildProcessHide()
  attachHiddenConsole()
}
