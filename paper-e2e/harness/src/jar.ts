import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";

const END_OF_CENTRAL_DIRECTORY = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
const STORED = 0;
const DEFLATED = 8;

/** The text of one entry of a zip (jar) file, or null when the file has no such entry. */
export function readZipEntry(file: string, entry: string): string | null {
  const buffer = readFileSync(file);
  const end = buffer.lastIndexOf(END_OF_CENTRAL_DIRECTORY);
  if (end < 0) {
    return null;
  }
  const count = buffer.readUInt16LE(end + 10);
  let offset = buffer.readUInt32LE(end + 16);
  for (let index = 0; index < count; index++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) {
      return null;
    }
    const method = buffer.readUInt16LE(offset + 10);
    const size = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const local = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString("utf8", offset + 46, offset + 46 + nameLength);
    if (name === entry) {
      const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
      const data = buffer.subarray(start, start + size);
      if (method === STORED) {
        return data.toString("utf8");
      }
      return method === DEFLATED ? inflateRawSync(data).toString("utf8") : null;
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return null;
}

/**
 * The name under which a plugin jar stores its data (`plugins/<name>`): the `name` of its
 * `plugin.yml` / `paper-plugin.yml` on Paper, the `id` of its `velocity-plugin.json` on Velocity.
 * Null when the jar does not say.
 */
export function pluginDataName(file: string, platform: "paper" | "velocity"): string | null {
  if (platform === "velocity") {
    const json = readZipEntry(file, "velocity-plugin.json");
    const id = json === null ? undefined : (JSON.parse(json) as { id?: unknown }).id;
    return typeof id === "string" ? id : null;
  }
  for (const descriptor of ["paper-plugin.yml", "plugin.yml"]) {
    const text = readZipEntry(file, descriptor);
    const name =
      text === null ? undefined : /^name:\s*['"]?([^'"\r\n#]+?)['"]?\s*$/m.exec(text)?.[1];
    if (name !== undefined) {
      return name;
    }
  }
  return null;
}
