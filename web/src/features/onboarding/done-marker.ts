// The Guide (the global Agent the first run creates) ends its last reply of the first run with one line the console reads, as its
// onboarding Prompt asks (i18n onboarding.guide.prompt):
//   <!-- loop-now:first-run-done project="hello-world" page="index.html" task="12" -->
// project: the project it created; page: the page the hello world task wrote, relative to that project's folder; task: the task's
// number, optional. The line is an HTML comment, so a Markdown viewer that does not know it shows nothing; the console takes it out
// of the text and shows the page and the next steps under the reply instead.
export interface FirstRunDone {
  project: string
  page: string
  task: number | null
}

const MARK = '<!-- loop-now:first-run-done'
const LINE = /<!--\s*loop-now:first-run-done\b([\s\S]*?)-->/g
const ATTRIBUTE = /([a-z]+)\s*=\s*"([^"]*)"/g

function attributes(text: string): Map<string, string> {
  const found = new Map<string, string>()
  for (const match of text.matchAll(ATTRIBUTE)) found.set(match[1], match[2].trim())
  return found
}

// A page path inside the project's folder: relative, no way up, no backslashes.
function safePage(page: string | undefined): string | null {
  if (!page) return null
  const path = page.replace(/^\.\//, '')
  if (path === '' || path.startsWith('/') || path.includes('\\')) return null
  return path.split('/').some((segment) => segment === '' || segment === '.' || segment === '..') ? null : path
}

// The reply's text without the line, and what the line says (null when it has none, or one without a project and a page). While the
// reply is still coming in, a line not finished yet is cut too, so its start never flashes in the text.
export function readFirstRunDone(text: string, streaming = false): { text: string; done: FirstRunDone | null } {
  let done: FirstRunDone | null = null
  let rest = text.replace(LINE, (_, body: string) => {
    const found = attributes(body)
    const project = found.get('project')
    const page = safePage(found.get('page'))
    const task = Number(found.get('task'))
    if (project && page) done = { project, page, task: Number.isInteger(task) && task > 0 ? task : null }
    return ''
  })
  if (streaming) {
    const start = rest.lastIndexOf('<!--')
    const tail = start < 0 ? '' : rest.slice(start).replace(/\s+/g, ' ')
    if (start >= 0 && (MARK.startsWith(tail) || tail.startsWith(MARK))) rest = rest.slice(0, start)
    else {
      // The first characters of the line: "<", "<!" or "<!-".
      const partial = ['<!-', '<!', '<'].find((prefix) => rest.endsWith(prefix))
      if (partial) rest = rest.slice(0, -partial.length)
    }
  }
  return { text: rest === text ? text : rest.trimEnd(), done }
}
