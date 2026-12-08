import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { callFigures } from '@/features/chat/call-stats'
import { CallStatsCard, ContextRing } from '@/features/chat/CallStats'
import { useCallStatsBar } from '@/features/chat/useCallStatsBar'
import type { CallFigures } from '@/features/chat/call-stats'
import { makeCall, makeCallStats } from '@/test/call-stats'

function Bar({ figures }: { figures: CallFigures }) {
  const bar = useCallStatsBar(figures, false)
  return (
    <>
      {bar.ring}
      {bar.line}
    </>
  )
}

describe('model call figures (Chinese UI)', () => {
  it('writes the line and the card in plain words: 首字时间, 上下文, 缓存命中', async () => {
    const figures = callFigures(makeCallStats('01a254fa-0000-7000-8000-0000000000aa'), true, () => 512_000)
    render(<Bar figures={figures} />)
    expect(screen.getByRole('button', { name: '这轮回复最新一次模型调用的数字，点开看详情' })).toHaveTextContent('153 tok/s·首字时间 10.9s·上下文 17k/512k（3%）·输出 421')
    expect(screen.getByRole('button', { name: '上下文 17k / 512k（3%）' })).toBeInTheDocument()
    render(<CallStatsCard figures={figures} />)
    const card = document.querySelector('[data-call-stats-card]')!
    for (const text of ['本轮最新调用', '第 1 次', '生成速度', '端到端 30.9', '上下文窗口', '余 495k / 512k', '累计缓存命中', '本次 0.0%', '当前上下文', '新增 17,052', '缓存 0（0.0%）', '1 轮 · 1 次 · 耗时 13.63s']) {
      expect(card).toHaveTextContent(text)
    }
    await userEvent.setup().click(screen.getByRole('button', { name: '展开明细' }))
    expect(screen.getByRole('columnheader', { name: '首字时间' })).toBeInTheDocument()
  })

  it('says — and why when the CLI gives nothing for a call', () => {
    const figures = callFigures(makeCallStats('01a254fa-0000-7000-8000-0000000000aa', [makeCall({ output: null, context: null, cacheRead: null })]), true)
    render(<Bar figures={figures} />)
    expect(screen.getByRole('button', { name: '这轮回复最新一次模型调用的数字，点开看详情' })).toHaveTextContent('— tok/s·首字时间 10.9s·上下文 —·输出 —')
    expect(screen.getByRole('button', { name: '还没有上下文的数字' })).toBeInTheDocument()
    const { container } = render(<ContextRing figures={figures} />)
    expect(container.querySelector('[data-context-ring]')).toHaveAttribute('data-context-ring', 'calm')
  })
})
