/**
 * What a console answers to a command it does not accept: Brigadier's usage error (a renamed
 * gamerule, a typo, a command of a plugin that is not installed) and Velocity's unknown command.
 */
export const REJECTED_COMMAND =
  /Unknown or incomplete command|Incorrect argument for command|Unknown command|Command not found|<--\[HERE\]/;

/** How long a console gets to answer a setup command before the next one is sent. */
const ANSWER_WINDOW_MS = 300;

/** A setup command the console rejected, so that the scenario never runs in a state it did not ask for. */
export class SetupCommandRejected extends Error {
  readonly command: string;
  readonly answer: readonly string[];

  constructor(command: string, answer: readonly string[]) {
    super(
      `The setup command \`${command}\` was rejected by the server: ${answer.join(" | ")}. ` +
        "Names such as gamerules are version-specific: check them against the server version.",
    );
    this.command = command;
    this.answer = answer;
  }
}

/** The part of a console that {@link runSetupCommands} needs. */
export interface CommandConsole {
  run(command: string, waitMs: number): Promise<string[]>;
}

/**
 * A console that answers in order: a command sent after another is answered after it. The sentinel
 * command is a harmless one that always prints a line matching `pattern`; once that line is there,
 * the answer to the command before it is complete, however slow the server is.
 */
export interface OrderedConsole {
  mark(): number;
  command(command: string): void;
  waitForLog(pattern: RegExp, timeoutMs: number, from: number): Promise<string>;
  since(mark: number): string[];
}

/** What marks the end of a command's answer: a command that prints a line with a unique token. */
export type Sentinel = (sequence: number) => { command: string; pattern: RegExp };

/**
 * The sentinel of a Paper console: `say` with a token that no command answers with. Setup runs
 * before any bot joins, so nobody receives the broadcast.
 */
export const PAPER_SENTINEL: Sentinel = (sequence) => ({
  command: `minecraft:say e2e-sentinel-${sequence}`,
  pattern: new RegExp(`e2e-sentinel-${sequence}$`),
});

/** How long a command's answer may take before the scenario is aborted. */
const SENTINEL_TIMEOUT_MS = 10_000;

/**
 * Runs the setup commands one after the other and throws {@link SetupCommandRejected} for the first
 * one the console rejects. A command that answers nothing is accepted (many succeed silently).
 * With a `sentinel` the answer of each command ends at the sentinel's answer; without one, a fixed
 * window after the command is read (a late answer may then be missed).
 */
export async function runSetupCommands(
  console: CommandConsole | (CommandConsole & OrderedConsole),
  commands: readonly string[],
  sentinel?: Sentinel,
): Promise<void> {
  let sequence = 0;
  for (const command of commands) {
    let answer: string[];
    if (sentinel !== undefined && "waitForLog" in console) {
      const end = sentinel(++sequence);
      const mark = console.mark();
      console.command(command);
      console.command(end.command);
      try {
        await console.waitForLog(end.pattern, SENTINEL_TIMEOUT_MS, mark);
      } catch {
        throw new Error(
          `The server did not finish answering the setup command \`${command}\` within ${SENTINEL_TIMEOUT_MS} ms: ${console.since(mark).join(" | ")}`,
        );
      }
      answer = console.since(mark).filter((line) => !end.pattern.test(line));
    } else {
      answer = await console.run(command, ANSWER_WINDOW_MS);
    }
    if (answer.some((line) => REJECTED_COMMAND.test(line))) {
      throw new SetupCommandRejected(command, answer);
    }
  }
}
