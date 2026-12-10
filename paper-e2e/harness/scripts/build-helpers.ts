// Builds the helper plugin(s) with Gradle and copies the jars into helpers/ (shipped in the package).
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const helperDir = resolve(here, "..", "..", "helper-plugin");
execFileSync("./gradlew", ["build", "--console=plain"], { cwd: helperDir, stdio: "inherit" });
const jar = readdirSync(join(helperDir, "build", "libs")).find((name) =>
  /^E2EHelper-[^-]+\.jar$/.test(name),
);
if (jar === undefined) {
  throw new Error("The helper plugin build produced no jar.");
}
const target = resolve(here, "..", "helpers");
mkdirSync(target, { recursive: true });
copyFileSync(join(helperDir, "build", "libs", jar), join(target, "paper-e2e-helper.jar"));
console.log(`helpers/paper-e2e-helper.jar <- ${jar}`);
