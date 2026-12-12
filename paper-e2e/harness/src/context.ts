import { Recorder } from "./recorder.ts";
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

/** A control that lives in another scenario of the plan (`{ scenario: "BT-001", key: "decay" }`). */
export interface ExternalControl {
  readonly scenario: string;
  readonly key: string;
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
   * happening when it should). When the control is in another scenario, name it and say why.
   */
  readonly control: string | ExternalControl;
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

  constructor(recorder: Recorder, id: string, defaultCovers: readonly string[] = []) {
    this.#recorder = recorder;
    this.#id = id;
    this.#defaultCovers = defaultCovers;
  }

  /**
   * Groups an action with the checks that observe it. The title is the report's "Executed"
   * column for every check made inside. A step that throws aborts the scenario.
   */
  async step(title: string, body: () => Promise<void>): Promise<void> {
    this.#step = title;
    try {
      await body();
    } finally {
      this.#step = undefined;
    }
  }

  /** Records a check. Returns whether it passed. */
  check(spec: CheckSpec): boolean {
    const names = Object.keys(spec.expect);
    if (names.length === 0) {
      throw new Error(`Check ${spec.key} expects nothing. List what a pass must show.`);
    }
    const failed = names.filter((name) => spec.expect[name] !== true);
    const evidence = renderEvidence(spec.observed);
    return this.#recorder.check(
      this.#idOf(spec.key),
      spec.title,
      failed.length === 0,
      failed.length === 0 ? evidence : `Not met: ${failed.join("; ")}. ${evidence}`,
      spec.covers ?? this.#defaultCovers,
      { ...this.#detail(), expected: names.join("; ") },
    );
  }

  /**
   * Watches for `window.ms`, reads what was seen, and checks that it is as expected. The result is
   * recorded when the scenario finishes: it is UNVERIFIED when the control check did not pass.
   */
  async checkAbsent<O extends Record<string, unknown>>(spec: AbsentSpec<O>): Promise<void> {
    await this.pause(spec.window.ms, spec.window.reason);
    const observed = await spec.observe();
    const expect = spec.expect(observed);
    const id = this.#idOf(spec.key);
    this.#pending.push({
      id,
      title: spec.title,
      control: spec.control,
      observed,
      expect,
      covers: spec.covers ?? this.#defaultCovers,
      detail: this.#detail(),
    });
  }

  /** Records the checks that depend on later ones. Called by the runner after `run`. */
  finish(): void {
    for (const pending of this.#pending) {
      const external = typeof pending.control !== "string";
      const controlId = external
        ? `${pending.control.scenario}:${pending.control.key}`
        : `${this.#id}:${pending.control}`;
      const control = external
        ? undefined
        : this.#recorder.results.find((result) => result.id === controlId);
      if (!external && control === undefined) {
        throw new Error(`${pending.id} names the control ${controlId}, which was never recorded.`);
      }
      if (control !== undefined && control.status !== "PASS") {
        this.#recorder.unverified(
          pending.id,
          pending.title,
          `The control ${controlId} is ${control.status}, so not seeing it proves nothing. ${renderEvidence(pending.observed)}`,
          pending.covers,
          pending.detail,
        );
        continue;
      }
      const names = Object.keys(pending.expect);
      if (names.length === 0) {
        throw new Error(`Check ${pending.id} expects nothing. List what a pass must show.`);
      }
      const failed = names.filter((name) => pending.expect[name] !== true);
      const evidence = `${renderEvidence(pending.observed)} control=${controlId}`;
      this.#recorder.check(
        pending.id,
        pending.title,
        failed.length === 0,
        failed.length === 0 ? evidence : `Not met: ${failed.join("; ")}. ${evidence}`,
        pending.covers,
        { ...pending.detail, expected: names.join("; ") },
      );
    }
    this.#pending.length = 0;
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
  readonly control: string | ExternalControl;
  readonly observed: Readonly<Record<string, unknown>>;
  readonly expect: Readonly<Record<string, boolean>>;
  readonly covers: readonly string[];
  readonly detail: { executed?: string };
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
