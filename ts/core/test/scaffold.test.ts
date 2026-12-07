import { expect, it } from "vitest";
import { VERSION } from "../src/index.ts";

it("exports the version of the Python reference", () => {
  expect(VERSION).toBe("1.0.0");
});
