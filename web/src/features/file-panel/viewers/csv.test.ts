import { describe, expect, it } from 'vitest'
import { csvTable, findSeparator } from './csv'

const all = (text: string) => {
  const table = csvTable(text)
  return Array.from({ length: table.rows }, (_, index) => table.row(index))
}

describe('findSeparator', () => {
  it.each([
    ['a comma', 'name,age\nAnn,3\nBob,4\n', ','],
    ['a semicolon, with commas as decimal points', 'name;price\npen;1,5\ncup;2,75\n', ';'],
    ['a tab, with commas in the text', 'name\tnote\nAnn\tred, green, blue\nBob\tnone\n', '\t'],
    ['the one outside the quotes', '"a;b;c";"d;e"\n"1;2";3\n', ';'],
    ['a comma when there is one column', 'name\nAnn\nBob\n', ','],
    ['a comma for an empty file', '', ','],
  ])('finds %s', (_, text, separator) => {
    expect(findSeparator(text)).toBe(separator)
  })
})

describe('csvTable', () => {
  it('reads quoted fields with separators, quotes and line breaks in them', () => {
    expect(all('id,note\n1,"a, b"\n2,"say ""hi"""\n3,"one\ntwo"\n')).toEqual([['id', 'note'], ['1', 'a, b'], ['2', 'say "hi"'], ['3', 'one\ntwo']])
  })

  it('takes a quote inside a field as itself', () => {
    expect(all('size,name\n5",pipe\n"a"b,c\n')).toEqual([['size', 'name'], ['5"', 'pipe'], ['ab', 'c']])
  })

  it('takes a quote that never closes as itself, so the rest of the file stays rows', () => {
    expect(all('a,b\n"x,1\ny,2\nz,3')).toEqual([['a', 'b'], ['"x', '1'], ['y', '2'], ['z', '3']])
  })

  it('leaves out empty lines and reads a last line without a line break', () => {
    expect(all('a,b\n\n1,2\n\n\n3,4')).toEqual([['a', 'b'], ['1', '2'], ['3', '4']])
  })

  it('keeps empty fields and counts the columns of the widest row', () => {
    const table = csvTable('a,b\n1,,3,\n,\n')
    expect(table.columns).toBe(4)
    expect(table.row(1)).toEqual(['1', '', '3', ''])
    expect(table.row(2)).toEqual(['', ''])
  })

  it('knows how many lines a row needs: those of its tallest field', () => {
    const table = csvTable('a,b,c\n"1\n2","1\n2\n3",x\n4,5,6\n')
    expect([table.lines(0), table.lines(1), table.lines(2)]).toEqual([1, 3, 1])
  })

  it('reads 300,000 rows in a moment', () => {
    const text = 'id,name,note\n' + '12345,someone,"a, b"\n'.repeat(300_000)
    const start = performance.now()
    const table = csvTable(text)
    expect(table.rows).toBe(300_001)
    expect(table.row(300_000)).toEqual(['12345', 'someone', 'a, b'])
    expect(performance.now() - start).toBeLessThan(3000)
  })
})
