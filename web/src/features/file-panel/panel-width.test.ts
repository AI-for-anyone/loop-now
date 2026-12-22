import { beforeEach, describe, expect, it } from 'vitest'
import {
  FILE_PANEL_CONVERSATION_MIN,
  FILE_PANEL_WIDTH_DEFAULT,
  FILE_PANEL_WIDTH_MIN,
  FILE_PANEL_WIDTH_STORAGE_KEY,
  canDockFilePanel,
  clampFilePanelWidth,
  filePanelWidth,
  maxFilePanelWidth,
  parseFilePanelWidth,
} from './panel-width'

describe('file panel width', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('docks only when the conversation keeps at least 420px beside the minimum panel', () => {
    expect(FILE_PANEL_CONVERSATION_MIN).toBe(420)
    expect(canDockFilePanel(FILE_PANEL_WIDTH_MIN + 420)).toBe(true)
    expect(canDockFilePanel(FILE_PANEL_WIDTH_MIN + 419)).toBe(false)
    expect(canDockFilePanel(600)).toBe(false)
  })

  it('clamps width between the minimum and the space left by the 420px conversation floor', () => {
    expect(maxFilePanelWidth(1200)).toBe(780)
    expect(maxFilePanelWidth(700)).toBe(FILE_PANEL_WIDTH_MIN)
    expect(clampFilePanelWidth(200, 1200)).toBe(FILE_PANEL_WIDTH_MIN)
    expect(clampFilePanelWidth(900, 1200)).toBe(780)
    expect(clampFilePanelWidth(540, 1200)).toBe(540)
    expect(clampFilePanelWidth(Number.NaN, 1200)).toBe(FILE_PANEL_WIDTH_DEFAULT)
  })

  it('parses and persists width in localStorage', () => {
    expect(parseFilePanelWidth(null)).toBe(FILE_PANEL_WIDTH_DEFAULT)
    expect(parseFilePanelWidth('')).toBe(FILE_PANEL_WIDTH_DEFAULT)
    expect(parseFilePanelWidth('abc')).toBe(FILE_PANEL_WIDTH_DEFAULT)
    expect(parseFilePanelWidth('100')).toBe(FILE_PANEL_WIDTH_MIN)
    expect(parseFilePanelWidth('640')).toBe(640)

    expect(filePanelWidth.read()).toBe(FILE_PANEL_WIDTH_DEFAULT)
    filePanelWidth.write(640)
    expect(window.localStorage.getItem(FILE_PANEL_WIDTH_STORAGE_KEY)).toBe('640')
    expect(filePanelWidth.read()).toBe(640)
    filePanelWidth.clear()
    expect(filePanelWidth.read()).toBe(FILE_PANEL_WIDTH_DEFAULT)
  })
})
