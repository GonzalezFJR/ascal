/**
 * Stage comparators (PLAN.md §4.2). Each one feeds the TS stage with the Python inputs recorded in the dumps and
 * compares the outputs against the tolerance of its row.
 */
import { dump, events, type Frame } from "./golden.ts";
import { type Row, row } from "./report.ts";

export type Stage = (frame: Frame) => Row[] | Promise<Row[]>;

export const STAGES: Record<string, Stage> = {
  /** Harness check: every dump of the frame can be read. */
  noop(frame) {
    const names = ["input", "calls", "decode", "time", "disc", "fwhm", "background", "detections", "catalog"];
    const counts = names.map((n) => `${n}:${(dump<unknown[]>(frame, n) as unknown[]).length ?? 1}`);
    const calls = events(frame, "calls");
    return [row("noop", frame.id, calls.length > 0, `${calls.length} calls; ${counts.join(" ")}`)];
  },
};
