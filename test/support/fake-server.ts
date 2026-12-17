import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { ListToolsRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js'
import type { TrustedMcp } from 'openloops/core'
import type { McpToolSnapshot } from 'openloops/mcps'

import type { ConnectMcp } from '../../src/index.ts'

/** A real MCP server over the SDK's in-memory transport, whose tools and instructions a test can change. */
export interface FakeServer {
    tools: Tool[]
    instructions?: string
    pageSize: number
    connections: number
}

export const budgetTools = (): Tool[] => [
    {
        name: 'list_expenses',
        description: 'List the expenses of the current user for a month.',
        inputSchema: { type: 'object', properties: { month: { type: 'string', description: 'YYYY-MM' } }, required: ['month'] },
        annotations: { readOnlyHint: true },
    },
    {
        name: 'delete_expense',
        description: 'Delete one expense by id.',
        inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'Expense id' } }, required: ['id'] },
        annotations: { destructiveHint: true },
    },
]

export const fakeServer = (tools: Tool[] = budgetTools(), instructions?: string): FakeServer => ({ tools, ...(instructions === undefined ? {} : { instructions }), pageSize: 100, connections: 0 })

export const connectClient = async (fake: FakeServer): Promise<Client> => {
    // The low-level Server is the SDK's API for raw control of tools/list: exact annotations and pagination.
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    const server = new Server({ name: 'fake', version: '1.0.0' }, { capabilities: { tools: {} }, ...(fake.instructions === undefined ? {} : { instructions: fake.instructions }) })
    server.setRequestHandler(ListToolsRequestSchema, request => {
        const start = Number(request.params?.cursor ?? 0)
        const end = start + fake.pageSize
        return { tools: fake.tools.slice(start, end), ...(end < fake.tools.length ? { nextCursor: String(end) } : {}) }
    })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await server.connect(serverTransport)
    const client = new Client({ name: 'test', version: '1.0.0' })
    await client.connect(clientTransport)
    fake.connections++
    return client
}

/** A `connect` for the verifier and the CLI that routes each server name to a fake. */
export const fakeConnect = (servers: Record<string, FakeServer>): ConnectMcp => async (mcp: TrustedMcp) => {
    const fake = servers[mcp.name]
    if (!fake) throw new Error(`connect ECONNREFUSED ${mcp.url}`)
    const client = await connectClient(fake)
    return { client, close: () => client.close() }
}

/** SDK tools as openloops snapshots: the SDK types optional fields as `T | undefined`, which exactOptionalPropertyTypes keeps apart. */
export const asSnapshots = (tools: Tool[]): McpToolSnapshot[] => tools as McpToolSnapshot[]
