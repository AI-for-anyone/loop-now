import { useMemo, useState } from 'react'
import { Outlet } from 'react-router'
import { useAgentAvatarList } from '@/api/agent-avatars'
import { AvatarDialog } from './AvatarDialog'
import { AvatarChanger, ChosenAvatars } from './context'

// Around every page that shows Agents: one request for all chosen avatars (AgentAvatar looks its Agent up), and the dialog that changes
// one. The dialog is here, not in the row that opens it, so that it stays when the row goes.
export function AgentAvatars() {
  const list = useAgentAvatarList()
  const avatars = useMemo(() => new Map((list ?? []).map((avatar) => [avatar.agentId, avatar])), [list])
  const [agent, setAgent] = useState<{ id: string; name: string } | null>(null)
  return (
    <ChosenAvatars value={avatars}>
      <AvatarChanger value={setAgent}>
        <Outlet />
        {agent && <AvatarDialog key={agent.id} agent={agent} onClose={() => setAgent(null)} />}
      </AvatarChanger>
    </ChosenAvatars>
  )
}
