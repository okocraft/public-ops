import type { CheckResult } from "./recorder.ts";
import type { AnyScenario } from "./scenario.ts";

/** A skip must be a non-empty string: "skipped without saying why" hides an undecided behavior. */
export function assertSkipReasons(scenarios: readonly AnyScenario[]): void {
  for (const scenario of scenarios) {
    const skip: unknown = scenario.skip;
    if (skip !== undefined && (typeof skip !== "string" || skip.trim() === "")) {
      throw new Error(
        `${scenario.id}: skip must be a non-empty string that says what the owner has to decide.`,
      );
    }
  }
}

/** The result of a skipped scenario that was not run: its reason is the evidence. */
function skippedResult(scenario: AnyScenario, reason: string): CheckResult {
  return {
    id: `${scenario.id}:skipped`,
    title: scenario.title,
    status: "SKIPPED",
    evidence: reason,
    covers: [],
    skipReason: reason,
    skipTitle: scenario.title,
  };
}

/** Which scenarios a run starts. */
export interface SkipPlan<T extends AnyScenario> {
  /** To start: the scenarios that are not skipped, and the skipped ones that were asked for. */
  readonly run: T[];
  /** The skipped scenarios among `run`, run for investigation (their results never count). */
  readonly investigated: readonly T[];
}

/**
 * Splits the selected scenarios. A skipped scenario runs only when `--include-skipped` is given or
 * `--only` names it.
 */
export function skipPlan<T extends AnyScenario>(
  selected: readonly T[],
  options: { readonly includeSkipped: boolean; readonly only: readonly string[] },
): SkipPlan<T> {
  const asked = (s: T): boolean => options.includeSkipped || options.only.includes(s.id);
  return {
    run: selected.filter((s) => s.skip === undefined || asked(s)),
    investigated: selected.filter((s) => s.skip !== undefined && asked(s)),
  };
}

/**
 * The results of a run in the order of `selected`: what the started scenarios recorded (results of
 * an investigated skipped scenario get its reason, so they never count), and a SKIPPED result for
 * every skipped scenario that was not started.
 */
export function withSkipped<T extends AnyScenario>(
  selected: readonly T[],
  started: readonly CheckResult[],
): CheckResult[] {
  return selected.flatMap((scenario) => {
    const reason = scenario.skip;
    const own = started.filter((r) => (r.id.split(":")[0] ?? r.id) === scenario.id);
    if (reason === undefined) {
      return own;
    }
    return own.length === 0
      ? [skippedResult(scenario, reason)]
      : own.map((r) => ({ ...r, skipReason: reason, skipTitle: scenario.title }));
  });
}
