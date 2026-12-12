import AddRoundedIcon from '@mui/icons-material/AddRounded'
import EditRoundedIcon from '@mui/icons-material/EditRounded'
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined'
import { FormControl, FormHelperText, IconButton, InputLabel, ListSubheader, MenuItem, Select, Stack, Tooltip } from '@mui/material'
import { identityDisplayName, identityHost, identityScopeLabel, type identitySelection, type IdentityEditor } from './identities'
import type { IdentityInfo } from './types'

// 操作值不属于合法的空间标识，不能被保存为绑定。
const CREATE_GLOBAL = '+global'
const CREATE_SITE = '+site'

function option(identity: IdentityInfo) {
  return (
    <MenuItem key={identity.spaceId} value={identity.spaceId} sx={{ pl: 3, overflowWrap: 'anywhere', whiteSpace: 'normal' }}>
      {identityDisplayName(identity)}{identity.spaceId && !identity.usedBy.length ? '（未使用）' : ''}
    </MenuItem>
  )
}

export function LoginSpaceSelect(props: {
  busy: boolean
  url: string
  value: string
  selection: ReturnType<typeof identitySelection>
  onChange(spaceId: string): void
  onEditor(editor: IdentityEditor): void
}) {
  const { selected, options, valid, selectable } = props.selection
  const host = identityHost(props.url)
  const editLabel = props.value ? '编辑登录空间' : '查看默认空间'
  const label = selected ? `${identityScopeLabel(selected.scope)} · ${identityDisplayName(selected)}` : '当前登录空间'
  function choose(value: string) {
    if (value === CREATE_GLOBAL || value === CREATE_SITE) {
      props.onEditor(value === CREATE_GLOBAL
        ? { kind: 'create', scope: 'global', url: '', onCreated: props.onChange }
        : { kind: 'create', scope: 'site', url: props.url, onCreated: props.onChange })
      return
    }
    props.onChange(value)
  }
  return (
    <Stack direction="row" spacing={1} alignItems="flex-start">
      <FormControl variant="filled" fullWidth size="small" error={!valid} disabled={props.busy} sx={{ minWidth: 0 }}>
        <InputLabel shrink id="item-space-label">登录空间</InputLabel>
        <Select
          labelId="item-space-label" value={props.value} displayEmpty renderValue={() => label}
          onChange={event => choose(event.target.value)}
        >
          {!selectable ? <MenuItem value={props.value} disabled>{valid ? '保留原图标身份' : '原选择已失效，请重新选择'}</MenuItem> : null}
          <ListSubheader disableSticky>全局空间 · 所有网站可用</ListSubheader>
          {options.filter(item => item.scope === 'global').map(option)}
          <MenuItem value={CREATE_GLOBAL} sx={{ color: 'primary.main', gap: 0.5 }}>
            <AddRoundedIcon fontSize="small" />新建全局空间
          </MenuItem>
          <ListSubheader disableSticky>站点空间 · {host || '填写网址后可用'}</ListSubheader>
          {options.filter(item => item.scope === 'site').map(option)}
          <MenuItem value={CREATE_SITE} disabled={!host} sx={{ color: 'primary.main', gap: 0.5 }}>
            <AddRoundedIcon fontSize="small" />新建站点空间
          </MenuItem>
        </Select>
        <FormHelperText>
          {!valid ? '所选空间不适用于当前网址，请重新选择登录空间。'
            : selected?.scope === 'global' ? '任意网站的图标都能选用此空间。' : '此空间仅供同一站点的图标复用。'}
        </FormHelperText>
      </FormControl>
      <Tooltip title={editLabel}>
        <span>
          <IconButton aria-label={editLabel} sx={{ mt: 0.25 }} disabled={props.busy || !selected}
            onClick={() => { if (selected) props.onEditor({ kind: 'details', identity: selected }) }}>
            {props.value ? <EditRoundedIcon fontSize="small" /> : <InfoOutlinedIcon fontSize="small" />}
          </IconButton>
        </span>
      </Tooltip>
    </Stack>
  )
}
