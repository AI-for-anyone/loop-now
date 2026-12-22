// What the file panel shows a file with (features/file-panel/viewers). The panel around it is in file-panel.
export const fileViewers = {
  failed: '现在读不到这个文件。',
  notText: '这个文件不是文本，不能在这里显示。',
  empty: '文件是空的。',
  markdown: {
    large: (size: string) => `这个文档有 ${size}，排版可能要等很久，先显示源码。`,
    anyway: '仍然排版',
  },
  image: { broken: '这张图片显示不了。' },
  media: { broken: '这个文件在这里播放不了。' },
  table: {
    row: '行号',
    columns: (shown: number, total: number) => `只显示前 ${shown} 列，共 ${total} 列。`,
  },
  page: {
    // The question before a link in a web page opens: a site, or a file that the frame cannot show.
    open: (name: string) => `打开 ${name}？`,
    writeTo: (address: string) => `给 ${address} 写邮件？`,
    leaves: '这个链接要去的地方不能在这里显示。完整地址：',
    inBrowser: '用浏览器打开',
    // The page sent itself to another site, which the console stops.
    left: (site: string) => `这个页面要跳到 ${site}，这里不显示别的网站。`,
    again: '重新显示这个页面',
  },
  pdf: {
    broken: '这个 PDF 打不开，文件可能坏了。',
    locked: '这个 PDF 有密码，请用浏览器打开。',
    // The file changed and cannot be opened any more, for example while it is being written.
    stale: '这个 PDF 的新版本打不开，现在显示的是上一版。',
    controls: 'PDF 页码和缩放',
    page: '页码',
    pages: (total: number) => `/ ${total}`,
    sheet: (page: number) => `第 ${page} 页`,
    zoomIn: '放大',
    zoomOut: '缩小',
    fitWidth: '适合宽度',
  },
}
