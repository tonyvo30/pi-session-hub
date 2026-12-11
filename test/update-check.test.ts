import assert from "node:assert/strict";
import { test } from "node:test";
import { PI_PACKAGE, parseDistTagVersion, updateNotices } from "../src/update-check.ts";

const installedVersions: Record<string, string> = { "pi-web-access": "0.48.0", foo: "2.0.0-beta.1" };
const lookUpInstalledVersion = (packageName: string): string | undefined => installedVersions[packageName];

test("announces a newer pi", () => {
  const notices = updateNotices({ [PI_PACKAGE]: "1.10.0" }, [], lookUpInstalledVersion, "1.9.1");
  assert.deepEqual(
    notices.map((notice) => notice.text),
    ['pi update available: v1.10.0 — run "pi update self"'],
  );
});

test("announces newer packages and skips current ones", () => {
  const notices = updateNotices(
    { "pi-web-access": "0.49.0", "missing-package": "9.9.9" },
    ["pi-web-access", "missing-package"],
    lookUpInstalledVersion,
    "1.9.1",
  );
  assert.deepEqual(
    notices.map((notice) => notice.text),
    ['pi-web-access: 0.48.0 → 0.49.0 — run "pi update"'],
  );
});

test("compares a dist-tagged spec against its installed package", () => {
  const notices = updateNotices(
    { "foo@beta": "2.0.0-beta.5" },
    ["foo@beta"],
    lookUpInstalledVersion,
    "1.9.1",
  );
  assert.deepEqual(
    notices.map((notice) => notice.text),
    ['foo@beta: 2.0.0-beta.1 → 2.0.0-beta.5 — run "pi update"'],
  );
});

test("parses npm view output as a string or a dist-tags object", () => {
  assert.equal(parseDistTagVersion('"1.2.3"\n', "latest"), "1.2.3");
  assert.equal(parseDistTagVersion('{"latest":"1.2.3","beta":"2.0.0-beta.1"}', "beta"), "2.0.0-beta.1");
  assert.equal(parseDistTagVersion('{"latest":"1.2.3"}', "beta"), undefined);
  assert.throws(() => parseDistTagVersion("", "latest"));
});
