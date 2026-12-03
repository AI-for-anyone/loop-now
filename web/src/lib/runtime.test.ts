import { waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import type { Schemas } from '@/api/client'
import { apiUrl, errorBody } from '@/test/api'
import { renderHookWithQuery } from '@/test/render'
import { codexDefinition, runtimeDefinitions } from '@/test/runtimes'
import { server } from '@/test/server'
import { canRun, railOrder, runtimeLogo, runtimeLookup, runtimeModelCount, runtimeProblemText, runtimeReadiness, useRuntimeLookup, type RuntimeReadiness } from './runtime'

const definitions = runtimeDefinitions().runtimes
// A runtime the contract does not have yet, to show nothing here depends on the two known ones.
const codex = { ...definitions[1], id: 'codex', name: 'Codex', providers: ['openai-codex-cli'] } as unknown as Schemas['RuntimeDefinition']

describe('runtime lookup', () => {
  it('finds a definition by id; nothing for an id the server does not define, or before the definitions are read', () => {
    const lookup = runtimeLookup(definitions)
    expect(lookup.get('claude-code')).toBe(definitions[1])
    expect(lookup.get(null)).toBeUndefined()
    expect(runtimeLookup([definitions[0]]).get('claude-code')).toBeUndefined()
    expect(runtimeLookup(undefined).get('pi')).toBeUndefined()
  })

  it('a model provider runs on the runtime that lists it, any other provider on the default runtime', () => {
    const lookup = runtimeLookup([...definitions, codex])
    expect(lookup.forProvider('claude-code')?.name).toBe('Claude Code')
    expect(lookup.forProvider('openai-codex-cli')?.name).toBe('Codex')
    expect(lookup.forProvider('anthropic')?.name).toBe('Pi')
    expect(runtimeLookup(undefined).forProvider('anthropic')).toBeUndefined()
  })

  it('names come from the definitions; the id stands in until they are read', () => {
    expect(runtimeLookup(definitions).name('claude-code')).toBe('Claude Code')
    expect(runtimeLookup(undefined).name('claude-code')).toBe('claude-code')
  })

  it('lists every definition in the server order', () => {
    expect(runtimeLookup([...definitions, codex]).all.map((definition) => definition.name)).toEqual(['Pi', 'Claude Code', 'Codex'])
    expect(runtimeLookup(undefined).all).toEqual([])
  })

  it('reads GET /runtime-definitions, and reports why when it cannot', async () => {
    const { result } = renderHookWithQuery(() => useRuntimeLookup())
    await waitFor(() => expect(result.current.get('pi')?.isDefault).toBe(true))
    expect(result.current.error).toBeNull()

    server.use(http.get(apiUrl('/runtime-definitions'), () => HttpResponse.json(errorBody('internal_error', 'boom'), { status: 500 })))
    const failed = renderHookWithQuery(() => useRuntimeLookup()).result
    await waitFor(() => expect(failed.current.error).not.toBeNull())
    expect(failed.current.get('pi')).toBeUndefined()
    expect(failed.current.name('pi')).toBe('pi')
  })
})

describe('runtime marks', () => {
  it("each built-in runtime is marked with its product's own logo; any other has none", () => {
    expect(runtimeLogo('claude-code')).toBe('claude')
    expect(runtimeLogo('codex')).toBe('openai')
    expect(runtimeLogo('grok')).toBe('grok')
    expect(runtimeLogo('antigravity')).toBe('antigravity')
    expect(runtimeLogo('pi')).toBe('pi')
    expect(runtimeLogo('acme' as Schemas['AgentRuntime'])).toBeNull()
    // An id that is a property of every object is still no runtime's.
    expect(runtimeLogo('constructor' as Schemas['AgentRuntime'])).toBeNull()
  })
})

describe('runtime readiness', () => {
  const [pi, claude] = definitions
  const status = (overrides: Partial<Schemas['RuntimeStatus']> = {}): Schemas['RuntimeStatus'] => ({ id: 'claude-code', available: true, version: '2.1.0', binaryPath: '/bin/claude', unavailableReason: null, login: { state: 'logged_in', authMethod: null, subscriptionType: null }, checkedAt: '2026-11-23T08:00:00Z', ...overrides })

  it('a runtime is ready, missing, logged out or broken as GET /runtimes says, Pi like any other', () => {
    const read = (s: Schemas['RuntimeStatus']) => runtimeReadiness({ status: s, checking: false, failed: false })
    expect(read(status({ id: 'pi', available: false, unavailableReason: 'not_found', login: null }))).toEqual({ state: 'problem', problem: 'not_found' })
    expect(read(status())).toEqual({ state: 'ready' })
    expect(read(status({ login: { state: 'unknown', authMethod: null, subscriptionType: null } }))).toEqual({ state: 'ready' })
    expect(read(status({ available: false, unavailableReason: 'not_found', login: null }))).toEqual({ state: 'problem', problem: 'not_found' })
    expect(read(status({ available: false, unavailableReason: 'version_failed', login: null }))).toEqual({ state: 'problem', problem: 'version_failed' })
    expect(read(status({ login: { state: 'logged_out', authMethod: null, subscriptionType: null } }))).toEqual({ state: 'problem', problem: 'logged_out' })
  })

  it('a CLI that cannot tell its login and lists no models is most likely not logged in; with models, or logged in, it is ready', () => {
    const unknown = status({ id: 'codex', login: { state: 'unknown', authMethod: null, subscriptionType: null } })
    const read = (s: Schemas['RuntimeStatus'], modelCount: number | undefined) => runtimeReadiness({ status: s, checking: false, failed: false, modelCount })
    expect(read(unknown, 0)).toEqual({ state: 'problem', problem: 'models_unread' })
    expect(read(unknown, 3)).toEqual({ state: 'ready' })
    // While the catalog is being read, or cannot be read, nothing is concluded from it.
    expect(read(unknown, undefined)).toEqual({ state: 'ready' })
    expect(read(status({ id: 'codex' }), 0)).toEqual({ state: 'ready' })
    expect(read(status({ id: 'codex', login: { state: 'logged_out', authMethod: null, subscriptionType: null } }), 0)).toEqual({ state: 'problem', problem: 'logged_out' })
    expect(runtimeProblemText(codexDefinition, 'models_unread')).toBe("Couldn't read the models of Codex on this computer. The usual cause is that it isn't logged in: log in to it in a terminal there, then check again.")
  })

  it('counts the models the catalog has for a runtime, over all its providers; nothing while the catalog is not read', () => {
    const providers: Schemas['ModelProvider'][] = [
      { id: 'anthropic', name: null, runtime: 'pi', modelCount: 2 },
      { id: 'openai', name: null, runtime: 'pi', modelCount: 3 },
      { id: 'codex-cli', name: 'Codex', runtime: 'codex', modelCount: 0 },
    ]
    expect(runtimeModelCount(providers, definitions[0])).toBe(5)
    expect(runtimeModelCount(providers, codexDefinition)).toBe(0)
    // A runtime the catalog has no provider for lists no models.
    expect(runtimeModelCount(providers, definitions[1])).toBe(0)
    expect(runtimeModelCount(undefined, codexDefinition)).toBeUndefined()
  })

  it('a CLI older than the lowest version the runtime supports is a problem of its own, said with both versions', () => {
    const tooOld = status({ id: 'codex', available: false, unavailableReason: 'version_unsupported', version: '0.150.0' })
    expect(runtimeReadiness({ status: tooOld, checking: false, failed: false })).toEqual({ state: 'problem', problem: 'version_unsupported' })
    expect(runtimeProblemText(codexDefinition, 'version_unsupported', '0.150.0')).toBe('Codex on this computer is version 0.150.0; it needs 0.167.0 or later. Update it, then check again.')
    // Without the versions it still says what is wrong.
    expect(runtimeProblemText({ ...codexDefinition, minVersion: null }, 'version_unsupported', null)).toBe('Codex on this computer is too old for Loop Now. Update it, then check again.')
  })

  it('while the status is being read it is checking; when it cannot be read it is unknown', () => {
    expect(runtimeReadiness({ status: undefined, checking: true, failed: false })).toEqual({ state: 'checking' })
    expect(runtimeReadiness({ status: undefined, checking: false, failed: true })).toEqual({ state: 'unknown' })
  })

  it('only a known problem keeps a runtime from being chosen', () => {
    expect(canRun({ state: 'ready' })).toBe(true)
    expect(canRun({ state: 'checking' })).toBe(true)
    expect(canRun({ state: 'unknown' })).toBe(true)
    expect(canRun({ state: 'problem', problem: 'logged_out' })).toBe(false)
  })

  it('orders ready runtimes on top, then those being checked, then those with a problem; Pi is ranked like the others', () => {
    const second = { ...claude, id: 'codex', name: 'Codex' } as unknown as Schemas['RuntimeDefinition']
    const third = { ...claude, id: 'grok', name: 'Grok' } as unknown as Schemas['RuntimeDefinition']
    const readiness = new Map<string, RuntimeReadiness>([['claude-code', { state: 'problem', problem: 'not_found' }], ['codex', { state: 'ready' }], ['grok', { state: 'checking' }]])
    const order = railOrder([pi, claude, second, third], (definition) => readiness.get(definition.id) ?? { state: 'ready' })
    expect(order.map((definition) => definition.name)).toEqual(['Pi', 'Codex', 'Grok', 'Claude Code'])
    const missingPi = railOrder([pi, claude], (definition) => (definition.id === 'pi' ? { state: 'problem', problem: 'not_found' } : { state: 'ready' }))
    expect(missingPi.map((definition) => definition.name)).toEqual(['Claude Code', 'Pi'])
  })

  it('among those with a problem, the one closest to usable comes first: not logged in, then broken or too old, then not installed', () => {
    const named = (id: string, name: string) => ({ ...claude, id, name }) as unknown as Schemas['RuntimeDefinition']
    const [codexRuntime, grok, agy, acme] = [named('codex', 'Codex'), named('grok', 'Grok'), named('antigravity', 'Antigravity'), named('acme', 'Acme')]
    const readiness = new Map<string, RuntimeReadiness>([
      ['pi', { state: 'problem', problem: 'not_found' }],
      ['claude-code', { state: 'problem', problem: 'version_unsupported' }],
      ['codex', { state: 'problem', problem: 'logged_out' }],
      ['grok', { state: 'problem', problem: 'models_unread' }],
      ['antigravity', { state: 'problem', problem: 'not_found' }],
      ['acme', { state: 'ready' }],
    ])
    const order = railOrder([pi, claude, codexRuntime, grok, agy, acme], (definition) => readiness.get(definition.id)!)
    expect(order.map((definition) => definition.name)).toEqual(['Acme', 'Codex', 'Grok', 'Claude Code', 'Pi', 'Antigravity'])
  })
})
