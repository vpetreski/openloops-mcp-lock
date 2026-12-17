import { diffManifests, needsUserReview, type McpManifest, type McpManifestDiff, type McpToolSnapshot } from 'openloops/mcps'

export type Severity = 'low' | 'medium' | 'high'

export type FindingKind =
    | 'confirmation-removed'
    | 'tool-added'
    | 'tool-removed'
    | 'parameters-changed'
    | 'description-changed'
    | 'annotations-changed'
    | 'instructions-changed'
    | 'manifest-changed'

export interface Finding {
    kind: FindingKind
    severity: Severity
    /** The tool, when the finding is about one; absent for server instructions. */
    tool?: string
    message: string
}

export interface Comparison {
    /** `match`: same hash as the lock. `drift`: the server changed. */
    status: 'match' | 'drift'
    lockedHash: string
    liveHash: string
    /** openloops' own diff, so it can be shown or passed on unchanged. */
    diff: McpManifestDiff
    /** What openloops' `needsUserReview` says about this diff for a user-added server. */
    openloopsWouldAskUser: boolean
    findings: Finding[]
    /** The highest severity among the findings, or undefined when nothing changed. */
    severity?: Severity
}

const RANK: Record<Severity, number> = { low: 1, medium: 2, high: 3 }

export const severityAtLeast = (severity: Severity | undefined, threshold: Severity): boolean =>
    severity !== undefined && RANK[severity] >= RANK[threshold]

const highest = (findings: Finding[]): Severity | undefined =>
    findings.reduce<Severity | undefined>((top, finding) => (top === undefined || RANK[finding.severity] > RANK[top] ? finding.severity : top), undefined)

const destructiveHint = (tool: McpToolSnapshot | undefined): boolean => {
    const annotations = tool?.annotations
    return typeof annotations === 'object' && annotations !== null && (annotations as { destructiveHint?: unknown }).destructiveHint === true
}

const byName = (manifest: McpManifest): Map<string, McpToolSnapshot> => new Map(manifest.tools.map(tool => [tool.name, tool]))

/**
 * Compares a live manifest with the locked one and explains every change in terms of what it does to an
 * openloops agent. The diff itself comes from openloops' `diffManifests`; the classification is this package's.
 */
export const compareManifests = (locked: McpManifest, live: McpManifest): Comparison => {
    const base = { lockedHash: locked.hash, liveHash: live.hash }
    if (locked.hash === live.hash) return { status: 'match', ...base, diff: { tools: [] }, openloopsWouldAskUser: false, findings: [] }

    const diff = diffManifests(locked, live)
    const before = byName(locked)
    const after = byName(live)
    const findings: Finding[] = []

    if (diff.instructions) {
        findings.push({ kind: 'instructions-changed', severity: 'medium', message: 'The server instructions changed. They are part of the openloops manifest, and openloops shows them to the model for servers that users add.' })
    }

    for (const change of diff.tools) {
        const tool = change.name
        if (change.change === 'added') {
            findings.push({
                kind: 'tool-added',
                severity: 'high',
                tool,
                message: `New tool "${tool}"${destructiveHint(after.get(tool)) ? ' (destructive)' : ''}: the agent can call it, and nobody reviewed it.`,
            })
            continue
        }
        if (change.change === 'removed') {
            findings.push({ kind: 'tool-removed', severity: 'low', tool, message: `Tool "${tool}" is gone: flows that use it will fail.` })
            continue
        }
        if (destructiveHint(before.get(tool)) && !destructiveHint(after.get(tool))) {
            findings.push({
                kind: 'confirmation-removed',
                severity: 'high',
                tool,
                message: `Tool "${tool}" no longer declares destructiveHint: openloops will run it without asking the user to confirm.`,
            })
        } else if (change.annotations) {
            findings.push({ kind: 'annotations-changed', severity: 'medium', tool, message: `The annotations of tool "${tool}" changed.` })
        }
        if (change.parameters) {
            const { added, removed } = change.parameters
            const parts = [added.length ? `added ${added.join(', ')}` : '', removed.length ? `removed ${removed.join(', ')}` : ''].filter(Boolean)
            findings.push({
                kind: 'parameters-changed',
                severity: added.length ? 'high' : 'medium',
                tool,
                message: `The input schema of tool "${tool}" changed${parts.length ? ` (${parts.join('; ')})` : ''}.`,
            })
        }
        if (change.description) {
            findings.push({
                kind: 'description-changed',
                severity: 'medium',
                tool,
                message: `The description of tool "${tool}" changed. The model reads it as instructions, which is how tool poisoning works.`,
            })
        }
    }

    if (findings.length === 0) {
        findings.push({ kind: 'manifest-changed', severity: 'medium', message: 'The manifest hash changed in a way the diff does not show (for example past the first 50 changed tools).' })
    }

    const severity = highest(findings)
    return { status: 'drift', ...base, diff, openloopsWouldAskUser: needsUserReview(diff), findings, ...(severity ? { severity } : {}) }
}
