// A stand-in for an installation path's service manager, as the certificate renewal runs it: `start` starts the
// server from its entry point with the environment it is given, apart from the process that ran it, and `restart`
// stops the one it started, waits for it to end, records the restart and starts it again.
//
//   node test/service-manager-stand-in.ts <start | restart> <process id file> <restarts file> <server output file>
import { spawn } from "node:child_process";
import { appendFileSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const [action, processIdFile, restartsFile, outputFile] = process.argv.slice(2);
if (!processIdFile || !restartsFile || !outputFile || (action !== "start" && action !== "restart")) {
  throw new Error("Usage: node test/service-manager-stand-in.ts <start | restart> <process id file> <restarts file> <server output file>");
}
if (action === "restart") {
  const running = Number(readFileSync(processIdFile, "utf8"));
  process.kill(running, "SIGTERM");
  const deadline = Date.now() + 10_000;
  for (;;) {
    try {
      process.kill(running, 0);
    } catch {
      break;
    }
    if (Date.now() > deadline) throw new Error("The server did not stop within 10 seconds.");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  appendFileSync(restartsFile, "restarted\n");
}
const output = openSync(outputFile, "a");
const server = spawn(process.execPath, [fileURLToPath(new URL("../src/server.ts", import.meta.url))], {
  detached: true, stdio: ["ignore", output, output],
});
writeFileSync(processIdFile, String(server.pid));
server.unref();
