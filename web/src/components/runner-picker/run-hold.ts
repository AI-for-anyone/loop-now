import type { Schemas } from '@/api/client'
import { t } from '@/i18n'
import type { RunBlock } from '@/lib/permissions'
import type { RuntimeDefinition } from '@/lib/runtime'

// A runtime that is ready here but can't run the Agent as it is set up (lib/permissions runBlock). The pickers list it greyed with the
// stamp; picked, it shows the reason and the detail in place of its models, with the fix (its button's label) when there is one, never
// applied without that click (Full access is a real change), or where to change the setting when there isn't.
export interface RunnerHold {
  stamp: string
  reason: string
  detail: string
  fix: string | null
}

// The hold for a runtime blocked for this reason; mode is the Agent's permission mode now.
export function runnerHold(block: RunBlock, runtime: Pick<RuntimeDefinition, 'name'>, mode: Schemas['PermissionMode']): RunnerHold {
  const copy = t.runtime.picker.hold
  if (block === 'working_directory') {
    return { stamp: copy.stamp.working_directory, reason: copy.reason.working_directory(runtime.name), detail: copy.folderDetail, fix: null }
  }
  return {
    stamp: copy.stamp.full_access_only,
    reason: copy.reason.full_access_only(runtime.name),
    detail: copy.fullDetail(runtime.name, t.permissions.modes[mode].name),
    fix: copy.switchFull(runtime.name),
  }
}
