import AddRoundedIcon from '@mui/icons-material/AddRounded'
import DeleteOutlineRoundedIcon from '@mui/icons-material/DeleteOutlineRounded'
import { Box, Button, IconButton, List, ListItem, ListItemButton, ListItemText, Paper, Stack, Tooltip, Typography, alpha } from '@mui/material'
import { formatIdentityCreatedAt, identityDisplayName, identityHost, identityScopeLabel, type IdentityEditor } from './identities'
import type { IdentityInfo } from './types'

function spaceSummary(space: IdentityInfo) {
  const scope = space.scope === 'site' ? identityHost(space.url) || '来源未知' : ''
  const created = space.spaceId ? `创建于 ${formatIdentityCreatedAt(space.createdAtMs)}` : '系统内置'
  return [scope, created, `${space.usedBy.length} 个图标使用`].filter(Boolean).join(' · ')
}

export function IdentityManagementSection(props: {
  busy: boolean
  identities: IdentityInfo[]
  onDelete(identity: IdentityInfo): void
  onEditor(editor: IdentityEditor): void
}) {
  function row(space: IdentityInfo) {
    const inUse = space.scope === 'global' && space.usedBy.length > 0
    const label = identityDisplayName(space)
    return (
      <ListItem key={space.spaceId} disablePadding sx={{ bgcolor: 'background.paper', borderRadius: 2.5 }}
        secondaryAction={space.spaceId ? (
          <Tooltip title={inUse ? '更改所有引用图标的登录空间后才能删除' : '删除登录空间'}>
            <span>
              <IconButton aria-label={`删除登录空间 ${label}`} edge="end" disabled={props.busy || inUse} onClick={() => props.onDelete(space)}>
                <DeleteOutlineRoundedIcon fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
        ) : null}
      >
        <ListItemButton onClick={() => props.onEditor({ kind: 'details', identity: space })} disabled={props.busy} sx={{ borderRadius: 2.5, pr: 7 }}>
          <ListItemText primary={<Typography fontWeight={800} noWrap>{label}</Typography>} secondary={spaceSummary(space)} />
        </ListItemButton>
      </ListItem>
    )
  }
  return (
    <Stack spacing={2}>
      {(['global', 'site'] as const).map(scope => {
        const spaces = props.identities.filter(space => space.scope === scope)
        return (
          <Paper key={scope} elevation={0} sx={{ p: 2, borderRadius: 3, bgcolor: theme => alpha(theme.palette.primary.main, 0.06) }}>
            <Stack spacing={1.5}>
              <Stack direction="row" justifyContent="space-between" alignItems="center" gap={1} flexWrap="wrap">
                <Box>
                  <Typography fontWeight={900}>{identityScopeLabel(scope)} · {spaces.length}</Typography>
                  <Typography variant="body2" color="text.secondary" sx={{ mt: 0.35 }}>
                    {scope === 'global' ? '所有网站均可选用。删除图标时保留空间。' : '仅同站点图标可复用。在图标编辑中创建，或右键新建账号身份。'}
                  </Typography>
                </Box>
                {scope === 'global' ? (
                  <Button variant="contained" size="small" startIcon={<AddRoundedIcon />} disabled={props.busy}
                    onClick={() => props.onEditor({ kind: 'create', scope, url: '' })}>新建全局空间</Button>
                ) : null}
              </Stack>
              {spaces.length ? <List disablePadding sx={{ display: 'grid', gap: 1 }}>{spaces.map(row)}</List> : null}
            </Stack>
          </Paper>
        )
      })}
    </Stack>
  )
}
