# Security policy

## Reporting a vulnerability

Please **don't open a public issue** for a security problem. Report it privately through GitHub instead:

1. Open the repo's **Security** tab: <https://github.com/mattyhill412/loomwork/security>.
2. Choose **Report a vulnerability**.
3. Say what the problem is, which version you used, how to reproduce it, and what an attacker could do with it.

Leave out real credentials, tokens and private project files. The report stays private between you and the maintainers until a fix is out.

## Supported versions

Fixes go into the newest release. Please check that the problem still happens there first.

## Worth reporting

- Anything that reads, stores, logs or sends Claude or GitHub credentials. Loomwork should never do this.
- A way for a project's files, or an agent's output, to run code or reach files outside the project through Loomwork itself.
- A way for page content in the app window to get past the preload bridge.
- Problems in how updates are found, downloaded or started.

For problems in Claude Code itself, report to Anthropic.
