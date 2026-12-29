import type { components } from '@/api/schema.gen'

type Tool = components['schemas']['DrawingTool']

// How many things a drawing tool worked on, when the record has the number.
const things = (verb: string) => (count: number | null) => (count === null ? verb : `${verb} ${count} 样`)

// What Agents do with drawings: a drawing in a reply, who draws in an open one, and the drawing tools in the record of a reply.
export const agentDrawings = {
  card: {
    open: (name: string) => `打开画板 ${name}`,
    unnamed: '画板',
    gone: '已经不在了',
    unreadable: '文件读不出来',
    empty: '还是空的',
    failed: '这张图没加载出来，点一下打开画板。',
  },
  // Who draws in the drawing that is open; several share one sign, their names are in its tooltip.
  now: {
    one: (name: string) => `${name} 正在画`,
    several: (count: number) => `${count} 个 Agent 正在画`,
    unnamed: 'Agent',
    names: (names: string[]) => names.join('、'),
  },
  // The mark on a drawing an Agent changed and the person has not looked at yet.
  unseen: (name: string) => `${name}，Agent 画过，还没看`,
  unseenInside: '有 Agent 画过、还没看的',
  record: {
    // name: null when the call was about no drawing, or did not find it.
    step: (name: string | null, what: string) => (name === null ? `画图 · ${what}` : `画图 · ${name}，${what}`),
    done: {
      list_drawings: () => '看了有哪些画板',
      create_drawing: (count) => (count ? `新建，画了 ${count} 样` : '新建'),
      get_drawing: () => '看了内容',
      add_elements: things('加了'),
      add_mermaid: things('加了'),
      update_elements: things('改了'),
      delete_elements: things('删了'),
      get_image: () => '看了样子',
      rename_drawing: () => '改成这个名字',
      save_picture: () => '存成图片',
    } satisfies Record<Tool, (count: number | null) => string>,
    // A call that is under way, failed, or never said how it ended.
    doing: {
      list_drawings: '看有哪些画板',
      create_drawing: '新建画板',
      get_drawing: '看内容',
      add_elements: '往上加',
      add_mermaid: '用 Mermaid 往上加',
      update_elements: '改图形',
      delete_elements: '删图形',
      get_image: '看样子',
      rename_drawing: '改名字',
      save_picture: '存成图片',
    } satisfies Record<Tool, string>,
    failed: (doing: string) => `${doing}，没成`,
    image: (name: string, width: number | null, height: number | null) => (width && height ? `${name} · ${width}×${height}` : name),
  },
}
