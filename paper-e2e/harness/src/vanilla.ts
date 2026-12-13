/**
 * A vanilla command as the console should get it: with the `minecraft:` namespace, because plugins
 * such as EssentialsX replace `tp`, `give`, `gamemode`, `effect` and others, and the unprefixed name
 * then runs their version (which answers differently, moves a player away from water, or is not
 * there at all). With `world` the command runs in that dimension: `minecraft:execute in <world> run
 * minecraft:<command>`.
 */
export function vanilla(command: string, world?: string): string {
  const named = `minecraft:${command}`;
  return world === undefined ? named : `minecraft:execute in ${world} run ${named}`;
}
