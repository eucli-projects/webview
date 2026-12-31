import * as React from 'react'
import type { FolderGridMetrics } from './iconLayout'
import { getFolderGridColumnCount } from './layout'

export function useGridColumnCount(gridNode: HTMLDivElement | null, metrics: FolderGridMetrics): number {
  const [containerWidth, setContainerWidth] = React.useState(0)

  React.useLayoutEffect(() => {
    if (!gridNode) {
      setContainerWidth(0)
      return undefined
    }

    const updateWidth = () => setContainerWidth(prev => {
      const next = Math.max(0, gridNode.clientWidth)
      return prev === next ? prev : next
    })
    updateWidth()

    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', updateWidth)
      return () => window.removeEventListener('resize', updateWidth)
    }

    const observer = new ResizeObserver(updateWidth)
    observer.observe(gridNode)
    return () => observer.disconnect()
  }, [gridNode])

  return React.useMemo(() => getFolderGridColumnCount(containerWidth, metrics), [containerWidth, metrics])
}
