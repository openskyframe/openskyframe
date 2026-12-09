# Supported Node versions are pinned exactly and bounded above

Supported installations run one exact Node 24 version. It is recorded in one place, `.node-version`. CI's job on the pinned version reads it there, the image check asserts that the runtime image runs exactly that version, and a fast test (`test/node-runtime.test.ts`) holds the image's Node stage to it. Both stages of the image are pinned by digest. Raising the pin is a reviewed change, with the full suites run on the new version.

The package manifest's supported range is `>=22.18.0 <25`: at or above the minimum ADR-0013 names, below the next major after 24. `src/node-runtime.ts` holds the same range, because an installation ships the source directory without the manifest, and a fast test holds the two equal and the pin inside. The server and every command check the running Node version against that range before anything else. Outside the range they refuse to run, name the version found and the range, and exit with status 1. The server never opens the household's data on a Node it refused. A new Node major is supported only after a change that raises the bound. The server prints its version at start.

The reason is that the server relies on Node features that are not stable interfaces: the built-in SQLite module, the type stripping that runs its own TypeScript sources, and `module.stripTypeScriptTypes`, which strips browser source at server start (ADR-0013). A change to any of them in a Node release can stop the server from starting, or change what it does. An open-ended minimum promises support for Node releases nobody has tested.

Running from source on Node 22.18 or later stays possible for contributors and stays in CI. It is a development configuration, not a supported installation. A non-blocking CI job runs the fast suite on the newest Node 24 release and on the current Node release line, so that a breaking change in an experimental feature is seen before the pin is raised. Its failure shows on a pull request and does not block the merge.

Two alternatives were rejected. Keeping the open-ended minimum of 22.18 would promise support for Node releases nobody has tested. Warning on an unsupported Node and continuing would let a runtime nobody tested open the household's data. Refusing leaves the data untouched.

This amends the minimum-version statement in ADR-0013's context.
