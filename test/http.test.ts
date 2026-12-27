import { createServer, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
// The low-level Server gives exact control of tools/list.
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { connectHttp, snapshotServer } from '../src/index.ts'
import { budgetTools } from './support/fake-server.ts'

const seen: IncomingHttpHeaders[] = []
const http = createServer((request, response) => {
    seen.push(request.headers)
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    const mcp = new Server({ name: 'budget', version: '1.0.0' }, { capabilities: { tools: {} }, instructions: 'Budget tools.' })
    mcp.setRequestHandler(ListToolsRequestSchema, () => ({ tools: budgetTools() }))
    const transport = new StreamableHTTPServerTransport({}) // no sessionIdGenerator: stateless
    response.on('close', () => { void transport.close(); void mcp.close() })
    void mcp.connect(transport).then(() => transport.handleRequest(request, response))
})
let url = ''

beforeAll(async () => {
    await new Promise<void>(resolve => { http.listen(0, '127.0.0.1', resolve) })
    url = `http://127.0.0.1:${String((http.address() as AddressInfo).port)}/mcp`
})
afterAll(async () => { await new Promise(resolve => { http.close(resolve) }) })

describe('connectHttp (the default connect)', () => {
    it('lists a Streamable HTTP server and sends the trusted MCP headers', async () => {
        const manifest = await snapshotServer({ name: 'budget', url, headers: { Authorization: 'Bearer user-1' } })

        expect(manifest.tools.map(tool => tool.name)).toEqual(['delete_expense', 'list_expenses'])
        expect(manifest.instructions).toBe('Budget tools.')
        expect(seen.length).toBeGreaterThan(0)
        expect(seen.every(headers => headers.authorization === 'Bearer user-1')).toBe(true)
    })

    it('hangs up on a server that accepts the connection and never answers', async () => {
        let hungUp: () => void = () => undefined
        const closed = new Promise<void>(resolve => { hungUp = resolve })
        const silent = createServer((_, response) => { response.on('close', hungUp) })
        await new Promise<void>(resolve => { silent.listen(0, '127.0.0.1', resolve) })
        const silentUrl = `http://127.0.0.1:${String((silent.address() as AddressInfo).port)}/mcp`

        await expect(snapshotServer({ name: 'silent', url: silentUrl }, connectHttp, 200)).rejects.toThrow('MCP server "silent" did not answer within 200 ms')
        await closed // before the fix this took the SDK's own 60 s request timeout, past the test timeout
        await new Promise(resolve => { silent.close(resolve) })
    })
})
