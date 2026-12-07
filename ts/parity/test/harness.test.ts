import { describe, expect, it } from "vitest";
import { frames } from "../src/golden.ts";
import { STAGES } from "../src/stages.ts";

describe("parity harness", () => {
  it("finds the committed example dumps", () => {
    expect(
      frames()
        .filter((f) => !f.local)
        .map((f) => f.id),
    ).toEqual(["zro_0708", "zro_0728", "zro_0809"]);
  });
  it("reads every dump of every frame (noop stage)", async () => {
    for (const fr of frames()) for (const r of await STAGES.noop(fr)) expect(r.status).toBe("PASS");
  });
});
