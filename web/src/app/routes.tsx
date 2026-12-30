import { PluginsPage } from '@/features/plugins/PluginsPage'
import { ProjectPluginsPage } from '@/features/plugins/ProjectPluginsPage'
import { PluginDetailPage } from '@/features/plugins/PluginDetailPage'
import { AllTasksPage } from '@/features/tasks/AllTasksPage'
import { TasksPage } from '@/features/tasks/TasksPage'
import { TaskDetail } from '@/features/tasks/TaskDetail'
import { Navigate, type RouteObject } from 'react-router'
import { AgentDetail } from '@/features/agents/AgentDetail'
import { AgentPage } from '@/features/agents/AgentPage'
import { AgentsIndex, AgentsPage } from '@/features/agents/AgentsPage'
import { AgentAvatars } from '@/features/avatar/AgentAvatars'
import { InboxRedirect } from '@/features/console-inbox/InboxRedirect'
import { IdentitiesPage } from '@/features/identities/IdentitiesPage'
import { OverviewPage } from '@/features/overview/OverviewPage'
import { ProjectHomePage } from '@/features/projects/ProjectHomePage'
import { ProjectSettingsPage } from '@/features/projects/ProjectSettingsPage'
import {
  LegacyAgentRedirect,
  LegacyAgentsRedirect,
  PlatformScopeRoute,
  ProjectScopeRoute,
  ScopeIndexRedirect,
} from '@/features/projects/ScopeRoute'
import { SettingsPage } from '@/features/settings/SettingsPage'
import { DrawingPage } from '@/features/drawings/lazy'
import { PairPage } from '@/features/devices/PairPage'
import { ImportPage } from '@/features/importing/ImportPage'
import { StartPage } from '@/features/onboarding/StartPage'
import { ProjectFolderPage } from '@/features/folders/FolderSections'
import { NewSkillSheet, SkillDetailSheet, SkillsPage } from '@/features/skills-library/SkillsPage'
import { StatsPage } from '@/features/stats/StatsPage'
import { LazyTerminalPage } from '@/features/terminal/LazyTerminalPage'
import { AppLayout } from './AppLayout'
import { RouteErrorBoundary } from './RouteErrorBoundary'

// The Agent page shared by projects and the platform: the selected Agent's conversation, config, folder, inbox and terminal (the Agent list is in
// the sidebar).
const agentsRoute = (): RouteObject => ({
  path: 'agents',
  element: <AgentsPage />,
  children: [
    { index: true, element: <AgentsIndex /> },
    {
      path: ':agentId',
      element: <AgentDetail />,
      children: [
        { index: true, element: <AgentPage /> },
        { path: 'chat', element: <AgentPage /> },
        { path: 'config', element: <AgentPage /> },
        { path: 'folder', element: <AgentPage /> },
        { path: 'inbox', element: <AgentPage /> },
        { path: 'terminal', element: <AgentPage /> },
      ],
    },
  ],
})

// The pages that show Agents.
const pages: RouteObject[] = [
  // One drawing in a browser tab of its own, without the console around it.
  { path: '/drawings/:drawingId?', element: <DrawingPage />, errorElement: <RouteErrorBoundary /> },
  {
    path: '/',
    element: <AppLayout />,
    errorElement: <RouteErrorBoundary />,
    children: [
      // The root URL is the overview page: global without parameters, that project with ?project=<project name>.
      { index: true, element: <OverviewPage /> },
      // The current project is part of the URL: projects live under /p/<project name>, and Agents owned by the platform under /platform (filed
      // under global in the sidebar).
      {
        path: 'p/:projectName',
        element: <ProjectScopeRoute />,
        children: [{ index: true, element: <ProjectHomePage /> }, agentsRoute(), { path: 'folder', element: <ProjectFolderPage /> }, { path: 'plugins', element: <ProjectPluginsPage /> }, { path: 'settings/:tab?', element: <ProjectSettingsPage /> }, { path: 'tasks', element: <TasksPage /> }, { path: 'tasks/:taskId', element: <TaskDetail /> }],
      },
      {
        path: 'platform',
        element: <PlatformScopeRoute />,
        children: [{ index: true, element: <ScopeIndexRedirect /> }, agentsRoute()],
      },
      // The first run: an AI coding tool, then one sentence to the Guide (opens by itself on a console with no Agents, and from the
      // account menu's Get started).
      { path: 'start', element: <StartPage /> },
      // Importing conversations from the CLIs on this computer.
      { path: 'import', element: <ImportPage /> },
      // Old URLs without a project: rewrite to the last-used project or the platform, or to where the Agent actually lives.
      { path: 'agents', element: <LegacyAgentsRedirect /> },
      { path: 'tasks', element: <AllTasksPage /> },
      { path: 'agents/:agentId/*', element: <LegacyAgentRedirect /> },
      {
        path: 'skills',
        element: <SkillsPage />,
        // The details and in-place creation are drawers stacked on the template grid, opened and closed by the URL.
        children: [
          { path: 'new', element: <NewSkillSheet /> },
          { path: ':skillId', element: <SkillDetailSheet /> },
        ],
      },
      // The inbox page is gone: messages an Agent sends you are in its conversation, an external identity's are on its page. Old URLs are
      // forwarded by thread.
      { path: 'inbox/:threadId?', element: <InboxRedirect /> },
      // External identities belong to the platform, not to any project.
      { path: 'identities/:identityId?/:tab?', element: <IdentitiesPage /> },
      { path: 'plugins', element: <PluginsPage /> },
      // Plugin details: tabs other than the overview are appended to the path (/plugins/<id>/config and so on).
      { path: 'plugins/:pluginId/:tab?', element: <PluginDetailPage /> },
      // Like the overview, the stats page can be filtered to everything, a project or the platform (kept in the URL); the sidebar keeps the
      // previous scope.
      { path: 'stats', element: <StatsPage /> },
      { path: 'settings/:tab?', element: <SettingsPage /> },
      // This computer's terminals; the chosen one is in the address.
      { path: 'terminal/:terminalId?', element: <LazyTerminalPage /> },
      { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
]

export const routes: RouteObject[] = [
  // Device pairing runs outside AppLayout and AgentAvatars so opening /pair#<code> on the remote door never fires authenticated console requests first.
  { path: '/pair', element: <PairPage />, errorElement: <RouteErrorBoundary /> },
  { element: <AgentAvatars />, children: pages },
]
