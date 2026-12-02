/**
 * FI photo watermark — BRD Addendum V0.3.1 §10.7.
 *
 * iTarang renders a VISIBLE watermark with lat/long + server timestamp on each
 * field photo before upload; the structured GPS/timestamp is also stored in the
 * DB. This is corroboration, not courtroom proof (GPS spoofing is possible on
 * rooted devices) — but watermark + server-timestamp + distance-to-address
 * together raise the bar. Uses `sharp` (already a dependency).
 *
 * Never throws: if watermarking fails (odd format, decode error) we return the
 * original bytes with `applied:false` so the upload still proceeds and the
 * Review screen surfaces a "missing watermark" auto-flag (§10.8.1).
 */
import sharp from "sharp";

export interface WatermarkMeta {
  lat?: number | null;
  lng?: number | null;
  accuracyM?: number | null;
  /** Server timestamp at form-open GPS capture (authoritative). */
  timestamp: Date;
  /** The band's lead word — "iTarang FI" unless a caller names its own (ID 196: visits). */
  label?: string;
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// Cap the longest side before compositing. A 12MP phone photo decoded whole is
// ~48MB of RGBA and, on the 900M-capped prod box under load, the allocation can
// throw mid-stamp — which the catch below used to swallow, storing the photo
// with NO lat/lng band (the ID 196 verified-visit symptom). sharp decodes JPEG
// with shrink-on-load, so resizing to this cap never materialises the full
// bitmap. 2400px keeps a field photo plenty legible; the retry halves it again
// if the first pass still fails.
const STAMP_MAX_DIM = 2400;
const STAMP_RETRY_DIM = 1400;

/**
 * Normalise (orientation + tolerant decode) and downscale to a concrete buffer
 * FIRST, then size the band to that buffer's real dimensions. Doing it in two
 * passes is deliberate: reading width/height off a `.rotate()`d pipeline returns
 * the PRE-rotation dimensions, so a portrait photo (EXIF orientation 6/8) got a
 * band sized for the wrong axis and the composite could throw. Sizing off the
 * already-rotated, already-resized buffer is always correct.
 */
async function render(input: Buffer, meta: WatermarkMeta, maxDim: number): Promise<Buffer> {
  const normalized = await sharp(input, { failOn: "none" })
    .rotate()
    .resize({ width: maxDim, height: maxDim, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 90 })
    .toBuffer();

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
          font-size="${fontSize}" fill="#ffffff" font-weight="600">${esc(meta.label ?? "iTarang FI")} &#8226; ${esc(gps)}</text>
        <text x="${pad}" y="${height - pad}" font-family="Arial, sans-serif"
          font-size="${Math.round(fontSize * 0.82)}" fill="#e2e8f0">${esc(ts)} IST</text>
      </svg>`;

  return sharp(normalized)
    .composite([{ input: Buffer.from(svg), top: 0, left: 0 }])
    .jpeg({ quality: 82 })
    .toBuffer();
}

export async function watermarkPhoto(
  input: Buffer,
  meta: WatermarkMeta,
): Promise<{ buffer: Buffer; applied: boolean }> {
  try {
    return { buffer: await render(input, meta, STAMP_MAX_DIM), applied: true };
  } catch (err) {
    // First pass failed — most often a transient memory spike. Retry smaller
    // (half the pixels) before giving up.
    console.error("[fi-watermark] stamp failed, retrying at a smaller size:", err instanceof Error ? err.message : err);
    try {
      return { buffer: await render(input, meta, STAMP_RETRY_DIM), applied: true };
    } catch (err2) {
      // The photo still uploads unstamped so the visit/FI submission isn't
      // blocked — but this is LOUD now (it was a silent `catch {}`, which is
      // how field photos lost their lat/lng band unnoticed).
      console.error("[fi-watermark] watermark not applied, storing original photo:", err2 instanceof Error ? err2.message : err2);
      return { buffer: input, applied: false };
    }
  }
}
