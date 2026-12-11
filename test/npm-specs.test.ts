import assert from "node:assert/strict";
import { test } from "node:test";
import { isSafeNpmSpec, splitNpmSpec } from "../src/npm-specs.ts";

test("accepts plain, scoped and dist-tagged package specs", () => {
  for (const spec of ["pi-web-access", "@juicesharp/rpiv-todo", "pkg@beta", "@scope/name@next"]) {
    assert.ok(isSafeNpmSpec(spec), spec);
  }
});

test("rejects specs that could inject shell commands through cmd.exe", () => {
  for (const spec of ["pkg&calc", "pkg|more", "pkg>out.txt", "pkg^&calc", 'pkg"', "pkg x", "pkg%PATH%"]) {
    assert.ok(!isSafeNpmSpec(spec), spec);
  }
});

test("rejects specs npm itself would not accept", () => {
  for (const spec of ["", "Uppercase", "../escape", "@scope/", "pkg@1.2.3"]) {
    assert.ok(!isSafeNpmSpec(spec), spec);
  }
});

test("splits a spec into package name and dist-tag", () => {
  assert.deepEqual(splitNpmSpec("pi-web-access"), { packageName: "pi-web-access" });
  assert.deepEqual(splitNpmSpec("pkg@beta"), { packageName: "pkg", distTag: "beta" });
  assert.deepEqual(splitNpmSpec("@juicesharp/rpiv-todo"), { packageName: "@juicesharp/rpiv-todo" });
  assert.deepEqual(splitNpmSpec("@scope/name@next"), { packageName: "@scope/name", distTag: "next" });
});
