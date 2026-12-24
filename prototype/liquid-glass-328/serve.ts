// PROTOTYPE, THROWAWAY. Not production code: do not import it from src/, and do not merge it into main.
//
// The question (issue #328): what should "liquid glass" look like on the wall display? The chosen direction becomes
// the standard in docs/product/DESIGN.md §5.
//
// Three variants of the real wall calendar page, on its own route, switched by `?variant=`:
//   A  Flat, as today     the page exactly as src/ draws it
//   B  Wash and frosted   a calm colour wash behind everything, frosted widgets, glass bars with a visible edge
//   C  Floating glass     the calendar fills the frame; lens-edged capsules float over it and it passes beneath them
// The owner chose C, which is what an address with no variant shows. A and B are kept for the record.
// Also `?theme=light|dark`, `?effects=full|reduced` and `?view=month|week`.
//
// Add event, open with `&editor=1`: a page of its own in A, as today; in B and C a centred glass panel over the
// blurred calendar. DESIGN.md §5 has forms and dialogs solid: this shows a possible change to that.
//
// Run from the repo root:  node prototype/liquid-glass-328/serve.ts
// PORT=4329 before it serves on another port.
//
// The markup and the stylesheet are the application's own, rendered by the real application on a scratch database that
// is removed on exit. The variants are CSS over that stylesheet (variant-b.css, variant-c.css). This server is plain
// HTTP on 127.0.0.1 and sends its own headers, so the application's content security policy is left alone.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { household, now } from "./household.ts";

const port = Number(process.env.PORT ?? 4328);
const own = ["variant-b.css", "variant-c.css", "switcher.css", "editor.css", "editor.js", "switcher.js"];
const kept = ["variant", "theme", "effects"];

mock.timers.enable({ apis: ["Date"], now });
const directory = mkdtempSync(join(tmpdir(), "PROTOTYPE-wipe-me-glass-"));
const home = await household(directory);

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", `http://127.0.0.1:${port}`);
  const send = (status: number, headers: Record<string, string>, body?: string) => {
    response.writeHead(status, { "Cache-Control": "no-store", ...headers });
    response.end(body);
  };
  try {
    // Read-only: a form on the page does nothing.
    if (request.method !== "GET") return send(204, {});
    if (url.pathname === "/") return send(302, { Location: "/wall/calendar" + url.search });
    const file = own.find((name) => url.pathname === "/prototype/" + name);
    if (file) {
      return send(200, { "Content-Type": file.endsWith(".js") ? "text/javascript" : "text/css" }, readFileSync(new URL(file, import.meta.url), "utf8"));
    }
    if (url.pathname !== "/styles.css" && !url.pathname.startsWith("/wall")) return send(404, {});
    const isPage = String(request.headers.accept ?? "").includes("text/html");
    // A link of the real page says nothing of the prototype: it keeps the choices of the page it was pressed on.
    if (isPage && !url.searchParams.has("variant")) {
      const from = new URL(request.headers.referer ?? url).searchParams;
      if (from.has("variant")) {
        for (const name of kept) if (from.has(name)) url.searchParams.set(name, from.get(name) ?? "");
        return send(302, { Location: url.pathname + url.search });
      }
    }
    const asked = new URLSearchParams(url.search);
    for (const name of [...kept, "editor"]) asked.delete(name);
    if (asked.get("view") === "month") asked.delete("view");
    const answer = await home.get(url.pathname + (asked.size ? "?" + asked : ""), { Accept: String(request.headers.accept ?? "*/*") });
    const headers: Record<string, string> = { "Content-Type": answer.headers.get("content-type") ?? "text/plain" };
    const location = answer.headers.get("location");
    if (location) headers.Location = location;
    let body = await answer.text();
    if (isPage && body.includes("<head>")) {
      // The real Add event form, for the page's own Add event link, beside the page that B and C open it over.
      const addEvent = /<a class="add-event" href="([^"]+)"/.exec(body)?.[1].replaceAll("&amp;", "&");
      if (addEvent) {
        const form = await (await home.get(addEvent, { Accept: "text/html" })).text();
        const section = form.slice(form.indexOf("<section>"), form.lastIndexOf("</section>") + "</section>".length);
        body = body.replace("</body>", () => `<template id="proto-editor">${section}</template></body>`);
      }
      const pick = (name: string, offered: string[]) => offered.find((each) => each === url.searchParams.get(name)) ?? offered[0];
      body = body
        .replace(/<html [^>]*>/, `<html lang="en" data-theme="${pick("theme", ["light", "dark"])}" data-effects="${
          pick("effects", ["full", "reduced"])}" data-variant="${pick("variant", ["C", "A", "B"])}">`)
        .replace("</head>", `${own.map((name) => name.endsWith(".js")
          ? `<script src="/prototype/${name}" defer></script>` : `<link rel="stylesheet" href="/prototype/${name}">`).join("")}</head>`);
    }
    send(answer.status, headers, body);
  } catch (error) {
    console.error(error);
    send(500, {}, "The prototype failed: see its terminal.");
  }
});
server.listen(port, "127.0.0.1", () => {
  console.log(`PROTOTYPE liquid glass (#328): http://127.0.0.1:${port}/   (Ctrl+C stops it)`);
});
function stop() {
  server.close();
  server.closeAllConnections();
  home.close();
  rmSync(directory, { recursive: true, force: true });
  process.exit(0);
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
