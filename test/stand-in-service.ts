// The service manager stand-in (test/service-manager-stand-in.ts) as a test uses it: the commands that start and
// restart the server, and the end of that server with the test. The server runs apart from the test's process, so
// nothing else ends it.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const standIn = fileURLToPath(new URL("./service-manager-stand-in.ts", import.meta.url));

/** Whether a process of this machine is running. */
export function isRunning(processId: number) {
  try {
    process.kill(processId, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

/**
 * A service manager for one server, which ends with the test, passed or failed. A server that cannot be ended fails
 * the test. Ask for it before the server's own directories: a test's cleanups run in the order they were registered,
 * and the server must have ended before its directories are deleted.
 */
export function standInServiceManager(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-service-manager-"));
  const processIdFile = join(directory, "server.pid");
  const restartsFile = join(directory, "restarts");
  let asked = false;
  const processId = () => {
    const written = readFileSync(processIdFile, "utf8");
    // 0 and negative numbers would signal a whole group of processes.
    if (!/^[1-9]\d*$/.test(written)) throw new Error(`${processIdFile} holds no process id: ${JSON.stringify(written)}`);
    return Number(written);
  };
  t.after(async () => {
    try {
      if (asked) await endServer(processId());
    } catch (error) {
      throw new Error(`The server the test started could not be stopped and may still be running: ${(error as Error).message}`, { cause: error });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
  return {
    processIdFile, restartsFile, processId,
    /** The command that starts or restarts the server, for the test or the program under test to run. */
    command(action: "start" | "restart") {
      asked = true;
      return [process.execPath, standIn, action, processIdFile, restartsFile, join(directory, "server-output")];
    },
  };
}

async function endServer(processId: number) {
  if (!isRunning(processId)) return;
  process.kill(processId, "SIGKILL");
  const deadline = Date.now() + 10_000;
  while (isRunning(processId)) {
    if (Date.now() > deadline) throw new Error(`process ${processId} did not end within 10 seconds`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
