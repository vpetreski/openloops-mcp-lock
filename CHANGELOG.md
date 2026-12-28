# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.2.0] - 2026-12-27

### Changed

- Accepts openloops 0.34.2 to 0.53 and nanosaas 0.16.1 to 0.23. CI runs the tests against both ends of the range.

### Fixed

- A server that listed a tool twice, first without `destructiveHint` and then as locked, passed the check when its only
  other change was rated low. A repeated name is now a `tool-duplicated` finding, rated high, and the first tool with a
  name is the one compared, because it is the one openloops uses.
- Tool names, parameter names and HTTP errors reached the terminal unescaped, so a server could forge or erase lines of
  the report, or print a GitHub Actions workflow command. Control and format characters are now shown as escapes.
- A server that accepted the connection and never answered the MCP handshake kept its connection, and the CLI process,
  open for the SDK's 60 s after `--timeout` had passed. The connection now closes at the timeout, and a custom `connect`
  gets an `AbortSignal` as its second argument to do the same.
- An error could contain a header value: fetch quotes a header it refuses, for example a token with a line break in it,
  and a server may echo the request. Header values are now masked in the errors of a snapshot.
- `check` ended with "All trusted MCP servers match the lockfile." when a server had changed below `--fail-on`.

## [0.1.0] - 2026-12-16

### Added

- `openloops-mcp-lock lock` and `check`: snapshot the trusted MCP servers of an openloops agent into
  `openloops-mcp.lock.json` and fail CI when one drifts. `${VAR}` headers come from the environment; the lockfile holds
  no header.
- `createVerifier` and `verifyTrustedMcps`: check `trustedMcps` before `agent.run`, with `drop`, `throw` or `report`
  policies for drift, unlocked servers and unreachable servers; a bounded per-server and per-headers cache that
  concurrent runs share; and a timeout that closes the connection.
- `compareManifests`: every change between the locked and the live tool lists, rated by what it does to an openloops
  agent, including the `confirmation-removed` finding for a tool that silently loses `destructiveHint`; openloops' own
  diff and `needsUserReview` result come with it.
- Hash parity with openloops (`buildManifest`), a self-checking lockfile, tests over the SDK's in-memory and Streamable
  HTTP transports, and an offline example.

[Unreleased]: https://github.com/vpetreski/openloops-mcp-lock/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/vpetreski/openloops-mcp-lock/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/vpetreski/openloops-mcp-lock/releases/tag/v0.1.0
