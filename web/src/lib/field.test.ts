import { expect, it } from 'vitest'
import { fieldClass, selectClass } from './field'

it('a drop-down field is a text field with an arrow: it keeps every class of the field and adds its own', () => {
  const classes = selectClass.split(' ')
  expect(classes).toEqual(expect.arrayContaining([...fieldClass.split(' '), 'select-chevron', 'appearance-none']))
})
