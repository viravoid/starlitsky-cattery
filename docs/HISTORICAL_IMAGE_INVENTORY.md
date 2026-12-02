# Phase 2 historical image inventory

The inventory reads **every** `media_assets` image record, including private,
unpublished, unbound, and deleted records. Deleted records are counted but not
selected for backfill. It checks the original object with HEAD, GET, SHA-256,
and image decode. For each current `card-v1` and `display-v1` row marked ready,
it checks COS existence, byte count, MIME, SHA-256, and decoded dimensions.
Rows for an old source checksum are counted separately.

After the Phase 1 API schema has been installed, run the default dry-run:

```sh
npm --workspace @starlitsky/api run media:historical-image-inventory -- \
  --output /path/outside/repository/inventory.json \
  --checkpoint /path/outside/repository/inventory.ndjson
```

`--resume --checkpoint <path>` reuses rows whose database fingerprint has not
changed. A resumed row reflects its original audit time and does not recheck
COS; use a fresh checkpoint for the final coverage gate. The JSON report
contains media IDs and private object keys. Store it with restricted access;
the CLI creates report and checkpoint files with mode 0600. Omit both file
options to keep the run read-only, writing only a summary to stdout.

The report categories are `complete`, `card_missing`, `display_missing`,
`both_missing`, `original_missing`, `original_checksum_failed`,
`metadata_insufficient`, `variant_inconsistent`, and `deleted`. The failure
list includes non-backfillable records. A missing original, checksum mismatch,
failed variant, or ready database row with a missing/corrupt COS object must be
investigated; the tool does not silently replace it.

An **apply** run is a separate production change and requires explicit user
authorization, a fresh dry-run plan, and a verified backup/rollback procedure.
It accepts only records whose current audit still proves the original valid
and one or both variant rows missing. It uses Phase 1's conditional immutable
object writes, records per-image outcomes in an append-only checkpoint, and
re-audits each result. A repeated run rechecks current state and skips images
already complete. Example only; do not execute without authorization:

```sh
sha256sum inventory.json
npm --workspace @starlitsky/api run media:historical-image-inventory -- \
  --apply-plan inventory.json --confirm-plan-sha256 <digest> \
  --checkpoint apply.ndjson --resume
```

The apply path does not repair metadata-deficient assets or corrupt ready
variants automatically. Original objects are never written by this tool.
Production's `media_variants` migration and working `sharp` installation are
required before the inventory CLI can run there. COS bucket versioning must
be verified before any original upload with the Phase 1 service.
