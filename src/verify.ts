import { createHash } from 'node:crypto'
import type { TrustedMcp } from 'openloops/core'
import type { McpManifest } from 'openloops/mcps'

import { compareManifests, severityAtLeast, type Comparison, type Severity } from './compare.js'
import { lockedManifest, type Lockfile } from './lockfile.js'
import { connectHttp, DEFAULT_TIMEOUT_MS, snapshotServer, type ConnectMcp } from './snapshot.js'

/** What to do with a server that fails the check: leave it out of the run, stop the run, or only report it. */
export type Policy = 'drop' | 'throw' | 'report'

export interface VerifyOptions {
    lock: Lockfile
    /** For a server whose tools drifted at or above `failOn`. Default `drop`. */
    onDrift?: Policy
    /** The lowest severity that counts as drift. Default `medium`: a removed tool alone passes. */
    failOn?: Severity
    /** For a trusted server that is not in the lockfile, or whose URL differs from the locked one. Default `drop`. */
    onUnlocked?: Policy
    /** For a server that cannot be reached or listed. Default `drop`: fail closed. */
    onError?: Policy
    /** How long a live manifest is reused, in milliseconds. `0` checks on every call. Default 60 000. */
    cacheTtlMs?: number
    /** The most snapshots kept at once; expired ones are swept on every call, and the least recently used go first. Default 1 000. */
    cacheMaxEntries?: number
    /** Abandons a snapshot that takes longer than this, in milliseconds. Default 10 000. */
    timeoutMs?: number
    /** How to reach a server. Defaults to Streamable HTTP with the server's headers. */
    connect?: ConnectMcp
    /** Called once per call with every server's verdict, for logs or alerts. */
    onReport?: (verdicts: ServerVerdict[]) => void
    now?: () => number
}

export interface ServerVerdict {
    name: string
    url: string
    status: 'match' | 'drift' | 'unlocked' | 'url-changed' | 'error'
    /** Whether the server stays in the returned `trustedMcps`. */
    kept: boolean
    comparison?: Comparison
    error?: string
}

export interface VerifyResult {
    /** The servers that may be passed to `agent.run({ trustedMcps })`, in their original order. */
    trustedMcps: TrustedMcp[]
    verdicts: ServerVerdict[]
    /** True when every server matched its lock (or drifted below `failOn`). */
    ok: boolean
}

export class McpLockError extends Error {
    override name = 'McpLockError'
    /** Every verdict of the call, the failing ones included. */
    readonly verdicts: ServerVerdict[]
    readonly failed: ServerVerdict[]
    constructor (verdicts: ServerVerdict[], failed: ServerVerdict[]) {
        super(`Trusted MCP servers failed the lock check: ${failed.map(verdict => `${verdict.name} (${verdict.status})`).join(', ')}`)
        this.verdicts = verdicts
        this.failed = failed
    }
}

/** Verifies trusted MCP servers before a run. Keeps a cache, so create one verifier per process. */
export type Verifier = (trustedMcps: TrustedMcp[]) => Promise<VerifyResult>

/**
 * The cache key holds a hash of the headers, never the headers: two tenants with different tokens get their
 * own snapshot, because a server may list different tools for different users.
 */
const cacheKey = (server: TrustedMcp): string =>
    createHash('sha256').update(JSON.stringify([server.name, server.url, Object.entries(server.headers ?? {}).sort(([a], [b]) => a.localeCompare(b))])).digest('hex')

export const createVerifier = (options: VerifyOptions): Verifier => {
    const {
        lock,
        onDrift = 'drop',
        failOn = 'medium',
        onUnlocked = 'drop',
        onError = 'drop',
        cacheTtlMs = 60_000,
        cacheMaxEntries = 1_000,
        timeoutMs = DEFAULT_TIMEOUT_MS,
        connect = connectHttp,
        onReport,
        now = Date.now,
    } = options

    const locked = new Map(Object.entries(lock.servers).map(([name, entry]) => [name, { url: entry.url, manifest: lockedManifest(name, entry) }]))
    const cache = new Map<string, { manifest: Promise<McpManifest>, expires: number }>()

    const sweep = (): void => {
        const time = now()
        for (const [key, entry] of cache) if (entry.expires <= time) cache.delete(key)
    }

    const live = (server: TrustedMcp): Promise<McpManifest> => {
        const key = cacheKey(server)
        const hit = cache.get(key)
        if (hit && hit.expires > now()) {
            // Re-insert so the Map's insertion order stays least-recently-used first.
            cache.delete(key)
            cache.set(key, hit)
            return hit.manifest
        }
        const manifest = snapshotServer(server, connect, timeoutMs)
        if (cacheTtlMs > 0) {
            cache.delete(key)
            for (const oldest of cache.keys()) {
                if (cache.size < cacheMaxEntries) break
                cache.delete(oldest)
            }
            cache.set(key, { manifest, expires: now() + cacheTtlMs })
            manifest.catch(() => { if (cache.get(key)?.manifest === manifest) cache.delete(key) })
        }
        return manifest
    }

    const check = async (server: TrustedMcp): Promise<{ verdict: ServerVerdict, policy?: Policy }> => {
        const base = { name: server.name, url: server.url }
        const entry = locked.get(server.name)
        if (!entry) return { verdict: { ...base, status: 'unlocked', kept: onUnlocked === 'report' }, policy: onUnlocked }
        if (entry.url !== server.url) return { verdict: { ...base, status: 'url-changed', kept: onUnlocked === 'report' }, policy: onUnlocked }

        let manifest: McpManifest
        try {
            manifest = await live(server)
        } catch (error) {
            return { verdict: { ...base, status: 'error', kept: onError === 'report', error: error instanceof Error ? error.message : String(error) }, policy: onError }
        }

        const comparison = compareManifests(entry.manifest, manifest)
        if (comparison.status === 'match') return { verdict: { ...base, status: 'match', kept: true, comparison } }
        const fails = severityAtLeast(comparison.severity, failOn)
        return fails
            ? { verdict: { ...base, status: 'drift', kept: onDrift === 'report', comparison }, policy: onDrift }
            : { verdict: { ...base, status: 'drift', kept: true, comparison } }
    }

    return async trustedMcps => {
        sweep()
        const checks = await Promise.all(trustedMcps.map(check))
        const verdicts = checks.map(({ verdict }) => verdict)
        onReport?.(verdicts)
        if (checks.some(({ policy }) => policy === 'throw')) throw new McpLockError(verdicts, checks.filter(({ policy }) => policy !== undefined).map(({ verdict }) => verdict))
        return {
            trustedMcps: trustedMcps.filter((_, index) => verdicts[index]?.kept === true),
            verdicts,
            ok: checks.every(({ policy }) => policy === undefined),
        }
    }
}

/** One-shot form of `createVerifier`, without a cache that outlives the call. */
export const verifyTrustedMcps = (trustedMcps: TrustedMcp[], options: VerifyOptions): Promise<VerifyResult> =>
    createVerifier({ ...options, cacheTtlMs: 0 })(trustedMcps)
