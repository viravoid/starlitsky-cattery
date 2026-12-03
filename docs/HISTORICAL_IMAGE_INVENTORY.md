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
`metadata_insufficient`, `variant_inconsistent`, `deleted`,
`retryable_variant_failure`,
`quarantined_corrupt_png`, and `quarantined_missing_historical_checksum`. The failure
list includes non-backfillable records. A missing original, checksum mismatch,
failed variant, or ready database row with a missing/corrupt COS object must be
investigated; the tool does not silently replace it.

The two quarantined IDs are `eabd2079-a1ca-4772-a70c-e10736b533a9` (known
corrupt 1×1 PNG) and `7360238e-6956-4d04-a4fa-415eb3fcb744` (96×96 PNG
without a historical checksum). The latter reports `observedCurrentSha256`
only after a fresh read and decode; it is the digest of bytes read during this
audit, not a reconstructed upload checksum. Neither record enters apply.
`visibleBindingCount` must be zero for the corrupt PNG before public rollout.
The report includes HEAD/GET status, decoded dimensions, estimated variant
count and rendered byte estimate. Rendered bytes do not include COS metadata
or replication overhead.

An **apply** run is a separate production change and requires explicit user
authorization, a fresh dry-run plan, and a verified backup/rollback procedure.
It accepts only records whose current audit still proves the original valid
and one or both variant rows missing or failed. A ready row with missing or
corrupt object bytes requires separate investigation and is never auto-replaced.
It uses a fresh random object key for
each claimed processing attempt, verifies the stored object before advancing
the database pointer, records per-image outcomes in an append-only checkpoint, and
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
be verified before any production write. Tencent COS documents that
`x-cos-forbid-overwrite` is ineffective when versioning is enabled. Random
per-attempt keys prevent collisions between this worker's retries and
concurrent claims, but do not protect against another principal writing the
same key after validation. Production backfill remains blocked until bucket
versioning and write-principal restrictions are confirmed. The upload and
backfill paths query bucket versioning before issuing signed upload URLs or
performing conditional writes. They fail closed on 403, `Enabled`, or
`Suspended`. If versioning is enabled, a separate version-pinned design and
tests are required; a HEAD precheck alone is insufficient. The deployment
operator must also restrict who can change bucket versioning and write to
committed object keys.
