# Security

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use the repository's private vulnerability reporting if it is enabled, or contact the maintainers privately.

Include the version or commit, steps to reproduce, and the impact. We will acknowledge the report and keep you updated.

## Deployment notes

- Set a long site password, preferably as `WAYPOINT_PASSWORD_HASH`.
- Put Waypoint behind HTTPS in production.
- The internal AI Project Builder and Miro sync endpoints accept only direct loopback requests.
- Webhook secrets are read from the environment and are never logged.
