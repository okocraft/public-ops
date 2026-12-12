import { existsSync, readFileSync } from "node:fs";

/** An item of a TESTING.md: a `###` heading with an ID (`BT-003`), and the IDs it covers. */
export interface PlanItem {
  readonly id: string;
  readonly title: string;
  /** 1-based line of the heading. */
  readonly line: number;
  /** The IDs after a `Covers:` line (`**Covers:** CB-002, DP-001`, or a list below it). */
  readonly covers: readonly string[];
}

export type Plan = ReadonlyMap<string, PlanItem>;

const ID = /[A-Z]{2,}-\d+/g;

/**
 * Reads the plan items of a TESTING.md. A heading is `### <ID>: <title>`; the `Covers:` line of the
 * section lists IDs on the same line or as a list right below it. Unknown structure is ignored,
 * not guessed.
 */
export function parsePlan(text: string): Plan {
  const items = new Map<string, PlanItem>();
  const lines = text.split(/\r?\n/);
  let current: { id: string; title: string; line: number; covers: string[] } | undefined;
  const finish = (): void => {
    if (current !== undefined) {
      items.set(current.id, current);
    }
  };
  for (const [index, line] of lines.entries()) {
    const heading = /^###\s+([A-Z]{2,}-\d+)\b:?\s*(.*)$/.exec(line);
    if (heading?.[1] !== undefined) {
      finish();
      current = { id: heading[1], title: heading[2] ?? "", line: index + 1, covers: [] };
      continue;
    }
    if (/^#{1,3}\s/.test(line)) {
      finish();
      current = undefined;
      continue;
    }
    if (current !== undefined && /^\**Covers:?\**:?/.test(line)) {
      current.covers.push(...(line.match(ID) ?? []));
      for (let next = index + 1; /^\s*[-*]\s/.test(lines[next] ?? ""); next++) {
        current.covers.push(...((lines[next] ?? "").match(ID) ?? []));
      }
    }
  }
  finish();
  return items;
}

export function loadPlan(file: string): Plan | null {
  return existsSync(file) ? parsePlan(readFileSync(file, "utf8")) : null;
}

/**
 * What is wrong between the plan and the scenarios: a plan item of an automated prefix without a
 * scenario, and an id that more than one file defines. `owners` maps a scenario id to its files.
 */
export function planProblems(
  plan: Plan,
  owners: ReadonlyMap<string, readonly string[]>,
  automate: readonly string[],
  planFile: string,
): string[] {
  const problems: string[] = [];
  for (const [id, item] of plan) {
    const prefix = id.split("-")[0] ?? "";
    if (automate.includes(prefix) && !owners.has(id)) {
      problems.push(
        `${id} (${planFile}:${item.line}) has no scenario. Add ${id.toLowerCase()}.scenario.ts, or move it out of the automated prefixes ("automate" in e2e.config.json).`,
      );
    }
  }
  for (const [id, files] of owners) {
    if (files.length > 1) {
      problems.push(`${id} is defined ${files.length} times: ${files.join(", ")}.`);
    }
  }
  return problems;
}
