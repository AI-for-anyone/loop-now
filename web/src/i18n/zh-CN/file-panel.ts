import { formatBytes } from './format'

// The panel beside a conversation (features/file-panel), with the files a reply names and the Agent's own pages: its tabs, tools and notes.
// What is inside a file's view is in file-viewers.
export const filePanel = {
  label: '右侧面板',
  tabsLabel: '右侧的标签页',
  newTab: '新标签页',
  open: '打开',
  pages: {
    folder: '看和改它的文件',
    terminal: '在这台电脑上敲命令',
    config: 'Prompt、模型和工具',
    inbox: '发给它的消息',
  },
  show: '打开右侧',
  hide: '收起右侧',
  toggleShortcut: (mac: boolean) => (mac ? '⇧⌘B' : 'Ctrl+Shift+B'),
  preview: '预览',
  source: '源码',
  modeGroup: '查看方式',
  reload: '重新加载',
  showInFolder: '在文件夹中查看',
  openInBrowser: '用浏览器打开',
  expand: '铺满区域',
  restore: '恢复分栏',
  close: '关闭面板',
  back: '返回',
  closeTab: (name: string) => `关闭 ${name}`,
  resize: '拖动调整右侧宽度',
  tabCount: (current: number, total: number) => `${current} / ${total} 个标签页`,
  notes: {
    deleted: '这个文件已被删除，下面显示的是删除前的内容。',
    tooLarge: (limit: number) => `文件超过 ${formatBytes(limit)}，不能在面板里直接预览。`,
    unreachable: '暂时读不到这个文件，可以重试或用浏览器打开。',
  },
} as const
