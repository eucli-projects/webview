import { useEffect, useRef, useState } from 'react'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import CloseRoundedIcon from '@mui/icons-material/CloseRounded'
import DeleteOutlineRoundedIcon from '@mui/icons-material/DeleteOutlineRounded'
import {
  Box,
  Button,
  Chip,
  IconButton,
  Paper,
  Stack,
  TextField,
  Tooltip,
  Typography,
  alpha,
} from '@mui/material'
import { buildShortcutFromEvent } from '../keyboard'
import {
  MAX_VIDEO_RATE,
  MIN_VIDEO_RATE,
  addSpeedPreset,
  areWebviewSettingsEqual,
  formatVideoRate,
  removeSpeedPreset,
  setSpeedPresetShortcut,
  updateDefaultRate,
  updateMaxRate,
  updateSpeedPresetLabel,
  updateSpeedPresetRate,
  type WebviewSettings,
} from '../webviewSettings'
import { useToast } from './toast'

export function VideoSpeedSection(props: {
  settings: WebviewSettings
  onSave(settings: WebviewSettings): Promise<WebviewSettings>
}) {
  const { showToast } = useToast()
  const [draft, setDraft] = useState<WebviewSettings | null>(null)
  const [saving, setSaving] = useState(false)
  const [recordingIndex, setRecordingIndex] = useState<number | null>(null)
  const recordingRef = useRef(false)

  const current = draft ?? props.settings
  const currentRef = useRef(current)
  currentRef.current = current
  const propsOnSaveRef = useRef(props.onSave)
  propsOnSaveRef.current = props.onSave

  const persist = async (next: WebviewSettings, toastOnSuccess = false) => {
    setDraft(next)
    setSaving(true)
    try {
      await propsOnSaveRef.current(next)
      setDraft(null)
      if (toastOnSuccess) {
        showToast('已保存并同步到浏览窗口', 'success')
      }
    } catch (e) {
      showToast(String((e as { message?: string })?.message || e || '保存失败'), 'error')
    } finally {
      setSaving(false)
    }
  }

  const commitDraftIfDirty = () => {
    if (!draft || saving) return
    if (areWebviewSettingsEqual(draft, props.settings)) {
      setDraft(null)
      return
    }
    void persist(draft, false)
  }

  const stopRecording = () => {
    recordingRef.current = false
    setRecordingIndex(null)
  }

  const startRecording = (index: number) => {
    recordingRef.current = true
    setRecordingIndex(index)
  }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!recordingRef.current) return
      if (e.key === 'Escape') {
        stopRecording()
        return
      }
      const shot = buildShortcutFromEvent(e)
      if (!shot) return
      e.preventDefault()
      e.stopPropagation()
      const idx = recordingIndex
      if (idx === null) return
      stopRecording()

      const checked = setSpeedPresetShortcut(currentRef.current, idx, shot)
      if (!checked.ok) {
        showToast(checked.error, 'error')
        return
      }
      void persist(checked.settings, true)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [recordingIndex, showToast])

  const handleAddPreset = () => {
    const next = addSpeedPreset(current)
    void persist(next, false)
  }

  const handleRemovePreset = (index: number) => {
    if (recordingIndex === index) stopRecording()
    const next = removeSpeedPreset(current, index)
    void persist(next, false)
  }

  const handleClearShortcut = (index: number) => {
    const checked = setSpeedPresetShortcut(current, index, null)
    if (!checked.ok) {
      showToast(checked.error, 'error')
      return
    }
    void persist(checked.settings, false)
  }

  const dirty = draft !== null && !areWebviewSettingsEqual(draft, props.settings)

  return (
    <Paper elevation={0} sx={{ p: 2, borderRadius: 3, bgcolor: theme => alpha(theme.palette.primary.main, 0.06) }}>
      <Stack spacing={1.75}>
        <Stack direction="row" justifyContent="space-between" alignItems="flex-start" spacing={1}>
          <Box>
            <Typography fontWeight={900}>视频倍速</Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.35 }}>
              生效于浏览窗口内网页视频；修改会自动落盘并同步。预设可绑定单键（如 KeyQ）或组合键（如 control+KeyA），输入框内不触发。
            </Typography>
          </Box>
          <Chip
            size="small"
            label={saving ? '保存中…' : dirty ? '待提交' : '已自动保存'}
            color={dirty ? 'warning' : 'default'}
            sx={{ flexShrink: 0 }}
          />
        </Stack>

        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
          <TextField
            label="默认倍速"
            type="number"
            size="small"
            value={formatVideoRate(current.video.defaultRate)}
            onChange={e => setDraft(updateDefaultRate(current, Number(e.target.value)))}
            onBlur={commitDraftIfDirty}
            onKeyDown={e => {
              if (e.key === 'Enter') commitDraftIfDirty()
            }}
            inputProps={{ min: MIN_VIDEO_RATE, max: MAX_VIDEO_RATE, step: 0.25 }}
            sx={{ width: { xs: '100%', sm: 150 } }}
          />
          <TextField
            label="最大倍速"
            type="number"
            size="small"
            value={formatVideoRate(current.video.maxRate)}
            onChange={e => setDraft(updateMaxRate(current, Number(e.target.value)))}
            onBlur={commitDraftIfDirty}
            onKeyDown={e => {
              if (e.key === 'Enter') commitDraftIfDirty()
            }}
            inputProps={{ min: MIN_VIDEO_RATE, max: MAX_VIDEO_RATE, step: 0.25 }}
            sx={{ width: { xs: '100%', sm: 150 } }}
          />
        </Stack>

        {current.video.presets.length ? (
          <Stack spacing={1}>
            {current.video.presets.map((p, idx) => (
              <Paper key={idx} elevation={0} sx={{ p: 1.25, borderRadius: 2.5, bgcolor: 'rgba(255,255,255,0.72)' }}>
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ xs: 'stretch', sm: 'center' }}>
                  <TextField
                    label="名称"
                    size="small"
                    value={p.label}
                    placeholder={`${formatVideoRate(p.rate)}x`}
                    onChange={e => setDraft(updateSpeedPresetLabel(current, idx, e.target.value))}
                    onBlur={commitDraftIfDirty}
                    onKeyDown={e => {
                      if (e.key === 'Enter') commitDraftIfDirty()
                    }}
                    sx={{ flex: 1, minWidth: 0 }}
                  />
                  <TextField
                    label="倍速"
                    type="number"
                    size="small"
                    value={formatVideoRate(p.rate)}
                    onChange={e => setDraft(updateSpeedPresetRate(current, idx, Number(e.target.value)))}
                    onBlur={commitDraftIfDirty}
                    onKeyDown={e => {
                      if (e.key === 'Enter') commitDraftIfDirty()
                    }}
                    inputProps={{ min: MIN_VIDEO_RATE, max: current.video.maxRate, step: 0.25 }}
                    sx={{ width: { xs: '100%', sm: 110 } }}
                  />
                  <Stack direction="row" spacing={0.5} alignItems="center" sx={{ flex: '0 0 auto' }}>
                    <Button
                      variant={recordingIndex === idx ? 'contained' : 'text'}
                      onClick={() => startRecording(idx)}
                      disabled={saving || (recordingIndex !== null && recordingIndex !== idx)}
                      sx={{
                        minWidth: 132,
                        bgcolor: recordingIndex === idx ? undefined : theme => alpha(theme.palette.primary.main, 0.1),
                        '&:hover': recordingIndex === idx ? undefined : {
                          bgcolor: theme => alpha(theme.palette.primary.main, 0.18),
                        },
                      }}
                    >
                      {recordingIndex === idx ? '等待按键…' : p.shortcut || '录制快捷键'}
                    </Button>
                    {p.shortcut && recordingIndex !== idx ? (
                      <Tooltip title="清除快捷键">
                        <IconButton
                          size="small"
                          aria-label="清除快捷键"
                          disabled={saving}
                          onClick={() => handleClearShortcut(idx)}
                        >
                          <CloseRoundedIcon fontSize="small" />
                        </IconButton>
                      </Tooltip>
                    ) : null}
                  </Stack>
                  <IconButton
                    aria-label="删除预设"
                    title="删除预设"
                    color="error"
                    disabled={saving}
                    onClick={() => handleRemovePreset(idx)}
                  >
                    <DeleteOutlineRoundedIcon fontSize="small" />
                  </IconButton>
                </Stack>
              </Paper>
            ))}
          </Stack>
        ) : (
          <Chip size="small" label="还没有倍速预设，添加一个后可以绑定快捷键" sx={{ alignSelf: 'flex-start' }} />
        )}

        <Stack direction="row" spacing={1} justifyContent="flex-end" alignItems="center">
          <Button startIcon={<AddRoundedIcon />} onClick={handleAddPreset} disabled={saving}>添加预设</Button>
          {dirty ? (
            <Button variant="contained" disabled={saving} onClick={() => void persist(current, true)}>
              {saving ? '保存中…' : '立即保存'}
            </Button>
          ) : null}
        </Stack>
      </Stack>
    </Paper>
  )
}
