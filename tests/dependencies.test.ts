/** What ships uses no packages: package.json lists none, and no shipped file imports one by name. */

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const root = new URL("..", import.meta.url), read = (path: string) => readFileSync(new URL(path, root), "utf8");

test("nothing that ships depends on a package", () => {
  const pack = JSON.parse(read("package.json")) as Record<string, object | undefined>;
  for (const kind of ["dependencies", "optionalDependencies", "peerDependencies", "bundleDependencies"]) assert.deepEqual(Object.keys(pack[kind] ?? {}), [], kind);
  for (const folder of ["engine", "web/src", "cli", "mcp", "verify"]) for (const file of readdirSync(new URL(folder, root), { recursive: true, encoding: "utf8" })) {
    if (!/\.[cm]?[jt]sx?$/.test(file)) continue;
    for (const [, still, late] of read(`${folder}/${file}`).matchAll(/^\s*(?:import|export)\s(?:[^"';]*\sfrom\s*)?["']([^"']+)|\b(?:import|require)\s*\(\s*["']([^"']+)/gm)) {
      const name = still ?? late;
      assert.match(name, folder.startsWith("web") || folder === "engine" || folder === "verify" ? /^\.{1,2}\// : /^(?:\.{1,2}\/|node:)/, `${folder}/${file} imports ${name}`);
    }
  }
  assert.doesNotMatch(read("web/index.html"), /<script[^>]+src="(?!\/(?!\/))/, "a script from another site");
});
