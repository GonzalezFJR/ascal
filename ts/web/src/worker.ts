/**
 * The calibration worker: one job per worker (the page terminates it to cancel). Messages in: {name, bytes, params}.
 * Messages out: {type: "log", line}, {type: "done", output}, {type: "error", kind, message}.
 */
import { JobError, type JobParams, runJob } from "./job.ts";

interface WorkerScope {
  onmessage: ((ev: { data: { name: string; bytes: Uint8Array; params: JobParams } }) => void) | null;
  postMessage(message: unknown, transfer?: ArrayBuffer[]): void;
}
declare const self: WorkerScope;

self.onmessage = async (ev) => {
  const { name, bytes, params } = ev.data;
  try {
    const out = await runJob(name, bytes, params, (line) => self.postMessage({ type: "log", line }));
    self.postMessage({ type: "done", output: out }, [out.display.buffer as ArrayBuffer]);
  } catch (e) {
    const err = e instanceof JobError ? e : new JobError("internal", String(e));
    const message = err.kind === "internal" ? err.message.split("\n")[0] : err.message;
    self.postMessage({ type: "log", line: `failed: ${message}` });
    self.postMessage({ type: "error", kind: err.kind, message });
  }
};
