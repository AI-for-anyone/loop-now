import type { Schemas } from '@/api/client'

export function immediateQuestion(request: Schemas['PermissionRequest']) {
  const items = request.question?.questions
  return items?.length === 1 && !items[0].multiSelect ? items[0] : undefined
}
