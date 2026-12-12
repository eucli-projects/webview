import * as React from 'react'
import { Box, Button, Chip, Dialog, DialogContent, Stack, TextField, Typography } from '@mui/material'
import { identityHost, identityScopeLabel, type IdentityEditor } from './identities'

/** 设置与图标编辑共用同一个空间编辑器。每次打开从当前资料初始化。 */
export function IdentityDetailDialog(props: {
  busy: boolean
  editor: IdentityEditor
  onClose(): void
  onSave(name: string, description: string): void
}) {
  const editor = props.editor
  const identity = editor.kind === 'details' ? editor.identity : null
  const scope = editor.kind === 'create' ? editor.scope : editor.identity.scope
  const url = editor.kind === 'create' ? editor.url : editor.identity.url
  const builtIn = identity?.spaceId === ''
  const [name, setName] = React.useState(identity?.name ?? '')
  const [description, setDescription] = React.useState(identity?.description ?? '')
  const close = () => { if (!props.busy) props.onClose() }
  const title = builtIn ? '默认空间' : `${identity ? '编辑' : '新建'}${identityScopeLabel(scope)}`
  return (
    <Dialog open onClose={close} fullWidth maxWidth="xs" aria-labelledby="space-editor-title">
      <DialogContent sx={{ p: 3 }}>
        <Stack spacing={2.25}>
          <Box>
            <Typography id="space-editor-title" variant="h2">{title}</Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, overflowWrap: 'anywhere' }}>
              {builtIn ? '内置全局空间。新建图标默认使用此空间。' : scope === 'global'
                ? '任意网站的图标均可选用，共用这份独立的浏览数据。'
                : `仅 ${identityHost(url) || '来源未知的站点'} 的图标可选用。`}
              {editor.kind === 'create' && editor.onCreated ? '创建后将自动选中，取消图标编辑也会保留此空间。' : null}
            </Typography>
          </Box>
          {!builtIn ? (
            <>
              <TextField label="空间名称" value={name} onChange={e => setName(e.target.value)}
                autoFocus fullWidth required slotProps={{ htmlInput: { maxLength: 80 } }} />
              <TextField label="描述" value={description} onChange={e => setDescription(e.target.value)}
                placeholder="例如：工作账号 / 备用账号" multiline minRows={2} fullWidth slotProps={{ htmlInput: { maxLength: 200 } }} />
            </>
          ) : null}
          {identity ? (
            <Box>
              <Typography variant="caption" color="text.secondary">使用此空间的图标 · {identity.usedBy.length}</Typography>
              <Stack direction="row" gap={0.75} flexWrap="wrap" sx={{ mt: 0.5 }}>
                {identity.usedBy.map(usage => <Chip key={usage.id} size="small" label={usage.name} />)}
                {!identity.usedBy.length ? <Typography variant="body2" color="text.secondary">暂无图标使用</Typography> : null}
              </Stack>
            </Box>
          ) : null}
          <Stack direction="row" spacing={1} justifyContent="flex-end">
            <Button onClick={close} disabled={props.busy}>{builtIn ? '关闭' : '取消'}</Button>
            {!builtIn ? (
              <Button variant="contained" onClick={() => props.onSave(name.trim(), description.trim())} disabled={props.busy || !name.trim()}>
                {identity ? '保存' : '创建'}
              </Button>
            ) : null}
          </Stack>
        </Stack>
      </DialogContent>
    </Dialog>
  )
}
