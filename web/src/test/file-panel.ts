import { http, HttpResponse } from 'msw'
import { apiUrl } from './api'
import type { ReplyFolderContext } from '@/features/chat/local-images'
import { server } from './server'
import { panelFile, type PanelFile } from '@/features/file-panel/types'

// For the file panel's viewers (features/file-panel/viewers): a folder of files, answered by the raw and content endpoints. Put new bytes in files to change one.
export function testFolder(files: Record<string, string | Uint8Array<ArrayBuffer>>) {
  const url = (view: string) => (path: string) => apiUrl(`/agents/a1/folder/${view}/${path.split('/').map(encodeURIComponent).join('/')}`)
  const requests: string[] = []
  const folder: ReplyFolderContext = { roots: ['/work/agent'], maxBytes: 20 << 20, rawURL: url('raw'), contentURL: url('content') }
  for (const view of ['raw', 'content']) {
    server.use(
      http.all(`${apiUrl(`/agents/a1/folder/${view}`)}/*`, ({ request }) => {
        const path = decodeURIComponent(new URL(request.url).pathname.split(`/folder/${view}/`)[1]!)
        requests.push(`${request.method} ${view} ${path}`)
        const body = files[path]
        if (body === undefined) return new HttpResponse(null, { status: 404 })
        return new HttpResponse(request.method === 'HEAD' ? null : typeof body === 'string' ? body : body.buffer)
      }),
    )
  }
  const file = (path: string, suffix = ''): PanelFile => panelFile(folder, path, suffix)!
  return { files, folder, file, requests }
}
