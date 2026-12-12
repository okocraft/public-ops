import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { deflateRawSync } from "node:zlib";
import { pluginDataName, readZipEntry } from "./jar.ts";

/** A zip file with the given entries; the second argument names the deflated ones. */
function zip(entries: Record<string, string>, deflated: readonly string[] = []): string {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const method = deflated.includes(name) ? 8 : 0;
    const data = method === 8 ? deflateRawSync(text) : Buffer.from(text);
    const nameBuffer = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(text.length, 22);
    local.writeUInt16LE(nameBuffer.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(text.length, 24);
    central.writeUInt16LE(nameBuffer.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuffer, data);
    centrals.push(central, nameBuffer);
    offset += 30 + nameBuffer.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  const file = join(mkdtempSync(join(tmpdir(), "e2e-jar-")), "x.jar");
  writeFileSync(file, Buffer.concat([...locals, directory, end]));
  return file;
}

describe("readZipEntry", () => {
  it("reads stored and deflated entries, and answers null for a missing one", () => {
    const file = zip({ "a.txt": "stored", "b.txt": "deflated text" }, ["b.txt"]);
    assert.equal(readZipEntry(file, "a.txt"), "stored");
    assert.equal(readZipEntry(file, "b.txt"), "deflated text");
    assert.equal(readZipEntry(file, "c.txt"), null);
  });
});

describe("pluginDataName", () => {
  it("takes the name of plugin.yml, which can differ from the jar name", () => {
    const file = zip({ "plugin.yml": "main: a.B\nname: OkoBank\nversion: 1\n" }, ["plugin.yml"]);
    assert.equal(pluginDataName(file, "paper"), "OkoBank");
  });

  it("prefers paper-plugin.yml and reads a quoted name", () => {
    const file = zip({ "paper-plugin.yml": "name: 'Quoted'\n", "plugin.yml": "name: Old\n" });
    assert.equal(pluginDataName(file, "paper"), "Quoted");
  });

  it("takes the id of velocity-plugin.json", () => {
    const file = zip({ "velocity-plugin.json": '{"id":"servercon","name":"ServerConnector"}' });
    assert.equal(pluginDataName(file, "velocity"), "servercon");
  });

  it("is null when the jar has no descriptor", () => {
    assert.equal(pluginDataName(zip({ "x.txt": "x" }), "paper"), null);
    assert.equal(pluginDataName(zip({ "x.txt": "x" }), "velocity"), null);
  });
});
