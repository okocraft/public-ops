/**
 * `SKIPPED` is only the result of a skipped scenario that was not run (`scenario({ skip: "..." })`);
 * a skipped scenario that was run for investigation keeps its real status and a `skipReason`.
 */
export type Status = "PASS" | "FAIL" | "UNVERIFIED" | "SKIPPED";

export interface CheckResult {
  readonly id: string;
  readonly title: string;
  readonly status: Status;
  /** What was actually observed (received packets, log lines, positions). Never empty. */
  readonly evidence: string;
  /** Test viewpoint / operation IDs from TESTING.md covered by this check, e.g. `OP-001`. */
  readonly covers: readonly string[];
  /** What the check did, for the report's Executed column. */
  readonly executed?: string;
  /** What the check expected, for the report's Expected column. */
  readonly expected?: string;
  /**
   * The `skip` reason of the scenario this result belongs to. A result with a reason never affects
   * the exit code: the owner has not decided yet whether the behavior it checks is a bug.
   */
  readonly skipReason?: string;
  /** The title of that scenario (the `title` of a result is the title of its check). */
  readonly skipTitle?: string;
}

/** Optional report columns for a check. */
export interface CheckDetail {
  readonly executed?: string;
  readonly expected?: string;
}

/**
 * Collects check results. A check without evidence is rejected, and a check that could not be
 * run must be recorded as UNVERIFIED instead of PASS.
 */
export class Recorder {
  readonly #results: CheckResult[] = [];

  get results(): readonly CheckResult[] {
    return this.#results;
  }

  check(
    id: string,
    title: string,
    ok: boolean,
    evidence: string,
    covers: readonly string[] = [],
    detail: CheckDetail = {},
  ): boolean {
    return this.#add(id, title, ok ? "PASS" : "FAIL", evidence, covers, detail);
  }

  unverified(
    id: string,
    title: string,
    reason: string,
    covers: readonly string[] = [],
    detail: CheckDetail = {},
  ): void {
    this.#add(id, title, "UNVERIFIED", reason, covers, detail);
  }

  /** Adds results produced by another recorder (for example from a parallel worker). */
  append(results: readonly CheckResult[]): void {
    this.#results.push(...results);
  }

  /**
   * Counts of the results that count, and of the skipped scenarios (`SKIPPED`: one per scenario,
   * whether it was run for investigation or not). Results of a skipped scenario are not counted
   * as PASS, FAIL or UNVERIFIED.
   */
  summary(): Record<Status, number> {
    const counts: Record<Status, number> = { PASS: 0, FAIL: 0, UNVERIFIED: 0, SKIPPED: 0 };
    for (const result of this.#results) {
      if (result.skipReason === undefined) {
        counts[result.status]++;
      }
    }
    counts.SKIPPED = this.skipped().length;
    return counts;
  }

  /** The skipped scenarios of the results, in order, with their reasons. */
  skipped(): {
    readonly id: string;
    readonly title: string;
    readonly reason: string;
    readonly ran: boolean;
  }[] {
    const found = new Map<string, { id: string; title: string; reason: string; ran: boolean }>();
    for (const r of this.#results) {
      if (r.skipReason === undefined) {
        continue;
      }
      const id = r.id.split(":")[0] ?? r.id;
      const entry = found.get(id) ?? {
        id,
        title: r.skipTitle ?? r.title,
        reason: r.skipReason,
        ran: false,
      };
      entry.ran ||= r.status !== "SKIPPED";
      found.set(id, entry);
    }
    return [...found.values()];
  }

  toMarkdown(): string {
    const lines: string[] = [];
    const skipped = this.skipped();
    if (skipped.length > 0) {
      lines.push(
        "## Skipped (undecided)",
        "",
        "The owner has not decided yet whether the behavior these scenarios expect is a bug. They do not fail the run; decide each one (remove the skip, change the expectation, or delete the scenario).",
        "",
        "| ID | Scenario | Reason | Run |",
        "| --- | --- | --- | --- |",
      );
      for (const s of skipped) {
        const ran = s.ran ? "run for investigation (skipped scenario, not counted)" : "not run";
        lines.push(`| ${[s.id, s.title, s.reason, ran].map(escapeCell).join(" | ")} |`);
      }
      lines.push("");
    }
    const rows = this.#results.filter((r) => r.status !== "SKIPPED");
    if (rows.length > 0) {
      lines.push(
        "| ID | Result | Check | Executed | Expected | Evidence |",
        "| --- | --- | --- | --- | --- | --- |",
      );
      for (const r of rows) {
        const status =
          r.skipReason === undefined ? r.status : `${r.status} (skipped scenario, not counted)`;
        const cells = [r.id, status, r.title, r.executed ?? "-", r.expected ?? "-", r.evidence];
        lines.push(`| ${cells.map(escapeCell).join(" | ")} |`);
      }
      lines.push("");
    }
    const s = this.summary();
    lines.push(
      `PASS ${s.PASS} / FAIL ${s.FAIL} / UNVERIFIED ${s.UNVERIFIED} / SKIPPED ${s.SKIPPED}`,
    );
    return lines.join("\n");
  }

  #add(
    id: string,
    title: string,
    status: Status,
    evidence: string,
    covers: readonly string[],
    detail: CheckDetail,
  ): boolean {
    if (evidence.trim() === "") {
      throw new Error(`Check ${id} has no evidence. Record what was observed.`);
    }
    this.#results.push({ id, title, status, evidence, covers, ...detail });
    return status === "PASS";
  }
}

function escapeCell(text: string): string {
  return text.replaceAll("|", "\\|").replaceAll("\n", " ");
}
