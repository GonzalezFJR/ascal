/** Rows of a parity report and their Markdown rendering. */
export type Status = "PASS" | "FAIL" | "SKIP";

export interface Row {
  stage: string;
  frame: string;
  status: Status;
  detail: string;
}

export function row(stage: string, frame: string, ok: boolean | null, detail: string): Row {
  return { stage, frame, status: ok === null ? "SKIP" : ok ? "PASS" : "FAIL", detail };
}

export function markdown(rows: Row[]): string {
  const lines = ["| Stage | Frame | Result | Detail |", "|---|---|---|---|"];
  for (const r of rows) lines.push(`| ${r.stage} | ${r.frame} | ${r.status} | ${r.detail.replace(/\|/g, "\\|")} |`);
  const n = (s: string) => rows.filter((r) => r.status === s).length;
  lines.push("", `${n("PASS")} pass, ${n("FAIL")} fail, ${n("SKIP")} skipped.`);
  return lines.join("\n");
}
