const NOTICE_SELECTOR = '[data-dsh-workbench-notice]'
const OBSERVE_OPTIONS: MutationObserverInit = {
  childList: true,
  subtree: true,
  attributes: true,
  attributeFilter: ['data-dsh-workbench-notice']
}

/**
 * Observe workbench notice marker membership batched into one animation frame
 * and suspended while the window is hidden.
 */
export function watchWorkbenchNoticePriority(document: Document, onChange: (active: boolean) => void): () => void {
  const root = document.body
  const view = document.defaultView
  const Observer = view?.MutationObserver
  if (!root || !view || !Observer) return () => {}

  // JSDOM without `pretendToBeVisual` defaults to `visibilityState: 'prerender'` with `hidden: true`.
  const isHidden = (): boolean => {
    const state: string = document.visibilityState
    return state === 'hidden' || (state !== 'prerender' && document.hidden === true)
  }
  const notices = new Set<Element>(root.querySelectorAll(NOTICE_SELECTOR))
  const pendingAdded = new Set<Element>()
  const pendingAttributes = new Set<Element>()
  let checkRemovals = false
  let active = notices.size > 0
  let observing = false
  let disposed = false
  let frame: number | undefined
  let frameUsesTimeout = false

  const emit = (next: boolean): void => {
    if (next === active) return
    active = next
    onChange(next)
  }

  const clearPending = (): void => {
    pendingAdded.clear()
    pendingAttributes.clear()
    checkRemovals = false
  }

  const cancelPendingFrame = (): void => {
    if (frame === undefined) return
    const id = frame
    frame = undefined
    if (frameUsesTimeout) view.clearTimeout(id)
    else view.cancelAnimationFrame(id)
  }

  const flushPending = (): void => {
    frame = undefined
    if (disposed || isHidden()) {
      clearPending()
      return
    }
    for (const element of pendingAttributes) {
      if (root.contains(element) && element.matches(NOTICE_SELECTOR)) notices.add(element)
      else notices.delete(element)
    }
    for (const element of pendingAdded) {
      if (!root.contains(element)) continue
      if (element.matches(NOTICE_SELECTOR)) notices.add(element)
      for (const notice of element.querySelectorAll(NOTICE_SELECTOR)) notices.add(notice)
    }
    const shouldCheckRemovals = checkRemovals
    clearPending()
    if (shouldCheckRemovals || notices.size > 0) {
      for (const notice of notices) if (!root.contains(notice)) notices.delete(notice)
    }
    emit(notices.size > 0)
  }

  const scheduleFlush = (): void => {
    if (disposed || frame !== undefined || isHidden()) return
    if (typeof view.requestAnimationFrame === 'function' && typeof view.cancelAnimationFrame === 'function') {
      frameUsesTimeout = false
      frame = view.requestAnimationFrame(flushPending)
    } else {
      frameUsesTimeout = true
      frame = view.setTimeout(flushPending, 0)
    }
  }

  const reconcile = (): void => {
    cancelPendingFrame()
    clearPending()
    notices.clear()
    for (const notice of root.querySelectorAll(NOTICE_SELECTOR)) notices.add(notice)
    emit(notices.size > 0)
  }

  const observer = new Observer(records => {
    if (disposed || isHidden()) return
    for (const record of records) {
      if (record.type === 'attributes') {
        if (record.target.nodeType === 1) pendingAttributes.add(record.target as Element)
        continue
      }
      if (record.removedNodes.length > 0 && notices.size > 0) checkRemovals = true
      for (const node of record.addedNodes) {
        if (node.nodeType === 1) pendingAdded.add(node as Element)
      }
    }
    if (pendingAdded.size > 0 || pendingAttributes.size > 0 || checkRemovals) scheduleFlush()
  })

  const startObserving = (): void => {
    if (disposed || observing) return
    observer.observe(root, OBSERVE_OPTIONS)
    observing = true
  }

  const stopObserving = (): void => {
    if (!observing) return
    observer.disconnect()
    observing = false
  }

  const onVisibilityChange = (): void => {
    if (disposed) return
    if (isHidden()) {
      stopObserving()
      cancelPendingFrame()
      clearPending()
      return
    }
    startObserving()
    reconcile()
  }

  onChange(active)
  document.addEventListener('visibilitychange', onVisibilityChange)
  if (!isHidden()) startObserving()

  return () => {
    if (disposed) return
    disposed = true
    cancelPendingFrame()
    stopObserving()
    document.removeEventListener('visibilitychange', onVisibilityChange)
    clearPending()
    notices.clear()
  }
}
