/**
 * One-off: re-apply the lat/lng + timestamp watermark band to a verified visit
 * photo whose original was stored WITHOUT it.
 *
 * Background: at capture time the app stamps GPS onto the photo via sharp
 * (src/lib/nbfc/fi-watermark.ts). That step is wrapped in a catch that, on any
 * failure, stores the ORIGINAL photo unstamped so the visit still saves. When
 * it fails (e.g. a memory spike on the 900M-capped prod box) you get a clean
 * photo with no GPS band — but the coordinates are still safe in
 * `visit_captures` (gps_lat/gps_lng/gps_accuracy_m/captured_at).
 *
 * This reads those saved coordinates, re-stamps the stored original, and —
 * only with --apply — overwrites the SAME S3 object (the URL does not change).
 * Dry run by default: it writes the re-stamped result to /tmp for you to eyeball
 * and does NOT touch storage.
 *
 * SELF-CONTAINED on purpose: uses only node_modules packages (postgres,
 * @aws-sdk/client-s3, sharp) + env vars, so it does NOT import the app's src/
 * and is safe even if the checkout on the box is stale. Stamping is loud (no
 * swallowed errors) and retries once downscaled, which relieves memory and
 * re-encodes an awkward source.
 *
 * Run on the server, from the repo root, with prod env:
 *   node --env-file=.env.production scripts/restamp-visit-photo.mjs \
 *     --photo "<photo_url | /api/files/... path | capture-uuid>" [--apply]
 *
 * WARNING: --apply twice on the same photo double-stamps it. Check the dry-run
 * preview first (scp /tmp/restamp-<id>.jpg to your machine and open it).
 */
import sharp from "sharp";
import { writeFileSync } from "node:fs";
import postgres from "postgres";
import { S3Client, GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";

function flag(name) {
    const i = process.argv.indexOf(name);
    return i >= 0 ? process.argv[i + 1] : undefined;
}

function env(name) {
    const v = process.env[name];
    if (!v) throw new Error(`${name} is not set (load it with --env-file=.env.production)`);
    return v;
}

function esc(s) {
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Inverse of the app's filesProxyPath: "/api/files/<bucket>/<enc key>" -> {bucket,key}. */
function parseFilesProxyRef(urlOrPath) {
    let path = urlOrPath;
    if (/^https?:\/\//i.test(urlOrPath)) {
        try {
            path = new URL(urlOrPath).pathname;
        } catch {
            return null;
        }
    }
    const m = /^\/api\/files\/([^/]+)\/(.+)$/.exec(path);
    if (!m) return null;
    const dec = (s) => {
        try {
            return decodeURIComponent(s);
        } catch {
            return s;
        }
    };
    return { bucket: dec(m[1]), key: m[2].split("/").map(dec).join("/") };
}

/** Physical S3 key: the app stores logical bucket + key as "<bucket>/<key>". */
const s3Key = (bucket, key) => `${bucket}/${key}`.replace(/\/{2,}/g, "/").replace(/^\/+/, "");

function s3() {
    const creds =
        process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY
            ? { accessKeyId: process.env.AWS_ACCESS_KEY_ID, secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY }
            : undefined;
    // followRegionRedirects: if AWS_REGION here is stale/wrong (the live app may
    // get its region from pm2 env, not .env.production), the SDK auto-corrects
    // instead of throwing PermanentRedirect. Default region is a harmless start.
    return new S3Client({
        region: process.env.AWS_REGION || "us-east-1",
        credentials: creds,
        followRegionRedirects: true,
    });
}

async function getObject(client, bucket, key) {
    const res = await client.send(new GetObjectCommand({ Bucket: env("AWS_S3_BUCKET"), Key: s3Key(bucket, key) }));
    const bytes = await res.Body.transformToByteArray();
    return Buffer.from(bytes);
}

/** Mirror of fi-watermark's band, but loud + with an optional downscale. */
async function stamp(input, meta, opts = {}) {
    let pipe = sharp(input, { failOn: "none" }).rotate();
    if (opts.maxDim) {
        pipe = pipe.resize({ width: opts.maxDim, height: opts.maxDim, fit: "inside", withoutEnlargement: true });
    }
    const normalized = await pipe.jpeg({ quality: 95 }).toBuffer();
    const info = await sharp(normalized).metadata();
    const width = info.width ?? 1080;
    const height = info.height ?? 1080;

    const gps =
        meta.lat != null && meta.lng != null
            ? `${meta.lat.toFixed(6)}, ${meta.lng.toFixed(6)}${meta.accuracyM != null ? ` ±${Math.round(meta.accuracyM)}m` : ""}`
            : "GPS unavailable";
    const ts = meta.timestamp.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });

    const band = Math.max(48, Math.round(height * 0.07));
    const fontSize = Math.max(16, Math.round(band * 0.32));
    const pad = Math.round(band * 0.22);

    const svg = `
      <svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
        <rect x="0" y="${height - band}" width="${width}" height="${band}" fill="rgba(15,23,42,0.62)"/>
        <text x="${pad}" y="${height - band + fontSize + pad / 2}" font-family="Arial, sans-serif"
          font-size="${fontSize}" fill="#ffffff" font-weight="600">${esc(meta.label)} &#8226; ${esc(gps)}</text>
        <text x="${pad}" y="${height - pad}" font-family="Arial, sans-serif"
          font-size="${Math.round(fontSize * 0.82)}" fill="#e2e8f0">${esc(ts)} IST</text>
      </svg>`;

    return sharp(normalized)
        .composite([{ input: Buffer.from(svg), top: 0, left: 0 }])
        .jpeg({ quality: 82 })
        .toBuffer();
}

async function main() {
    const arg = flag("--photo");
    const apply = process.argv.includes("--apply");
    if (!arg) {
        console.error('Usage: --photo "<photo_url | /api/files path | capture-uuid>" [--apply]');
        process.exit(1);
    }

    const baseName = arg.split("?")[0].split("/").pop() ?? arg;
    const needle = baseName.replace(/\.(jpe?g|png|webp)$/i, "");

    const sqlc = postgres(env("DATABASE_URL"), { ssl: "require", prepare: false, max: 2, connect_timeout: 15 });
    try {
        const rows = await sqlc`
            SELECT id::text AS id, photo_url,
                   gps_lat::float8 AS gps_lat, gps_lng::float8 AS gps_lng,
                   gps_accuracy_m::float8 AS gps_accuracy_m,
                   captured_at::text AS captured_at, source
              FROM visit_captures
             WHERE id::text = ${needle} OR photo_url LIKE ${"%" + needle + "%"}
             LIMIT 3
        `;

        if (rows.length === 0) {
            console.error(`No visit_captures row matches "${needle}".`);
            process.exit(2);
        }
        if (rows.length > 1) {
            console.error(`Ambiguous — ${rows.length} rows match "${needle}":`, rows.map((r) => r.photo_url));
            process.exit(2);
        }
        const row = rows[0];

        console.log("── capture row ─────────────────────────────");
        console.log("  id:          ", row.id);
        console.log("  photo_url:   ", row.photo_url);
        console.log("  gps_lat:     ", row.gps_lat);
        console.log("  gps_lng:     ", row.gps_lng);
        console.log("  accuracy_m:  ", row.gps_accuracy_m);
        console.log("  captured_at: ", row.captured_at);
        console.log("  source:      ", row.source ?? "(visit)");
        console.log("────────────────────────────────────────────");

        if (row.gps_lat == null || row.gps_lng == null) {
            console.error("This row has no stored lat/lng — nothing to stamp. STOP.");
            process.exit(3);
        }

        const ref = parseFilesProxyRef(row.photo_url);
        if (!ref) {
            console.error(`photo_url is not an /api/files S3 object (got: ${row.photo_url}). This script only handles S3-backed photos.`);
            process.exit(4);
        }

        const client = s3();
        console.log(`Reading original from S3: ${ref.bucket}/${ref.key}`);
        const original = await getObject(client, ref.bucket, ref.key);

        let srcFormat = "unknown";
        try {
            srcFormat = (await sharp(original, { failOn: "none" }).metadata()).format ?? "unknown";
        } catch {
            /* reported by the stamp attempt below */
        }
        console.log(`Original: ${original.length} bytes, format=${srcFormat}`);

        const label = row.source === "whatsapp" ? "iTarang visit · WhatsApp" : "iTarang visit";
        const meta = {
            lat: row.gps_lat,
            lng: row.gps_lng,
            accuracyM: row.gps_accuracy_m,
            timestamp: new Date(row.captured_at),
            label,
        };

        let stamped;
        try {
            stamped = await stamp(original, meta); // full-res, matches the product look
        } catch (e1) {
            console.warn("Full-res stamp failed, retrying downscaled:", e1 instanceof Error ? e1.message : e1);
            stamped = await stamp(original, meta, { maxDim: 2200 }); // a real error here will surface
        }

        const preview = `/tmp/restamp-${row.id}.jpg`;
        writeFileSync(preview, stamped);
        console.log(`Re-stamped image written for review: ${preview} (${stamped.length} bytes)`);

        if (!apply) {
            console.log("\nDRY RUN — storage untouched. Inspect the file above, then re-run with --apply to overwrite.");
            return;
        }

        console.log(`\nOverwriting ${ref.bucket}/${ref.key} …`);
        await client.send(
            new PutObjectCommand({
                Bucket: env("AWS_S3_BUCKET"),
                Key: s3Key(ref.bucket, ref.key),
                Body: stamped,
                ContentType: "image/jpeg",
            }),
        );
        console.log("Done. The lat/long band is now on the stored photo (same URL — hard-refresh to see it).");
        console.log("Note: the Google-Drive backup copy (E-255) still holds the old unstamped version; not updated by this script.");
    } finally {
        await sqlc.end({ timeout: 5 });
    }
}

main()
    .then(() => process.exit(0))
    .catch((err) => {
        console.error("FAILED:", err instanceof Error ? err.stack || err.message : err);
        process.exit(1);
    });
