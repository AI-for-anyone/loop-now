import { ViewerNote } from './ViewerNote'
import { t } from '@/i18n'
import type { PanelFile } from '../types'

export function PdfViewer({ file, bytes }: { file: PanelFile; bytes: ArrayBuffer }) {
  void file
  void bytes
  return <ViewerNote>{t.fileViewers.failed}</ViewerNote>
}
