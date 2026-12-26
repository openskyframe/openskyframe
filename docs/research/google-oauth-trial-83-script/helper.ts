// The one-time desktop helper of spec #83's second candidate, run on the administrator's computer. It listens on a
// loopback address, receives the browser's redirect from Google, and passes the redirected address (which holds
// the code and the state value) to the trial script on the server. It never holds a token: the server exchanges
// the code with the PKCE verifier only it has. It uses Node's built-ins only, and stops after one hand-off.
//
// Usage: node helper.ts --port 8765 --server http://<the server's address>:8766

import { createServer } from "node:http";

function flag(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const port = Number(flag("port") ?? 8765);
const server = flag("server");
if (server === undefined) {
  console.error("Name the trial script's hand-off address: node helper.ts --port 8765 --server http://<server>:8766");
  process.exit(1);
}
const handoff = new URL("/handoff", server);

const listener = createServer(async (request, response) => {
  const redirected = new URL(request.url ?? "/", `http://127.0.0.1:${port}`);
  if (!redirected.searchParams.has("code") && !redirected.searchParams.has("error")) {
    response.writeHead(404, { "content-type": "text/plain" }).end("This helper only receives Google's redirect.\n");
    return;
  }
  let status: number;
  let message: string;
  try {
    const reply = await fetch(handoff, { method: "POST", headers: { "content-type": "text/plain" }, body: redirected.href });
    status = reply.status;
    message = await reply.text();
  } catch {
    status = 502;
    message = "The helper could not reach the trial script on the server. Is it waiting for the hand-off?\n";
  }
  response.writeHead(status === 200 ? 200 : 502, { "content-type": "text/plain" }).end(message);
  console.log(`The redirect was passed to the server, which answered ${status}. The helper stops now.`);
  listener.close();
  process.exitCode = status === 200 ? 0 : 1;
});

listener.on("error", (error) => {
  console.error(`The helper could not listen on 127.0.0.1:${port}: ${error.message}`);
  process.exit(1);
});

listener.listen(port, "127.0.0.1", () => {
  console.log(`The helper is listening on 127.0.0.1:${port} and will pass Google's redirect to ${handoff.origin}.`);
});
