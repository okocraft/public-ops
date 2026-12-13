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
 * Runs the setup commands one after the other and throws {@link SetupCommandRejected} for the first
 * one the console rejects. A command that answers nothing is accepted (many succeed silently).
 */
export async function runSetupCommands(
  console: CommandConsole,
  commands: readonly string[],
): Promise<void> {
  for (const command of commands) {
    const answer = await console.run(command, ANSWER_WINDOW_MS);
    if (answer.some((line) => REJECTED_COMMAND.test(line))) {
      throw new SetupCommandRejected(command, answer);
    }
  }
}
