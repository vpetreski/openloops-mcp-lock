import { createServer, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
// The low-level Server gives exact control of tools/list.
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { snapshotServer } from '../src/index.ts'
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
})
