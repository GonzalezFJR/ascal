/**
 * The calibration worker: one job per worker (the page terminates it to cancel). Messages in: {name, bytes, params}
 * for one frame, or {items: [{name, bytes, params}, ...]} for frames calibrated together.
 * Messages out: {type: "log", line}, {type: "done", output} (one frame) or {type: "done", outputs} (together),
 * {type: "error", kind, message}.
 */
import { JobError, type JobParams, runJob, runJointJob } from "./job.ts";

interface Item {
  name: string;
  bytes: Uint8Array;
  params: JobParams;
}
interface WorkerScope {
  onmessage: ((ev: { data: Item | { items: Item[] } }) => void) | null;
  postMessage(message: unknown, transfer?: ArrayBuffer[]): void;
}
declare const self: WorkerScope;

self.onmessage = async (ev) => {
  const log = (line: string) => self.postMessage({ type: "log", line });
  try {
    if ("items" in ev.data) {
      const outs = await runJointJob(ev.data.items, log);
      self.postMessage(
        { type: "done", outputs: outs },
        outs.map((o) => o.display.buffer as ArrayBuffer),
      );
    } else {
      const { name, bytes, params } = ev.data;
      const out = await runJob(name, bytes, params, log);
      self.postMessage({ type: "done", output: out }, [out.display.buffer as ArrayBuffer]);
    }
  } catch (e) {
    const err = e instanceof JobError ? e : new JobError("internal", String(e));
    const message = err.kind === "internal" ? err.message.split("\n")[0] : err.message;
    self.postMessage({ type: "log", line: `failed: ${message}` });
    self.postMessage({ type: "error", kind: err.kind, message });
  }
};
