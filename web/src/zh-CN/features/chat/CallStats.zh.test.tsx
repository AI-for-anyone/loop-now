import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { callFigures } from '@/features/chat/call-stats'
import { CallStatsCard } from '@/features/chat/CallStats'
import { ContextMeter } from '@/features/chat/ContextMeter'
import { makeCall, makeCallStats } from '@/test/call-stats'

describe('model call figures (Chinese UI)', () => {
  it('names the ring by the context and writes the card in plain words: 首字时间, 上下文, 缓存命中', async () => {
    const figures = callFigures(makeCallStats('01a254fa-0000-7000-8000-0000000000aa'), true, () => 512_000)
    render(<ContextMeter figures={figures} />)
    const meter = screen.getByRole('button', { name: '上下文 3%（17k / 512k）' })
    expect(meter).toHaveAttribute('title', '上下文 3%（17k / 512k）')
    expect(meter.textContent).toBe('')
    render(<CallStatsCard figures={figures} />)
    const card = document.querySelector('[data-call-stats-card]')!
    for (const text of ['本轮最新调用', '第 1 次', '生成速度', '端到端 30.9', '上下文窗口', '余 495k / 512k', '累计缓存命中', '本次 0.0%', '当前上下文', '新增 17,052', '缓存 0（0.0%）', '1 轮 · 1 次 · 耗时 13.63s']) {
      expect(card).toHaveTextContent(text)
    }
    await userEvent.setup().click(screen.getByRole('button', { name: '展开明细' }))
    expect(screen.getByRole('columnheader', { name: '首字时间' })).toBeInTheDocument()
  })

  it('says the context after a compaction as estimated, or that it was compacted when the CLI gave no figure', async () => {
    const run = '01a254fa-0000-7000-8000-0000000000aa'
    const compaction = { at: '2026-12-08T10:00:20.000Z', reason: 'manual', tokensBefore: 440_000, tokensAfter: 31_000 }
    const after = callFigures(makeCallStats(run, [makeCall({ context: 440_000 })], {}, { compaction }), true, () => 512_000)
    const { unmount } = render(<ContextMeter figures={after} />)
    expect(screen.getByRole('button', { name: '上下文 6%（31k / 512k，压缩后估算）' })).toBeInTheDocument()
    unmount()
    render(<CallStatsCard figures={after} />)
    const card = document.querySelector('[data-call-stats-card]')!
    for (const text of ['压缩前', '第 1 次', '当前上下文压缩后估算', '31,000 / 512k · 6%']) expect(card).toHaveTextContent(text)
    const none = callFigures(makeCallStats(run, [makeCall({ context: 440_000 })], {}, { compaction: { ...compaction, tokensBefore: null, tokensAfter: null } }), true, () => 512_000)
    render(<ContextMeter figures={none} />)
    expect(screen.getByRole('button', { name: '已压缩，下一条回复后显示新的上下文' })).toBeInTheDocument()
  })

  it('shows the track alone when the CLI gives no context, and the card says why', async () => {
    const figures = callFigures(makeCallStats('01a254fa-0000-7000-8000-0000000000aa', [makeCall({ output: null, context: null, cacheRead: null })]), true)
    render(<ContextMeter figures={figures} />)
    const meter = screen.getByRole('button', { name: '还没有上下文的数字' })
    expect(meter.textContent).toBe('')
    expect(meter.querySelector('[data-context-ring]')).toHaveAttribute('data-context-ring', 'none')
    await userEvent.setup().click(meter)
    expect(await screen.findByRole('dialog', { name: '本轮最新调用' })).toHaveTextContent('有些 CLI 不报某些数字，这里写 —，不会估算。')
  })
})
