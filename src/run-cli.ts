import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import type { TrustedMcp } from 'openloops/core'

import type { Severity } from './compare.js'
import { formatVerdict } from './format.js'
import { DEFAULT_LOCKFILE, emptyLockfile, lockEntry, readLockfile, withServer, writeLockfile } from './lockfile.js'
import { connectHttp, DEFAULT_TIMEOUT_MS, snapshotServer, type ConnectMcp } from './snapshot.js'
import { printable } from './text.js'
import { createVerifier } from './verify.js'
import { PACKAGE_VERSION } from './version.js'

export const DEFAULT_CONFIG = 'mcp-lock.config.json'

const USAGE = `Usage: openloops-mcp-lock <command> [options]

Commands:
  lock     Snapshot every server in the config and write the lockfile
  check    Compare every server with the lockfile; exit 1 on drift

Options:
  -c, --config <file>     Servers to lock (default: ${DEFAULT_CONFIG})
  -l, --lockfile <file>   Lockfile path (default: ${DEFAULT_LOCKFILE})
      --fail-on <level>   check: lowest severity that fails, low | medium | high (default: medium)
      --timeout <ms>      Time each server has to answer (default: ${String(DEFAULT_TIMEOUT_MS)})
      --json              check: print the verdicts as JSON
  -h, --help              Show this help
  -v, --version           Show the version

The config lists the servers your code passes as trustedMcps:
  { "servers": [{ "name": "budget", "url": "https://budget.example.com/mcp",
                  "headers": { "Authorization": "Bearer \${BUDGET_TOKEN}" } }] }
\${VAR} in a header is read from the environment, so the config holds no secret.`

export interface CliIo {
    cwd: string
    env: Record<string, string | undefined>
    stdout: (text: string) => void
    stderr: (text: string) => void
    connect?: ConnectMcp
}

class UsageError extends Error {}

const SEVERITIES: readonly Severity[] = ['low', 'medium', 'high']

const isSeverity = (value: string): value is Severity => (SEVERITIES as readonly string[]).includes(value)

const interpolate = (value: string, env: CliIo['env'], where: string): string =>
    value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name: string) => {
        const found = env[name]
        if (found === undefined) throw new UsageError(`${where} uses \${${name}}, which is not set in the environment`)
        return found
    })

/** Reads the server list, resolving `${VAR}` in headers from the environment. */
export const readConfig = async (path: string, env: CliIo['env']): Promise<TrustedMcp[]> => {
    let json: unknown
    try {
        json = JSON.parse(await readFile(path, 'utf8'))
    } catch (error) {
        throw new UsageError(`Cannot read the config ${path}: ${error instanceof Error ? error.message : String(error)}`)
    }
    const servers = (json as { servers?: unknown } | null)?.servers
    if (!Array.isArray(servers)) throw new UsageError(`${path} needs a "servers" array`)

    const names = new Set<string>()
    return servers.map((raw: unknown, index): TrustedMcp => {
        const server = raw as { name?: unknown, url?: unknown, headers?: unknown } | null
        const where = `${path} servers[${index}]`
        if (typeof server?.name !== 'string' || typeof server.url !== 'string') throw new UsageError(`${where} needs a name and a url`)
        if (names.has(server.name)) throw new UsageError(`${where}: the name "${server.name}" is used twice`)
        names.add(server.name)
        const headers = server.headers
        if (headers !== undefined && (typeof headers !== 'object' || headers === null || Array.isArray(headers) || Object.values(headers).some(value => typeof value !== 'string'))) {
            throw new UsageError(`${where}: headers must be an object of texts`)
        }
        return {
            name: server.name,
            url: server.url,
            ...(headers ? { headers: Object.fromEntries(Object.entries(headers as Record<string, string>).map(([key, value]) => [key, interpolate(value, env, `${where} header ${key}`)])) } : {}),
        }
    })
}

const lock = async (servers: TrustedMcp[], lockfile: string, timeoutMs: number, io: CliIo, connect: ConnectMcp): Promise<number> => {
    let next = emptyLockfile()
    for (const server of servers) {
        const manifest = await snapshotServer(server, connect, timeoutMs)
        next = withServer(next, server.name, lockEntry(server.url, manifest))
        io.stdout(`locked ${server.name}  ${String(manifest.tools.length)} tools  ${manifest.hash.slice(0, 12)}`)
    }
    await writeLockfile(next, lockfile)
    io.stdout(`wrote ${lockfile}`)
    return 0
}

interface CheckOptions { lockfile: string, failOn: Severity, json: boolean, timeoutMs: number }

const check = async (servers: TrustedMcp[], { lockfile, failOn, json, timeoutMs }: CheckOptions, io: CliIo, connect: ConnectMcp): Promise<number> => {
    const lockData = await readLockfile(lockfile)
    const result = await createVerifier({ lock: lockData, failOn, connect, timeoutMs, cacheTtlMs: 0 })(servers)
    const locked = Object.keys(lockData.servers).filter(name => !servers.some(server => server.name === name))

    if (json) {
        io.stdout(JSON.stringify({ ok: result.ok, verdicts: result.verdicts, lockedButNotConfigured: locked }, null, 2))
    } else {
        for (const verdict of result.verdicts) io.stdout(formatVerdict(verdict))
        for (const name of locked) io.stdout(`note  ${name}  is in the lockfile but not in the config`)
        const drifted = result.verdicts.some(verdict => verdict.status === 'drift')
        if (!result.ok) io.stdout(`Lock check failed (fail-on: ${failOn}).`)
        else io.stdout(drifted ? `Lock check passed: every change is below the fail-on level (${failOn}).` : 'All trusted MCP servers match the lockfile.')
    }
    return result.ok ? 0 : 1
}

/** The CLI as a function, so it can be tested without a child process. Returns the exit code. */
export const runCli = async (argv: string[], io: CliIo): Promise<number> => {
    try {
        const { values, positionals } = parseArgs({
            args: argv,
            allowPositionals: true,
            options: {
                config: { type: 'string', short: 'c', default: DEFAULT_CONFIG },
                lockfile: { type: 'string', short: 'l', default: DEFAULT_LOCKFILE },
                'fail-on': { type: 'string', default: 'medium' },
                timeout: { type: 'string', default: String(DEFAULT_TIMEOUT_MS) },
                json: { type: 'boolean', default: false },
                help: { type: 'boolean', short: 'h', default: false },
                version: { type: 'boolean', short: 'v', default: false },
            },
        })
        if (values.version) { io.stdout(PACKAGE_VERSION); return 0 }
        const [command, ...rest] = positionals
        if (values.help || command === undefined) { io.stdout(USAGE); return command === undefined && !values.help ? 2 : 0 }
        if (rest.length) throw new UsageError(`Unexpected argument: ${rest.join(' ')}`)

        const failOn = values['fail-on']
        if (!isSeverity(failOn)) throw new UsageError(`--fail-on must be one of ${SEVERITIES.join(', ')}`)

        const timeoutMs = Number(values.timeout)
        if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) throw new UsageError('--timeout must be a positive number of milliseconds')

        const servers = await readConfig(resolve(io.cwd, values.config), io.env)
        const lockfile = resolve(io.cwd, values.lockfile)
        const connect = io.connect ?? connectHttp

        if (command === 'lock') return await lock(servers, lockfile, timeoutMs, io, connect)
        if (command === 'check') return await check(servers, { lockfile, failOn, json: values.json, timeoutMs }, io, connect)
        throw new UsageError(`Unknown command "${command}"`)
    } catch (error) {
        io.stderr(`openloops-mcp-lock: ${printable(error instanceof Error ? error.message : String(error))}`)
        const isUsage = error instanceof UsageError || (error instanceof TypeError && String((error as NodeJS.ErrnoException).code).startsWith('ERR_PARSE_ARGS'))
        if (isUsage) io.stderr('Run "openloops-mcp-lock --help" for usage.')
        return 2
    }
}
