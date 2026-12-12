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
