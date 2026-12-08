/**
 * Camera raw samples against rawpy (ts/parity/raw_samples.py): the float32 plane of the wasm LibRaw build, compared
 * by sha256 with the reference, for every file of a directory.
 *
 *   node parity/src/raw_samples.ts DIR [EXPECTED.json]
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decodeRaw } from "@ascal/io/raw";

const dir = process.argv[2];
if (!dir) throw new Error("usage: node parity/src/raw_samples.ts DIR [EXPECTED.json]");
const expected: Record<string, { shape?: number[]; sha256?: string; mean?: number; error?: string }> = JSON.parse(
  readFileSync(process.argv[3] ?? join(dir, "expected.json"), "utf8"),
);
let pass = 0;
let fail = 0;
for (const [name, exp] of Object.entries(expected)) {
  const t0 = performance.now();
  let got: string;
  let ok: boolean;
  try {
    const r = await decodeRaw(new Uint8Array(readFileSync(join(dir, name))));
    const gray = Float32Array.from(r.data);
    const sha = createHash("sha256").update(new Uint8Array(gray.buffer)).digest("hex");
    let mean = 0;
    for (const v of gray) mean += v;
    mean /= gray.length;
    got = `${r.height} x ${r.width}, mean ${mean.toFixed(2)}, sha256 ${sha.slice(0, 12)}`;
    ok = exp.sha256 === sha && JSON.stringify(exp.shape) === JSON.stringify([r.height, r.width]);
    if (!ok && exp.shape)
      got += ` vs ${exp.shape.join(" x ")}, mean ${exp.mean?.toFixed(2)}, ${exp.sha256?.slice(0, 12)}`;
    if (exp.error) got += ` vs rawpy error "${exp.error}"`;
  } catch (e) {
    got = `error "${(e as Error).message}"`;
    ok = false;
    if (exp.error) got += ` vs rawpy error "${exp.error}"`;
    else got += ` vs ${exp.shape?.join(" x ")}`;
  }
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${got} (${((performance.now() - t0) / 1000).toFixed(1)} s)`);
}
console.log(`${pass} PASS, ${fail} FAIL`);
