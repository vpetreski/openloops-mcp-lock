# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [0.1.0] - 2026-12-16

### Added

- `openloops-mcp-lock lock` and `check`: snapshot the trusted MCP servers of an openloops agent into
  `openloops-mcp.lock.json` and fail CI when one drifts. `${VAR}` headers come from the environment; the lockfile holds
  no header.
- `createVerifier` and `verifyTrustedMcps`: check `trustedMcps` before `agent.run`, with `drop`, `throw` or `report`
  policies for drift, unlocked servers and unreachable servers, a per-server and per-headers cache, and a timeout.
- `compareManifests`: openloops' own manifest diff, rated by what each change does to an agent, including the
  `confirmation-removed` finding for a tool that silently loses `destructiveHint`.
- Hash parity with openloops (`buildManifest`), a self-checking lockfile, and an offline example.

[0.1.0]: https://github.com/vpetreski/openloops-mcp-lock/releases/tag/v0.1.0
