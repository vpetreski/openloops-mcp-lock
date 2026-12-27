import type { Comparison } from './compare.js'
import { printable } from './text.js'
import type { ServerVerdict } from './verify.js'

const short = (hash: string): string => hash.slice(0, 12)

/** One readable line per finding, for terminals and CI logs. */
export const formatComparison = (name: string, comparison: Comparison): string => {
    if (comparison.status === 'match') return `ok    ${printable(name)}  ${short(comparison.liveHash)}`
    const lines = [`DRIFT ${printable(name)}  ${short(comparison.lockedHash)} -> ${short(comparison.liveHash)}  (highest: ${comparison.severity ?? 'none'})`]
    for (const finding of comparison.findings) lines.push(`      [${finding.severity}] ${printable(finding.message)}`)
    if (!comparison.openloopsNeedsUserReview && comparison.findings.some(finding => finding.severity !== 'low')) {
        lines.push('      note: needsUserReview() is false for this diff, so for a server a user added, openloops\' model review could approve it without the user')
    }
    return lines.join('\n')
}

export const formatVerdict = (verdict: ServerVerdict): string => {
    switch (verdict.status) {
        case 'match':
        case 'drift':
            return verdict.comparison ? formatComparison(verdict.name, verdict.comparison) : `ok    ${printable(verdict.name)}`
        case 'unlocked':
            return `NEW   ${printable(verdict.name)}  not in the lockfile`
        case 'url-changed':
            return `URL   ${printable(verdict.name)}  ${printable(verdict.url)} is not the locked URL`
        case 'error':
            return `ERROR ${printable(verdict.name)}  ${printable(verdict.error ?? 'unknown error')}`
    }
}
