// Builds the helper plugins with Gradle and copies the jars into helpers/ (shipped in the package).
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const target = resolve(here, "..", "helpers");
mkdirSync(target, { recursive: true });

const helpers = [
  { dir: "helper-plugin", prefix: "E2EHelper", name: "paper-e2e-helper.jar" },
  { dir: "velocity-helper-plugin", prefix: "E2EVelocityHelper", name: "velocity-e2e-helper.jar" },
];
for (const helper of helpers) {
  const projectDir = resolve(here, "..", "..", helper.dir);
  // Gradle keeps the jars of earlier versions in build/libs: only the one built now may be shipped.
  rmSync(join(projectDir, "build", "libs"), { recursive: true, force: true });
  execFileSync("./gradlew", ["build", "--console=plain"], { cwd: projectDir, stdio: "inherit" });
  const libs = join(projectDir, "build", "libs");
  const jar = readdirSync(libs).find((name) =>
    new RegExp(`^${helper.prefix}-[^-]+\\.jar$`).test(name),
  );
  if (jar === undefined) {
    throw new Error(`The ${helper.dir} build produced no jar.`);
  }
  copyFileSync(join(libs, jar), join(target, helper.name));
  console.log(`helpers/${helper.name} <- ${jar}`);
}
