// Loaded by scripts/test-group.sh before a group's test files: a group that a signal stops never passes. Node's test
// runner takes a SIGTERM or SIGINT and ends the process itself, with status 0 when no test has failed yet, as while the
// files are still being read. That status becomes the one of a program ended by the signal; any other stays.
import { isMainThread } from "node:worker_threads";

const statuses = [["SIGINT", 130], ["SIGTERM", 143]] as const;

if (isMainThread) {
  let stopped: number | undefined;
  for (const [signal, status] of statuses) {
    // Before the test runner's own handler, which on Node 22 is there already and ends the process at once.
    process.prependListener(signal, () => {
      stopped = status;
      // With no other handler nothing else would end the process.
      if (process.listenerCount(signal) === 1) process.exit(status);
    });
  }
  process.on("exit", (status) => {
    if (stopped !== undefined && status === 0) process.exitCode = stopped;
  });
}
