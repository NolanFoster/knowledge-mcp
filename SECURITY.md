# Security Policy

## Supported versions

Security fixes are applied to the latest release on the default branch.

## Reporting a vulnerability

Please report security issues privately via GitHub Security Advisories for this
repository, or by emailing the address listed in the repository’s security
contact settings if configured.

Do not open a public issue for vulnerabilities that could enable unauthorized
access, data exfiltration, or privilege escalation.

Include:

- A description of the issue and its impact
- Steps to reproduce
- Affected versions / commit SHAs if known

You should receive an acknowledgment within a few business days.

## Scope notes

- Path traversal and symlink escape reports against the path guard / FS store are in scope.
- Auth bypass for `AUTH_TOKEN` or OAuth scope checks are in scope.
- Issues that require an already-compromised Worker account or R2 credentials are generally out of scope.
