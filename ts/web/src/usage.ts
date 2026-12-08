/**
 * Anonymous usage record: one small JSON per finished job, sent to the endpoint given at build time
 * (ASCAL_USAGE_ENDPOINT, see deploy/aws/README.md). Without it (local builds, tests, other hosts) nothing is sent.
 *
 * The record says how the calibration went and how long it took, nothing about who ran it or what was calibrated:
 * no file name, site, time of the frame, image, IP or identifier of any kind. The server keeps only the fields listed
 * in deploy/aws/usage_lambda.py and drops everything else.
 */

declare const __USAGE_ENDPOINT__: string;
const ENDPOINT: string = typeof __USAGE_ENDPOINT__ === "string" ? __USAGE_ENDPOINT__ : "";

export interface UsageRecord {
  mode: "single" | "joint";
  outcome: "success" | "error" | "cancelled";
  error_kind?: string;
  example: boolean;
  n_frames: number;
  format: string;
  mpx?: number | null;
  n_detections?: number | null;
  n_pairs?: number | null;
  median_px?: number | null;
  rms_px?: number | null;
  within_1px?: number | null;
  detection_s?: number | null;
  calibration_s?: number | null;
  total_s?: number | null;
  wall_s?: number | null;
}

/** File format family from the name (the same families the page accepts). */
export function formatOf(name: string): string {
  const n = name.toLowerCase();
  if (/\.(jpe?g)$/.test(n)) return "jpeg";
  if (n.endsWith(".png")) return "png";
  if (/\.tiff?$/.test(n)) return "tiff";
  if (/\.fz$/.test(n)) return "fits-fz";
  if (/\.(fits?|fts)(\.gz)?$/.test(n)) return "fits";
  if (/\.(nef|nrw|cr2|cr3|crw|arw|sr2|srf|dng|raf|orf|rw2|pef|srw|x3f|mrw|dcr|kdc|erf|mef|mos|3fr|iiq|rwl)$/.test(n))
    return "raw";
  return "other";
}

function browser(): { browser: string; mobile: boolean; cores: number | null } {
  const ua = navigator.userAgent;
  const name = /Edg\//.test(ua)
    ? "edge"
    : /Firefox\//.test(ua)
      ? "firefox"
      : /Chrome\//.test(ua)
        ? "chrome"
        : /Safari\//.test(ua)
          ? "safari"
          : "other";
  const cores = Number.isFinite(navigator.hardwareConcurrency) ? Math.min(64, navigator.hardwareConcurrency) : null;
  return { browser: name, mobile: /Mobi|Android|iPhone|iPad/.test(ua), cores };
}

async function sha256Hex(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Send one record; never throws and never delays the page. */
export function reportUsage(rec: UsageRecord, version: string): void {
  if (!ENDPOINT) return;
  const body = JSON.stringify({ v: 1, app: version, ...rec, ...browser() });
  // CloudFront signs the request for the Lambda origin and needs the hash of a POST body from the client
  sha256Hex(body)
    .then((hash) =>
      fetch(ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json", "x-amz-content-sha256": hash },
        body,
        keepalive: true,
        credentials: "omit",
      }),
    )
    .catch(() => undefined);
}
