#!/usr/bin/env node

import { createHash } from "node:crypto";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { prisma } from "../db/prisma.mjs";
import { auditHistoricalImages, auditOneImage } from "../services/historical-image-inventory.mjs";
import { registerImageVariants } from "../services/image-variant-service.mjs";
import { assertCosImmutableWriteSupported } from "../services/object-storage-service.mjs";

const options = parseArgs(process.argv.slice(2));
try {
  validatePaths(options);
  if (options.applyPlan) await applyPlan(options);
  else await dryRun(options);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}

async function dryRun(options) {
  const checkpoint = options.checkpoint ? resolve(options.checkpoint) : null;
  const previous = options.resume && checkpoint ? await loadCheckpoint(checkpoint) : new Map();
  const report = await auditHistoricalImages({
    client: prisma,
    previous,
    onAsset: checkpoint
      ? async (row) => appendFile(checkpoint, `${JSON.stringify(row)}\n`, { encoding: "utf8", mode: 0o600 })
      : undefined,
  });
  if (options.output) await writeFile(resolve(options.output), `${JSON.stringify(report, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  console.log(JSON.stringify({
    ...report,
    assets: undefined,
    failures: report.failures.map((row) => ({ mediaId: row.mediaId, category: row.category, errors: row.errors })),
  }, null, 2));
}

async function applyPlan(options) {
  if (!options.confirmPlanSha256 || !options.checkpoint) {
    throw new Error("Apply requires --confirm-plan-sha256 and --checkpoint; production execution also requires separate operator authorization");
  }
  const raw = await readFile(resolve(options.applyPlan));
  const digest = createHash("sha256").update(raw).digest("hex");
  if (digest !== options.confirmPlanSha256) throw new Error("Plan SHA-256 mismatch");
  const plan = JSON.parse(raw.toString("utf8"));
  if (plan.mode !== "dry-run" || !Array.isArray(plan.assets)) throw new Error("Invalid dry-run plan");
  const previous = options.resume ? await loadCheckpoint(resolve(options.checkpoint)) : new Map();
  const outcomes = [];
  for (const planned of plan.assets) {
    if (!["card_missing", "display_missing", "both_missing", "retryable_variant_failure"].includes(planned.category)) continue;
    const asset = await prisma.mediaAsset.findUnique({
      where: { id: planned.mediaId },
      include: { variants: true, bindings: { select: { id: true, deleted_at: true, visibility: true } } },
    });
    if (!asset || asset.kind !== "image" || asset.deleted_at || asset.status !== "active") {
      outcomes.push(await record({ mediaId: planned.mediaId, applyStatus: "skipped", reason: "asset_changed" }));
      continue;
    }
    const fresh = await auditOneImage(asset);
    if (fresh.sourceChecksum !== planned.sourceChecksum ||
      !["card_missing", "display_missing", "both_missing", "retryable_variant_failure", "complete"].includes(fresh.category)) {
      outcomes.push(await record({ mediaId: planned.mediaId, applyStatus: "skipped", reason: fresh.category }));
      continue;
    }
    if (fresh.category === "complete") {
      const row = { mediaId: planned.mediaId, applyStatus: "complete", reason: "already_complete" };
      outcomes.push(previous.get(planned.mediaId)?.applyStatus === "complete" ? row : await record(row));
      continue;
    }
    try {
      const upload = asset.metadata_json.upload;
      await assertCosImmutableWriteSupported({ bucket: upload.bucket });
      const startedAt = new Date();
      const queued = await registerImageVariants(asset.id, asset.checksum, upload.bucket, { local: upload.provider === "local", retryFailed: true });
      if (!queued) throw new Error("processing_queue_full");
      await waitForCurrentVariants(asset.id, asset.checksum, startedAt);
      const updated = await prisma.mediaAsset.findUnique({
        where: { id: asset.id },
        include: { variants: true, bindings: { select: { id: true, deleted_at: true } } },
      });
      const verified = await auditOneImage(updated);
      outcomes.push(await record({ mediaId: asset.id, applyStatus: verified.category === "complete" ? "complete" : "failed", reason: verified.category }));
    } catch (error) {
      outcomes.push(await record({ mediaId: asset.id, applyStatus: "failed", reason: String(error?.message || error) }));
    }
  }
  const summary = {
    mode: "apply",
    planSha256: digest,
    processed: outcomes.length,
    complete: outcomes.filter((row) => ["complete", "resumed"].includes(row.applyStatus)).length,
    failures: outcomes.filter((row) => !["complete", "resumed"].includes(row.applyStatus)),
  };
  console.log(JSON.stringify(summary, null, 2));
  if (summary.failures.length) process.exitCode = 1;

  async function record(row) {
    await appendFile(resolve(options.checkpoint), `${JSON.stringify(row)}\n`, { encoding: "utf8", mode: 0o600 });
    return row;
  }
}

async function waitForCurrentVariants(mediaId, checksum, startedAt) {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    const rows = await prisma.mediaVariant.findMany({
      where: { media_id: mediaId, source_checksum: checksum, name: { in: ["card-v1", "display-v1"] } },
      select: { name: true, status: true, processed_at: true },
    });
    if (["card-v1", "display-v1"].every((name) => rows.some((row) => row.name === name &&
      (row.status === "ready" || (row.status === "failed" && row.processed_at >= startedAt))))) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("variant_processing_timeout");
}

async function loadCheckpoint(path) {
  let raw;
  try { raw = await readFile(path, "utf8"); }
  catch (error) { if (error.code === "ENOENT") return new Map(); throw error; }
  const rows = new Map();
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    if (row.mediaId) rows.set(row.mediaId, row);
  }
  return rows;
}

function parseArgs(args) {
  const options = { output: "", checkpoint: "", resume: false, applyPlan: "", confirmPlanSha256: "" };
  const fields = {
    "--output": "output", "--checkpoint": "checkpoint", "--apply-plan": "applyPlan",
    "--confirm-plan-sha256": "confirmPlanSha256",
  };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--resume") { options.resume = true; continue; }
    const field = fields[arg];
    if (!field || !args[index + 1]) throw new Error(`Unknown or incomplete option: ${arg}`);
    options[field] = args[++index];
  }
  if (options.resume && !options.checkpoint) throw new Error("--resume requires --checkpoint");
  if (options.applyPlan && options.output) throw new Error("--output is only valid for dry-run");
  return options;
}

function validatePaths(options) {
  const database = process.env.DATABASE_URL?.startsWith("file:")
    ? resolve(process.env.DATABASE_URL.slice(5)) : null;
  const paths = [options.output, options.checkpoint, options.applyPlan].filter(Boolean).map(resolve);
  if (new Set(paths).size !== paths.length) throw new Error("Report, checkpoint, and plan paths must be distinct");
  if (database && paths.includes(database)) throw new Error("Report, checkpoint, or plan path must not overwrite the database");
}
