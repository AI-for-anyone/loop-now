import { useBrowser } from '@/api/browser'
import { useRemoteAccess } from '@/api/devices'
import { useAgents, useProjects, useRuntimeDefinitions, useRuntimes } from '@/api/queries'
import { firstRunOrder, runtimeProblem, statusOf } from '@/lib/runtime'
import { PLATFORM } from '@/lib/scope'
import { useFirstRun } from './first-run'

// Get started, in the account menu and the phone's Settings list: shown while the first run is not done, on a console with no
// Agents yet or once its Guide exists, with its three steps (an AI coding tool ready, the Guide made, its last reply seen). The
// runtimes are read only while it is on screen (read); the Agent lists are the sidebar's. tools is the ready AI coding tool's
// name, null when none is, undefined while it is being read.
export function useFirstRunStart(read: boolean) {
  const firstRun = useFirstRun()
  const projects = useProjects()
  const platform = useAgents(PLATFORM)
  const definitions = useRuntimeDefinitions(read)
  const runtimes = useRuntimes(read)

  const noAgents = Boolean(projects.data && platform.data) && platform.data!.agents.length === 0 && projects.data!.projects.every((project) => project.agentCount === 0)
  const guide = Boolean(firstRun.guideId && platform.data?.agents.some((agent) => agent.id === firstRun.guideId))
  const known = runtimes.data !== undefined && definitions.data !== undefined
  const ready = known
    ? firstRunOrder(definitions.data!.runtimes).find((definition) => {
        const status = statusOf(runtimes.data!.runtimes, definition)
        return status !== undefined && runtimeProblem(status) === null
      })
    : undefined
  const steps = [ready !== undefined, guide, firstRun.done === true]
  return {
    start: !firstRun.done && (noAgents || guide) ? { steps, left: steps.filter((done) => !done).length } : null,
    tools: known ? (ready?.name ?? null) : undefined,
  }
}

// What the account menu says about the first run and the things it sets up. The runtimes, the extension and the remote door are read
// only while the menu is open (open).
export function useFirstRunMenu(open: boolean, local: boolean) {
  const { start, tools } = useFirstRunStart(open)
  const browser = useBrowser(open)
  const remote = useRemoteAccess(open && local)
  return {
    start,
    // undefined while it is being read.
    tools,
    chrome: browser.data?.extension.connected,
    remote: local ? remote.data?.enabled : undefined,
  }
}
