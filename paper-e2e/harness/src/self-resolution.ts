import { registerHooks } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** The root of this package: where `dist/`, `helpers/` and `tsconfig.base.json` are. */
export const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const PACKAGE_NAME = "@okocraft/paper-e2e";

/**
 * Lets the scenario files of a repository `import "@okocraft/paper-e2e"` without installing it
 * there: the specifier resolves to the copy that is running. A repository then needs no
 * `package.json` and no lockfile for the E2E tooling.
 */
export function resolveOwnPackage(): void {
  const entry = pathToFileURL(join(PACKAGE_ROOT, "dist", "index.js")).href;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === PACKAGE_NAME) {
        return { url: entry, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}
