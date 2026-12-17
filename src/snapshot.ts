import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { TrustedMcp } from 'openloops/core'
import { buildManifest, type McpManifest, type McpToolSnapshot } from 'openloops/mcps'

import { PACKAGE_NAME, PACKAGE_VERSION } from './version.ts'

/** The part of an MCP SDK `Client` a snapshot needs, so tests and custom transports can pass their own. */
export type McpListingClient = Pick<Client, 'listTools' | 'getInstructions'>

/** Opens an MCP client for a server. The default speaks Streamable HTTP, like openloops does. */
export type ConnectMcp = (server: TrustedMcp) => Promise<{ client: McpListingClient, close: () => Promise<void> }>

/**
 * Takes the manifest of a connected server the way openloops does (`McpServer#inspect`): every page of
 * `tools/list`, plus the server instructions, hashed by openloops' own `buildManifest`.
 */
export const snapshotClient = async (client: McpListingClient, fetchedAt: Date = new Date()): Promise<McpManifest> => {
    const tools: McpToolSnapshot[] = []
    const seen = new Set<string | undefined>()
    let cursor: string | undefined
    do {
        if (seen.has(cursor)) throw new Error('The MCP server returned the same tools/list cursor twice')
        seen.add(cursor)
        const page = await client.listTools(cursor ? { cursor } : undefined)
        for (const { name, description, inputSchema, annotations } of page.tools) {
            tools.push({ name, ...(description === undefined ? {} : { description }), inputSchema, ...(annotations === undefined ? {} : { annotations }) })
        }
        cursor = page.nextCursor
    } while (cursor)
    const instructions = client.getInstructions()
    return buildManifest({ ...(instructions === undefined ? {} : { instructions }), tools }, fetchedAt)
}

/** Connects with the server's URL and headers over Streamable HTTP, the transport openloops supports. */
export const connectHttp: ConnectMcp = async server => {
    const client = new Client({ name: PACKAGE_NAME, version: PACKAGE_VERSION })
    const transport = new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers: server.headers ?? {} } })
    await client.connect(transport)
    return { client, close: () => client.close() }
}

/** Connects, snapshots and always closes the connection. */
export const snapshotServer = async (server: TrustedMcp, connect: ConnectMcp = connectHttp): Promise<McpManifest> => {
    const { client, close } = await connect(server)
    try {
        return await snapshotClient(client)
    } finally {
        await close().catch(() => undefined)
    }
}
