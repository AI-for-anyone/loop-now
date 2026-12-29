import type { Messages } from '..'

const things = (verb: string) => (count: number | null) => (count === null ? verb : `${verb} ${count} ${count === 1 ? 'thing' : 'things'}`)

// What Agents do with drawings: a drawing in a reply, who draws in an open one, and the drawing tools in the record of a reply.
export const agentDrawings: Messages['agentDrawings'] = {
  card: {
    open: (name) => `Open drawing ${name}`,
    unnamed: 'Drawing',
    gone: 'Not there any more',
    unreadable: 'Its file cannot be read',
    empty: 'Still empty',
    failed: 'The picture did not load. Click to open the drawing.',
  },
  now: {
    one: (name) => `${name} is drawing`,
    several: (count) => `${count} Agents are drawing`,
    unnamed: 'Agent',
    names: (names) => names.join(', '),
  },
  unseen: (name) => `${name}, drawn by an Agent, not looked at yet`,
  unseenInside: 'some drawn by an Agent, not looked at yet',
  record: {
    step: (name, what) => (name === null ? `Drawing · ${what}` : `Drawing · ${name}, ${what}`),
    done: {
      list_drawings: () => 'looked at the list',
      create_drawing: (count) => (count ? `new, with ${count} ${count === 1 ? 'thing' : 'things'}` : 'new'),
      get_drawing: () => 'read it',
      add_elements: things('added'),
      add_mermaid: things('added'),
      update_elements: things('changed'),
      delete_elements: things('deleted'),
      get_image: () => 'looked at the picture',
      rename_drawing: () => 'given this name',
      save_picture: () => 'saved as a picture',
    },
    doing: {
      list_drawings: 'look at the list',
      create_drawing: 'make a new one',
      get_drawing: 'read it',
      add_elements: 'add to it',
      add_mermaid: 'add Mermaid to it',
      update_elements: 'change shapes',
      delete_elements: 'delete shapes',
      get_image: 'look at the picture',
      rename_drawing: 'rename it',
      save_picture: 'save as a picture',
    },
    failed: (doing) => `${doing}: did not work`,
    image: (name, width, height) => (width && height ? `${name} · ${width}×${height}` : name),
  },
}
