/**
 * The build identity: the commit the release tree was assembled from, which assembly (`packaging/release-tree.ts`)
 * stamps here, so that the image and the server package carry it. The source directory is not assembled and carries
 * none: run from it, the server takes the one the deployment supplies in OPENSKYFRAME_BUILD_IDENTITY, if any.
 */
export const assembledBuildIdentity: string | undefined = undefined;
