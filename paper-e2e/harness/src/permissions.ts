export type PermissionValue = "true" | "false" | "unset";

/** The LuckPerms console command that sets (or removes) a permission node of a user or group. */
export function permissionCommand(
  luckPerms: "lp" | "lpv",
  subject: `user ${string}` | "group default",
  node: string,
  value: PermissionValue,
): string {
  const action = value === "unset" ? `unset ${node}` : `set ${node} ${value}`;
  return `${luckPerms} ${subject} permission ${action}`;
}

/** LuckPerms answers every change with a line that starts with this tag. */
export const LUCKPERMS_REPLY = /\[LP\]/;

/** A reply of LuckPerms that says the change was not made (an unknown player or group). */
const LUCKPERMS_FAILURE = /could not be found|does not exist/;

/** How long LuckPerms gets to answer a command, and how long to wait for further lines after it. */
const ANSWER_TIMEOUT_MS = 3_000;
const SETTLE_MS = 150;

/** The part of a server console that {@link runLuckPerms} needs. */
export interface Console {
  runUntil(
    command: string,
    pattern: RegExp,
    timeoutMs: number,
    settleMs: number,
  ): Promise<string[]>;
}

/**
 * Runs a LuckPerms command and returns its answer. Throws when LuckPerms does not answer (it is not
 * in the `dependencies` of the config) or answers that the player or group does not exist, so a
 * scenario never goes on without the permission it asked for. The answer says the change is stored;
 * a player may need a moment before it applies to them, so wait for the effect.
 */
export async function runLuckPerms(console: Console, command: string): Promise<string[]> {
  const lines = await console.runUntil(command, LUCKPERMS_REPLY, ANSWER_TIMEOUT_MS, SETTLE_MS);
  const replies = lines.filter((line) => LUCKPERMS_REPLY.test(line));
  if (replies.length === 0) {
    throw new Error(
      `LuckPerms did not answer \`${command}\`. Is "luckperms" in the "dependencies" of e2e.config.json?`,
    );
  }
  const failure = replies.find((line) => LUCKPERMS_FAILURE.test(line));
  if (failure !== undefined) {
    throw new Error(`LuckPerms refused \`${command}\`: ${failure}`);
  }
  return lines;
}
