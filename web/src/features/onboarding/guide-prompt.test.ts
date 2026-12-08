import { describe, expect, it } from 'vitest'
import { enUS } from '@/i18n/en-US'
import { zhCN } from '@/i18n/zh-CN'
import { personForPrompt } from './guide-values'

// The Guide's Prompt hands the hello world task to lead, the Manager it creates. A real-model walk (task #184) found lead asking for
// cards that should not exist: it lacked the Guide's working rules, made a UUID with uuidgen, wrote plan and JSON files, and stopped
// without telling the Guide. So the Prompt gives lead the same rules in its own Prompt (its task steps start from that Prompt too),
// and gives it the exact commands, with JSON that must parse as it is copied.
const values = { person: 'Alex', provider: 'claude-code', model: 'haiku', mode: 'supervised' }
const languages = [
  ['en-US', enUS.onboarding.guide.prompt(values)],
  ['zh-CN', zhCN.onboarding.guide.prompt(values)],
] as const

// The lines of a heredoc that starts on the line ending with `opener` and ends at the first line that is only `end`.
function heredoc(text: string, opener: string, end: string): string[] {
  const lines = text.split('\n')
  const start = lines.findIndex((line) => line.trimEnd().endsWith(opener))
  expect(start, `no line ends with ${opener}`).toBeGreaterThanOrEqual(0)
  const close = lines.findIndex((line, index) => index > start && line.trim() === end)
  expect(close, `no line closes ${opener}`).toBeGreaterThan(start)
  return lines.slice(start + 1, close).map((line) => line.trim())
}

describe.each(languages)("the Guide's Prompt (%s)", (_language, prompt) => {
  const leadPrompt = heredoc(prompt, `--manager --prompt-file - <<'EOF'`, 'EOF').join('\n')
  const message = heredoc(prompt, `--text-file - <<'MSG'`, 'MSG')

  it("gives lead the Guide's working rules in lead's own Prompt", () => {
    for (const rule of ['loopctl', '&&', '$(…)', "<<'EOF'", 'actionId', 'uuidgen', 'loopctl inbox reply']) expect(leadPrompt).toContain(rule)
    expect(prompt).toContain(`--provider claude-code --model haiku --permission-mode supervised`)
  })

  it('sends lead a message whose heredocs do not end the outer one early', () => {
    // The message holds EOF lines of its own, so the Guide sends it with MSG; nothing in it is a line of only MSG.
    expect(message.filter((line) => line === 'MSG')).toEqual([])
    expect(message.filter((line) => line === 'EOF').length).toBeGreaterThanOrEqual(3)
    expect(leadPrompt.split('\n').filter((line) => line === 'EOF')).toEqual([])
  })

  it('gives lead the exact commands, each loopctl on its own, with JSON that parses as written', () => {
    const commands = message.filter((line) => /^(\d\. )?loopctl /.test(line)).map((line) => line.replace(/^\d\. /, ''))
    expect(commands).toEqual([
      'loopctl task agents',
      "loopctl task create --from-file - <<'EOF'",
      expect.stringMatching(/^loopctl inbox reply <[^>]+> --text-file - <<'EOF'$/),
      expect.stringMatching(/^loopctl task submit <[^>]+> <[^>]+> --from-file - <<'EOF'$/),
    ])
    const task = JSON.parse(message[message.indexOf("2. loopctl task create --from-file - <<'EOF'") + 1])
    expect(task).not.toHaveProperty('actionId')
    expect(task).not.toHaveProperty('workspace')
    expect(task.workflow).toMatchObject({ startStepId: 'page', edges: [] })
    expect(task.workflow.steps).toHaveLength(1)
    const [step] = task.workflow.steps
    expect(step).toMatchObject({ id: 'page', inputFields: [], outputFields: [], inputs: {} })
    expect(step.agentId).toMatch(/^<.+>$/)
    expect(step.prompt).toContain('Hello, Alex')
    expect(step.prompt).toContain('index.html')
    const submit = message.findIndex((line) => line.startsWith('loopctl task submit'))
    expect(JSON.parse(message[submit + 1])).toEqual({ output: {}, edgeId: null })
  })

  it('ends with the exact last lines and the line for the console', () => {
    expect(prompt).toMatch(/\n<!-- loop-now:first-run-done project="hello-world" page="index.html" task="<[^>]+>" -->\n/)
    expect(prompt).toContain('~/Loop Now/hello-world/index.html')
  })
})

describe("what the Guide says about lead's task", () => {
  it('says only what happened: it asked lead, lead tells it; the card waits in Overview', () => {
    const en = enUS.onboarding.guide.prompt(values)
    expect(en).not.toContain('lead has started the task')
    expect(en).not.toContain('red dot on Tasks')
    expect(en).toContain('you have asked lead to start the task, and lead will tell you when it is created')
    expect(en).toContain('next to Overview on the left; at the top of Overview, under “Needs you”, its row opens the card on the task\'s page')
    const zh = zhCN.onboarding.guide.prompt(values)
    expect(zh).not.toContain('说领队已经开了任务') // check-english: zh (asserts the Chinese Prompt)
    expect(zh).toContain('说你已经请领队开任务，领队开好了会告诉你') // check-english: zh (asserts the Chinese Prompt)
    expect(zh).toContain('左边「概览」旁边会出现红点；点「概览」最上面「待你处理」里的那一行，就会打开任务页上的批准卡') // check-english: zh (asserts the Chinese Prompt)
    expect(zh).toContain(`「${zhCN.consoleInbox.pendingTitle}」`) // check-english: zh (asserts the Chinese Prompt)
    expect(en).toContain(`“${enUS.consoleInbox.pendingTitle}”`)
  })
})

describe('the name the page greets', () => {
  // A real account name may hold quotes, backslashes or a line break: escaped for the JSON string it goes into, the step's prompt
  // still greets the person by their exact name once lead's JSON is parsed.
  const tricky = ['Alex "AJ" Lee', 'Back\\slash', 'Two\nlines', 'Zoë 李'] // check-english: zh (a CJK name in the greeting)
  it.each(languages)('keeps the exact name in the task JSON (%s)', (language) => {
    for (const name of tricky) {
      const table = language === 'en-US' ? enUS : zhCN
      const prompt = table.onboarding.guide.prompt({ ...values, person: personForPrompt(name) })
      const message = heredoc(prompt, `--text-file - <<'MSG'`, 'MSG')
      expect(message.filter((line) => line === 'MSG' || line === 'EOF')).toHaveLength(3)
      const task = JSON.parse(message[message.indexOf("2. loopctl task create --from-file - <<'EOF'") + 1])
      expect(task.workflow.steps[0].prompt).toContain(`Hello, ${name}`)
    }
  })

  it('is null without a name, and trims the ends', () => {
    expect(personForPrompt('Alex')).toBe('Alex')
    expect(personForPrompt('  Alex "AJ" Lee \n')).toBe('Alex \\"AJ\\" Lee')
    expect(personForPrompt('   ')).toBeNull()
    expect(personForPrompt(null)).toBeNull()
  })
})
