// Read-only audit of images exposed by the published miniapp API. Never prints signed URLs.
const base = process.env.MINIAPP_AUDIT_API_BASE_URL || "https://api.starlitskycattery.top";
const fixedSlugs = ["home", "about", "environment", "feeding", "philosophy", "process", "aftercare", "contact", "breeding-plan"];

async function json(path) {
  const response = await fetch(new URL(path, base));
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  const body = await response.json();
  if (!body.success) throw new Error(`${path}: ${body.message}`);
  return body.data;
}

async function listAll(path) {
  const items = [];
  for (let page = 1; ; page += 1) {
    const result = await json(`${path}${path.includes("?") ? "&" : "?"}page=${page}&pageSize=100`);
    items.push(...result.items);
    if (page >= result.pagination.totalPages) return items;
  }
}

function sameObject(a, b) {
  if (!a || !b) return false;
  try {
    const left = new URL(a);
    const right = new URL(b);
    return left.origin === right.origin && left.pathname === right.pathname;
  } catch {
    return a === b;
  }
}

async function probe(url) {
  try {
    const response = await fetch(url, { headers: { Range: "bytes=0-65535" } });
    if (!response.ok) return { readable: false, status: response.status };
    const bytes = Buffer.from(await response.arrayBuffer());
    const total = Number(response.headers.get("content-range")?.split("/")[1] || response.headers.get("content-length"));
    return {
      readable: true,
      sizeBytes: Number.isFinite(total) ? total : null,
      dimensions: dimensions(bytes),
      mimeType: response.headers.get("content-type"),
    };
  } catch (error) {
    return { readable: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function dimensions(bytes) {
  if (bytes.length >= 24 && bytes.toString("ascii", 1, 4) === "PNG") {
    return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  }
  if (bytes.length >= 30 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") {
    const format = bytes.toString("ascii", 12, 16);
    if (format === "VP8X") return [1 + bytes.readUIntLE(24, 3), 1 + bytes.readUIntLE(27, 3)];
    if (format === "VP8L") return [1 + (((bytes[22] & 0x3f) << 8) | bytes[21]), 1 + (((bytes[24] & 0x0f) << 10) | (bytes[23] << 2) | (bytes[22] >> 6))];
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    for (let at = 2; at + 9 < bytes.length;) {
      if (bytes[at] !== 0xff) break;
      const marker = bytes[at + 1];
      if (marker === 0xd9 || marker === 0xda) break;
      const length = bytes.readUInt16BE(at + 2);
      if (length < 2) break;
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb].includes(marker)) {
        return [bytes.readUInt16BE(at + 7), bytes.readUInt16BE(at + 5)];
      }
      at += length + 2;
    }
  }
  return null;
}

const cats = await listAll("/cats");
const posts = await listAll("/community/posts");
const pages = await Promise.all(fixedSlugs.map(async (slug) => ({ slug, data: await json(`/fixed-pages/${slug}`) })));
const assets = new Map();
function collect(owner, mediaAssets = []) {
  for (const media of mediaAssets) {
    if (media.kind !== "image") continue;
    const existing = assets.get(media.id);
    if (existing) { existing.owners.push(owner); continue; }
    assets.set(media.id, { id: media.id, owners: [owner], sourceUrl: media.sourceUrl, thumbnailUrl: media.thumbnailUrl });
  }
}
for (const cat of cats) collect(`cat:${cat.id}`, cat.mediaAssets);
for (const post of posts) collect(`post:${post.id}`, post.mediaAssets);
for (const page of pages) if (page.data.status === "published") collect(`page:${page.slug}`, page.data.mediaAssets);

const rows = [];
for (const asset of assets.values()) {
  const usableThumbnail = Boolean(asset.thumbnailUrl) && !sameObject(asset.thumbnailUrl, asset.sourceUrl);
  rows.push({
    id: asset.id,
    owners: asset.owners,
    sourcePresent: Boolean(asset.sourceUrl),
    thumbnailPresent: Boolean(asset.thumbnailUrl),
    usableThumbnail,
    source: asset.sourceUrl ? await probe(asset.sourceUrl) : null,
    thumbnail: usableThumbnail ? await probe(asset.thumbnailUrl) : null,
  });
}
const count = (predicate) => rows.filter(predicate).length;
const report = {
  scope: "Published public miniapp API only; private/unpublished database records are excluded",
  counts: {
    cats: cats.length, communityPosts: posts.length, publishedFixedPages: pages.filter((page) => page.data.status === "published").length,
    images: rows.length,
    thumbnailFieldPresent: count((row) => row.thumbnailPresent),
    usableThumbnail: count((row) => row.usableThumbnail),
    missingOrSourceAlias: count((row) => !row.usableThumbnail),
    readableThumbnail: count((row) => row.thumbnail?.readable),
    unreadableThumbnail: count((row) => row.thumbnail && !row.thumbnail.readable),
  },
  images: rows,
};
console.log(JSON.stringify(report, null, 2));
