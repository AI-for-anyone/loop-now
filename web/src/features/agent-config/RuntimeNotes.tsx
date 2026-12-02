import { t } from '@/i18n'
import type { RuntimeDefinition } from '@/lib/runtime'
import { cn } from '@/lib/utils'

// When a runtime other than Pi is chosen, state plainly how it differs from a Pi Agent, one short point per capability it lacks or adds:
// it always runs with your real home directory and logins (and whether it asks before running commands follows its permission mode); it
// lists no commands of its own in the / menu. Nothing is shown for a runtime without differences, or before the definitions are read.
// brief: on creation, list only the points worth knowing the moment it is chosen (the home directory and logins, and running commands
// without confirmation); the / menu is left to the config page.
export function RuntimeDifferences({ runtime, className, brief = false }: { runtime: RuntimeDefinition | undefined; className?: string; brief?: boolean }) {
  if (!runtime) return null
  const copy = t.runtime.differences
  const { realHome, nativeCommands } = runtime.capabilities
  const items = [
    ...(realHome ? [copy.home, copy.commands] : []),
    ...(!brief && !nativeCommands ? [copy.noCommands] : []),
  ]
  if (items.length === 0) return null
  const title = copy.title(runtime.name)
  return (
    <section aria-label={title} className={cn('grid min-w-0 gap-1 rounded-input border border-hairline bg-surface-subtle px-3 py-2 text-[13.5px] [overflow-wrap:anywhere]', className)}>
      <h3 className="font-semibold">{title}</h3>
      <ul className="grid list-disc gap-0.5 pl-5">
        {items.map((item) => <li key={item}>{item}</li>)}
      </ul>
    </section>
  )
}
