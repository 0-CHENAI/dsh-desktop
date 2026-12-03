import { createRequire } from 'node:module'
import { describe, expect, it, vi } from 'vitest'
import { watchWorkbenchNoticePriority } from '../src/preload/workbench-notice-priority'

type TestDom = { window: Window & typeof globalThis }
const { JSDOM } = createRequire(import.meta.url)('jsdom') as { JSDOM: new (html: string) => TestDom }

function createDom(html: string, initiallyHidden = false) {
  const dom = new JSDOM(html)
  let hidden = initiallyHidden
  Object.defineProperty(dom.window.document, 'hidden', {
    configurable: true,
    get: () => hidden
  })
  Object.defineProperty(dom.window.document, 'visibilityState', {
    configurable: true,
    get: () => (hidden ? 'hidden' : 'visible')
  })

  let nextFrameId = 1
  const pendingFrames = new Map<number, FrameRequestCallback>()
  const requestAnimationFrame = vi.fn((callback: FrameRequestCallback) => {
    const id = nextFrameId++
    pendingFrames.set(id, callback)
    return id
  })
  const cancelAnimationFrame = vi.fn((id: number) => {
    pendingFrames.delete(id)
  })
  dom.window.requestAnimationFrame = requestAnimationFrame
  dom.window.cancelAnimationFrame = cancelAnimationFrame

  const flushMutationsAndFrames = async (): Promise<void> => {
    await Promise.resolve()
    const callbacks = [...pendingFrames.values()]
    pendingFrames.clear()
    for (const callback of callbacks) callback(0)
  }

  const setHidden = (nextHidden: boolean): void => {
    hidden = nextHidden
    dom.window.document.dispatchEvent(new dom.window.Event('visibilitychange'))
  }

  return {
    dom,
    pendingFrames,
    requestAnimationFrame,
    cancelAnimationFrame,
    flushMutationsAndFrames,
    setHidden
  }
}

describe('workbench notice priority lifecycle', () => {
  it('finds existing notices, tracks marker changes in animation frames and stops on disposal', async () => {
    const { dom, pendingFrames, cancelAnimationFrame, flushMutationsAndFrames } = createDom('<aside data-dsh-workbench-notice></aside>')
    try {
      const changed = vi.fn()
      const stop = watchWorkbenchNoticePriority(dom.window.document, changed)
      expect(changed).toHaveBeenLastCalledWith(true)
      const notice = dom.window.document.querySelector('aside')
      notice?.removeAttribute('data-dsh-workbench-notice')
      await Promise.resolve()
      expect(changed).toHaveBeenCalledTimes(1)
      expect(pendingFrames.size).toBe(1)
      await flushMutationsAndFrames()
      expect(changed).toHaveBeenLastCalledWith(false)
      notice?.setAttribute('data-dsh-workbench-notice', '')
      await flushMutationsAndFrames()
      expect(changed).toHaveBeenLastCalledWith(true)

      notice?.removeAttribute('data-dsh-workbench-notice')
      await Promise.resolve()
      expect(pendingFrames.size).toBe(1)
      stop()
      expect(cancelAnimationFrame).toHaveBeenCalledTimes(1)
      expect(pendingFrames.size).toBe(0)
      changed.mockClear()
      notice?.remove()
      await flushMutationsAndFrames()
      expect(changed).not.toHaveBeenCalled()
    } finally {
      dom.window.close()
    }
  })

  it('batches multiple mutations into a single animation frame and ignores unrelated streaming content', async () => {
    const { dom, requestAnimationFrame, flushMutationsAndFrames } = createDom('<main></main>')
    try {
      const changed = vi.fn()
      const stop = watchWorkbenchNoticePriority(dom.window.document, changed)
      const main = dom.window.document.querySelector('main')
      const wrapper = dom.window.document.createElement('div')
      wrapper.innerHTML = '<aside data-dsh-workbench-notice></aside>'
      const extra = dom.window.document.createElement('span')
      dom.window.document.body.appendChild(wrapper)
      main?.appendChild(extra)
      main?.append('streamed token')
      await Promise.resolve()
      expect(requestAnimationFrame).toHaveBeenCalledTimes(1)
      expect(changed).toHaveBeenCalledTimes(1)
      await flushMutationsAndFrames()
      expect(changed.mock.calls).toEqual([[false], [true]])

      main?.append('more streamed text')
      await Promise.resolve()
      expect(requestAnimationFrame).toHaveBeenCalledTimes(1)
      await flushMutationsAndFrames()
      expect(changed).toHaveBeenCalledTimes(2)

      // Adding and removing a notice within the same frame produces no spurious flip.
      wrapper.remove()
      await flushMutationsAndFrames()
      expect(changed).toHaveBeenLastCalledWith(false)
      const transient = dom.window.document.createElement('aside')
      transient.setAttribute('data-dsh-workbench-notice', '')
      dom.window.document.body.appendChild(transient)
      transient.remove()
      await flushMutationsAndFrames()
      expect(changed).toHaveBeenCalledTimes(3)
      stop()
    } finally {
      dom.window.close()
    }
  })

  it('suspends observation while hidden, cancels pending frames and reconciles when visible again', async () => {
    const { dom, pendingFrames, requestAnimationFrame, cancelAnimationFrame, flushMutationsAndFrames, setHidden } = createDom('<main></main>')
    try {
      const changed = vi.fn()
      const stop = watchWorkbenchNoticePriority(dom.window.document, changed)
      expect(changed.mock.calls).toEqual([[false]])

      // Queue a frame, then hide before it runs: pending frame must be cancelled.
      const pendingNotice = dom.window.document.createElement('aside')
      pendingNotice.setAttribute('data-dsh-workbench-notice', '')
      dom.window.document.body.appendChild(pendingNotice)
      await Promise.resolve()
      expect(requestAnimationFrame).toHaveBeenCalledTimes(1)
      expect(pendingFrames.size).toBe(1)

      setHidden(true)
      expect(cancelAnimationFrame).toHaveBeenCalledTimes(1)
      expect(pendingFrames.size).toBe(0)
      expect(changed).toHaveBeenCalledTimes(1)

      // Mutations while hidden must not schedule frames or notify.
      const hiddenAdded = dom.window.document.createElement('div')
      hiddenAdded.innerHTML = '<aside data-dsh-workbench-notice></aside>'
      dom.window.document.body.appendChild(hiddenAdded)
      pendingNotice.remove()
      await Promise.resolve()
      expect(requestAnimationFrame).toHaveBeenCalledTimes(1)
      expect(changed).toHaveBeenCalledTimes(1)

      // Returning visible reconciles markers immediately and resumes observation.
      setHidden(false)
      expect(changed.mock.calls).toEqual([[false], [true]])

      hiddenAdded.remove()
      await flushMutationsAndFrames()
      expect(changed.mock.calls).toEqual([[false], [true], [false]])

      // Disposal removes visibilitychange listener.
      stop()
      changed.mockClear()
      setHidden(true)
      const afterDispose = dom.window.document.createElement('aside')
      afterDispose.setAttribute('data-dsh-workbench-notice', '')
      dom.window.document.body.appendChild(afterDispose)
      setHidden(false)
      await flushMutationsAndFrames()
      expect(changed).not.toHaveBeenCalled()
    } finally {
      dom.window.close()
    }
  })

  it('does not observe while initially hidden and reconciles once visible', async () => {
    const { dom, requestAnimationFrame, setHidden } = createDom('<main></main>', true)
    try {
      const changed = vi.fn()
      const stop = watchWorkbenchNoticePriority(dom.window.document, changed)
      expect(changed.mock.calls).toEqual([[false]])

      const notice = dom.window.document.createElement('aside')
      notice.setAttribute('data-dsh-workbench-notice', '')
      dom.window.document.body.appendChild(notice)
      await Promise.resolve()
      expect(requestAnimationFrame).not.toHaveBeenCalled()
      expect(changed).toHaveBeenCalledTimes(1)

      setHidden(false)
      expect(changed.mock.calls).toEqual([[false], [true]])
      stop()
    } finally {
      dom.window.close()
    }
  })
})
