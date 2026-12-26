/**
 * The application's version, the one version file of a release. Assembly (`packaging/release-tree.ts`) stamps a
 * release's version here from its version tag. The source directory is a development build: it holds the package
 * manifest's version with `-dev` appended, which a test holds. A version never contains `+`.
 */
export const applicationVersion = "0.1.0-dev";
