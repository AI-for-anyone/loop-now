import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { RuntimesCard } from '@/features/settings/RuntimesCard'
import { renderWithQuery } from '@/test/render'

describe('Agent runtimes in global settings (Chinese UI)', () => {
  it('the sentences about each runtime are joined without a space, as Chinese is written', async () => {
    renderWithQuery(<RuntimesCard />)
    await screen.findByRole('region', { name: 'Claude Code' })
    expect(screen.getByText(/^Pi 用本机安装的 pi/)).toHaveTextContent(/^Pi 用本机安装的 pi 和它自己的登录与设置（~\/\.pi），平台不读取、不保存它的登录信息。Claude Code 用本机安装的 claude 和你在本机的登录，平台不读取、不保存它的登录信息。$/)
  })
})
