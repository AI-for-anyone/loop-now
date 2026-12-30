import { agentInbox, inbox } from './inbox'
import { agentDrawings } from './agent-drawings'
import { agents, createAgent } from './agents'
import { avatar } from './avatar'
import { background } from './background'
import { browser } from './browser'
import { app, connection } from './app'
import { chat } from './chat'
import { callStats } from './call-stats'
import { importing } from './importing'
import { onboarding } from './onboarding'
import { permissions } from './permissions'
import { common } from './common'
import { config } from './config'
import { credentials } from './credentials'
import { devices } from './devices'
import { drawings } from './drawings'
import { errors } from './errors'
import { filePanel } from './file-panel'
import { fileViewers } from './file-viewers'
import { folders } from './folders'
import { identities } from './identities'
import { overview } from './overview'
import { plugins } from './plugins'
import { projects } from './projects'
import { prompts } from './prompts'
import { runtime } from './runtime'
import { settings } from './settings'
import { skills } from './skills'
import { sleep } from './sleep'
import { tasks } from './tasks'
import { timeline } from './timeline'
import { consoleInbox } from './console-inbox'
import { images } from './images'
import { leftSide } from './left-side'
import { localMode } from './local-mode'
import { shell } from './shell'
import { stats } from './stats'
import { taskInbox } from './task-inbox'
import { terminal } from './terminal'

// Chinese copy for the console, split into files by feature. The shape of the
// copy table (Messages) is derived from here, and other languages must match it.
export const zhCN = {
  app,
  common,
  sleep,
  connection,
  errors,
  agents,
  avatar,
  projects,
  createAgent,
  folders,
  chat,
  callStats,
  importing,
  onboarding,
  permissions,
  background,
  prompts,
  config,
  skills,
  settings,
  inbox,
  tasks,
  agentDrawings,
  agentInbox,
  identities,
  overview,
  timeline,
  plugins,
  credentials,
  devices,
  consoleInbox,
  taskInbox,
  images,
  shell,
  stats,
  localMode,
  leftSide,
  runtime,
  browser,
  terminal,
  filePanel,
  fileViewers,
  drawings,
} as const
