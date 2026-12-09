# The runtime image, built from the release tree (packaging/release-tree.ts): the one Dockerfile from which both the
# published image and the hosted preview (docker-compose.yml) are built. Both base images are pinned by digest, and
# the Node stage is the exact version in .node-version (ADR-0016): a fast test holds them equal, and CI's image check
# asserts the image runs it.
FROM node:24.23.0-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143 AS node

# The release tree, assembled once from the checkout. A release gives its version tag; without one the build is a
# development build. The build identity is the commit given, or else the one checked out in the build context's .git.
FROM node AS release-tree
ARG OPENSKYFRAME_VERSION_TAG=
ARG OPENSKYFRAME_COMMIT=
WORKDIR /source
COPY . .
RUN node packaging/release-tree.ts /release --version-tag "$OPENSKYFRAME_VERSION_TAG" --commit "$OPENSKYFRAME_COMMIT"

# OpenSSL is what the certificate setup and renewal commands issue certificates with, in a one-off setup container.
FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS runtime
RUN apt-get update \
    && apt-get upgrade -y --with-new-pkgs \
    && apt-get install -y --no-install-recommends ca-certificates libatomic1 libstdc++6 openssl \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 1000 node \
    && useradd --uid 1000 --gid node --create-home node \
    && install -d -m 0700 -o node -g node /var/lib/openskyframe/household
COPY --from=node /usr/local/bin/node /usr/local/bin/node
# The application is the release tree and nothing else: CI's image check asserts the two are equal.
COPY --from=release-tree /release /app
WORKDIR /app
USER node
# The image's health check is the health command, which reads the same settings as the server and asks its listener
# for the health reply: healthy only when the server answers and is working. While the server starts, it is asked
# every second; the limit is longer than the five seconds the command waits for an answer.
HEALTHCHECK --start-period=60s --start-interval=1s --interval=30s --timeout=10s --retries=3 CMD ["node", "src/command.ts", "health", "--wait", "5"]
CMD ["node", "src/server.ts"]
