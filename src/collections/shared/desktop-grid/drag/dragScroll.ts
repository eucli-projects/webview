const WHEEL_DELTA_LINE = 1
const WHEEL_DELTA_PAGE = 2

export function findScrollableParent(el: HTMLElement | null): HTMLElement | null {
  let current = el?.parentElement || null
  while (current) {
    const style = window.getComputedStyle(current)
    if (/(auto|scroll)/.test(style.overflowY)) return current
    current = current.parentElement
  }
  return null
}

export function wheelDeltaY(event: Pick<WheelEvent, 'deltaY' | 'deltaMode'>, pageHeight: number): number {
  if (event.deltaMode === WHEEL_DELTA_LINE) return event.deltaY * 16
  if (event.deltaMode === WHEEL_DELTA_PAGE) return event.deltaY * pageHeight
  return event.deltaY
}

export function scrollElementByWheel(scrollEl: HTMLElement | null, event: WheelEvent): boolean {
  if (!scrollEl) return false
  const previousTop = scrollEl.scrollTop
  scrollEl.scrollTop += wheelDeltaY(event, scrollEl.clientHeight)
  return scrollEl.scrollTop !== previousTop
}
