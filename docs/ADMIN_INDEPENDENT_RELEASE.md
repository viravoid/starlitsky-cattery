# Independent Admin and API production cutover

This procedure prepares a release for approval. It does not authorize a production
change. The currently active API is `/opt/starlitsky/app -> /opt/starlitsky/releases/<sha>`;
the old Nginx Admin root is `/opt/starlitsky/app/dist/admin`. Change the Admin root
to `/opt/starlitsky/admin/current` **while current still points to the old Admin**,
before switching the API link.

## Release layout

- API: `/opt/starlitsky/releases/<sha>`; active link `/opt/starlitsky/app`.
- Admin: `/opt/starlitsky/admin/releases/<sha>`; active link
  `/opt/starlitsky/admin/current`.
- Shared hashed assets: `/opt/starlitsky/admin/assets`. Keep assets referenced by
  both old and new HTML. Do not prune assets during cutover or rollback.
- Persistent SQLite, uploads, backup and env files remain outside both release
  directories. Switching code must never remove them.

`stage-admin-release.sh` accepts an already built Admin directory and a full source
SHA. It verifies the expected API URL appears in the bundle, copies the versioned
HTML and assets, and preserves old hashed assets. It does not switch the active
link. Build with the reviewed `/etc/starlitsky/admin-build.env` value; record the
source SHA, `index.html` and asset SHA-256 hashes before staging. Check the built
JavaScript has the intended production API URL and no unintended trial/local API
URL. The API must be installed and built in a new immutable release directory;
do not run `install-build-migrate-restart.sh` through `/opt/starlitsky/app`.

For an existing API release, `install-build-migrate-restart.sh <new-sha>` now
requires the new checkout to be staged at `/opt/starlitsky/releases/<new-sha>`
and the old API link to remain on the previous release through installation,
generation and both builds. The API service must be stopped before invocation.
Before invocation, review every pending migration against the live
schema and confirm that the previous API can run against the expanded
schema. Compute `REVIEWED_MIGRATIONS_SHA256` in the staged release with
`find services/api/prisma/migrations -type f -name migration.sql -print0 |
sort -z | xargs -0 sha256sum | sha256sum | cut -d ' ' -f 1`, record it in the
release review, and pass it with `OLD_CODE_COMPATIBILITY_APPROVED=1` only
after that review. The digest protects the reviewed migration set; it is
not a substitute for SQL review or a database rehearsal. Separately, the
operator must stop the API and every other SQLite writer, verify the freeze,
and pass `WRITE_FREEZE_CONFIRMED=1`. The script checks that the API systemd
unit has `ActiveState=inactive` and `MainPID=0` before work starts, before
backup and immediately before migration. This check cannot identify writers
outside that unit; the operator attestation covers those writers and the
write block that must remain in place through the Admin checks. The script backs
up SQLite, migrates from the staged release, then switches the API link,
restarts and checks health plus the process release directory. On failure
after the switch, it restores the old link and restarts the old API. It
never rolls back an applied database migration or removes a release. First
deploys and migrations incompatible with the running old API still require
a separate, reviewed maintenance procedure. The independent Admin link is
not switched by this API script.

## Approved window sequence

1. Confirm the release SHA, CI, migration set, disk space, exact current API process
   cwd, Nginx roots, Admin asset hashes, COS policy and selected trial compatibility.
   Stop if any differ from the reviewed values.
2. Stage the reviewed API checkout at `/opt/starlitsky/releases/<new-sha>`.
   Confirm the Admin build env has the reviewed `VITE_API_BASE_URL`.
   `install-build-migrate-restart.sh` installs dependencies, generates Prisma
   artifacts and builds API and Admin in that staged release during the freeze.
   Use `stage-admin-release.sh` for the verified old bundle before the cutover;
   stage the new bundle after the script builds it. Preserve both version directories.
3. Point `admin/current` to the **old** Admin with `switch-release-link.sh admin
   <old-sha>`. Prepare actual production and trial Nginx site files with path-only
   access logs. Install `deploy/production/nginx/starlitsky-log-format.conf.template`
   once as `/etc/nginx/conf.d/starlitsky-log-format.conf` before enabling either site;
   the `conf.d` include must precede `sites-enabled` in the Nginx `http` context.
   compare `deploy/production/nginx/starlitsky-https-cutover.conf.template` with the
   current live four-server site and `starlitsky-trial.conf.template` with the
   separate trial site. Confirm no format-name collision in `nginx -T`. Run
   `nginx -t`, then reload Nginx only
   in the approved window. Verify the Admin root resolves outside `app`, both
   HTTP/HTTPS site access logs use the new format, and old Admin deep links/assets
   work. The template alone never updates live Nginx.
4. In the approved maintenance window, apply a reviewed maintenance rule that
   blocks API requests at every production and trial ingress. Verify a request
   to each public API host is rejected at the edge while the local API is still
   running. Pause the inventoried scheduled jobs, workers and direct database
   clients that can write the same SQLite file; verify each is stopped. Stop
   the API:

   ```bash
   sudo systemctl stop starlitsky-api
   sudo systemctl show starlitsky-api --property=ActiveState --value
   sudo systemctl show starlitsky-api --property=MainPID --value
   ```

   Require `inactive` and `0` respectively. Check that no process holds the
   reviewed SQLite database or any existing `-wal`, `-shm` or `-journal` files
   (for example with `fuser`), then check the paused writer inventory again.
   An open-file check alone cannot rule out a writer starting later. Record
   the ingress results, stopped writers and freeze start time.
   `OLD_CODE_COMPATIBILITY_APPROVED=1` does not attest to this freeze. Only
   then set `WRITE_FREEZE_CONFIRMED=1` for the staged release's deployment
   invocation. Verify SQLite migration ledger, schema, integrity, foreign keys
   and disk space against the rehearsal. Run
   `RETENTION_DAYS=36500 /opt/starlitsky/app/deploy/production/scripts/backup-sqlite.sh`
   with a window-specific retention override so this backup
   does not prune existing archives; verify the compressed backup can be opened,
   passes `PRAGMA integrity_check` and `foreign_key_check`, and has matching
   counts/ledger. Record its SHA-256 and restore-test a protected copy.
   Keep a separately protected backup copy. Invoke the script from the staged
   release, passing the recorded `REVIEWED_MIGRATIONS_SHA256` and
   `OLD_CODE_COMPATIBILITY_APPROVED=1` along with
   `WRITE_FREEZE_CONFIRMED=1`. It takes another backup, applies the reviewed
   migrations, switches the API link and restarts the service. Budget its
   installation and builds as part of the API outage. If it fails before
   cutover, the API remains stopped; investigate and restore service only
   under the reviewed recovery plan. Keep the ingress write block after the
   script restarts the API, until step 6 passes.
5. Confirm the script's process cwd and health checks succeeded, then verify
   the exact release SHA, authenticated read/role checks, CORS and signed media
   reads. Old Admin must still load and call the new API. A 200 from `/health`
   alone is insufficient. Verify the applied migration ledger and schema.
6. Stage the newly built Admin bundle, then switch `admin/current` with
   `switch-release-link.sh admin <new-sha>`. Check
   `index.html` and deep links have `Cache-Control: no-store`; new HTML calls the
   intended API; both old and new hashed assets remain reachable. Run Admin login,
   permissions, navigation and selected business read smoke. Resume writes only
   after these checks pass.

`switch-release-link.sh` changes only one symlink atomically. It never migrates,
restarts, changes Nginx, deletes a release, or restores SQLite. It reports the old
target; record that target before each switch. To roll back code, switch Admin and
API back to their recorded old SHAs and restart API, while keeping the migrated
schema. If writes have resumed, **do not** overwrite the live SQLite with a
pre-deployment snapshot. Stop writes, preserve a fresh snapshot and use reviewed
forward repair or data-preserving replay if needed.

## Stop conditions

Stop the cutover if the actual schema/ledger differs, a new migration appears,
backup verification fails, writes cannot be frozen, Nginx syntax fails, an Admin
hash or API source SHA differs, the links cannot switch independently, a sensitive
credential remains in an access-log path, a critical auth/role check fails, COS
write scope is wrong, or rollback would require discarding new business records.

The current GET invite-verification route may put credentials in query strings.
The templates use path-only access logs and suppress Nginx errors in that exact
location, since an upstream failure otherwise logs the complete request line.
Errors before location selection, other virtual hosts and historical logs remain
possible exposure paths. Inspect the effective default/global access log and all
actual production/trial sites during the approved Nginx change. Keep error logs
access-restricted with a defined retention and rotation policy, review historical
logs only under restricted access, and invalidate exposed credentials where needed.
Do not copy raw logs to GitHub or delete production logs without authorization.
Moving legacy clients from query credentials to a body-based request is a separate
compatibility change.

Run `bash deploy/production/scripts/verify-independent-release.sh` on an isolated
Linux host with Nginx, curl and Python to rehearse old/new Admin and API switches,
deep-link refresh, hashed assets, cache headers and rollback. This synthetic test
does not prove production credentials, auth, COS, migration or WeChat behavior.
