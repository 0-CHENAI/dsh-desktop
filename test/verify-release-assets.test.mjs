import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { stringify } from 'yaml'
import { describe, expect, it } from 'vitest'
import { verifyReleaseAssets } from '../scripts/verify/verify-release-assets.mjs'

const minimumBytes = { dmg: 1, zip: 1, exe: 1, blockmap: 1, yml: 1 }

async function digest(content) {
  return createHash('sha512').update(content).digest('base64')
}

async function writeFixture(root, name, content) {
  await writeFile(path.join(root, name), content)
  return { url: name, size: content.length, sha512: await digest(content) }
}

async function createWindowsFixture(root) {
  const windows = await writeFixture(root, 'dsh-desktop-windows-x64-setup.exe', Buffer.from('MZ-win'))
  await Promise.all([
    writeFile(path.join(root, 'dsh-desktop-windows-x64-setup.exe.blockmap'), 'blockmap'),
    writeFile(path.join(root, 'latest.yml'), stringify({ version: '1.2.3', files: [windows] }))
  ])
}

async function createAllPlatformFixture(root) {
  await createWindowsFixture(root)
  const armZip = await writeFixture(root, 'dsh-desktop-mac-arm64.zip', Buffer.from('PK-arm'))
  await Promise.all([
    writeFile(path.join(root, 'dsh-desktop-mac-arm64.dmg'), Buffer.concat([Buffer.alloc(512), Buffer.from('koly')])),
    writeFile(path.join(root, 'dsh-desktop-mac-arm64.zip.blockmap'), 'blockmap'),
    writeFile(path.join(root, 'latest-mac.yml'), stringify({ version: '1.2.3', files: [armZip] }))
  ])
}

describe('release asset verification', () => {
  it('accepts complete Windows-only assets by default when update metadata matches', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'dsh-release-assets-'))
    try {
      await createWindowsFixture(root)
      await expect(verifyReleaseAssets(root, '1.2.3', { minimumBytes })).resolves.toBeUndefined()
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('rejects an unexpectedly small Windows installer before publication', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'dsh-release-assets-'))
    try {
      await createWindowsFixture(root)
      await expect(verifyReleaseAssets(root, '1.2.3')).rejects.toThrow('unexpectedly small')
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('rejects a missing Windows release asset by default', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'dsh-release-assets-'))
    try {
      await createWindowsFixture(root)
      await rm(path.join(root, 'dsh-desktop-windows-x64-setup.exe.blockmap'))
      await expect(
        verifyReleaseAssets(root, '1.2.3', { minimumBytes })
      ).rejects.toThrow('Missing required release asset: dsh-desktop-windows-x64-setup.exe.blockmap')
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('verifies macOS assets when platform=all is explicitly requested', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'dsh-release-assets-'))
    try {
      await createAllPlatformFixture(root)
      await expect(verifyReleaseAssets(root, '1.2.3', { minimumBytes, platform: 'all' })).resolves.toBeUndefined()
      await rm(path.join(root, 'dsh-desktop-mac-arm64.dmg'))
      await expect(
        verifyReleaseAssets(root, '1.2.3', { minimumBytes, platform: 'all' })
      ).rejects.toThrow('Missing required release asset: dsh-desktop-mac-arm64.dmg')
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('rejects an installer whose file signature is invalid', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'dsh-release-assets-'))
    try {
      await createWindowsFixture(root)
      await writeFile(path.join(root, 'dsh-desktop-windows-x64-setup.exe'), 'not-an-exe')
      await expect(
        verifyReleaseAssets(root, '1.2.3', { minimumBytes })
      ).rejects.toThrow('is not a PE executable')
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('rejects update metadata whose digest or size does not match the package', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'dsh-release-assets-'))
    try {
      await createWindowsFixture(root)
      await writeFile(
        path.join(root, 'latest.yml'),
        stringify({
          version: '1.2.3',
          files: [
            {
              url: 'dsh-desktop-windows-x64-setup.exe',
              size: 6,
              sha512: 'wrong-digest'
            }
          ]
        })
      )
      await expect(
        verifyReleaseAssets(root, '1.2.3', { minimumBytes })
      ).rejects.toThrow('latest.yml checksum or size does not match')
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })
})
