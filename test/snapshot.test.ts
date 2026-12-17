import { buildManifest, McpServer } from 'openloops/mcps'
import { describe, expect, it } from 'vitest'

import { snapshotClient } from '../src/index.ts'
import { asSnapshots, budgetTools, connectClient, fakeServer } from './support/fake-server.ts'

describe('snapshotClient', () => {
    it('hashes exactly like openloops McpServer#inspect, so the lock hash is the approvedHash openloops stores', async () => {
        const fake = fakeServer(budgetTools(), 'Budget data of the signed-in user.')
        const mine = await snapshotClient(await connectClient(fake))
        // openloops is CommonJS, so it types the SDK Client from the SDK's cjs build: same class, another declaration.
        const theirClient = await connectClient(fake) as unknown as Parameters<McpServer['inspect']>[0]
        const theirs = await new McpServer({ name: 'budget', url: 'https://budget.example.com/mcp' }).inspect(theirClient)

        expect(mine.hash).toBe(theirs.manifest.hash)
        expect(mine.tools.map(tool => tool.name)).toEqual(['delete_expense', 'list_expenses'])
        expect(mine.instructions).toBe('Budget data of the signed-in user.')
    })

    it('reads every page of tools/list', async () => {
        const tools = Array.from({ length: 7 }, (_, index) => ({ name: `tool_${String(index)}`, inputSchema: { type: 'object' as const } }))
        const fake = { ...fakeServer(tools), pageSize: 3 }
        const manifest = await snapshotClient(await connectClient(fake))

        expect(manifest.tools).toHaveLength(7)
        expect(manifest.hash).toBe(buildManifest({ tools: asSnapshots(tools) }).hash)
    })

    it('refuses a server that loops on the same cursor', async () => {
        const client = {
            listTools: () => Promise.resolve({ tools: [], nextCursor: 'again' }),
            getInstructions: () => undefined,
        }
        await expect(snapshotClient(client)).rejects.toThrow('same tools/list cursor twice')
    })
})
