import type { Comparison } from './compare.js'
import type { ServerVerdict } from './verify.js'

const short = (hash: string): string => hash.slice(0, 12)

/** One readable block per finding, for terminals and CI logs. */
export const formatComparison = (name: string, comparison: Comparison): string => {
    if (comparison.status === 'match') return `ok    ${name}  ${short(comparison.liveHash)}`
    const lines = [`DRIFT ${name}  ${short(comparison.lockedHash)} -> ${short(comparison.liveHash)}  (highest: ${comparison.severity ?? 'none'})`]
    for (const finding of comparison.findings) lines.push(`      [${finding.severity}] ${finding.message}`)
    if (!comparison.openloopsNeedsUserReview && comparison.findings.some(finding => finding.severity !== 'low')) {
        lines.push('      note: needsUserReview() is false for this diff, so for a server a user added, openloops\' model review could approve it without the user')
    }
    return lines.join('\n')
}

export const formatVerdict = (verdict: ServerVerdict): string => {
    switch (verdict.status) {
        case 'match':
        case 'drift':
            return verdict.comparison ? formatComparison(verdict.name, verdict.comparison) : `ok    ${verdict.name}`
        case 'unlocked':
            return `NEW   ${verdict.name}  not in the lockfile`
        case 'url-changed':
            return `URL   ${verdict.name}  ${verdict.url} is not the locked URL`
        case 'error':
            return `ERROR ${verdict.name}  ${verdict.error ?? 'unknown error'}`
    }
}
