import type { Schemas } from '@/api/client'

// A question short and plain enough to be the title itself; anything else shows in full under one.
export const isOneLine = ({ text, images }: Pick<Schemas['InboxMessage'], 'text' | 'images'>) => {
  const plain = text.trim()
  return plain.length <= 120 && !/[\n*_`#[\]<>|]/.test(plain) && !images?.length
}
