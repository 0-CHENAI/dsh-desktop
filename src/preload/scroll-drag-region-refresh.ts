const DRAG_ATTRIBUTE = 'data-window-drag'
const RECALL_ATTRIBUTE = 'data-window-drag-recall'
const MAX_SCAN_DEPTH = 3
const MAX_CHILDREN_PER_LEVEL = 8
const MAX_VISITED_NODES = 32

type FrameHandle = number

interface FrameTarget {
  hasAttribute(name: string): boolean
  setAttribute(name: string, value: string): void
  removeAttribute(name: string): void
  readonly children?: ArrayLike<FrameTarget>
  isConnected?: boolean
}

interface RefreshDocument {
  addEventListener(type: 'scroll', listener: (event: Event) => void, capture: true): void
  removeEventListener(type: 'scroll', listener: (event: Event) => void, capture: true): void
}

/**
 * Chromium keeps a sticky `-webkit-app-region` box in scroll coordinates.
 * After the row sticks, its viewport box no longer changes, so the harness
 * recall (ResizeObserver plus a bounding-rect compare) does not run, and the
 * native region scrolls away from the painted header. A window resize rebuilds
 * every region. Toggling the official recall attribute on the drag row itself
 * does the same rebuild once scrolling settles.
 */
export function installScrollDragRegionRefresh(
  document: RefreshDocument,
  scheduleFrame: (callback: () => void) => FrameHandle = requestAnimationFrame,
  cancelFrame: (handle: FrameHandle) => void = cancelAnimationFrame
): () => void {
  let outerFrame: FrameHandle | undefined
  let innerFrame: FrameHandle | undefined
  let clearFrame: FrameHandle | undefined
  const pendingScrollers = new Set<FrameTarget>()
  let activeBatch: FrameTarget[] = []

  const clearActiveBatch = (): void => {
    if (clearFrame !== undefined) {
      cancelFrame(clearFrame)
      clearFrame = undefined
    }
    for (const element of activeBatch) element.removeAttribute(RECALL_ATTRIBUTE)
    activeBatch = []
  }

  const recall = (): void => {
    innerFrame = undefined
    const scrollers = [...pendingScrollers]
    pendingScrollers.clear()
    const batch = new Set<FrameTarget>()
    for (const scroller of scrollers) {
      if (scroller.isConnected === false) continue
      for (const host of boundedDragHosts(scroller)) {
        if (host.isConnected !== false) batch.add(host)
      }
    }
    if (batch.size === 0) return
    clearActiveBatch()
    activeBatch = [...batch]
    for (const element of activeBatch) element.setAttribute(RECALL_ATTRIBUTE, '')
    clearFrame = scheduleFrame(() => {
      clearFrame = undefined
      const toClear = activeBatch
      activeBatch = []
      for (const element of toClear) element.removeAttribute(RECALL_ATTRIBUTE)
    })
  }

  const onScroll = (event: Event): void => {
    const scroller = asFrameTarget(event.target)
    if (scroller === undefined) return
    pendingScrollers.add(scroller)
    if (outerFrame !== undefined) cancelFrame(outerFrame)
    if (innerFrame !== undefined) cancelFrame(innerFrame)
    innerFrame = undefined
    outerFrame = scheduleFrame(() => {
      outerFrame = undefined
      innerFrame = scheduleFrame(recall)
    })
  }

  document.addEventListener('scroll', onScroll, true)
  return () => {
    document.removeEventListener('scroll', onScroll, true)
    if (outerFrame !== undefined) cancelFrame(outerFrame)
    if (innerFrame !== undefined) cancelFrame(innerFrame)
    outerFrame = undefined
    innerFrame = undefined
    pendingScrollers.clear()
    clearActiveBatch()
  }
}

/**
 * Sticky drag headers live at the top of their scrolling shell, never deep
 * inside a long conversation list. Bound discovery with a shallow breadth-first
 * walk so scroll refresh cost stays O(1) regardless of conversation length.
 */
function boundedDragHosts(scroller: FrameTarget): FrameTarget[] {
  const hosts: FrameTarget[] = []
  const queue: Array<{ node: FrameTarget; depth: number }> = [{ node: scroller, depth: 0 }]
  let cursor = 0
  while (cursor < queue.length && cursor < MAX_VISITED_NODES) {
    const current = queue[cursor]
    cursor += 1
    if (current === undefined) break
    if (current.node.hasAttribute(DRAG_ATTRIBUTE)) {
      hosts.push(current.node)
      continue
    }
    if (current.depth >= MAX_SCAN_DEPTH) continue
    const children = current.node.children
    if (children === undefined) continue
    const limit = Math.min(children.length, MAX_CHILDREN_PER_LEVEL)
    for (let index = 0; index < limit && queue.length < MAX_VISITED_NODES; index += 1) {
      const child = children[index]
      if (child !== undefined) queue.push({ node: child, depth: current.depth + 1 })
    }
  }
  return hosts
}

function asFrameTarget(value: EventTarget | null): FrameTarget | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const target = value as Partial<FrameTarget>
  if (
    typeof target.hasAttribute !== 'function'
    || typeof target.setAttribute !== 'function'
    || typeof target.removeAttribute !== 'function'
  ) return undefined
  return target as FrameTarget
}
