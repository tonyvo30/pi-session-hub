import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  BUILTIN_COMMAND_NAMES,
  builtinCommandsMissingFromMirror,
  installedBuiltinCommandNames,
  parseBuiltinCommandNames,
} from "../src/builtin-commands.ts";

const developmentPiPackage = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "node_modules",
  "@earendil-works",
  "pi-coding-agent",
);

test("parses command objects and ignores unrelated name fields", () => {
  const source = `const a = [{ name: "model", description: "x" }, { name: 'tree', description: "y" }];
    const other = { name: "not-a-command", value: 1 };`;
  assert.deepEqual([...parseBuiltinCommandNames(source)], ["model", "tree"]);
});

test("reports installed built-ins missing from the mirror", () => {
  assert.deepEqual(builtinCommandsMissingFromMirror(["model", "brand-new"]), ["brand-new"]);
});

test("the mirror covers every built-in of the pi version in devDependencies", () => {
  const installedNames = installedBuiltinCommandNames(developmentPiPackage);
  assert.ok(installedNames && installedNames.size > 10, "could not parse the installed built-in list");
  assert.deepEqual(builtinCommandsMissingFromMirror(installedNames), []);
  assert.ok(BUILTIN_COMMAND_NAMES.has("quit"));
});
