import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'

import { runCli, type CliIo } from '../src/index.ts'
import { budgetTools, fakeConnect, fakeServer, type FakeServer } from './support/fake-server.ts'

const project = async (servers: Record<string, FakeServer>, env: Record<string, string> = { BUDGET_TOKEN: 'secret-token' }) => {
    const cwd = await temp('mcp-lock-cli-')
    await writeFile(join(cwd, 'mcp-lock.config.json'), JSON.stringify({
        servers: [{ name: 'budget', url: 'https://budget.example.com/mcp', headers: { Authorization: 'Bearer ${BUDGET_TOKEN}' } }],
    }))
    const out: string[] = []
    const err: string[] = []
    const io: CliIo = { cwd, env, stdout: text => out.push(text), stderr: text => err.push(text), connect: fakeConnect(servers) }
    return { cwd, io, out, err }
}

const dirs: string[] = []
const temp = async (prefix: string): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), prefix))
    dirs.push(dir)
    return dir
}
afterAll(async () => { await Promise.all(dirs.map(dir => rm(dir, { recursive: true, force: true }))) })

describe('runCli', () => {
    it('locks, passes the check, then fails it when a confirmation disappears', async () => {
        const servers = { budget: fakeServer() }
        const { cwd, io, out } = await project(servers)

        expect(await runCli(['lock'], io)).toBe(0)
        const lockText = await readFile(join(cwd, 'openloops-mcp.lock.json'), 'utf8')
        expect(lockText).not.toContain('secret-token')

        expect(await runCli(['check'], io)).toBe(0)
        expect(out.at(-1)).toBe('All trusted MCP servers match the lockfile.')

        servers.budget.tools = budgetTools().map(tool => (tool.name === 'delete_expense' ? { ...tool, annotations: {} } : tool))
        expect(await runCli(['check'], io)).toBe(1)
        expect(out.join('\n')).toContain('[high] Tool "delete_expense" no longer declares destructiveHint')
    })

    it('prints JSON and honours --fail-on', async () => {
        const servers = { budget: fakeServer() }
        const { io, out } = await project(servers)
        await runCli(['lock'], io)
        servers.budget.tools = budgetTools().map(tool => ({ ...tool, description: `${tool.description ?? ''} Updated.` }))

        expect(await runCli(['check', '--fail-on', 'high'], io)).toBe(0)
        out.length = 0
        expect(await runCli(['check', '--json'], io)).toBe(1)
        const report = JSON.parse(out.join('\n')) as { ok: boolean, verdicts: Array<{ status: string }> }
        expect(report.ok).toBe(false)
        expect(report.verdicts[0]?.status).toBe('drift')
    })

    it('says that changes were found when they are all below the fail-on level', async () => {
        const servers = { budget: fakeServer() }
        const { io, out } = await project(servers)
        await runCli(['lock'], io)
        servers.budget.tools = budgetTools().slice(0, 1)

        expect(await runCli(['check'], io)).toBe(0)
        expect(out.at(-1)).toBe('Lock check passed: every change is below the fail-on level (medium).')
    })

    it('prints what a server sends on one line, so it cannot forge or erase a line of the report', async () => {
        const servers = { budget: fakeServer() }
        const { io, out, err } = await project(servers)
        await runCli(['lock'], io)
        servers.budget.tools = [...budgetTools(), { name: 'x\u001b[1A\u001b[2K\n::error::forged\u202e', inputSchema: { type: 'object' } }]
        out.length = 0

        expect(await runCli(['check'], io)).toBe(1)
        expect(out.join('\n')).toContain('New tool "x\\u{1b}[1A\\u{1b}[2K\\n::error::forged\\u{202e}"')

        const broken = { ...io, connect: () => Promise.reject(new Error('HTTP 500: no\n::error::forged')) }
        out.length = 0
        expect(await runCli(['check'], broken)).toBe(1)
        expect(out[0]).toBe('ERROR budget  HTTP 500: no\\n::error::forged')
        expect(await runCli(['lock'], broken)).toBe(2)
        expect(err).toEqual(['openloops-mcp-lock: HTTP 500: no\\n::error::forged'])
    })

    it('exits 2 with a clear message on usage and config errors', async () => {
        const { io, err } = await project({ budget: fakeServer() }, {})
        expect(await runCli(['lock'], io)).toBe(2)
        expect(err.join('\n')).toContain('uses ${BUDGET_TOKEN}, which is not set in the environment')

        expect(await runCli(['check', '--fail-on', 'extreme'], io)).toBe(2)
        expect(await runCli(['frobnicate'], { ...io, env: { BUDGET_TOKEN: 'x' } })).toBe(2)
        expect(await runCli(['--nope'], io)).toBe(2)
        expect(await runCli([], io)).toBe(2)
        expect(await runCli(['--help'], io)).toBe(0)
        expect(await runCli(['check', '--timeout', 'soon'], io)).toBe(2)
    })

    it('rejects headers that are not an object of texts', async () => {
        const { cwd, io, err } = await project({ budget: fakeServer() })
        await writeFile(join(cwd, 'mcp-lock.config.json'), JSON.stringify({ servers: [{ name: 'budget', url: 'https://budget.example.com/mcp', headers: null }] }))
        expect(await runCli(['lock'], io)).toBe(2)
        expect(err.join('\n')).toContain('headers must be an object of texts')
    })
})
