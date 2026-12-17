import { readFile, writeFile } from 'node:fs/promises'
import { buildManifest, type McpManifest, type McpToolSnapshot } from 'openloops/mcps'

/** The current version of the lockfile format. */
export const LOCKFILE_VERSION = 1

/** The default file name, meant to be committed next to the code that builds the agent. */
export const DEFAULT_LOCKFILE = 'openloops-mcp.lock.json'

/**
 * What was approved for one MCP server: its instructions and tools exactly as openloops snapshots them.
 * Headers are never stored, so the lockfile holds no secret.
 */
export interface LockedServer {
    url: string
    /** The manifest hash computed by openloops' own `buildManifest`, the same value it stores as `approvedHash`. */
    hash: string
    instructions?: string
    tools: McpToolSnapshot[]
    lockedAt: string
}

export interface Lockfile {
    lockfileVersion: typeof LOCKFILE_VERSION
    servers: Record<string, LockedServer>
}

export class LockfileError extends Error {
    override name = 'LockfileError'
}

export const emptyLockfile = (): Lockfile => ({ lockfileVersion: LOCKFILE_VERSION, servers: {} })

/** Builds the entry of one server from a manifest taken with `snapshotClient` or `snapshotServer`. */
export const lockEntry = (url: string, manifest: McpManifest): LockedServer => ({
    url,
    hash: manifest.hash,
    ...(manifest.instructions === undefined ? {} : { instructions: manifest.instructions }),
    tools: manifest.tools,
    lockedAt: manifest.fetchedAt.toISOString(),
})

/** Returns a new lockfile with the entry of `name` set; servers stay sorted by name so diffs stay small. */
export const withServer = (lock: Lockfile, name: string, entry: LockedServer): Lockfile => {
    const servers = { ...lock.servers, [name]: entry }
    return { lockfileVersion: LOCKFILE_VERSION, servers: Object.fromEntries(Object.keys(servers).sort().map(key => [key, servers[key] as LockedServer])) }
}

/**
 * Rebuilds the openloops manifest of a locked server and checks that its hash still matches the stored one. This is
 * an integrity check against accidental edits, not tamper-proofing: anyone who edits the file can recompute a hash.
 * Review lockfile changes like code.
 */
export const lockedManifest = (name: string, entry: LockedServer): McpManifest => {
    const manifest = buildManifest({ ...(entry.instructions === undefined ? {} : { instructions: entry.instructions }), tools: entry.tools }, new Date(entry.lockedAt))
    if (manifest.hash !== entry.hash) {
        throw new LockfileError(`The lockfile entry "${name}" does not match its own hash: it was edited, or the installed openloops hashes manifests differently. Run "openloops-mcp-lock lock" again and review the change.`)
    }
    return manifest
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

const isToolSnapshot = (value: unknown): value is McpToolSnapshot =>
    isRecord(value) && typeof value.name === 'string' && (value.description === undefined || typeof value.description === 'string')

/** Validates parsed JSON as a lockfile, with an error that names the broken entry. */
export const parseLockfile = (json: unknown): Lockfile => {
    if (!isRecord(json)) throw new LockfileError('The lockfile must be a JSON object')
    if (json.lockfileVersion !== LOCKFILE_VERSION) throw new LockfileError(`Unsupported lockfileVersion ${JSON.stringify(json.lockfileVersion)}: this version of openloops-mcp-lock reads version ${LOCKFILE_VERSION}`)
    if (!isRecord(json.servers)) throw new LockfileError('The lockfile has no "servers" object')

    const servers: Record<string, LockedServer> = {}
    for (const [name, entry] of Object.entries(json.servers)) {
        if (!isRecord(entry)) throw new LockfileError(`The lockfile entry "${name}" is not an object`)
        const { url, hash, instructions, tools, lockedAt } = entry
        if (typeof url !== 'string' || typeof hash !== 'string' || typeof lockedAt !== 'string') throw new LockfileError(`The lockfile entry "${name}" needs a url, a hash and lockedAt`)
        if (instructions !== undefined && typeof instructions !== 'string') throw new LockfileError(`The lockfile entry "${name}" has instructions that are not text`)
        if (!Array.isArray(tools) || !tools.every(isToolSnapshot)) throw new LockfileError(`The lockfile entry "${name}" has an invalid tools list`)
        servers[name] = { url, hash, ...(instructions === undefined ? {} : { instructions }), tools, lockedAt }
    }
    return { lockfileVersion: LOCKFILE_VERSION, servers }
}

export const readLockfile = async (path: string = DEFAULT_LOCKFILE): Promise<Lockfile> => {
    let text: string
    try {
        text = await readFile(path, 'utf8')
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new LockfileError(`No lockfile at ${path}. Create it with "openloops-mcp-lock lock".`)
        throw error
    }
    let json: unknown
    try {
        json = JSON.parse(text)
    } catch {
        throw new LockfileError(`${path} is not valid JSON`)
    }
    return parseLockfile(json)
}

export const writeLockfile = async (lock: Lockfile, path: string = DEFAULT_LOCKFILE): Promise<void> => {
    await writeFile(path, `${JSON.stringify(lock, null, 2)}\n`, 'utf8')
}
