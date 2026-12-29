import { render } from '@testing-library/react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { describe, expect, it } from 'vitest'
import { remarkHttpLinks } from '@/features/chat/remark-http-links'
import { drawingIdOf, rehypeDrawings } from './rehype-drawings'

const A = '00000000-0000-7000-8000-00000d000001'
const B = '00000000-0000-7000-8000-00000d000002'

type Marked = { 'data-drawing-id'?: string; 'data-name'?: string; children?: string }
const components = {
  'drawing-card': (props: Marked) => <span>{`{card ${props['data-drawing-id']!.at(-1)} ${props['data-name']}}`}</span>,
  'drawing-link': (props: Marked) => <span>{`{link ${props['data-drawing-id']!.at(-1)} ${props.children}}`}</span>,
} as Components

function shown(text: string, streaming = false) {
  const { container } = render(
    <ReactMarkdown remarkPlugins={[remarkGfm, remarkHttpLinks]} rehypePlugins={[[rehypeDrawings, { streaming }]]} components={components}>
      {text}
    </ReactMarkdown>,
  )
  return container
}

describe('the address of a drawing', () => {
  it('is what the tools give, or this console’s own link; nothing else', () => {
    expect(drawingIdOf(`/drawings/${A}`)).toBe(A)
    expect(drawingIdOf(`/drawings/${A.toUpperCase()}?lang=en-US`)).toBe(A)
    expect(drawingIdOf(`${window.location.origin}/drawings/${A}`)).toBe(A)
    for (const other of [`https://example.com/drawings/${A}`, `//example.com/drawings/${A}`, `/drawings/${A}/versions`, '/drawings/plan', `drawings/${A}`, `/x/drawings/${A}`, null, undefined])
      expect(drawingIdOf(other)).toBeNull()
  })
})

describe('drawings in a reply', () => {
  it('a picture of one is a card, wherever it stands', () => {
    expect(shown(`Done.\n\n![Sign-in](/drawings/${A})\n\nMore`)).toHaveTextContent('Done. {card 1 Sign-in} More')
    expect(shown(`See ![Sign-in](/drawings/${A}) here`)).toHaveTextContent('See{card 1 Sign-in}here')
    expect(shown(`- item\n- ![Sign-in](/drawings/${A})`)).toHaveTextContent('{card 1 Sign-in}')
    expect(shown(`![One](/drawings/${A})\n![Two](/drawings/${B})`)).toHaveTextContent('{card 1 One}{card 2 Two}')
  })

  it('a card never stands inside a link', () => {
    expect(shown(`[![Sign-in](/drawings/${A})](/drawings/${A})`).querySelector('a')).toBeNull()
    expect(shown(`[![Sign-in](/drawings/${A})](https://example.com)`).querySelector('a')).toBeNull()
  })

  it('a link on a line of its own is a card, in a sentence or a list it stays a link', () => {
    expect(shown(`[Sign-in](/drawings/${A})`)).toHaveTextContent('{card 1 Sign-in}')
    expect(shown(`Here it is:\n[Sign-in](/drawings/${A})\nLook`)).toHaveTextContent('Here it is:{card 1 Sign-in}Look')
    expect(shown(`Here it is: [Sign-in](/drawings/${A})`)).toHaveTextContent('Here it is: {link 1 Sign-in}')
    expect(shown(`[Sign-in](/drawings/${A}), look`)).toHaveTextContent('{link 1 Sign-in}, look')
    expect(shown(`- [One](/drawings/${A})\n- [Two](/drawings/${B})`)).toHaveTextContent('{link 1 One} {link 2 Two}')
    expect(shown(`**[Sign-in](/drawings/${A})**`)).toHaveTextContent('{link 1 Sign-in}')
  })

  it('leaves no empty lines around a card', () => {
    const paragraph = shown(`Here:\\\n![Sign-in](/drawings/${A})\n\nEnd`).querySelector('p')!
    expect(paragraph.querySelector('br')).toBeNull()
    expect(paragraph.firstChild?.textContent).toBe('Here:')
  })

  it('a link that is being written at the end of a reply waits for what follows', () => {
    expect(shown(`Look:\n\n[Sign-in](/drawings/${A})`, true)).toHaveTextContent('{link 1 Sign-in}')
    expect(shown(`[Sign-in](/drawings/${A})\n\nThat`, true)).toHaveTextContent('{card 1 Sign-in}')
    expect(shown(`![Sign-in](/drawings/${A})`, true)).toHaveTextContent('{card 1 Sign-in}')
  })

  it('leaves code and other links and pictures alone', () => {
    const container = shown(`\`/drawings/${A}\` [site](https://example.com) ![](https://example.com/a.png)`)
    expect(container.querySelector('code')).toHaveTextContent(`/drawings/${A}`)
    expect(container.querySelector('a')).toHaveAttribute('href', 'https://example.com')
    expect(container.querySelector('img')).toHaveAttribute('src', 'https://example.com/a.png')
  })
})
