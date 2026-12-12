// Writes npm-shrinkwrap.json: the exact versions and hashes of the package's runtime dependencies.
// npm honours it when the package is installed (also through `npx`), so a repository that installs
// nothing itself still gets the same dependency tree every time. An existing file keeps its pins.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  name: string;
  version: string;
  dependencies: Record<string, string>;
  overrides?: Record<string, string>;
};
const shrinkwrap = join(root, "npm-shrinkwrap.json");
const work = mkdtempSync(join(tmpdir(), "e2e-shrinkwrap-"));
writeFileSync(
  join(work, "package.json"),
  JSON.stringify({
    name: manifest.name,
    version: manifest.version,
    dependencies: manifest.dependencies,
    overrides: manifest.overrides,
  }),
);
if (existsSync(shrinkwrap)) {
  copyFileSync(shrinkwrap, join(work, "package-lock.json"));
}
execFileSync(
  "npm",
  ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"],
  {
    cwd: work,
    stdio: "inherit",
  },
);
copyFileSync(join(work, "package-lock.json"), shrinkwrap);
