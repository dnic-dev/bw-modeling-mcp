# Security Policy

## Supported versions

Security fixes are released as a new version of the current major line (2.x).
Older versions do not receive backports; please update to the latest release.

## Reporting a vulnerability

Please do not open a public issue for security problems.
Report them privately via GitHub's "Report a vulnerability" button on the
Security tab of this repository. Reports are handled on a best-effort basis.

## Using the server safely

- Stay on the latest release; security fixes are only shipped there.
- Connect with each person's own BW user (or principal propagation on SAP BTP),
  not a shared technical user, so that BW authorizations and change logs
  stay attributable to the person working with the MCP.
- Never commit connection credentials; keep them in environment variables
  or a secrets store.
