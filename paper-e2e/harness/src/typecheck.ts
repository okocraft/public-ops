import { spawnSync } from "node:child_process";
import { globSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import type { ResolvedConfig } from "./config.ts";
import { ensureWorkDir } from "./project.ts";
import { PACKAGE_NAME, PACKAGE_ROOT } from "./self-resolution.ts";

/**
 * Type-checks the scenario files with the TypeScript that ships with the package. The repository
 * has no `tsconfig.json`: a generated one in `<e2e dir>/.e2e` extends the packaged base and maps
 * the package name to the running copy, the same way the loader does at run time.
 */
export function typecheck(config: ResolvedConfig): number {
  const require = createRequire(import.meta.url);
  const tsc = join(dirname(require.resolve("typescript/package.json")), "bin", "tsc");
  const typesDir = dirname(dirname(require.resolve("@types/node/package.json")));
  const file = join(ensureWorkDir(config.dir), "tsconfig.json");
  writeFileSync(
    file,
    `${JSON.stringify(
      {
        extends: join(PACKAGE_ROOT, "tsconfig.base.json"),
        compilerOptions: {
          typeRoots: [typesDir],
          paths: { [PACKAGE_NAME]: [join(PACKAGE_ROOT, "dist", "index.d.ts")] },
        },
        include: globSync("*.ts", { cwd: config.dir }).map((name) => resolve(config.dir, name)),
      },
      null,
      2,
    )}\n`,
  );
  return spawnSync(process.execPath, [tsc, "-p", file], { stdio: "inherit" }).status ?? 1;
}
