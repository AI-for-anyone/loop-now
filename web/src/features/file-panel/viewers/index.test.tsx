import { render } from '@testing-library/react'
import { expect, it } from 'vitest'
import { panelFile } from '../types'
import { FileBody } from '.'

it('marks its root with the kind of the file', () => {
  const file = panelFile({ roots: [], contentURL: (path) => `/content/${path}`, rawURL: (path) => `/raw/${path}`, maxBytes: 100 }, 'sales.csv')!
  const { container } = render(<FileBody file={file} revision="1" mode="preview" />)
  expect(container.firstElementChild).toHaveAttribute('data-file-body', 'csv')
})
