// security: specs from settings.json reach cmd.exe on Windows, which re-parses the whole line,
// so only npm-valid names plus a dist-tag pass; a spec with &, | or > could otherwise run commands.
const NPM_PACKAGE_SPEC_PATTERN = /^(?:@[a-z0-9][a-z0-9-._]*\/)?[a-z0-9][a-z0-9-._~]*(?:@[a-z0-9-]+)?$/;

export function isSafeNpmSpec(spec: string): boolean {
  return NPM_PACKAGE_SPEC_PATTERN.test(spec);
}

export function splitNpmSpec(spec: string): { packageName: string; distTag?: string } {
  const tagSeparatorIndex = spec.indexOf("@", 1);
  if (tagSeparatorIndex === -1) return { packageName: spec };
  return {
    packageName: spec.slice(0, tagSeparatorIndex),
    distTag: spec.slice(tagSeparatorIndex + 1),
  };
}
