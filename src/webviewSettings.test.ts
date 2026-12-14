import { describe, expect, it } from 'vitest'
import {
  MAX_VIDEO_RATE,
  MIN_VIDEO_RATE,
  addSpeedPreset,
  areWebviewSettingsEqual,
  clampVideoRate,
  emptyWebviewSettings,
  formatVideoRate,
  normalizeWebviewSettings,
  removeSpeedPreset,
  setSpeedPresetShortcut,
  updateDefaultRate,
  updateMaxRate,
  updateSpeedPresetLabel,
  updateSpeedPresetRate,
  validateWebviewSettings,
} from './webviewSettings'

describe('webviewSettings 视频倍速与快捷键领域规则', () => {
  it('能正确归一化空值、越界速率、空白快捷键与重复快捷键', () => {
    const normalized = normalizeWebviewSettings({
      video: {
        defaultRate: 99,
        maxRate: 4,
        presets: [
          { label: '  快速  ', rate: 2.5, shortcut: ' control + KeyD ' },
          { label: '', rate: 6, shortcut: 'control+KeyD' },
          { label: '慢放', rate: 0.05, shortcut: '   ' },
        ],
      },
    })

    expect(normalized).toEqual({
      video: {
        defaultRate: 4,
        maxRate: 4,
        presets: [
          { label: '快速', rate: 2.5, shortcut: 'control+KeyD' },
          { label: '4x', rate: 4, shortcut: null },
          { label: '慢放', rate: MIN_VIDEO_RATE, shortcut: null },
        ],
      },
    })
  })

  it('添加、编辑与删除倍速预设后能产生可立即落盘的规范对象', () => {
    let settings = emptyWebviewSettings()
    settings = addSpeedPreset(settings)
    expect(settings.video.presets).toEqual([{ label: '', rate: 1.5, shortcut: null }])

    settings = updateSpeedPresetLabel(settings, 0, '二倍速')
    settings = updateSpeedPresetRate(settings, 0, 2)
    const bound = setSpeedPresetShortcut(settings, 0, 'KeyQ')
    expect(bound.ok).toBe(true)
    if (!bound.ok) return

    expect(bound.settings.video.presets[0]).toEqual({
      label: '二倍速',
      rate: 2,
      shortcut: 'KeyQ',
    })

    const cleared = setSpeedPresetShortcut(bound.settings, 0, null)
    expect(cleared.ok).toBe(true)
    if (!cleared.ok) return
    expect(cleared.settings.video.presets[0].shortcut).toBeNull()

    const removed = removeSpeedPreset(cleared.settings, 0)
    expect(removed.video.presets).toEqual([])
  })

  it('录制重复快捷键时显式拦截，避免覆盖或丢弃已有预设', () => {
    const settings = addSpeedPreset(addSpeedPreset(emptyWebviewSettings()))
    const first = setSpeedPresetShortcut(settings, 0, 'KeyQ')
    expect(first.ok).toBe(true)
    if (!first.ok) return

    const duplicate = setSpeedPresetShortcut(first.settings, 1, 'KeyQ')
    expect(duplicate.ok).toBe(false)
    if (duplicate.ok) return
    expect(duplicate.error).toContain('KeyQ')

    // 同一预设重新录制为相同按键允许通过。
    const sameSlot = setSpeedPresetShortcut(first.settings, 0, 'KeyQ')
    expect(sameSlot.ok).toBe(true)
  })

  it('调低最大倍速时同步夹取默认倍速与全部预设倍速', () => {
    const initial = {
      video: {
        defaultRate: 3,
        maxRate: 8,
        presets: [
          { label: '极速', rate: 5, shortcut: 'KeyE' },
          { label: '常规', rate: 1.5, shortcut: 'KeyQ' },
        ],
      },
    }

    const lowered = updateMaxRate(initial, 2.5)
    expect(lowered.video.maxRate).toBe(2.5)
    expect(lowered.video.defaultRate).toBe(2.5)
    expect(lowered.video.presets.map(p => p.rate)).toEqual([2.5, 1.5])

    const updatedDefault = updateDefaultRate(lowered, 1.25)
    expect(updatedDefault.video.defaultRate).toBe(1.25)
  })

  it('validateWebviewSettings 能校验合法与非法快捷键并保持等价判定准确', () => {
    const valid = validateWebviewSettings({
      video: {
        defaultRate: 1,
        maxRate: MAX_VIDEO_RATE,
        presets: [{ label: '', rate: 2, shortcut: 'control+KeyA' }],
      },
    })
    expect(valid.ok).toBe(true)
    if (!valid.ok) return
    expect(valid.settings.video.presets[0].label).toBe('2x')

    const bad = validateWebviewSettings({
      video: {
        defaultRate: 1,
        maxRate: MAX_VIDEO_RATE,
        presets: [{ label: '坏键', rate: 2, shortcut: 'control+' }],
      },
    })
    expect(bad.ok).toBe(false)

    expect(areWebviewSettingsEqual(valid.settings, structuredClone(valid.settings))).toBe(true)
    expect(
      areWebviewSettingsEqual(valid.settings, updateDefaultRate(valid.settings, 1.5)),
    ).toBe(false)
    expect(clampVideoRate(Number.NaN, MAX_VIDEO_RATE)).toBe(1)
    expect(formatVideoRate(2)).toBe('2')
  })
})
