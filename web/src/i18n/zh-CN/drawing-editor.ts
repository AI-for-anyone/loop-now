// What the Chinese of the drawing editor's package lacks: it would show these texts in English. The build adds them to the package's own
// (scripts/excalidraw-files.ts), under the same keys. `keys.arrows` and `keys.wheel` are ours.
export const drawingEditorTexts = {
  labels: {
    addSelectionToLibrary: '将选中的添加到素材库',
    arrange: '排列',
    convertToPieSlice: '转换为扇形',
    zoomToFitEnlarge: '缩放以适应所有元素（可放大）',
  },
  errors: {
    saveFileError: '文件没有保存成功，请再试一次。',
    exportFileChanged: 'PNG 没有导出：这个文件有更新的改动。',
  },
  canvasError: {
    pngTooLarge: '这张 PNG 太大，无法导出。可以少选一些、把比例调小，或者改用 SVG。',
  },
  imageExportDialog: {
    pngExported: 'PNG 已导出',
    cancelPng: '取消导出 PNG',
    cancelPngSave: '取消保存 PNG',
    finishingPng: '正在完成 PNG 导出',
    backgroundExport: '在后台继续',
    savePng: '保存 PNG',
    stopPng: {
      title: '停止导出 PNG？',
      message: '新的 PNG 还没完成。如果它要替换 {{fileName}}，原来的内容已经没有了。',
      keep: '继续导出',
      stop: '停止导出',
    },
    largeClipboard: {
      title: '这张图片太大，放不进剪贴板',
      message: '大图片会占用很多内存，也可能粘贴失败。复制到剪贴板的图片最多 {{limit}} 百万像素。',
      saveHint: '可以复制一张小一点的，或者保存为 PNG，保留完整的清晰度。',
      copy: '按 {{width}} × {{height}} 复制',
    },
    largePng: {
      title: '导出一张很大的 PNG？',
      overLimit: '这张 PNG 超过了大小上限',
      message: '导出这么多像素要花一些时间，有些软件可能打不开这么大的图片。如果尺寸和预想的不一样，看看是不是有元素离得很远。',
      reduce: '可以改为按 1× 导出这张画，平时用的比例不会变。',
      atOne: '按 1× 导出（{{width}} × {{height}}）',
      proceed: '仍然导出',
    },
    label: {
      scaleMatchesDisplay: '{{scale}}× 和这块屏幕一致',
      fileType: '文件类型',
    },
    title: {
      copySvgToClipboard: '复制 SVG 到剪贴板',
    },
    button: {
      download: '下载 {{type}}',
    },
    hint: {
      embedScene: '以后导入这个文件，可以接着改这张画',
    },
  },
  stats: {
    arcSweep: '张角',
    arcStart: '起始角',
    arcShowInDegrees: '{{property}}（点击改用度数）',
    arcShowInPercent: '{{property}}（点击改用百分比）',
  },
  toast: {
    pastedAsSingleText: '已粘贴为一个文本元素。',
    splitIntoTextElements: '拆成多个文本元素',
    pastedAsTextElements: '已粘贴为多个文本元素。',
    pasteAsSingleText: '粘贴为一个文本元素',
  },
  fontList: {
    favoriteFonts: '收藏',
    loadMore: '浏览更多字体',
    loadingMore: '加载中…',
    searchForMore: '搜索可以找到更多',
    addToFavorites: '拖动来收藏',
    removeFromFavorites: '取消收藏',
    searchResults: '搜索结果',
    moreResults: '还有 {{count}} 个，继续输入来缩小范围',
    didYouMean: '你要找的可能是…',
    searching: '正在搜索…',
  },
  keys: {
    arrows: '方向键',
    wheel: '滚轮',
  },
}
