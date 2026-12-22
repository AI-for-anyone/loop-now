import { describe, expect, it } from 'vitest'
import { pdfjsFiles } from './pdfjs-files.ts'

const names = [...pdfjsFiles().keys()]

describe('the files pdf.js loads while it shows a PDF', () => {
  it('are under a folder of the installed version, which may be cached forever', () => {
    expect(names.every((name) => /^assets\/pdfjs-\d+\.\d+\.\d+\/[\w.-]+\/[\w.-]+$/.test(name))).toBe(true)
  })

  it('hold the character maps of Chinese, Japanese and Korean fonts that a PDF names without containing them', () => {
    for (const map of ['UniGB-UTF16-H', 'GBK-EUC-H', 'UniCNS-UTF16-H', 'UniJIS-UTF16-H', 'UniKS-UTF16-H', 'Adobe-GB1-UCS2']) {
      expect(names.some((name) => name.endsWith(`/cmaps/${map}.bcmap`)), map).toBe(true)
    }
  })

  it('hold the standard fonts, the color profile and the picture decoders', () => {
    for (const file of ['standard_fonts/FoxitSymbol.pfb', 'standard_fonts/LiberationSans-Regular.ttf', 'iccs/CGATS001Compat-v2-micro.icc', 'wasm/jbig2.wasm', 'wasm/openjpeg.wasm', 'wasm/qcms_bg.wasm']) {
      expect(names.some((name) => name.endsWith(`/${file}`)), file).toBe(true)
    }
  })

  it('leave out the engine that runs scripts inside a PDF', () => {
    expect(names.filter((name) => /quickjs-eval|sandbox/.test(name))).toEqual([])
  })

  it('come with their licenses', () => {
    for (const file of ['cmaps/LICENSE', 'iccs/LICENSE', 'standard_fonts/LICENSE_FOXIT', 'standard_fonts/LICENSE_LIBERATION', 'wasm/LICENSE_JBIG2', 'wasm/LICENSE_OPENJPEG', 'wasm/LICENSE_QCMS']) {
      expect(names.some((name) => name.endsWith(`/${file}`)), file).toBe(true)
    }
  })
})
