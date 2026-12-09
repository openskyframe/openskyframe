import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { wallRootPath } from "../src/browser/wall-addresses.ts";
import { stylesheet, stylesheetPath } from "../src/stylesheet.ts";

const origin = "https://192.168.50.20:8443";
const password = "window garden night lamp";

function installation(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-"));
  const app = openAdministration({ directory, origin });
  t.after(() => {
    app.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const send = (path: string, headers: Record<string, string> = {}) => app.handle(new Request(origin + path, { headers }));
  const post = (path: string, fields: Record<string, string>, cookie = "") => app.handle(new Request(origin + path, {
    method: "POST", headers: { Origin: origin, Cookie: cookie }, body: new URLSearchParams(fields),
  }));
  return { app, send, post };
}

const cookie = (response: Response) => response.headers.get("set-cookie")?.split(";")[0] ?? "";

test("the stylesheet is answered at its address without any cookie, as a stylesheet with a validator that the browser checks on each use", async (t) => {
  const { send } = installation(t);

  const response = await send(stylesheetPath);

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Content-Type"), "text/css; charset=utf-8");
  assert.equal(response.headers.get("Cache-Control"), "no-cache");
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(response.headers.get("Content-Security-Policy"), "default-src 'none'");
  assert.equal(response.headers.get("Set-Cookie"), null);
  assert.match(response.headers.get("ETag") ?? "", /^"[A-Za-z0-9+/=]{20,}"$/);
  assert.equal(await response.text(), stylesheet);
});

test("a conditional request for the stylesheet with its validator is answered as not modified, and with another validator in full", async (t) => {
  const { send } = installation(t);
  const validator = (await send(stylesheetPath)).headers.get("ETag") ?? "";

  for (const sent of [validator, `W/${validator}`, `"another", ${validator}`]) {
    const unchanged = await send(stylesheetPath, { "If-None-Match": sent });
    assert.equal(unchanged.status, 304, sent);
    assert.equal(await unchanged.text(), "");
    assert.equal(unchanged.headers.get("ETag"), validator);
    assert.equal(unchanged.headers.get("Cache-Control"), "no-cache");
  }
  const changed = await send(stylesheetPath, { "If-None-Match": '"the validator of an older server"' });
  assert.equal(changed.status, 200);
  assert.equal(await changed.text(), stylesheet);
});

test("the stylesheet's address is not among the wall display's addresses, and only a GET is answered with it", async (t) => {
  const { post } = installation(t);

  assert.equal(stylesheetPath, "/styles.css");
  assert.ok(!stylesheetPath.startsWith(wallRootPath));
  const posted = await post(stylesheetPath, {});
  assert.notEqual(posted.headers.get("Content-Type"), "text/css; charset=utf-8");
  assert.equal(posted.status, 404);
});

test("every page links the stylesheet, carries no style of its own but the two noscript blocks, and its policy allows styles from the server and those two blocks by hash, never inline styles", async (t) => {
  const { app, send, post } = installation(t);
  const pages: Record<string, Response> = { setup: await send("/setup") };
  await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
  pages["sign-in"] = await send("/sign-in");
  const admin = cookie(await post("/sign-in", { password }));
  pages.connect = await send("/wall");
  pages["display access required"] = await send("/wall/calendar");
  const wall = cookie(await post("/wall/connect", { serverUrl: origin + "/" }));
  pages["pairing code"] = await send("/wall", { Cookie: wall });
  const code = (await pages["pairing code"].clone().text()).match(/<code>([A-F0-9-]+)<\/code>/)?.[1] ?? "";
  await post("/admin/displays", { code }, admin);
  await post("/admin/calendar", { visibility: "public", wallEditing: "on" }, admin);
  pages["recovery key"] = await post("/admin/backups/recovery-key", {}, admin);
  pages["recovery key not confirmed"] = await post("/admin/backups/recovery-key/confirm", { recoveryKey: "" }, admin);
  pages["backup refused"] = await post("/admin/backups", {}, admin);
  pages["household administration"] = await send("/admin", { Cookie: admin });
  pages.diagnostics = await send("/admin/diagnostics", { Cookie: admin });
  pages["month view"] = await send("/wall/calendar?month=2027-06", { Cookie: wall });
  pages["add form"] = await send("/wall/events/new?month=2027-06", { Cookie: wall });
  pages["page unavailable"] = await send("/nowhere");
  pages["event no longer available"] = await send("/wall/events/view?event=00000000-0000-4000-8000-000000000000&month=2027-06", { Cookie: wall });

  const noscriptStyles = new Set<string>();
  for (const [name, response] of Object.entries(pages)) {
    const page = await response.text();
    assert.match(response.headers.get("Content-Type") ?? "", /^text\/html/, name);
    assert.equal(page.match(/<link rel="stylesheet" href="\/styles\.css">/g)?.length, 1, name);
    assert.equal(page.match(/<link\b/g)?.length, 1, name);
    assert.doesNotMatch(page, /\sstyle\s*=/, name);
    const withoutNoscript = page.replace(/<noscript><style>([^<]*)<\/style><\/noscript>/g, (_block, style: string) => {
      noscriptStyles.add(style);
      return "";
    });
    assert.doesNotMatch(withoutNoscript, /<style/, name);

    const policy = response.headers.get("Content-Security-Policy") ?? "";
    const styleSources = /(?:^|; )style-src ([^;]*)/.exec(policy)?.[1].split(" ") ?? [];
    assert.match(policy, /^default-src 'none'; /, name);
    assert.ok(!policy.includes("unsafe-inline"), name);
    assert.doesNotMatch(policy, /style-src-(?:elem|attr)/, name);
    assert.equal(styleSources[0], "'self'", name);
    assert.equal(styleSources.length, 3, name);
    for (const style of page.matchAll(/<noscript><style>([^<]*)<\/style><\/noscript>/g)) {
      assert.ok(styleSources.includes(`'sha256-${createHash("sha256").update(style[1]).digest("base64")}'`), `${name}: ${style[1]}`);
    }
  }
  // Both blocks were met: the one that reveals the month view and the one that reveals a form.
  assert.equal(noscriptStyles.size, 2);
  for (const style of noscriptStyles) assert.match(style, /^(?:main|form\[data-event-mutation\])\[hidden\]\{display:grid!important\}$/);
});

test("a hidden element stays hidden whatever lays it out, the stylesheet answers the browser's reduced-motion and reduced-transparency preferences, and focus has an outline", () => {
  assert.match(stylesheet, /\[hidden\] \{ display: none !important; \}/);
  assert.match(stylesheet, /@media \(prefers-reduced-motion: reduce\) \{\s*\*, \*::before, \*::after \{ transition: none !important; animation: none !important;/);
  assert.match(stylesheet, /@media \(prefers-reduced-transparency: reduce\) \{[^}]*backdrop-filter: none;/);
  assert.match(stylesheet, /:focus-visible \{ outline: 3px solid var\(--color-accent\)/);
  assert.doesNotMatch(stylesheet, /outline:\s*(?:none|0)\b/);
  assert.doesNotMatch(stylesheet, /@import|url\(|@font-face/);
  assert.doesNotMatch(stylesheet, /<\/style/i);
  // Motion is a short answer to a press, never decoration.
  assert.doesNotMatch(stylesheet, /@keyframes|animation:(?! none)/);
});
