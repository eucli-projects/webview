import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import {
  BROWSER_DOWNLOADS_UPDATED_EVENT,
  computeAggregateProgress,
  downloadButtonLabel,
  downloadPanelHeightFor,
  normalizeDownloadsPayload,
  type BrowserDownloadItem,
  type BrowserDownloadsPayload,
} from './browserDownloads'
import {
  BROWSER_PAGES_UPDATED_EVENT,
  adjacentBrowserPageLabel,
  reorderBrowserPages,
  type BrowserPageInfo,
  type BrowserPagesPayload,
} from './browserPages'
import { ICON_PATH, Icon, PageMark } from './browserBar/BrowserBarIcons'
import { DownloadsPanel } from './browserBar/DownloadsPanel'
import { SortablePageRow } from './browserBar/SortablePageRow'
import { buildShortcutFromEvent, isEditableTarget } from './keyboard'
import { WEBVIEW_SETTINGS_UPDATED_EVENT, type WebviewSettings, type WebviewVideoSpeedPreset } from './webviewSettings'

type SpeedCycleItem = {
  key: string
  label: string
  rate: number
}

type BarPanel = 'none' | 'pages' | 'downloads'

const PAGE_ITEM_HEIGHT = 36
const PAGE_MENU_PADDING = 12
const PAGE_MENU_MAX_VISIBLE = 8

export default function BrowserBarApp() {
  const [busy, setBusy] = useState(false)
  const [pinned, setPinned] = useState(false)
  const [webview, setWebview] = useState<WebviewSettings | null>(null)
  const [currentRate, setCurrentRate] = useState<number>(1)
  const [speedOpen, setSpeedOpen] = useState(false)
  const [speedIndex, setSpeedIndex] = useState<number>(0)
  const [pages, setPages] = useState<BrowserPageInfo[]>([])
  const [activeLabel, setActiveLabel] = useState<string | null>(null)
  const [activePanel, setActivePanel] = useState<BarPanel>('none')
  const [downloads, setDownloads] = useState<BrowserDownloadItem[]>([])
  const [activeDownloadCount, setActiveDownloadCount] = useState(0)
  const [hasUnreadDownload, setHasUnreadDownload] = useState(false)
  const [downloadNotice, setDownloadNotice] = useState<string | null>(null)
  const [dataDir, setDataDir] = useState<string | null>(null)
  const currentRateRef = useRef(1)
  const defaultRateRef = useRef(1)
  const activeLabelRef = useRef<string | null>(null)
  const activePanelRef = useRef<BarPanel>('none')
  const seenDownloadIdRef = useRef<string | null>(null)
  const pageRateRestoredRef = useRef(false)
  const switcherButtonRef = useRef<HTMLButtonElement | null>(null)
  const downloadButtonRef = useRef<HTMLButtonElement | null>(null)
  const suppressActivateClickRef = useRef(false)
  const toggleRef = useRef<{ activeKey: string | null; prevRate: number | null }>({ activeKey: null, prevRate: null })
  const pageSortSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
  const pageMenuOpen = activePanel === 'pages'
  const downloadMenuOpen = activePanel === 'downloads'
  activePanelRef.current = activePanel

  useEffect(() => {
    void invoke<boolean>('browser_stack_get_pinned')
      .then(v => setPinned(Boolean(v)))
      .catch(() => {})
  }, [])

  useEffect(() => {
    currentRateRef.current = currentRate
  }, [currentRate])

  useEffect(() => {
    let cancelled = false
    void invoke<{ dataDir?: string }>('data_dir_status')
      .then(status => {
        if (!cancelled) setDataDir(status?.dataDir ?? null)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  const applyPayload = useCallback((payload: BrowserPagesPayload | null | undefined, forceRate = false) => {
    const nextPages = Array.isArray(payload?.pages) ? payload.pages : []
    const nextActive = payload?.activeLabel ?? null
    setPages(nextPages)
    setActiveLabel(nextActive)
    // 切换页面或强制刷新时，用该页记录还原倍速显示；同页事件不打断正在进行的调整。
    if (forceRate || activeLabelRef.current !== nextActive) {
      activeLabelRef.current = nextActive
      const active = nextPages.find(page => page.label === nextActive)
      if (active && Number.isFinite(active.rate)) {
        setCurrentRate(active.rate as number)
        pageRateRestoredRef.current = true
      }
    }
  }, [])

  const applyDownloads = useCallback((payload: Partial<BrowserDownloadsPayload> | null | undefined, initial = false) => {
    const normalized = normalizeDownloadsPayload(payload)
    setDownloads(normalized.items)
    setActiveDownloadCount(normalized.activeCount)
    const latestFinished = normalized.items.find(
      item => item.status === 'completed' || item.status === 'failed',
    )?.id ?? null
    if (initial || activePanelRef.current === 'downloads') {
      seenDownloadIdRef.current = latestFinished
      if (activePanelRef.current === 'downloads') setHasUnreadDownload(false)
      return
    }
    if (latestFinished && latestFinished !== seenDownloadIdRef.current) {
      seenDownloadIdRef.current = latestFinished
      setHasUnreadDownload(true)
    }
  }, [])

  useEffect(() => {
    let unlistenPages: UnlistenFn | null = null
    let unlistenDownloads: UnlistenFn | null = null
    let cancelled = false

    void invoke<BrowserPagesPayload>('browser_stack_pages')
      .then(payload => {
        if (!cancelled) applyPayload(payload)
      })
      .catch(() => {})
    void listen<BrowserPagesPayload>(BROWSER_PAGES_UPDATED_EVENT, event => applyPayload(event.payload))
      .then(nextUnlisten => {
        if (cancelled) nextUnlisten()
        else unlistenPages = nextUnlisten
      })
      .catch(() => {})

    void invoke<BrowserDownloadsPayload>('browser_downloads_list')
      .then(payload => {
        if (!cancelled) applyDownloads(payload, true)
      })
      .catch(() => {})
    void listen<BrowserDownloadsPayload>(BROWSER_DOWNLOADS_UPDATED_EVENT, event => applyDownloads(event.payload, false))
      .then(nextUnlisten => {
        if (cancelled) nextUnlisten()
        else unlistenDownloads = nextUnlisten
      })
      .catch(() => {})

    return () => {
      cancelled = true
      unlistenPages?.()
      unlistenDownloads?.()
    }
  }, [applyDownloads, applyPayload])

  useEffect(() => {
    if (!activeLabelRef.current) return
    void invoke('browser_stack_set_active_rate', { rate: currentRate }).catch(() => {})
  }, [currentRate])

  useEffect(() => {
    toggleRef.current.activeKey = null
    toggleRef.current.prevRate = null
  }, [activeLabel])

  useEffect(() => {
    let unlisten: UnlistenFn | null = null

    void (async () => {
      const wv = await invoke<WebviewSettings>('get_webview_settings').catch(() => null)
      if (wv) {
        setWebview(wv)
        const dr = Number.isFinite(wv.video.defaultRate) ? wv.video.defaultRate : 1
        defaultRateRef.current = dr
        // 页面记录的倍速优先（bar 重建等场景下不被默认值覆盖）。
        if (!pageRateRestoredRef.current) setCurrentRate(dr)
      }

      unlisten = await listen<WebviewSettings>(WEBVIEW_SETTINGS_UPDATED_EVENT, event => {
        const payload = (event as any)?.payload as WebviewSettings | undefined
        if (!payload) return
        setWebview(payload)
        toggleRef.current.activeKey = null
        toggleRef.current.prevRate = null
        defaultRateRef.current = Number.isFinite(payload.video.defaultRate) ? payload.video.defaultRate : 1
        // 设置变更后页面已按各自记录恢复速率，以页面记录为准刷新显示。
        void invoke<BrowserPagesPayload>('browser_stack_pages')
          .then(pagePayload => applyPayload(pagePayload, true))
          .catch(() => {})
      })
    })()

    return () => {
      if (unlisten) unlisten()
    }
  }, [])

  const presetByShortcut = useMemo(() => {
    const list = webview?.video.presets || []
    const map = new Map<string, WebviewVideoSpeedPreset>()
    for (const p of list) {
      if (!p?.shortcut) continue
      map.set(p.shortcut, p)
    }
    return map
  }, [webview])

  const speedItems: SpeedCycleItem[] = useMemo(() => {
    if (!webview) return []
    const items: SpeedCycleItem[] = []
    const dr = Number.isFinite(webview.video.defaultRate) ? webview.video.defaultRate : 1
    items.push({ key: 'default', label: `默认（${dr}x）`, rate: dr })

    for (let i = 0; i < (webview.video.presets || []).length; i++) {
      const p = webview.video.presets[i]
      if (!p) continue
      const label = (p.label || `${p.rate}x`).trim() || `${p.rate}x`
      items.push({ key: `preset:${i}`, label, rate: p.rate })
    }

    return items.filter(it => Number.isFinite(it.rate))
  }, [webview])

  const findSpeedIndex = useCallback(
    (rate: number) => {
      const eps = 0.001
      for (let i = 0; i < speedItems.length; i++) {
        if (Math.abs(speedItems[i].rate - rate) < eps) return i
      }
      return -1
    },
    [speedItems],
  )

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return
      if (isEditableTarget(e.target)) return
      const shot = buildShortcutFromEvent(e)
      if (!shot) return
      const p = presetByShortcut.get(shot)
      if (!p) return

      e.preventDefault()
      e.stopPropagation()
      ;(e as any).stopImmediatePropagation?.()

      const toggle = toggleRef.current
      if (toggle.activeKey === shot) {
        const back = Number.isFinite(toggle.prevRate ?? NaN) ? (toggle.prevRate as number) : defaultRateRef.current
        toggle.activeKey = null
        toggle.prevRate = null
        void invoke('browser_video_toggle_preset', { shortcut: shot, rate: p.rate }).catch(() => {})
        setCurrentRate(back)
      } else {
        toggle.activeKey = shot
        toggle.prevRate = currentRateRef.current
        void invoke('browser_video_toggle_preset', { shortcut: shot, rate: p.rate }).catch(() => {})
        setCurrentRate(p.rate)
      }
    }

    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [presetByShortcut])

  const call = useCallback(
    async (cmd: string) => {
      if (busy) return
      try {
        setBusy(true)
        await invoke(cmd)
      } finally {
        setBusy(false)
      }
    },
    [busy],
  )

  const runBarCommand = useCallback(
    (cmd: string) => {
      setActivePanel('none')
      setSpeedOpen(false)
      void call(cmd)
    },
    [call],
  )

  const togglePinned = useCallback(async () => {
    if (busy) return
    try {
      setBusy(true)
      const next = await invoke<boolean>('browser_stack_toggle_pinned')
      setPinned(Boolean(next))
    } finally {
      setBusy(false)
    }
  }, [busy])

  const speedLabel = `${(Number.isFinite(currentRate) ? currentRate : 1).toFixed(2).replace(/\.00$/, '')}x`

  useEffect(() => {
    if (!speedOpen) return
    const idx = findSpeedIndex(currentRateRef.current)
    setSpeedIndex(idx >= 0 ? idx : 0)
  }, [speedOpen, findSpeedIndex])

  const activePage = useMemo(
    () => pages.find(page => page.label === activeLabel) ?? null,
    [pages, activeLabel],
  )

  const panelHeightFor = useCallback((count: number) => {
    const visible = Math.max(1, Math.min(count, PAGE_MENU_MAX_VISIBLE))
    return visible * PAGE_ITEM_HEIGHT + PAGE_MENU_PADDING
  }, [])

  // 面板开合的唯一驱动：状态变化 → 通知 Rust 调整顶部栏窗口高度。
  useEffect(() => {
    const pagesVisible = activePanel === 'pages' && pages.length > 0
    const downloadsVisible = activePanel === 'downloads'
    const open = pagesVisible || downloadsVisible
    const panelHeight = pagesVisible
      ? panelHeightFor(pages.length)
      : downloadsVisible
        ? downloadPanelHeightFor(downloads.length, Boolean(downloadNotice))
        : 0
    void invoke('browser_stack_set_bar_panel', { open, panelHeight }).catch(() => {})
  }, [activePanel, downloadNotice, downloads.length, pages.length, panelHeightFor])

  useEffect(() => {
    const onBlur = () => setActivePanel('none')
    window.addEventListener('blur', onBlur)
    return () => window.removeEventListener('blur', onBlur)
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (activePanel !== 'none') {
        event.preventDefault()
        const closingPanel = activePanel
        setActivePanel('none')
        if (closingPanel === 'pages') switcherButtonRef.current?.focus()
        else downloadButtonRef.current?.focus()
      }
      setSpeedOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activePanel])

  const refreshPages = useCallback(() => {
    void invoke<BrowserPagesPayload>('browser_stack_pages').then(applyPayload).catch(() => {})
  }, [applyPayload])

  const refreshDownloads = useCallback(() => {
    void invoke<BrowserDownloadsPayload>('browser_downloads_list')
      .then(payload => applyDownloads(payload, false))
      .catch(() => {})
  }, [applyDownloads])

  const togglePageMenu = useCallback(() => {
    if (pageMenuOpen) {
      setActivePanel('none')
      return
    }
    setSpeedOpen(false)
    void invoke<BrowserPagesPayload>('browser_stack_pages')
      .then(payload => {
        applyPayload(payload)
        setActivePanel('pages')
      })
      .catch(() => setActivePanel('pages'))
  }, [pageMenuOpen, applyPayload])

  const toggleDownloadMenu = useCallback(() => {
    if (downloadMenuOpen) {
      setActivePanel('none')
      return
    }
    setSpeedOpen(false)
    setDownloadNotice(null)
    setHasUnreadDownload(false)
    void invoke<BrowserDownloadsPayload>('browser_downloads_list')
      .then(payload => {
        applyDownloads(payload, true)
        setActivePanel('downloads')
      })
      .catch(() => setActivePanel('downloads'))
  }, [downloadMenuOpen, applyDownloads])

  const openDownloadFile = useCallback(
    async (id: string) => {
      setDownloadNotice(null)
      try {
        await invoke('browser_download_open_file', { id })
        setActivePanel('none')
      } catch (e) {
        setDownloadNotice(String(e || '打开文件失败'))
        refreshDownloads()
      }
    },
    [refreshDownloads],
  )

  const revealDownloadFile = useCallback(
    async (id: string) => {
      setDownloadNotice(null)
      try {
        await invoke('browser_download_reveal_file', { id })
        setActivePanel('none')
      } catch (e) {
        setDownloadNotice(String(e || '打开资源管理器失败'))
        refreshDownloads()
      }
    },
    [refreshDownloads],
  )

  const openDownloadFolder = useCallback(async () => {
    setDownloadNotice(null)
    try {
      await invoke('open_browser_download_dir')
      setActivePanel('none')
    } catch (e) {
      setDownloadNotice(String(e || '打开下载目录失败'))
    }
  }, [])

  const removeDownloadItem = useCallback(
    async (id: string) => {
      setDownloadNotice(null)
      try {
        const payload = await invoke<BrowserDownloadsPayload>('browser_download_remove', { id })
        applyDownloads(payload, true)
      } catch (e) {
        setDownloadNotice(String(e || '移除记录失败'))
      }
    },
    [applyDownloads],
  )

  const pauseDownloadItem = useCallback(async (id: string) => {
    setDownloadNotice(null)
    try {
      await invoke('browser_download_pause', { id })
    } catch (e) {
      setDownloadNotice(String(e || '暂停下载失败'))
    }
  }, [])

  const resumeDownloadItem = useCallback(async (id: string) => {
    setDownloadNotice(null)
    try {
      await invoke('browser_download_resume', { id })
    } catch (e) {
      setDownloadNotice(String(e || '继续下载失败'))
    }
  }, [])

  const cancelDownloadItem = useCallback(
    async (id: string) => {
      setDownloadNotice(null)
      try {
        await invoke('browser_download_cancel', { id })
      } catch (e) {
        setDownloadNotice(String(e || '取消下载失败'))
      }
    },
    [],
  )

  const clearDownloadHistory = useCallback(async () => {
    setDownloadNotice(null)
    try {
      const payload = await invoke<BrowserDownloadsPayload>('browser_downloads_clear')
      applyDownloads(payload, true)
    } catch (e) {
      setDownloadNotice(String(e || '清空记录失败'))
    }
  }, [applyDownloads])

  const activatePage = useCallback(
    (label: string) => {
      if (suppressActivateClickRef.current) {
        suppressActivateClickRef.current = false
        return
      }
      setActivePanel('none')
      void invoke('browser_stack_activate_page', { label }).catch(refreshPages)
    },
    [refreshPages],
  )

  const handlePageDragStart = useCallback(() => {
    suppressActivateClickRef.current = true
  }, [])

  const handlePageDragEnd = useCallback(
    (event: DragEndEvent) => {
      const activeId = String(event.active.id || '').trim()
      const overId = String(event.over?.id || '').trim()
      const nextPages = reorderBrowserPages(pages, activeId, overId)
      if (!nextPages) return
      setPages(nextPages)
      void invoke('browser_stack_reorder_pages', {
        labels: nextPages.map(page => page.label),
      }).catch(refreshPages)
    },
    [pages, refreshPages],
  )

  const closePage = useCallback(
    (label: string, event: ReactMouseEvent) => {
      event.stopPropagation()
      void invoke('browser_stack_close_page', { label }).catch(refreshPages)
    },
    [refreshPages],
  )

  const switchPage = useCallback(
    (delta: number) => {
      const nextLabel = adjacentBrowserPageLabel(pages, activeLabel, delta)
      if (!nextLabel) return
      setActivePanel('none')
      void invoke('browser_stack_activate_page', { label: nextLabel }).catch(refreshPages)
    },
    [activeLabel, pages, refreshPages],
  )

  const pageLabels = useMemo(() => pages.map(page => page.label), [pages])

  const aggregateDownloadPercent = useMemo(
    () => computeAggregateProgress(downloads),
    [downloads],
  )
  const pausedDownloadCount = useMemo(
    () => downloads.filter(item => item.status === 'paused').length,
    [downloads],
  )

  return (
    <div
      className="browser-bar-root"
      onPointerDown={e => {
        if (e.button !== 0) return
        void getCurrentWindow().startDragging().catch(() => {})
      }}
    >
      <div className="browser-bar-row">
        <div className="browser-bar-controls" onPointerDown={e => e.stopPropagation()}>
          <button
            type="button"
            className="browser-bar-switcher-btn browser-bar-home-btn"
            aria-label="回主窗口"
            title="回主窗口"
            onClick={() => runBarCommand('browser_stack_return_to_main')}
          >
            <Icon d={ICON_PATH.home} size={16} />
            <span className="browser-bar-switcher-name">主页</span>
          </button>
          <button type="button" className="browser-bar-btn" aria-label="后退" title="后退" onClick={() => runBarCommand('browser_go_back')}>
            <Icon d={ICON_PATH.back} />
          </button>
          <button type="button" className="browser-bar-btn" aria-label="前进" title="前进" onClick={() => runBarCommand('browser_go_forward')}>
            <Icon d={ICON_PATH.forward} />
          </button>
          <button
            type="button"
            className="browser-bar-btn"
            aria-label={`倍速 ${speedLabel}`}
            title={`倍速 ${speedLabel}`}
            onClick={() => {
              if (!speedOpen) setActivePanel('none')
              setSpeedOpen(v => !v)
            }}
            disabled={!webview}
          >
            <Icon d={ICON_PATH.speed} />
          </button>

          {speedOpen ? (
            <div className="browser-bar-speed-menu" onPointerDown={e => e.stopPropagation()}>
              <button
                type="button"
                className="browser-bar-btn"
                aria-label="上一个倍速预设"
                title="上一个倍速预设"
                disabled={!speedItems.length}
                onClick={() => {
                  if (!speedItems.length) return
                  const next = (speedIndex - 1 + speedItems.length) % speedItems.length
                  setSpeedIndex(next)
                  toggleRef.current.activeKey = null
                  toggleRef.current.prevRate = null
                  const item = speedItems[next]
                  void invoke('browser_video_set_rate', { rate: item.rate }).catch(() => {})
                  setCurrentRate(item.rate)
                }}
              >
                <Icon d={ICON_PATH.chevronLeft} />
              </button>

              <div className="browser-bar-speed-label">
                <div className="browser-bar-speed-label-main">{speedItems[speedIndex]?.label || `当前：${speedLabel}`}</div>
                <div className="browser-bar-speed-label-sub">{speedItems.length ? `${speedIndex + 1}/${speedItems.length}` : '-'}</div>
              </div>

              <button
                type="button"
                className="browser-bar-btn"
                aria-label="下一个倍速预设"
                title="下一个倍速预设"
                disabled={!speedItems.length}
                onClick={() => {
                  if (!speedItems.length) return
                  const next = (speedIndex + 1) % speedItems.length
                  setSpeedIndex(next)
                  toggleRef.current.activeKey = null
                  toggleRef.current.prevRate = null
                  const item = speedItems[next]
                  void invoke('browser_video_set_rate', { rate: item.rate }).catch(() => {})
                  setCurrentRate(item.rate)
                }}
              >
                <Icon d={ICON_PATH.chevronRight} />
              </button>

              <button type="button" className="browser-bar-btn" aria-label="关闭倍速菜单" title="关闭倍速菜单" onClick={() => setSpeedOpen(false)}>
                <Icon d={ICON_PATH.close} />
              </button>
            </div>
          ) : null}
        </div>

        <div className="browser-bar-switcher" onPointerDown={e => e.stopPropagation()}>
          <button
            type="button"
            className="browser-bar-btn"
            aria-label="上一个页面"
            title="上一个页面"
            disabled={pages.length < 2}
            onClick={() => switchPage(-1)}
          >
            <Icon d={ICON_PATH.chevronLeft} />
          </button>
          <button
            type="button"
            ref={switcherButtonRef}
            className="browser-bar-switcher-btn"
            aria-label="切换页面"
            aria-haspopup="menu"
            aria-expanded={pageMenuOpen}
            title={activePage?.name || '页面列表'}
            onClick={togglePageMenu}
          >
            <PageMark icon={activePage?.icon} dataDir={dataDir} />
            <span className="browser-bar-switcher-name">{activePage?.name || 'webview'}</span>
            <Icon d={ICON_PATH.chevronDown} size={16} />
          </button>
          <button
            type="button"
            className="browser-bar-btn"
            aria-label="下一个页面"
            title="下一个页面"
            disabled={pages.length < 2}
            onClick={() => switchPage(1)}
          >
            <Icon d={ICON_PATH.chevronRight} />
          </button>
        </div>

        <div className="browser-bar-controls browser-bar-controls-right" onPointerDown={e => e.stopPropagation()}>
          <button
            type="button"
            ref={downloadButtonRef}
            className={`browser-bar-download-btn${downloadMenuOpen || activeDownloadCount > 0 || pausedDownloadCount > 0 ? ' browser-bar-download-btn-active' : ''}`}
            aria-label="下载列表"
            aria-haspopup="menu"
            aria-expanded={downloadMenuOpen}
            title="查看下载记录"
            onClick={toggleDownloadMenu}
          >
            <Icon d={ICON_PATH.download} size={16} />
            <span className="browser-bar-download-btn-label">
              {downloadButtonLabel(activeDownloadCount, aggregateDownloadPercent, pausedDownloadCount)}
            </span>
            {hasUnreadDownload ? <span className="browser-bar-download-dot" aria-hidden="true" /> : null}
            {activeDownloadCount > 0 || pausedDownloadCount > 0 ? (
              <span className="browser-bar-download-btn-progress" aria-hidden="true">
                <span
                  className={`browser-bar-download-btn-progress-fill${activeDownloadCount === 0 ? ' browser-bar-download-progress-paused' : aggregateDownloadPercent === null ? ' browser-bar-download-progress-indeterminate' : ''}`}
                  style={aggregateDownloadPercent !== null ? { width: `${aggregateDownloadPercent}%` } : undefined}
                />
              </span>
            ) : null}
          </button>
          <button type="button" className="browser-bar-btn" aria-label="刷新" title="刷新" onClick={() => runBarCommand('browser_reload')}>
            <Icon d={ICON_PATH.refresh} />
          </button>
          <button
            type="button"
            className={`browser-bar-btn${pinned ? ' browser-bar-btn-active' : ''}`}
            aria-label={pinned ? '取消图钉' : '图钉置顶'}
            title={pinned ? '取消图钉' : '图钉置顶'}
            onClick={() => { setActivePanel('none'); setSpeedOpen(false); void togglePinned() }}
          >
            <Icon d={pinned ? ICON_PATH.pinFilled : ICON_PATH.pinOutlined} />
          </button>
          <button type="button" className="browser-bar-btn" aria-label="全屏切换" title="全屏切换" onClick={() => runBarCommand('browser_stack_toggle_fullscreen')}>
            <Icon d={ICON_PATH.fullscreen} />
          </button>
          <button type="button" className="browser-bar-btn" aria-label="隐藏浏览" title="隐藏浏览" onClick={() => runBarCommand('hide_browser_stack')}>
            <Icon d={ICON_PATH.remove} />
          </button>
          <button type="button" className="browser-bar-btn" aria-label="关闭浏览" title="关闭浏览" onClick={() => runBarCommand('close_browser_window')}>
            <Icon d={ICON_PATH.close} />
          </button>
        </div>
      </div>

      {activePanel !== 'none' ? (
        <div className="browser-bar-page-backdrop" onPointerDown={e => { e.stopPropagation(); setActivePanel('none') }} />
      ) : null}

      {pageMenuOpen ? (
        <div className="browser-bar-page-panel" role="menu" aria-label="打开的页面" onPointerDown={e => e.stopPropagation()}>
          <DndContext
            sensors={pageSortSensors}
            collisionDetection={closestCenter}
            onDragStart={handlePageDragStart}
            onDragEnd={handlePageDragEnd}
          >
            <SortableContext items={pageLabels} strategy={verticalListSortingStrategy}>
              {pages.map(page => (
                <SortablePageRow
                  key={page.label}
                  page={page}
                  active={page.label === activeLabel}
                  draggable={pages.length > 1}
                  dataDir={dataDir}
                  onPointerStart={() => {
                    suppressActivateClickRef.current = false
                  }}
                  onActivate={activatePage}
                  onClose={closePage}
                />
              ))}
            </SortableContext>
          </DndContext>
        </div>
      ) : null}

      {downloadMenuOpen ? (
        <DownloadsPanel
          downloads={downloads}
          notice={downloadNotice}
          onOpenFolder={() => void openDownloadFolder()}
          onClearHistory={() => void clearDownloadHistory()}
          onPause={id => void pauseDownloadItem(id)}
          onResume={id => void resumeDownloadItem(id)}
          onCancel={id => void cancelDownloadItem(id)}
          onOpenFile={id => void openDownloadFile(id)}
          onRevealFile={id => void revealDownloadFile(id)}
          onRemoveItem={id => void removeDownloadItem(id)}
        />
      ) : null}
    </div>
  )
}
