import assert from "node:assert/strict";
import { test } from "node:test";
import { countNewChangelogVersions } from "../src/notices.ts";

const CHANGELOG = ["# Changelog", "## [1.10.0]", "- a", "## 1.9.2", "- b", "## [1.9.1]", "- c", ""].join(
  "\r\n",
);

test("counts changelog versions after the last seen one, up to the running version", () => {
  assert.equal(countNewChangelogVersions(CHANGELOG, "1.9.1", "1.10.0"), 2);
  assert.equal(countNewChangelogVersions(CHANGELOG, "1.9.1", "1.9.2"), 1);
  assert.equal(countNewChangelogVersions(CHANGELOG, "1.10.0", "1.10.0"), 0);
});
