import assert from "node:assert/strict";
import { test } from "node:test";
import { compareVersions } from "../src/versions.ts";

const isNewer = (a: string, b: string): boolean => compareVersions(a, b) > 0;

test("compares release cores numerically", () => {
  assert.ok(isNewer("1.9.1", "0.84.2"));
  assert.ok(isNewer("1.10.0", "1.9.9"));
  assert.equal(compareVersions("2.16.0", "2.16.0"), 0);
});

test("a release is newer than its prereleases", () => {
  assert.ok(isNewer("1.0.0", "1.0.0-rc.9"));
  assert.ok(!isNewer("1.0.0-rc.9", "1.0.0"));
});

test("compares numeric prerelease identifiers numerically", () => {
  assert.ok(isNewer("1.0.0-rc.10", "1.0.0-rc.2"));
  assert.ok(!isNewer("1.0.0-rc.2", "1.0.0-rc.10"));
});

test("follows semver precedence for mixed prerelease identifiers", () => {
  assert.ok(isNewer("1.0.0-alpha.1", "1.0.0-alpha"));
  assert.ok(isNewer("1.0.0-alpha.beta", "1.0.0-alpha.1"));
  assert.ok(isNewer("1.0.0-beta", "1.0.0-alpha.beta"));
});

test("keeps hyphens inside the prerelease", () => {
  assert.ok(compareVersions("1.0.0-beta-2", "1.0.0-beta") !== 0);
});

test("ignores a leading v and build metadata", () => {
  assert.equal(compareVersions("v1.2.3+build.5", "1.2.3"), 0);
});
