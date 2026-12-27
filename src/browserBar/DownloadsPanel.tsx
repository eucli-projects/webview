import {
  canCancelDownload,
  canOpenDownloadFile,
  canPauseDownload,
  canRemoveDownloadRecord,
  canResumeDownload,
  canRevealDownloadFile,
  computeDownloadPercent,
  describeDownloadMeta,
  hasClearableDownloads,
  isDeletedDownload,
  type BrowserDownloadItem,
} from '../browserDownloads'
import { ICON_PATH, Icon } from './BrowserBarIcons'

export function DownloadsPanel(props: {
  downloads: BrowserDownloadItem[]
  notice: string | null
  onOpenFolder: () => void
  onClearHistory: () => void
  onPause: (id: string) => void
  onResume: (id: string) => void
  onCancel: (id: string) => void
  onOpenFile: (id: string) => void
  onRevealFile: (id: string) => void
  onRemoveItem: (id: string) => void
}) {
  const {
    downloads,
    notice,
    onOpenFolder,
    onClearHistory,
    onPause,
    onResume,
    onCancel,
    onOpenFile,
    onRevealFile,
    onRemoveItem,
  } = props

  return (
    <div className="browser-bar-download-panel" role="menu" aria-label="下载记录" onPointerDown={e => e.stopPropagation()}>
      <div className="browser-bar-download-header">
        <span className="browser-bar-download-title">
          下载记录{downloads.length ? `（${downloads.length}）` : ''}
        </span>
        <div className="browser-bar-download-header-actions">
          <button
            type="button"
            className="browser-bar-download-header-btn"
            title="打开下载文件夹"
            onClick={onOpenFolder}
          >
            <Icon d={ICON_PATH.folder} size={14} />
            <span>打开目录</span>
          </button>
          <button
            type="button"
            className="browser-bar-download-header-btn"
            disabled={!hasClearableDownloads(downloads)}
            title="清空已结束的下载记录（不删除文件）"
            onClick={onClearHistory}
          >
            清空
          </button>
        </div>
      </div>

      {notice ? (
        <div className="browser-bar-download-notice" role="status">{notice}</div>
      ) : null}

      {downloads.length === 0 ? (
        <div className="browser-bar-download-empty">
          <div className="browser-bar-download-empty-title">暂无下载记录</div>
          <div className="browser-bar-download-empty-sub">网页下载的文件会自动保存到当前下载目录</div>
        </div>
      ) : (
        <div className="browser-bar-download-list">
          {downloads.map(item => {
            const deleted = isDeletedDownload(item)
            const percent = computeDownloadPercent(item)
            const metaText = describeDownloadMeta(item)
            return (
              <div
                key={item.id}
                className={`browser-bar-download-item${deleted ? ' browser-bar-download-item-deleted' : ''}`}
              >
                <div className="browser-bar-download-info">
                  <div
                    className={`browser-bar-download-name${deleted ? ' browser-bar-download-name-deleted' : ''}`}
                    title={item.filePath || item.fileName}
                  >
                    {item.fileName}
                  </div>
                  {item.status === 'inProgress' || item.status === 'paused' ? (
                    <div className="browser-bar-download-progress-track" aria-label="下载进度">
                      <div
                        className={`browser-bar-download-progress-fill${item.status === 'paused' ? ' browser-bar-download-progress-paused' : percent === null ? ' browser-bar-download-progress-indeterminate' : ''}`}
                        style={percent !== null ? { width: `${percent}%` } : undefined}
                      />
                    </div>
                  ) : null}
                  <div
                    className={`browser-bar-download-meta${deleted ? ' browser-bar-download-meta-deleted' : item.status === 'failed' ? ' browser-bar-download-meta-warn' : ''}`}
                    title={metaText}
                  >
                    {metaText}
                  </div>
                </div>
                <div className="browser-bar-download-actions">
                  {canPauseDownload(item) ? (
                    <button
                      type="button"
                      className="browser-bar-download-action"
                      title="暂停下载"
                      onClick={() => onPause(item.id)}
                    >
                      暂停
                    </button>
                  ) : null}
                  {canResumeDownload(item) ? (
                    <button
                      type="button"
                      className="browser-bar-download-action browser-bar-download-action-primary"
                      title="继续下载"
                      onClick={() => onResume(item.id)}
                    >
                      继续
                    </button>
                  ) : null}
                  {canCancelDownload(item) ? (
                    <button
                      type="button"
                      className="browser-bar-download-action browser-bar-download-action-danger"
                      title="取消本次下载"
                      onClick={() => onCancel(item.id)}
                    >
                      取消
                    </button>
                  ) : null}
                  {canOpenDownloadFile(item) ? (
                    <button
                      type="button"
                      className="browser-bar-download-action browser-bar-download-action-primary"
                      title="打开文件"
                      onClick={() => onOpenFile(item.id)}
                    >
                      打开
                    </button>
                  ) : null}
                  {canRevealDownloadFile(item) ? (
                    <button
                      type="button"
                      className="browser-bar-download-action"
                      title="在资源管理器中打开并定位文件"
                      onClick={() => onRevealFile(item.id)}
                    >
                      资源管理器
                    </button>
                  ) : null}
                  {canRemoveDownloadRecord(item) ? (
                    <button
                      type="button"
                      className="browser-bar-download-remove"
                      aria-label={`移除 ${item.fileName}`}
                      title="从列表移除（不删除文件）"
                      onClick={() => onRemoveItem(item.id)}
                    >
                      <Icon d={ICON_PATH.close} size={13} />
                    </button>
                  ) : null}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
