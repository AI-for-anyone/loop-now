// pdf.js itself, in one place. The build for older browsers: the other one uses functions that phones may not have yet. pdf_viewer.mjs
// reads what pdf.mjs leaves on globalThis, so the order of these two imports matters.
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { EventBus, LinkTarget, PDFLinkService, PDFViewer } from 'pdfjs-dist/legacy/web/pdf_viewer.mjs'
import workerURL from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import { t } from '@/i18n'
import './pdf.css'

pdfjs.GlobalWorkerOptions.workerSrc = workerURL
// The files of scripts/pdfjs-files.ts.
const files = new URL(`${import.meta.env.BASE_URL}assets/pdfjs-${pdfjs.version}/`, document.baseURI).href

const FIT = 'page-width'

export interface PdfPlace {
  page: number
  scale: number // 1 is the size the document gives itself
  fit: boolean // the pages are as wide as the panel, and stay so when it is resized
}

export interface PdfView {
  readonly pages: number
  place(): PdfPlace
  goTo(page: number): void
  // What a link to the document has after its #: page=3, or a named place.
  goToLink(link: string): void
  zoom(step: 1 | -1): void
  fitWidth(): void
  // Show it. Until then it is laid out and drawn under the version before it.
  reveal(): void
  destroy(): void
}

export interface OpenPdfOptions {
  // The version before this one: the new one takes over its place and its size.
  like: PdfView | null
  link: string
  signal: AbortSignal
  onPlace(place: PdfPlace): void
}

export const isLocked = (error: unknown) => error instanceof Error && error.name === 'PasswordException'

// The scroll area of every open document, for the version after it.
const areas = new WeakMap<PdfView, { viewer: PDFViewer; container: HTMLElement }>()

// pdf.js names a page by a text of its own, in English only; the pages get theirs from the console's texts instead.
const noTexts = {
  getLanguage: () => document.documentElement.lang.toLowerCase(),
  getDirection: () => 'ltr',
  get: async () => '',
  translate: async () => {},
  translateOnce: async () => {},
  destroy: async () => {},
  pause: () => {},
  resume: () => {},
}

// Open a document in host, below what is there: resolves when the pages in view are drawn. pdf.js draws the other pages when they come
// into view and lets go of those far away. It runs no scripts of the document: it has them only with an engine this build leaves out.
export async function openPdf(host: HTMLElement, bytes: ArrayBuffer, { like, link, signal, onPlace }: OpenPdfOptions): Promise<PdfView> {
  signal.throwIfAborted()
  const container = document.createElement('div')
  container.className = 'pdf-scroll'
  container.tabIndex = 0
  container.style.visibility = 'hidden'
  const pages = document.createElement('div')
  pages.className = 'pdfViewer'
  container.append(pages)
  host.prepend(container)

  const closing = new AbortController()
  // pdf.js takes the bytes over; the console keeps its own.
  const loading = pdfjs.getDocument({
    data: new Uint8Array(bytes.slice(0)),
    cMapUrl: `${files}cmaps/`,
    standardFontDataUrl: `${files}standard_fonts/`,
    iccUrl: `${files}iccs/`,
    wasmUrl: `${files}wasm/`,
    enableXfa: false,
  })
  const eventBus = new EventBus()
  const links = new PDFLinkService({ eventBus, externalLinkTarget: LinkTarget.BLANK, externalLinkRel: 'noopener noreferrer' })
  const viewer = new PDFViewer({
    container,
    viewer: pages,
    eventBus,
    linkService: links,
    l10n: noTexts as never,
    annotationMode: pdfjs.AnnotationMode.ENABLE, // links work; a form shows what is filled in
    annotationEditorMode: pdfjs.AnnotationEditorType.DISABLE,
    enableAutoLinking: false,
    enableSelectionRendering: false,
    // Its listeners on the whole page end with it. The types do not know this option.
    ...{ abortSignal: closing.signal },
  })
  links.setViewer(viewer)

  let done = false
  const destroy = () => {
    if (done) return
    done = true
    observer.disconnect()
    viewer.setDocument(null as never)
    links.setDocument(null as never)
    closing.abort()
    container.remove()
    void loading.destroy()
  }

  const place = (): PdfPlace => ({ page: viewer.currentPageNumber, scale: viewer.currentScale, fit: viewer.currentScaleValue === FIT })
  const visible = () => container.clientWidth > 0
  // The same page at the same height as in the version before, at the same size.
  const takeOver = () => {
    const before = like && areas.get(like)
    if (!before || !before.container.clientWidth) return
    const from = before.viewer.getPageView(before.viewer.currentPageNumber - 1)
    if (!from) return
    viewer.currentScaleValue = before.viewer.currentScaleValue
    const to = viewer.getPageView(Math.min(before.viewer.currentPageNumber, viewer.pagesCount) - 1)
    container.scrollTop = to.div.offsetTop + before.container.scrollTop - from.div.offsetTop
    container.scrollLeft = before.container.scrollLeft
  }
  const observer = new ResizeObserver(() => {
    if (done || !viewer.pdfDocument || !visible()) return
    if (!viewer.currentScaleValue || viewer.currentScaleValue === FIT) viewer.currentScaleValue = FIT
    else viewer.update()
  })

  try {
    const drawn = new Promise<void>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      loading.promise.then((pdf) => {
        if (signal.aborted) return
        eventBus.on('pagesinit', () => {
          // It would answer a copy of the whole console page with the text of this document.
          container.querySelector('#hiddenCopyElement')?.remove()
          for (const page of pages.querySelectorAll('.page')) page.setAttribute('aria-label', t.fileViewers.pdf.sheet(Number(page.getAttribute('data-page-number'))))
          if (visible()) viewer.currentScaleValue = FIT
          container.scrollTop = 0 // pdf.js goes to the edge of the first page; there is some space above it
          takeOver()
          if (link) links.setHash(link)
          observer.observe(container)
        })
        eventBus.on('pagerendered', () => resolve())
        links.setDocument(pdf)
        viewer.setDocument(pdf)
        viewer.firstPagePromise?.catch(reject)
      }, reject)
    })
    await drawn
  } catch (error) {
    destroy()
    throw error
  }

  const tell = () => {
    if (!done) onPlace(place())
  }
  eventBus.on('pagechanging', tell)
  eventBus.on('scalechanging', tell)

  const view: PdfView = {
    pages: viewer.pagesCount,
    place,
    goTo: (page) => {
      viewer.currentPageNumber = page
    },
    goToLink: (to) => links.setHash(to),
    zoom: (step) => (step > 0 ? viewer.increaseScale() : viewer.decreaseScale()),
    fitWidth: () => {
      viewer.currentScaleValue = FIT
    },
    reveal: () => {
      // The person may have scrolled while this version was being drawn.
      takeOver()
      const focused = like && areas.get(like)?.container === document.activeElement
      container.style.visibility = ''
      if (focused) container.focus({ preventScroll: true })
    },
    destroy,
  }
  areas.set(view, { viewer, container })
  return view
}
