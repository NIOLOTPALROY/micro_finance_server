# CI/CD guidelines

## Production

Pushes to `main` run the CI checks, publish a commit-tagged image to GHCR, and
deploy it to the production EC2 host over SSH. Configure the repository secrets
`EC2_HOST`, `EC2_USER`, `EC2_SSH_PRIVATE_KEY`, and `EC2_KNOWN_HOSTS`. The host
must have Docker installed and the production environment file at
`~/.config/micro-finance-api/.env`.

## InstaBox development machine

Pushes to `development` run the same isolated PostgreSQL migration, test, build,
and Docker-build checks. Passing commits are published as both
`sha-<commit>` and `development` image tags to GHCR. The exact commit image is
then deployed to the existing persistent InstaBox Linux machine using the
InstaBox CLI/API. This does not use SSH keys or SSH gateway tokens.

In InstaBox, create a restricted API key with the `machines:write` scope. In the
GitHub repository, configure:

- Actions secret `INSTABOX_API_KEY`: the restricted InstaBox API key.
- Actions variable `INSTABOX_MACHINE`: the target machine's exact name or ID.

Create `~/.config/micro-finance-api-development/.env` on the machine with the
development configuration. Use a **development-only** `DATABASE_URL`, never
the production database URL. `instabox ssh <machine-name>` opens a machine
shell for setup. The Linux template must have Docker available. The deploy
script applies migrations before replacing the backend container and restores
the previous image if the new container fails its health check.

- Container: `micro-finance-api-development`
- Machine port: `3000`
- Health check: `/api/health`

Publish machine port `3000` from the InstaBox dashboard's Ports tab or with
`instabox port publish <machine-name> 3000` to get an HTTPS URL. Public ports
are reachable by anyone with the URL; choose private access if appropriate.
The GHCR package must be public so the machine can pull images without a
registry credential. Database migrations are forward-only and are not rolled
back if deployment fails.
