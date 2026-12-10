import { describe, expect, it } from 'vitest'
import { runErrorText, runStatusText } from '@/features/chat/run-status-text'
import { makeRun } from '@/test/api'

// Chinese puts spaces around a Latin runtime name, and none around “运行时” (the runtime) when the runtime isn't known.
describe("a runtime's failures in Chinese", () => {
  it('spaces a named runtime off and writes an unknown one as “运行时” without spaces', () => {
    expect(runErrorText('runtime_login_required', 'Codex')).toBe('本机的 Codex 没有登录，或登录已失效：在本机终端重新登录后再试')
    expect(runErrorText('runtime_login_required', null)).toBe('本机的运行时没有登录，或登录已失效：在本机终端重新登录后再试')
    expect(runErrorText('runtime_unavailable', null)).toBe('本机的运行时用不了：没找到它、读不出版本，或版本太旧')
    expect(runErrorText('runtime_start_failed', null)).toBe('运行时没能启动')
    expect(runErrorText('runtime_exited', 'Codex')).toBe('Codex 进程在这一轮中意外退出')
    expect(runErrorText('runtime_error', null)).toBe('运行时报告这一轮出错')
    expect(runErrorText('model_not_listed', 'Antigravity')).toBe('Antigravity 现在的模型清单里没有这个模型：稍后重试，或换一个模型')
    expect(runErrorText('model_not_listed', null)).toBe('运行时现在的模型清单里没有这个模型：稍后重试，或换一个模型')
  })
})

// A model the runtime doesn't offer is named, with the thinking level in the console's words, in one Chinese sentence; the server's English
// message stays out of it.
describe('a model the runtime does not offer, in Chinese', () => {
  it('names the model and its thinking level and says where to choose another', () => {
    const errorMessage = "Antigravity does not offer Gemini 4 Neon at thinking level xhigh right now; choose another model or thinking level in the Agent's settings. Its answer: acp: Unknown model ID: gemini-4-neon-xhigh (-32602)"
    const run = makeRun({ status: 'failed', errorCode: 'model_not_listed', errorMessage, selection: { runtime: 'antigravity', provider: 'antigravity-cli', modelId: 'gemini-4-neon', thinkingLevel: 'xhigh' } })
    expect(runStatusText(run, 'Antigravity', 'Gemini 4 Neon')).toBe('失败：Antigravity 现在不提供 Gemini 4 Neon（思考等级：更高），请在 Agent 设置里换个模型或思考等级')
    expect(runStatusText({ ...run, selection: { ...run.selection!, thinkingLevel: null } }, null)).toBe('失败：运行时现在不提供 gemini-4-neon，请在 Agent 设置里换个模型或思考等级')
  })
})
