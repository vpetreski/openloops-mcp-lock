# Security policy

## Reporting a vulnerability

Report it privately through GitHub:
[open a private report](https://github.com/vpetreski/openloops-mcp-lock/security/advisories/new). Please do not open a
public issue for it. A lockfile, a config without its secrets, and the `tools/list` answer that shows the problem are
the most useful things to include.

## Supported versions

Fixes go into the latest release on [npm](https://www.npmjs.com/package/openloops-mcp-lock).

## What counts

This package exists to notice when a trusted MCP server changes, so these are vulnerabilities:

- a change in a server's tools or instructions that `check` or `createVerifier` reports as a match, or rates lower than
  the table in the [README](README.md#what-counts-as-drift) says;
- a server that is kept in `trustedMcps` when the policy says to drop it;
- a header value or another secret that ends up in the lockfile, the report or an error;
- text from a server that forges or erases part of the CLI's report.

The cases under [Limits](README.md#limits) are known and documented: a server that changes between the check and the
run, for example. The lockfile's hash catches accidental edits, not a person who can write to your repository. Problems
in openloops or in the MCP SDK belong to those projects.
