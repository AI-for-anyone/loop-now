import { formatBytes } from './format'

// The panel beside a conversation that shows the files a reply names (features/file-panel): its tabs, tools and notes. What is inside a
// file's view is in file-viewers.
export const filePanel = {
  label: '打开的文件',
  tabsLabel: '已打开的文件标签页',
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
  resize: '拖动调整文件面板宽度',
  tabCount: (current: number, total: number) => `${current} / ${total} 个标签页`,
  notes: {
    deleted: '这个文件已被删除，下面显示的是删除前的内容。',
    tooLarge: (limit: number) => `文件超过 ${formatBytes(limit)}，不能在面板里直接预览。`,
    unreachable: '暂时读不到这个文件，可以重试或用浏览器打开。',
  },
} as const
