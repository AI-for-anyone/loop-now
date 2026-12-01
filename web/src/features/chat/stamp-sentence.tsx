import { Fragment, type ReactNode } from 'react'

// Draws a copy sentence with nodes (names, a plugin sender's chip) where its arguments go, whatever the language's word order.
export function stampSentence<A extends string[]>(sentence: (...args: A) => string, nodes: { [K in keyof A]: ReactNode }): ReactNode {
  const marks = nodes.map((_, index) => `\u0000${index}\u0000`) as A
  return sentence(...marks)
    .split('\u0000')
    .map((piece, index) => <Fragment key={index}>{index % 2 === 1 ? nodes[Number(piece)] : piece}</Fragment>)
}
