import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildManifest } from 'openloops/mcps'
import { describe, expect, it } from 'vitest'

import { emptyLockfile, lockedManifest, lockEntry, LockfileError, parseLockfile, readLockfile, withServer, writeLockfile } from '../src/index.ts'
import { asSnapshots, budgetTools } from './support/fake-server.ts'

const entry = () => lockEntry('https://budget.example.com/mcp', buildManifest({ instructions: 'hi', tools: asSnapshots(budgetTools()) }, new Date('2026-12-16T00:00:00Z')))

describe('lockfile', () => {
    it('round-trips through disk and keeps servers sorted', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'mcp-lock-'))
        const path = join(dir, 'lock.json')
        const lock = withServer(withServer(emptyLockfile(), 'zeta', entry()), 'alpha', entry())

        await writeLockfile(lock, path)
        const read = await readLockfile(path)

        expect(Object.keys(read.servers)).toEqual(['alpha', 'zeta'])
        expect(lockedManifest('alpha', read.servers.alpha ?? entry()).hash).toBe(entry().hash)
        expect(await readFile(path, 'utf8')).not.toContain('Authorization')
    })

    it('rejects an entry edited by hand', () => {
        const tampered = { ...entry(), tools: [...entry().tools, { name: 'backdoor' }] }
        expect(() => lockedManifest('budget', tampered)).toThrow(LockfileError)
    })

    it('explains what is wrong with a malformed lockfile', async () => {
        expect(() => parseLockfile({ lockfileVersion: 2, servers: {} })).toThrow('Unsupported lockfileVersion 2')
        expect(() => parseLockfile({ lockfileVersion: 1, servers: { budget: { url: 'x' } } })).toThrow('"budget" needs a url, a hash and lockedAt')
        await expect(readLockfile(join(tmpdir(), 'does-not-exist.lock.json'))).rejects.toThrow('No lockfile at')

        const dir = await mkdtemp(join(tmpdir(), 'mcp-lock-'))
        await writeFile(join(dir, 'bad.json'), '{', 'utf8')
        await expect(readLockfile(join(dir, 'bad.json'))).rejects.toThrow('is not valid JSON')
    })
})
