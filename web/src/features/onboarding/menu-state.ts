import { useBrowser } from '@/api/browser'
import { useRemoteAccess } from '@/api/devices'
import { useAgents, useProjects, useRuntimeDefinitions, useRuntimes } from '@/api/queries'
import { firstRunOrder, runtimeProblem, statusOf } from '@/lib/runtime'
import { PLATFORM } from '@/lib/scope'
import { useFirstRun } from './first-run'

// What the account menu says about the first run and the things it sets up. The runtimes, the extension and the remote door are read
// only while the menu is open (open); the Agent lists are the sidebar's.
export function useFirstRunMenu(open: boolean, local: boolean) {
  const firstRun = useFirstRun()
  const projects = useProjects()
  const platform = useAgents(PLATFORM)
  const definitions = useRuntimeDefinitions(open)
  const runtimes = useRuntimes(open)
  const browser = useBrowser(open)
  const remote = useRemoteAccess(open && local)

  const noAgents = Boolean(projects.data && platform.data) && platform.data!.agents.length === 0 && projects.data!.projects.every((project) => project.agentCount === 0)
  const guide = Boolean(firstRun.guideId && platform.data?.agents.some((agent) => agent.id === firstRun.guideId))
  const known = runtimes.data !== undefined && definitions.data !== undefined
  const ready = known
    ? firstRunOrder(definitions.data!.runtimes).find((definition) => {
        const status = statusOf(runtimes.data!.runtimes, definition)
        return status !== undefined && runtimeProblem(status) === null
      })
    : undefined
  // Get started stays in the menu while the first run is not done: on a console with no Agents yet, or once its Guide exists.
  const steps = [ready !== undefined, guide, firstRun.done === true]
  return {
    start: !firstRun.done && (noAgents || guide) ? { steps, left: steps.filter((done) => !done).length } : null,
    // undefined while it is being read.
    tools: known ? (ready?.name ?? null) : undefined,
    chrome: browser.data?.extension.connected,
    remote: local ? remote.data?.enabled : undefined,
  }
}
