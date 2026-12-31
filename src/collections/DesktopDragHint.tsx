import CreateNewFolderRoundedIcon from '@mui/icons-material/CreateNewFolderRounded'
import Inventory2RoundedIcon from '@mui/icons-material/Inventory2Rounded'
import OpenWithRoundedIcon from '@mui/icons-material/OpenWithRounded'
import { Box, Chip, Paper, Stack, Typography, alpha } from '@mui/material'
import { draggedItemFromSource, type UnifiedDragState } from './folder-grid/unifiedDragState'

type Props = {
  drag: UnifiedDragState | null
}

export function DesktopDragHint(props: Props): React.ReactNode {
  const drag = props.drag
  if (!drag) return null

  const draggedItem = draggedItemFromSource(drag.source)
  if (!draggedItem) return null

  const { intent } = drag
  if (intent.kind === 'desktop-hover-container') {
    return (
      <DragHintShell
        chip="Ctrl"
        color="primary"
        icon={<Inventory2RoundedIcon fontSize="small" />}
        title="松手放入收纳夹"
        description={`松手直接放入“${intent.containerName}”，停留片刻自动展开定位。`}
      />
    )
  }

  if (intent.kind === 'desktop-merge-item') {
    return (
      <DragHintShell
        chip="Ctrl"
        color="primary"
        icon={<CreateNewFolderRoundedIcon fontSize="small" />}
        title="松手创建新收纳夹"
        description={`松手后会把“${draggedItem.name}”和“${intent.targetItemName}”合并为新收纳夹。`}
      />
    )
  }

  if (intent.kind === 'desktop-overlay-empty') {
    return (
      <DragHintShell
        chip="Ctrl"
        color="primary"
        icon={<Inventory2RoundedIcon fontSize="small" />}
        title="Ctrl 收纳模式"
        description="拖到收纳夹或另一个图标上方松手完成收纳；空白处松手取消。"
      />
    )
  }

  if (intent.kind === 'container-place') {
    if (drag.hoverOpenedContainerId === intent.containerId) {
      return (
        <DragHintShell
          chip="Drop"
          color="success"
          icon={<Inventory2RoundedIcon fontSize="small" />}
          title="松手放入当前位置"
          description="收纳夹已展开，松手即可定位放入；拖出面板外自动关闭。"
        />
      )
    }
    return (
      <DragHintShell
        chip="Move"
        color="info"
        icon={<OpenWithRoundedIcon fontSize="small" />}
        title="夹内整理 / 拖出桌面"
        description="松手自由定位或互换；拖出收纳夹面板外即可移出到桌面。"
      />
    )
  }

  if (drag.extractedFromContainerId) {
    return (
      <DragHintShell
        chip="Move"
        color="info"
        icon={<OpenWithRoundedIcon fontSize="small" />}
        title="松手放到桌面"
        description="松手移出到当前位置；按住 Ctrl 可直接放入其他收纳夹或合并。"
      />
    )
  }

  return (
    <DragHintShell
      chip="Ctrl"
      color="warning"
      icon={<Inventory2RoundedIcon fontSize="small" />}
      title="按住 Ctrl 收纳"
      description="普通拖拽自由定位或单格互换；按住 Ctrl 拖到收纳夹或图标上收纳。"
    />
  )
}

function DragHintShell(props: {
  chip: string
  color: 'info' | 'primary' | 'success' | 'warning'
  description: string
  icon: React.ReactNode
  title: string
}) {
  return (
    <Box
      sx={{
        position: 'fixed',
        left: '50%',
        bottom: { xs: 18, sm: 26 },
        zIndex: theme => theme.zIndex.modal + 4,
        pointerEvents: 'none',
        transform: 'translateX(-50%)',
        width: 'min(92vw, 460px)',
      }}
    >
      <Paper
        elevation={0}
        sx={{
          display: 'flex',
          alignItems: 'center',
          gap: 1.35,
          px: 1.6,
          py: 1.25,
          borderRadius: 5,
          color: '#0f172a',
          bgcolor: 'rgba(255, 255, 255, 0.9)',
          border: theme => `1px solid ${alpha(theme.palette[props.color].main, 0.24)}`,
          boxShadow: theme => `0 18px 44px ${alpha(theme.palette[props.color].main, 0.2)}`,
          backdropFilter: 'blur(18px) saturate(1.12)',
          WebkitBackdropFilter: 'blur(18px) saturate(1.12)',
        }}
      >
        <Box
          sx={{
            width: 44,
            height: 44,
            borderRadius: 3.2,
            flex: '0 0 auto',
            display: 'grid',
            placeItems: 'center',
            color: '#FFFFFF',
            bgcolor: `${props.color}.main`,
            boxShadow: theme => `0 12px 24px ${alpha(theme.palette[props.color].main, 0.24)}`,
          }}
        >
          {props.icon}
        </Box>
        <Box sx={{ minWidth: 0 }}>
          <Stack direction="row" alignItems="center" spacing={0.85} sx={{ minWidth: 0 }}>
            <Typography fontWeight={950} noWrap>{props.title}</Typography>
            <Chip size="small" label={props.chip} color={props.color} sx={{ height: 22, fontWeight: 950 }} />
          </Stack>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.25 }}>{props.description}</Typography>
        </Box>
      </Paper>
    </Box>
  )
}
