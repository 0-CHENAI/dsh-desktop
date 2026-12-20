import { expect, it } from 'vitest'
import { temporaryDesktopHost } from './helpers/desktop-host'

it('boots the full desktop profile and serves authenticated PPT RPC with Harness 0.3.0-rc.2', async () => {
  const runtime = await temporaryDesktopHost()
  try {
    const ready = await runtime.host.start()
    const url = new URL(ready.url)
    expect(url.hostname).toBe('127.0.0.1')
    expect((await fetch(url, { redirect: 'manual' })).status).toBe(401)
    const cookie = await runtime.host.readyCookie()
    expect(cookie).not.toBe('')
    expect((await fetch(url, { headers: { cookie }, redirect: 'manual' })).status).toBe(200)
    const endpoint = new URL('/dsh-ppt/state', url)
    expect((await fetch(endpoint, { method: 'POST' })).status).toBe(401)
    const response = await fetch(endpoint, {
      method: 'POST', headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ type: 'client-request', rpcId: 'upgrade-ppt', method: 'state', payload: { sessionId: 'upgrade-test' } })
    })
    expect(response.status).toBe(200)
    expect((await response.json()).result.ok).toBe(true)
  } finally { await runtime.close() }
}, 120_000)
