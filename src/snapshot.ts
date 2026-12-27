import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { TrustedMcp } from 'openloops/core'
import { buildManifest, type McpManifest, type McpToolSnapshot } from 'openloops/mcps'

import { PACKAGE_NAME, PACKAGE_VERSION } from './version.js'

/** The part of an MCP SDK `Client` a snapshot needs, so tests and custom transports can pass their own. */
export type McpListingClient = Pick<Client, 'listTools' | 'getInstructions'>

/**
 * Opens an MCP client for a server. The default speaks Streamable HTTP, like openloops does. `signal` aborts when the
 * snapshot times out: stop connecting then, because there is no client yet for `close` to reach.
 */
export type ConnectMcp = (server: TrustedMcp, signal?: AbortSignal) => Promise<{ client: McpListingClient, close: () => Promise<void> }>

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
export const connectHttp: ConnectMcp = async (server, signal) => {
    const client = new Client({ name: PACKAGE_NAME, version: PACKAGE_VERSION })
    const transport = new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers: server.headers ?? {} } })
    signal?.addEventListener('abort', () => { void client.close() }, { once: true })
    await client.connect(transport)
    return { client, close: () => client.close() }
}

/**
 * The error without the server's header values: fetch quotes a header it refuses, and a server may echo the request in
 * an error body. The credential of a `Bearer x` value is also masked alone. The original is dropped, not kept as `cause`,
 * because loggers print causes.
 */
const withoutHeaders = (error: unknown, headers: Record<string, string> = {}): unknown => {
    const original = error instanceof Error ? error.message : String(error)
    const secrets = Object.values(headers).flatMap(value => [value, value.slice(value.indexOf(' ') + 1)]).filter(secret => secret.trim().length >= 4)
    const message = secrets.reduce((text, secret) => text.replaceAll(secret, '***'), original)
    return message === original ? error : new Error(message)
}

/** The default time a snapshot may take, in milliseconds. */
export const DEFAULT_TIMEOUT_MS = 10_000

/**
 * Connects, snapshots and always closes the connection, also when the server does not answer within `timeoutMs`, be it
 * to the connection or to the listing: a hung server cannot pile up open connections or keep the process alive.
 */
export const snapshotServer = async (server: TrustedMcp, connect: ConnectMcp = connectHttp, timeoutMs: number = DEFAULT_TIMEOUT_MS): Promise<McpManifest> => {
    const abort = new AbortController()
    const opened = connect(server, abort.signal)
    const work = opened.then(({ client }) => snapshotClient(client))
    let timer: NodeJS.Timeout | undefined
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
            reject(new Error(`MCP server "${server.name}" did not answer within ${timeoutMs} ms`))
            abort.abort()
        }, timeoutMs)
    })
    try {
        return await Promise.race([work, timeout])
    } catch (error) {
        throw withoutHeaders(error, server.headers)
    } finally {
        clearTimeout(timer)
        work.catch(() => undefined)
        opened.then(({ close }) => close()).catch(() => undefined)
    }
}
