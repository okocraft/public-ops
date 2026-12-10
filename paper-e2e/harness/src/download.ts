import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

interface FillBuild {
  readonly id: number;
  readonly downloads: Record<string, { name: string; url: string; checksums: { sha256: string } }>;
}

interface HangarVersions {
  readonly result: readonly {
    readonly name: string;
    readonly downloads: Record<string, { downloadUrl?: string }>;
  }[];
}

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`GET ${url} failed: ${response.status}`);
  }
  return (await response.json()) as T;
}

async function download(url: string): Promise<Buffer> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`GET ${url} failed: ${response.status}`);
  }
  return Buffer.from(await response.arrayBuffer());
}

export interface DownloadedPaper {
  readonly version: string;
  readonly build: number;
  readonly file: string;
}

/** The build id of a Paper build: the given one, or the latest of the version. */
export async function paperBuildId(version: string, build: number | null = null): Promise<number> {
  return (await getPaperBuild(version, build)).id;
}

async function getPaperBuild(version: string, build: number | null): Promise<FillBuild> {
  return await getJson<FillBuild>(
    `https://fill.papermc.io/v3/projects/paper/versions/${version}/builds/${build ?? "latest"}`,
  );
}

/**
 * Downloads a Paper build of a Minecraft version (PaperMC Fill API), the latest one unless `build`
 * is given, and verifies its SHA-256.
 */
export async function downloadPaper(
  version: string,
  dir: string,
  buildNumber: number | null = null,
): Promise<DownloadedPaper> {
  const build = await getPaperBuild(version, buildNumber);
  const server = build.downloads["server:default"];
  if (server === undefined) {
    throw new Error(`No server download for Paper ${version}`);
  }
  const bytes = await download(server.url);
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== server.checksums.sha256) {
    throw new Error(`SHA-256 mismatch for ${server.name}: ${actual}`);
  }
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "paper.jar");
  writeFileSync(file, bytes);
  return { version, build: build.id, file };
}

/** Downloads the newest release of a Hangar project (for example `ViaVersion`) into `<dir>/plugins`. */
export async function downloadHangarPlugin(slug: string, dir: string): Promise<string> {
  const versions = await getJson<HangarVersions>(
    `https://hangar.papermc.io/api/v1/projects/${slug}/versions?limit=1&channel=Release`,
  );
  const latest = versions.result[0];
  const url = latest?.downloads["PAPER"]?.downloadUrl;
  if (latest === undefined || url === undefined) {
    throw new Error(`No Paper release found for Hangar project ${slug}`);
  }
  mkdirSync(join(dir, "plugins"), { recursive: true });
  const file = join(dir, "plugins", `${slug}-${latest.name}.jar`);
  writeFileSync(file, await download(url));
  return file;
}

interface LuckPermsMetadata {
  readonly downloads?: Record<string, string>;
}

/** Picks the Bukkit (Paper/Folia) loader from LuckPerms' download metadata. */
export function pickLuckPermsBukkit(metadata: LuckPermsMetadata): {
  url: string;
  fileName: string;
} {
  const url = metadata.downloads?.["bukkit"];
  const fileName = url?.split("/").at(-1);
  if (url === undefined || fileName === undefined || !fileName.endsWith(".jar")) {
    throw new Error("LuckPerms metadata has no Bukkit download.");
  }
  return { url, fileName };
}

/** Downloads the newest LuckPerms Bukkit jar into `<dir>/plugins` (permission plugin for tests). */
export async function downloadLuckPerms(dir: string): Promise<string> {
  const { url, fileName } = pickLuckPermsBukkit(
    await getJson<LuckPermsMetadata>("https://metadata.luckperms.net/data/downloads"),
  );
  mkdirSync(join(dir, "plugins"), { recursive: true });
  const file = join(dir, "plugins", fileName);
  writeFileSync(file, await download(url));
  return file;
}

/** Downloads `url` into `<dir>/<name>` (unless it is already there) and verifies its SHA-256. */
export async function downloadVerified(
  url: string,
  sha256: string,
  dir: string,
  name: string,
): Promise<string> {
  const file = join(dir, name);
  if (
    existsSync(file) &&
    createHash("sha256").update(readFileSync(file)).digest("hex") === sha256
  ) {
    return file;
  }
  const bytes = await download(url);
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== sha256) {
    throw new Error(`SHA-256 mismatch for ${url}: expected ${sha256}, got ${actual}`);
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, bytes);
  return file;
}
