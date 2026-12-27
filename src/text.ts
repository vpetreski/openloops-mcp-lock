const NAMED: Record<string, string> = { '\n': '\\n', '\r': '\\r', '\t': '\\t' }

/**
 * Makes text that came from a server safe to print on one line. Tool names, parameter names and HTTP error bodies are
 * the server's to choose, so a newline could forge a line of the report or a CI workflow command, and an escape
 * sequence could erase one. Control, format (bidi, zero-width, tag) and line separator characters are shown as escapes.
 */
export const printable = (text: string): string =>
    text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, char => NAMED[char] ?? `\\u{${(char.codePointAt(0) ?? 0).toString(16)}}`)
