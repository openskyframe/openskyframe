# Browser source is type-checked TypeScript, served with types stripped

Write the scripts the server sends to the wall display as ordinary TypeScript modules under `src/`. `tsc` checks them and Node tests can import them. At server start, strip their types with Node's built-in `module.stripTypeScriptTypes` and serve the result. There is no build step and no new dependency.

When this was decided, the wall display's connection behaviour in `src/wall-snapshot.ts` was about 455 lines of browser script written inside template strings. Nothing type-checked it and Node tests could not import it. That file was touched by 15 of the repository's 33 non-merge commits. The server already runs its own `.ts` sources through Node's type stripping (`node src/server.ts`, Node 22.18 or later, Node 24 in the container), and the README promises that the server runs without installing npm packages. Serving browser source the same way keeps that promise.

Browser source must use only erasable TypeScript syntax. Enums, parameter properties and other syntax that needs transforming are rejected by the stripper. `tsconfig.json` should enforce this with `erasableSyntaxOnly`, which it does not yet set.

`stripTypeScriptTypes` is marked experimental in Node 22 and prints a warning when called. A fast test should assert that the served scripts are valid JavaScript, and CI runs the tests on Node 22 and Node 24. If Node changes or removes the function, fall back to plain `.js` files with JSDoc types checked by `tsc`. That changes only how the files are served.

Two alternatives were rejected. Plain `.js` with JSDoc types needs no stripping, but gives browser source a different syntax from the rest of `src/`. A build step or bundler adds a dependency and a step between editing and running, and breaks the README's promise.
