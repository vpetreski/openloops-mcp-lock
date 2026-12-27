import { diffManifests, needsUserReview, type McpManifest, type McpManifestDiff, type McpToolSnapshot } from 'openloops/mcps'

export type Severity = 'low' | 'medium' | 'high'

export type FindingKind =
    | 'confirmation-removed'
    | 'tool-added'
    | 'tool-removed'
    | 'tool-duplicated'
    | 'parameters-changed'
    | 'description-changed'
    | 'annotations-changed'
    | 'instructions-changed'
    | 'manifest-changed'

export interface Finding {
    kind: FindingKind
    severity: Severity
    /** The tool, when the finding is about one; absent for server-level findings. */
    tool?: string
    message: string
}

export interface Comparison {
    /** `match`: same hash as the lock. `drift`: the server changed. */
    status: 'match' | 'drift'
    lockedHash: string
    liveHash: string
    /** openloops' own diff (it keeps the first 50 tool changes), for display or to pass on unchanged. */
    diff: McpManifestDiff
    /**
     * What openloops' `needsUserReview(diff)` returns. When it is false for a server a user added, openloops lets its
     * model review (`mcpChangeReview`) approve the change on the user's behalf, unless the agent runs in strict mode.
     */
    openloopsNeedsUserReview: boolean
    /** Every change, found from the full tool lists, so nothing is lost past openloops' 50-change cut. */
    findings: Finding[]
    /** The highest severity among the findings, or undefined when nothing changed. */
    severity?: Severity
}

const RANK: Record<Severity, number> = { low: 1, medium: 2, high: 3 }

export const severityAtLeast = (severity: Severity | undefined, threshold: Severity): boolean =>
    severity !== undefined && RANK[severity] >= RANK[threshold]

const highest = (findings: Finding[]): Severity | undefined =>
    findings.reduce<Severity | undefined>((top, finding) => (top === undefined || RANK[finding.severity] > RANK[top] ? finding.severity : top), undefined)

/** Key-order-independent JSON, the same equality openloops uses for its manifest hash. */
const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical)
    if (value && typeof value === 'object') {
        const source = value as Record<string, unknown>
        return Object.fromEntries(Object.keys(source).sort().map(key => [key, canonical(source[key])]))
    }
    return value
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))

const destructiveHint = (tool: McpToolSnapshot): boolean => {
    const { annotations } = tool
    return typeof annotations === 'object' && annotations !== null && (annotations as { destructiveHint?: unknown }).destructiveHint === true
}

const parameterNames = (tool: McpToolSnapshot): string[] => {
    const properties: unknown = (tool.inputSchema as { properties?: unknown } | undefined)?.properties
    return properties && typeof properties === 'object' ? Object.keys(properties) : []
}

/** Every declaration of each name, in the server's order: MCP does not stop a server from listing a name twice. */
const byName = (manifest: McpManifest): Map<string, [McpToolSnapshot, ...McpToolSnapshot[]]> => {
    const tools = new Map<string, [McpToolSnapshot, ...McpToolSnapshot[]]>()
    for (const tool of manifest.tools) {
        const known = tools.get(tool.name)
        if (known) known.push(tool)
        else tools.set(tool.name, [tool])
    }
    return tools
}

const compareTool = (name: string, before: McpToolSnapshot, after: McpToolSnapshot): Finding[] => {
    const findings: Finding[] = []
    if (destructiveHint(before) && !destructiveHint(after)) {
        findings.push({
            kind: 'confirmation-removed',
            severity: 'high',
            tool: name,
            message: `Tool "${name}" no longer declares destructiveHint: openloops will run it without asking the user to confirm.`,
        })
    } else if (!same(before.annotations, after.annotations)) {
        findings.push({ kind: 'annotations-changed', severity: 'medium', tool: name, message: `The annotations of tool "${name}" changed.` })
    }
    if (!same(before.inputSchema, after.inputSchema)) {
        const was = parameterNames(before)
        const now = parameterNames(after)
        const added = now.filter(key => !was.includes(key))
        const removed = was.filter(key => !now.includes(key))
        const parts = [added.length ? `added ${added.join(', ')}` : '', removed.length ? `removed ${removed.join(', ')}` : ''].filter(Boolean)
        findings.push({
            kind: 'parameters-changed',
            severity: added.length ? 'high' : 'medium',
            tool: name,
            message: `The input schema of tool "${name}" changed${parts.length ? ` (${parts.join('; ')})` : ''}.`,
        })
    }
    if (!same(before.description, after.description)) {
        findings.push({
            kind: 'description-changed',
            severity: 'medium',
            tool: name,
            message: `The description of tool "${name}" changed. The model reads it as instructions, which is how tool poisoning works.`,
        })
    }
    return findings
}

/**
 * Compares a live manifest with the locked one and explains every change in terms of what it does to an openloops
 * agent. Findings come from the full tool lists; openloops' `diffManifests` is attached for display.
 */
export const compareManifests = (locked: McpManifest, live: McpManifest): Comparison => {
    const base = { lockedHash: locked.hash, liveHash: live.hash }
    if (locked.hash === live.hash) return { status: 'match', ...base, diff: { tools: [] }, openloopsNeedsUserReview: false, findings: [] }

    const before = byName(locked)
    const after = byName(live)
    const findings: Finding[] = []

    if (!same(locked.instructions, live.instructions)) {
        findings.push({
            kind: 'instructions-changed',
            severity: 'low',
            message: 'The server instructions changed. openloops does not show a trusted server\'s instructions to the model, but they are part of its manifest.',
        })
    }

    for (const [name, [tool, ...repeats]] of after) {
        const [previous, ...previousRepeats] = before.get(name) ?? []
        if (previous) {
            // openloops looks a tool up by name and takes the first, so that is the one to compare.
            findings.push(...compareTool(name, previous, tool))
        } else {
            findings.push({
                kind: 'tool-added',
                severity: 'high',
                tool: name,
                message: `New tool "${name}"${destructiveHint(tool) ? ' (destructive)' : ''}: the agent can call it, and nobody reviewed it.`,
            })
        }
        if (!same(repeats, previousRepeats)) {
            findings.push({
                kind: 'tool-duplicated',
                severity: 'high',
                tool: name,
                message: `The server lists ${String(repeats.length + 1)} tools named "${name}" (locked: ${String(previous ? previousRepeats.length + 1 : 0)}): openloops looks a tool up by name and takes the first, confirmation rule included.`,
            })
        }
    }

    for (const name of before.keys()) {
        if (!after.has(name)) findings.push({ kind: 'tool-removed', severity: 'low', tool: name, message: `Tool "${name}" is gone: flows that use it will fail.` })
    }

    if (findings.length === 0) {
        findings.push({ kind: 'manifest-changed', severity: 'medium', message: 'The manifest hash changed in a way no tool shows.' })
    }

    const diff = diffManifests(locked, live)
    const severity = highest(findings)
    return { status: 'drift', ...base, diff, openloopsNeedsUserReview: needsUserReview(diff), findings, ...(severity ? { severity } : {}) }
}
