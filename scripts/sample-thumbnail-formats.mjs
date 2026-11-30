// Local read-only format trial. Downloads three public originals to a local output directory only.
import { readFile, writeFile, mkdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const auditPath = process.argv[2];
const outputDir = process.argv[3];
if (!auditPath || !outputDir) throw new Error("Usage: node scripts/sample-thumbnail-formats.mjs AUDIT_JSON OUTPUT_DIR");
const audit = JSON.parse(await readFile(auditPath, "utf8"));
const sized = audit.images.filter((item) => item.source?.readable && item.source?.sizeBytes).sort((a, b) => a.source.sizeBytes - b.source.sizeBytes);
const samples = [sized[0], sized[Math.floor(sized.length / 2)], sized.at(-1)];
const base = process.env.MINIAPP_AUDIT_API_BASE_URL || "https://api.starlitskycattery.top";
async function get(path) {
  const response = await fetch(new URL(path, base));
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return (await response.json()).data;
}
const cats = (await get("/cats?pageSize=100")).items;
const slugs = ["home", "about", "environment", "feeding", "philosophy", "process", "aftercare", "contact", "breeding-plan"];
const pages = await Promise.all(slugs.map((slug) => get(`/fixed-pages/${slug}`)));
const media = new Map([...cats, ...pages].flatMap((owner) => owner.mediaAssets || []).map((item) => [item.id, item]));
await mkdir(outputDir, { recursive: true });
const report = [];
for (const [index, sample] of samples.entries()) {
  const url = media.get(sample.id)?.sourceUrl;
  if (!url) throw new Error(`Source missing for ${sample.id}`);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Original ${sample.id}: HTTP ${response.status}`);
  const input = join(outputDir, `sample-${index + 1}-original.jpg`);
  await writeFile(input, Buffer.from(await response.arrayBuffer()));
  const outputs = {};
  for (const format of ["jpeg", "webp"]) {
    const output = join(outputDir, `sample-${index + 1}-560.${format === "jpeg" ? "jpg" : "webp"}`);
    const codec = format === "jpeg" ? ["-q:v", "4"] : ["-c:v", "libwebp", "-quality", "75"];
    const run = spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-i", input, "-vf", "scale=560:560:force_original_aspect_ratio=decrease", "-frames:v", "1", ...codec, output], { encoding: "utf8" });
    if (run.status !== 0) throw new Error(run.stderr || `ffmpeg ${format} failed`);
    outputs[format] = { sizeBytes: (await stat(output)).size, path: output };
  }
  report.push({ id: sample.id, originalBytes: sample.source.sizeBytes, originalDimensions: sample.source.dimensions, outputs });
}
console.log(JSON.stringify(report, null, 2));
