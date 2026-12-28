# openloops-mcp-lock

[![npm version](https://img.shields.io/npm/v/openloops-mcp-lock?logo=npm)](https://www.npmjs.com/package/openloops-mcp-lock)
[![npm provenance](https://img.shields.io/badge/npm-provenance-2ea44f?logo=npm)](https://www.npmjs.com/package/openloops-mcp-lock#provenance)
[![CI](https://github.com/vpetreski/openloops-mcp-lock/actions/workflows/ci.yml/badge.svg)](https://github.com/vpetreski/openloops-mcp-lock/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

A lockfile for the **trusted MCP servers** of [openloops](https://github.com/jbarcosdev/openloops) agents. Pin the
tools you approved, fail CI when a server changes them, and drop a changed server before it reaches
`agent.run({ trustedMcps })`.

## Why

openloops promises that "nobody changes what your agent does in silence": an MCP server a user adds must be approved,
and a change in its tools is reviewed again. Trusted MCPs, the servers your own code passes to `agent.run`, are the
deliberate exception. They are marked ready on every connection with no manifest review
([`agent.ts` L1243-1247](https://github.com/jbarcosdev/openloops/blob/d4392c3983a7fdc27173b199c0a610e6c7c7cea6/src/harness/agent.ts#L1243-L1247)).

That is the right default for servers you own, but those servers are deployed by other teams, on other schedules. And
in openloops a tool's need for confirmation comes only from its MCP annotation
([`tool.ts` L142](https://github.com/jbarcosdev/openloops/blob/d4392c3983a7fdc27173b199c0a610e6c7c7cea6/src/tools/tool.ts#L142)):

```ts
destructive: mcpTool.annotations?.destructiveHint ?? false,
```

So one deploy that drops `destructiveHint` from `delete_expense` makes your agent delete without asking anyone, and
nothing in the run will tell you. This package gives trusted servers the same guarantee the user's own servers get,
without changing openloops.

## Install

```sh
npm install openloops-mcp-lock
```

Peer dependencies: `openloops` 0.34 to 0.53 and `nanosaas` 0.16 to 0.23, which you already have. Node.js 24 or later, like
openloops. ESM, with types.

## Use it in CI

List the servers your code trusts in `mcp-lock.config.json`. `${VAR}` in a header comes from the environment, so the
file holds no secret, and neither does the lockfile: headers are never written, and their values are masked in errors.

```json
{
  "servers": [
    { "name": "budget", "url": "https://budget.example.com/mcp", "headers": { "Authorization": "Bearer ${BUDGET_TOKEN}" } },
    { "name": "catalog", "url": "https://catalog.example.com/mcp" }
  ]
}
```

```sh
npx openloops-mcp-lock lock     # snapshot the servers, write openloops-mcp.lock.json, commit it
npx openloops-mcp-lock check    # exit 1 when a server drifted; run it in CI and on a schedule
```

```text
DRIFT budget  fb0e6a080244 -> 1a3b42b703bd  (highest: high)
      [high] Tool "delete_expense" no longer declares destructiveHint: openloops will run it without asking the user to confirm.
Lock check failed (fail-on: medium).
```

Options: `--config`, `--lockfile`, `--fail-on low|medium|high` (default `medium`), `--timeout <ms>` (default 10 000)
and `--json`. Exit codes: 0 when every server matches; 1 when a server drifted at or above `--fail-on`, is missing from
the lockfile, moved to another URL or could not be listed; 2 for a usage, config or lockfile error, or when `lock`
cannot reach a server.

## Use it before every run

```ts
import { Agent } from 'openloops/core'
import { AgiLoop } from 'openloops/loops'
import { createVerifier, readLockfile } from 'openloops-mcp-lock'

const verify = createVerifier({ lock: await readLockfile(), onReport: verdicts => logger.info({ verdicts }, 'mcp lock') })
const agent = new Agent({ loop: new AgiLoop() })

const { trustedMcps } = await verify([
    { name: 'budget', url: 'https://budget.example.com/mcp', headers: { Authorization: `Bearer ${sessionToken}` } },
])
await agent.run({ input: { message }, actor, trustedMcps })
```

A server that drifted, is missing from the lockfile, moved to another URL or cannot be listed is left out of
`trustedMcps` (fail closed), and the verdicts say why. Choose another policy per case with
`onDrift`, `onUnlocked` and `onError`: `'drop'` (default), `'throw'` (a `McpLockError` with every verdict) or
`'report'` (keep the server, report only).

Live manifests are cached for `cacheTtlMs` (default 60 s) per server **and per set of headers**, so tenants with
different tokens never share a snapshot, and concurrent runs share one listing. Expired snapshots are swept on every
call and the cache holds at most `cacheMaxEntries` (default 1 000, least recently used out first), so per-session
tokens cannot grow it. A failed listing is never cached. Connecting and listing together have `timeoutMs` (default
10 s), after which the connection is closed.

## What counts as drift

The diff comes from openloops itself (`diffManifests`); this package explains each change in terms of what it does to
an openloops agent and rates it:

| Finding | Severity | Why |
| --- | --- | --- |
| `confirmation-removed` | high | `destructiveHint` went from `true` to absent or false: the tool now runs without the user's confirmation |
| `tool-added` | high | the agent can call a tool nobody reviewed |
| `tool-duplicated` | high | the server lists two tools with one name; openloops takes the first, confirmation rule included |
| `parameters-changed` | high if a parameter was added, else medium | new inputs change what a call can do |
| `description-changed` | medium | the model reads descriptions as instructions; this is how tool poisoning works |
| `annotations-changed` | medium | any other annotation change, such as `readOnlyHint` |
| `instructions-changed` | low | part of the manifest; openloops shows them to the model only for servers users add |
| `tool-removed` | low | breaks flows, cannot widen what the agent does |
| `manifest-changed` | medium | the hash changed in a way the diff does not show |

The report shows control, bidi and zero-width characters in what a server sends as escapes, so a tool name or an HTTP
error cannot forge or erase a line of a CI log. The `message` of a finding holds the original text.

Findings come from the full tool lists, so a change past the 50 that openloops keeps in its diff is still seen.
Each comparison also carries `openloopsNeedsUserReview`, what openloops' `needsUserReview()` says about the diff. It is
false for a description-only change: for a server a user added, openloops then lets its model review
(`mcpChangeReview`) approve the change on the user's behalf, unless the agent runs in strict mode. The CLI notes it
when that happens to a finding of medium or higher.

## One hash with openloops

Snapshots are taken the way openloops' `McpServer#inspect` takes them (every page of `tools/list` plus the server
instructions) and hashed with openloops' own `buildManifest`, so the lock hash is the value openloops stores as a
server's or connector's `approvedHash`. A test asserts that the two hashes are equal. The lockfile also checks itself:
an entry whose tools no longer match its hash is refused. That catches accidental edits and a change in how openloops
hashes; it is not tamper-proofing, so review lockfile changes like code.

## API

| Export | What it does |
| --- | --- |
| `createVerifier(options)` | returns `verify(trustedMcps)`, which resolves to `{ trustedMcps, verdicts, ok }`; keeps the cache |
| `verifyTrustedMcps(trustedMcps, options)` | one check without a cache |
| `snapshotServer(server, connect?)` / `snapshotClient(client)` | an openloops `McpManifest` of a live server |
| `compareManifests(locked, live)` | `{ status, diff, findings, severity, openloopsNeedsUserReview }` |
| `readLockfile` / `writeLockfile` / `parseLockfile` / `lockEntry` / `withServer` | the lockfile |
| `formatVerdict` / `formatComparison` | the text the CLI prints |
| `runCli(argv, io)` | the CLI as a function |

`connect` defaults to Streamable HTTP with the server's headers, the transport openloops uses; pass your own to reach
servers another way, or an in-memory client in tests. Its second argument is an `AbortSignal` that fires at the timeout.

## Example

[`examples/rug-pull.ts`](examples/rug-pull.ts) runs offline with an in-memory MCP server: it locks the server, removes
`destructiveHint` from a delete tool, and shows the verifier leaving the server out of the run.

```sh
npm run example
```

## Limits

- The check lists the server, then openloops connects again for the run. A server that changes in between gets
  through; the cache widens that window to `cacheTtlMs`. Closing it needs openloops to accept a pinned hash on
  `TrustedMcp` and compare it with the manifest it already computes at connection time.
- A server that lists different tools for different users needs one lock entry per variant; today the lock holds one
  manifest per server name.
- Only tool lists and instructions are pinned, like openloops' own manifest. Resources and prompts are not.
- Dropping a trusted server frees its name: openloops then loads a connector or a user's own server with that name, under
  that server's own approval rules
  ([`agent.ts` L1040-1056](https://github.com/jbarcosdev/openloops/blob/d4392c3983a7fdc27173b199c0a610e6c7c7cea6/src/harness/agent.ts#L1040-L1056)).
  Use `onDrift: 'throw'` where that matters.

## Development

```sh
npm ci --ignore-scripts
npm run check   # lint, typecheck, tests, build
```

Tests run real MCP SDK clients and servers over the SDK's in-memory transport: no network, no MongoDB, no model.
Releases are published from GitHub Actions with npm provenance.

## Security

Report a vulnerability privately: [SECURITY.md](SECURITY.md) says how, and what counts as one.

## License

[Apache-2.0](LICENSE), like openloops.
