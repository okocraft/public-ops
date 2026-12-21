import { Recorder, type CheckResult } from "./recorder.ts";
import { sleep } from "./text.ts";

/** One check of a scenario. */
export interface CheckSpec {
  /** Lower-case kebab-case name, unique in the scenario. The report id is `<scenario id>:<key>`. */
  readonly key: string;
  /** What is verified, as a sentence about what a player or an operator observes. */
  readonly title: string;
  /** What was observed, rendered as evidence. Raw values, not conclusions. */
  readonly observed: Readonly<Record<string, unknown>>;
  /**
   * The expectations, by what they say. The check passes when every one holds; a failing check
   * lists the ones that did not.
   */
  readonly expect: Readonly<Record<string, boolean>>;
  /** Plan IDs (of TESTING.md) this check covers. Defaults to what the plan item lists. */
  readonly covers?: readonly string[];
}

/**
 * A check that something did NOT happen. Silence only proves something when the way of observing
 * it is known to work, so it names a control (a check that must have passed), has a stated
 * observation window, and is recorded as UNVERIFIED when its control did not pass.
 */
export interface AbsentSpec<O extends Record<string, unknown>> {
  readonly key: string;
  readonly title: string;
  /**
   * The `key` of a check of this scenario that shows the observation works (the same effect
   * happening when it should). A control in another scenario cannot be judged here: put one in
   * this scenario.
   */
  readonly control: string;
  /** How long to watch, and why that long. The harness waits; do not wait yourself. */
  readonly window: { readonly ms: number; readonly reason: string };
  /** Reads what was seen, after the window. */
  observe(): O | Promise<O>;
  /** The expectations on what was seen, named as in `t.check`. */
  expect(observed: O): Readonly<Record<string, boolean>>;
  readonly covers?: readonly string[];
}

export interface UnverifiedSpec {
  readonly key: string;
  readonly title: string;
  /** Why the check could not be run. */
  readonly reason: string;
  readonly covers?: readonly string[];
}

/**
 * Thrown by a check that failed when the context stops at the first failure. The scenario is
 * settled (a control run needs one failing check), so `execute` ends it quietly.
 */
export class ScenarioSettled extends Error {
  constructor() {
    super("The scenario already has the failing check it needed.");
  }
}

/**
 * What a scenario's `run` receives: it records checks and steps, and nothing else. The checks of a
 * scenario share its id, so a scenario file never repeats it.
 */
export class ScenarioContext {
  readonly #recorder: Recorder;
  readonly #id: string;
  readonly #keys = new Set<string>();
  #step: string | undefined;
  readonly #pending: PendingAbsent[] = [];

  readonly #defaultCovers: readonly string[];
  readonly #stopOnFailure: boolean;

  /**
   * With `stopOnFailure`, the first failing check throws `ScenarioSettled` after it is recorded, and a
   * "must not happen" check whose control has already passed is judged at once instead of at `finish`.
   */
  constructor(
    recorder: Recorder,
    id: string,
    defaultCovers: readonly string[] = [],
    stopOnFailure = false,
  ) {
    this.#recorder = recorder;
    this.#id = id;
    this.#defaultCovers = defaultCovers;
    this.#stopOnFailure = stopOnFailure;
  }

  /**
   * Groups an action with the checks that observe it. The title is the report's "Executed"
   * column for every check made inside. A step that throws aborts the scenario.
   */
  async step(title: string, body: () => Promise<void>): Promise<void> {
    if (this.#step !== undefined) {
      throw new Error(`The step "${title}" is inside the step "${this.#step}": steps do not nest.`);
    }
    this.#step = title;
    try {
      await body();
    } finally {
      this.#step = undefined;
    }
  }

  /** Records a check. Returns whether it passed. */
  check(spec: CheckSpec): boolean {
    const result = verdict(spec.expect, spec.observed, spec.key);
    const id = this.#idOf(spec.key);
    const passed = this.#recorder.check(
      id,
      spec.title,
      result.passed,
      result.evidence,
      spec.covers ?? this.#defaultCovers,
      { ...this.#detail(), expected: result.expected },
    );
    this.#settleOnFailure(passed);
    return passed;
  }

  /**
   * Watches for `window.ms`, reads what was seen, and checks that it is as expected. The result is
   * recorded when the scenario finishes: it is UNVERIFIED when the control check did not pass.
   */
  async checkAbsent<O extends Record<string, unknown>>(spec: AbsentSpec<O>): Promise<void> {
    await this.pause(spec.window.ms, spec.window.reason);
    const observed = await spec.observe();
    const expect = spec.expect(observed);
    const pending: PendingAbsent = {
      id: this.#idOf(spec.key),
      title: spec.title,
      control: spec.control,
      observed,
      expect,
      covers: spec.covers ?? this.#defaultCovers,
      detail: this.#detail(),
    };
    const control = this.#controlOf(pending);
    if (this.#stopOnFailure && control !== undefined) {
      this.#settleOnFailure(this.#record(pending, control));
    } else {
      this.#pending.push(pending);
    }
  }

  /** Records the checks that depend on later ones. Called by the runner after `run`. */
  finish(): void {
    for (const check of this.#pending.splice(0)) {
      const control = this.#controlOf(check);
      if (control === undefined) {
        throw new Error(
          `${check.id} names the control ${this.#id}:${check.control}, which was never recorded.`,
        );
      }
      this.#settleOnFailure(this.#record(check, control));
    }
  }

  /** Records a check that waited for its control. Returns false when it failed. */
  #record(pending: PendingAbsent, control: CheckResult): boolean {
    const controlId = control.id;
    if (control.status !== "PASS") {
      this.#recorder.unverified(
        pending.id,
        pending.title,
        `The control ${controlId} is ${control.status}, so not seeing it proves nothing. ${renderEvidence(pending.observed)}`,
        pending.covers,
        pending.detail,
      );
      return true;
    }
    const result = verdict(pending.expect, pending.observed, pending.id);
    return this.#recorder.check(
      pending.id,
      pending.title,
      result.passed,
      `${result.evidence} control=${controlId}`,
      pending.covers,
      { ...pending.detail, expected: result.expected },
    );
  }

  #controlOf(pending: PendingAbsent): CheckResult | undefined {
    const controlId = `${this.#id}:${pending.control}`;
    return this.#recorder.results.find((result) => result.id === controlId);
  }

  #settleOnFailure(passed: boolean): void {
    if (!passed && this.#stopOnFailure) {
      throw new ScenarioSettled();
    }
  }

  /** Records a check that could not be run (never a pass). */
  unverified(spec: UnverifiedSpec): void {
    this.#recorder.unverified(
      this.#idOf(spec.key),
      spec.title,
      spec.reason,
      spec.covers ?? this.#defaultCovers,
      this.#detail(),
    );
  }

  /**
   * A deliberate wait for game time: a cooldown, or the window of a "must not happen" check. Use
   * `env.act`, `env.settle` and `env.waitUntil` to wait for what the game does on its own.
   */
  async pause(milliseconds: number, reason: string): Promise<void> {
    if (reason.trim() === "") {
      throw new Error("A pause needs a reason.");
    }
    await sleep(milliseconds);
  }

  #detail(): { executed?: string } {
    return this.#step === undefined ? {} : { executed: this.#step };
  }

  #idOf(key: string): string {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(key)) {
      throw new Error(`Check key "${key}" must be lower-case kebab-case.`);
    }
    if (this.#keys.has(key)) {
      throw new Error(`Check key "${key}" is used twice in ${this.#id}.`);
    }
    this.#keys.add(key);
    return `${this.#id}:${key}`;
  }
}

interface PendingAbsent {
  readonly id: string;
  readonly title: string;
  readonly control: string;
  readonly observed: Readonly<Record<string, unknown>>;
  readonly expect: Readonly<Record<string, boolean>>;
  readonly covers: readonly string[];
  readonly detail: { executed?: string };
}

/** The verdict of named expectations: whether all hold, the evidence and the Expected column. */
function verdict(
  expect: Readonly<Record<string, boolean>>,
  observed: Readonly<Record<string, unknown>>,
  id: string,
): { passed: boolean; evidence: string; expected: string } {
  const names = Object.keys(expect);
  if (names.length === 0) {
    throw new Error(`Check ${id} expects nothing. List what a pass must show.`);
  }
  const failed = names.filter((name) => expect[name] !== true);
  const evidence = renderEvidence(observed);
  return {
    passed: failed.length === 0,
    evidence: failed.length === 0 ? evidence : `Not met: ${failed.join("; ")}. ${evidence}`,
    expected: names.join("; "),
  };
}

/** `name=value` pairs, values as JSON, in the order given. */
export function renderEvidence(observed: Readonly<Record<string, unknown>>): string {
  const entries = Object.entries(observed);
  if (entries.length === 0) {
    throw new Error("A check needs what was observed.");
  }
  return entries
    .map(([name, value]) => `${name}=${JSON.stringify(value) ?? "undefined"}`)
    .join(" ");
}
