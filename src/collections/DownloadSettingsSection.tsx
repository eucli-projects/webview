import FolderOpenRoundedIcon from '@mui/icons-material/FolderOpenRounded'
import DriveFileMoveRoundedIcon from '@mui/icons-material/DriveFileMoveRounded'
import RestartAltRoundedIcon from '@mui/icons-material/RestartAltRounded'
import { Box, Button, Chip, Paper, Stack, Typography, alpha } from '@mui/material'
import type { BrowserDownloadSettings } from '../browserDownloads'

export function DownloadSettingsSection(props: {
  busy: boolean
  settings: BrowserDownloadSettings | null
  onOpenDir(): void
  onPickDir(): void
  onResetDir(): void
}) {
  const settings = props.settings
  const isCustom = Boolean(settings?.isCustom)

  return (
    <Paper elevation={0} sx={{ p: 2, borderRadius: 3, bgcolor: theme => alpha(theme.palette.primary.main, 0.06) }}>
      <Stack spacing={1.5}>
        <Stack direction="row" justifyContent="space-between" alignItems="flex-start" spacing={1}>
          <Box sx={{ minWidth: 0 }}>
            <Typography fontWeight={900}>浏览器下载</Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.35 }}>
              网页触发下载时直接静默保存到指定目录，并在顶部栏下载面板中保留历史记录；默认归档在应用数据目录下的专属下载文件夹。
            </Typography>
          </Box>
          <Chip
            size="small"
            color={isCustom ? 'primary' : 'default'}
            label={isCustom ? '自定义目录' : '默认目录'}
            sx={{ flexShrink: 0 }}
          />
        </Stack>

        <Paper elevation={0} sx={{ p: 1.5, borderRadius: 2.5, bgcolor: 'rgba(255,255,255,0.72)' }}>
          <Typography variant="caption" color="text.secondary">当前下载目录</Typography>
          <Typography
            sx={{
              mt: 0.5,
              overflowWrap: 'anywhere',
              fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
              fontSize: 13,
            }}
          >
            {settings?.downloadDir || '读取中…'}
          </Typography>
          {isCustom && settings?.defaultDownloadDir ? (
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.75, overflowWrap: 'anywhere' }}>
              默认位置：{settings.defaultDownloadDir}
            </Typography>
          ) : null}
        </Paper>

        <Stack direction="row" spacing={1} justifyContent="flex-end" flexWrap="wrap">
          <Button
            startIcon={<FolderOpenRoundedIcon />}
            onClick={props.onOpenDir}
            disabled={props.busy || !settings}
          >
            打开文件夹
          </Button>
          <Button
            startIcon={<RestartAltRoundedIcon />}
            onClick={props.onResetDir}
            disabled={props.busy || !isCustom}
          >
            恢复默认
          </Button>
          <Button
            variant="contained"
            startIcon={<DriveFileMoveRoundedIcon />}
            onClick={props.onPickDir}
            disabled={props.busy}
          >
            更改目录
          </Button>
        </Stack>
      </Stack>
    </Paper>
  )
}
