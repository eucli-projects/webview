import { useMemo, type CSSProperties, type MouseEvent as ReactMouseEvent } from 'react'
import { useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import type { BrowserPageInfo } from '../browserPages'
import { ICON_PATH, Icon, PageMark } from './BrowserBarIcons'

export function SortablePageRow(props: {
  page: BrowserPageInfo
  active: boolean
  draggable: boolean
  dataDir: string | null
  onPointerStart: () => void
  onActivate: (label: string) => void
  onClose: (label: string, event: ReactMouseEvent) => void
}) {
  const { page, active, draggable, dataDir, onPointerStart, onActivate, onClose } = props
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: page.label, disabled: !draggable })

  // 下拉面板仅支持纵向排序，锁定水平位移避免左右晃动或溢出。
  const verticalTransform = transform ? { ...transform, x: 0 } : null
  const style = useMemo<CSSProperties>(
    () => ({
      transform: CSS.Transform.toString(verticalTransform),
      transition,
      zIndex: isDragging ? 3 : undefined,
    }),
    [isDragging, transition, verticalTransform],
  )

  return (
    <div
      ref={setNodeRef}
      role="none"
      style={style}
      className={`browser-bar-page-item${active ? ' browser-bar-page-item-active' : ''}${draggable ? ' browser-bar-page-item-draggable' : ''}${isDragging ? ' browser-bar-page-item-dragging' : ''}`}
    >
      <button
        ref={setActivatorNodeRef}
        type="button"
        className="browser-bar-page-main"
        title={draggable ? `${page.name}（拖动可调整顺序）` : page.name}
        {...(draggable ? attributes : {})}
        {...(draggable ? listeners : {})}
        role="menuitem"
        onPointerDown={event => {
          onPointerStart()
          if (draggable) {
            listeners?.onPointerDown?.(event)
          }
        }}
        onClick={() => onActivate(page.label)}
      >
        {draggable ? (
          <span className="browser-bar-page-drag-grip" aria-hidden="true">
            <Icon d={ICON_PATH.dragHandle} size={13} />
          </span>
        ) : null}
        <PageMark icon={page.icon} dataDir={dataDir} />
        <span className="browser-bar-page-name">{page.name}</span>
      </button>
      <button
        type="button"
        className="browser-bar-page-close"
        aria-label={`关闭 ${page.name}`}
        title="关闭页面"
        onPointerDown={event => event.stopPropagation()}
        onClick={event => onClose(page.label, event)}
      >
        <Icon d={ICON_PATH.close} size={14} />
      </button>
    </div>
  )
}
