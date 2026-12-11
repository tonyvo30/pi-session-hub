interface ParsedVersion {
  core: number[];
  prerelease?: string;
}

function parseVersion(version: string): ParsedVersion {
  const withoutBuild = version.trim().replace(/^v/, "").split("+", 1)[0] ?? "";
  const prereleaseSeparatorIndex = withoutBuild.indexOf("-");
  if (prereleaseSeparatorIndex === -1) return { core: parseCore(withoutBuild) };
  const prerelease = withoutBuild.slice(prereleaseSeparatorIndex + 1);
  return {
    core: parseCore(withoutBuild.slice(0, prereleaseSeparatorIndex)),
    prerelease: prerelease || undefined,
  };
}

function parseCore(coreText: string): number[] {
  return coreText.split(".").map((part) => parseInt(part, 10) || 0);
}

function comparePrereleases(a: string, b: string): number {
  const identifiersA = a.split(".");
  const identifiersB = b.split(".");
  const sharedLength = Math.min(identifiersA.length, identifiersB.length);
  for (let index = 0; index < sharedLength; index++) {
    const identifierA = identifiersA[index] ?? "";
    const identifierB = identifiersB[index] ?? "";
    if (identifierA === identifierB) continue;
    const aIsNumeric = /^\d+$/.test(identifierA);
    const bIsNumeric = /^\d+$/.test(identifierB);
    if (aIsNumeric && bIsNumeric) return Number(identifierA) - Number(identifierB);
    if (aIsNumeric) return -1;
    if (bIsNumeric) return 1;
    return identifierA < identifierB ? -1 : 1;
  }
  return identifiersA.length - identifiersB.length;
}

export function compareVersions(a: string, b: string): number {
  const versionA = parseVersion(a);
  const versionB = parseVersion(b);
  for (let index = 0; index < 3; index++) {
    const coreDifference = (versionA.core[index] ?? 0) - (versionB.core[index] ?? 0);
    if (coreDifference !== 0) return coreDifference;
  }
  if (versionA.prerelease === versionB.prerelease) return 0;
  if (!versionA.prerelease) return 1;
  if (!versionB.prerelease) return -1;
  return comparePrereleases(versionA.prerelease, versionB.prerelease);
}
