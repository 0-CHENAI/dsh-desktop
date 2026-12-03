import { desktopPlatformAdapter } from '../../shared/desktop-platform'

export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1_000
export const UPDATE_STARTUP_DELAY_MS = 15_000
export const UPDATE_STARTUP_JITTER_MS = 15_000
export const AUTO_INSTALL_ON_APP_QUIT = false

export function supportsAutoUpdates(
  isPackaged: boolean,
  platform: NodeJS.Platform,
  macOSInstallEligible = true
): boolean {
  if (!isPackaged || desktopPlatformAdapter(platform)?.officialUpdates !== true) return false
  return platform !== 'darwin' || macOSInstallEligible
}

export function shouldCheckAfterResume(lastCheckedAt: number, now = Date.now()): boolean {
  return now - lastCheckedAt >= UPDATE_CHECK_INTERVAL_MS
}
