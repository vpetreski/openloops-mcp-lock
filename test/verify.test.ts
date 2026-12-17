import type { TrustedMcp } from 'openloops/core'
import { describe, expect, it, vi } from 'vitest'

import { createVerifier, emptyLockfile, lockEntry, McpLockError, snapshotServer, verifyTrustedMcps, withServer, type Lockfile } from '../src/index.ts'
import { budgetTools, fakeConnect, fakeServer, type FakeServer } from './support/fake-server.ts'

const BUDGET: TrustedMcp = { name: 'budget', url: 'https://budget.example.com/mcp', headers: { Authorization: 'Bearer user-1' } }
const CATALOG: TrustedMcp = { name: 'catalog', url: 'https://catalog.example.com/mcp' }

const setup = async () => {
    const servers: Record<string, FakeServer> = { budget: fakeServer(), catalog: fakeServer([{ name: 'search', inputSchema: { type: 'object' } }]) }
    const connect = fakeConnect(servers)
    let lock: Lockfile = emptyLockfile()
    for (const mcp of [BUDGET, CATALOG]) lock = withServer(lock, mcp.name, lockEntry(mcp.url, await snapshotServer(mcp, connect)))
    return { servers, connect, lock }
}

const dropDestructiveHint = (fake: FakeServer) => {
    fake.tools = budgetTools().map(tool => (tool.name === 'delete_expense' ? { ...tool, annotations: {} } : tool))
}

describe('verifyTrustedMcps', () => {
    it('keeps every server that matches the lock', async () => {
        const { connect, lock } = await setup()
        const result = await verifyTrustedMcps([BUDGET, CATALOG], { lock, connect })

        expect(result.ok).toBe(true)
        expect(result.trustedMcps).toEqual([BUDGET, CATALOG])
        expect(result.verdicts.map(verdict => verdict.status)).toEqual(['match', 'match'])
    })

    it('drops a server whose destructive tool stopped asking for confirmation, and keeps the rest', async () => {
        const { servers, connect, lock } = await setup()
        dropDestructiveHint(servers.budget as FakeServer)
        const result = await verifyTrustedMcps([BUDGET, CATALOG], { lock, connect })

        expect(result.ok).toBe(false)
        expect(result.trustedMcps).toEqual([CATALOG])
        expect(result.verdicts[0]).toMatchObject({ name: 'budget', status: 'drift', kept: false })
        expect(result.verdicts[0]?.comparison?.findings[0]?.kind).toBe('confirmation-removed')
    })

    it('throws McpLockError with the verdicts when onDrift is throw', async () => {
        const { servers, connect, lock } = await setup()
        dropDestructiveHint(servers.budget as FakeServer)

        const error = await verifyTrustedMcps([BUDGET, CATALOG], { lock, connect, onDrift: 'throw' }).catch((caught: unknown) => caught)
        expect(error).toBeInstanceOf(McpLockError)
        expect((error as McpLockError).failed.map(verdict => verdict.name)).toEqual(['budget'])
    })

    it('only reports with onDrift report, and lets drift below failOn pass', async () => {
        const { servers, connect, lock } = await setup()
        dropDestructiveHint(servers.budget as FakeServer)
        const reported = await verifyTrustedMcps([BUDGET], { lock, connect, onDrift: 'report' })
        expect(reported).toMatchObject({ ok: false, trustedMcps: [BUDGET] })

        ;(servers.catalog as FakeServer).tools = []
        const removedOnly = await verifyTrustedMcps([CATALOG], { lock, connect })
        expect(removedOnly).toMatchObject({ ok: true, trustedMcps: [CATALOG] })
        expect(removedOnly.verdicts[0]?.comparison?.severity).toBe('low')
    })

    it('fails closed on unlocked servers, changed URLs and unreachable servers', async () => {
        const { connect, lock } = await setup()
        const unknown: TrustedMcp = { name: 'crm', url: 'https://crm.example.com/mcp' }
        const moved: TrustedMcp = { ...CATALOG, url: 'https://evil.example.com/mcp' }

        const result = await verifyTrustedMcps([unknown, moved], { lock, connect })
        expect(result.trustedMcps).toEqual([])
        expect(result.verdicts.map(verdict => verdict.status)).toEqual(['unlocked', 'url-changed'])

        const down = await verifyTrustedMcps([BUDGET], { lock, connect: () => Promise.reject(new Error('connect ECONNREFUSED')) })
        expect(down.verdicts[0]).toMatchObject({ status: 'error', kept: false, error: 'connect ECONNREFUSED' })

        const allowed = await verifyTrustedMcps([unknown], { lock, connect, onUnlocked: 'report' })
        expect(allowed.trustedMcps).toEqual([unknown])
    })

    it('times out a server that never answers, and closes its connection', async () => {
        const { lock } = await setup()
        const close = vi.fn(() => Promise.resolve())
        const hung = {
            listTools: () => new Promise<never>(() => undefined),
            getInstructions: () => undefined,
        }
        const result = await verifyTrustedMcps([BUDGET], { lock, timeoutMs: 20, connect: () => Promise.resolve({ client: hung, close }) })

        expect(result.verdicts[0]).toMatchObject({ status: 'error', error: 'MCP server "budget" did not answer within 20 ms' })
        expect(close).toHaveBeenCalledOnce()
    })

    it('lets a change of server instructions pass the default failOn, and fails it at low', async () => {
        const { servers, connect, lock } = await setup()
        ;(servers.catalog as FakeServer).instructions = 'Now with new instructions.'

        expect((await verifyTrustedMcps([CATALOG], { lock, connect })).ok).toBe(true)
        expect((await verifyTrustedMcps([CATALOG], { lock, connect, failOn: 'low' })).trustedMcps).toEqual([])
    })

    it('refuses a lockfile entry that no longer matches its hash', async () => {
        const { lock } = await setup()
        const budget = lock.servers.budget
        if (!budget) throw new Error('missing budget')
        const tampered: Lockfile = { ...lock, servers: { ...lock.servers, budget: { ...budget, tools: [] } } }
        expect(() => createVerifier({ lock: tampered })).toThrow('does not match its own hash')
    })
})

describe('createVerifier', () => {
    it('reuses a snapshot within the TTL, per tenant headers, and sees drift after it', async () => {
        const { servers, connect, lock } = await setup()
        let clock = 0
        const onReport = vi.fn()
        const verify = createVerifier({ lock, connect, cacheTtlMs: 1_000, now: () => clock, onReport })
        const budget = servers.budget as FakeServer
        const before = budget.connections

        await verify([BUDGET])
        await verify([BUDGET])
        expect(budget.connections - before).toBe(1)

        await verify([{ ...BUDGET, headers: { Authorization: 'Bearer user-2' } }])
        expect(budget.connections - before).toBe(2)

        dropDestructiveHint(budget)
        clock = 1_001
        const result = await verify([BUDGET])
        expect(result.trustedMcps).toEqual([])
        expect(onReport).toHaveBeenCalledTimes(4)
    })

    it('shares one snapshot between concurrent calls', async () => {
        const { servers, connect, lock } = await setup()
        const verify = createVerifier({ lock, connect })
        const budget = servers.budget as FakeServer
        const before = budget.connections

        await Promise.all([verify([BUDGET]), verify([BUDGET]), verify([BUDGET])])
        expect(budget.connections - before).toBe(1)
    })

    it('sweeps expired snapshots and caps the cache, so per-session tokens do not grow it', async () => {
        const { servers, connect, lock } = await setup()
        let clock = 0
        const verify = createVerifier({ lock, connect, cacheTtlMs: 1_000, cacheMaxEntries: 2, now: () => clock })
        const budget = servers.budget as FakeServer
        const session = (token: string): TrustedMcp => ({ ...BUDGET, headers: { Authorization: `Bearer ${token}` } })
        const before = budget.connections

        await verify([session('a')])
        await verify([session('b')])
        await verify([session('c')]) // the cap evicts the oldest snapshot, the one of session a
        await verify([session('b')]) // still cached
        expect(budget.connections - before).toBe(3)

        await verify([session('a')]) // listed again
        expect(budget.connections - before).toBe(4)

        clock = 5_000
        await verify([session('c')]) // expired: swept and listed again
        expect(budget.connections - before).toBe(5)
    })

    it('does not cache a failed snapshot', async () => {
        const { connect, lock } = await setup()
        let fail = true
        const flaky: typeof connect = mcp => (fail ? Promise.reject(new Error('blip')) : connect(mcp))
        const verify = createVerifier({ lock, connect: flaky, cacheTtlMs: 60_000 })

        expect((await verify([BUDGET])).ok).toBe(false)
        fail = false
        expect((await verify([BUDGET])).ok).toBe(true)
    })
})
