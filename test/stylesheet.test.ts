import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { wallRootPath } from "../src/browser/wall-addresses.ts";
import { wallHooks } from "../src/browser/wall-markup.ts";
import { behindPanel, materials, sizes, themes, type Theme } from "../src/design-tokens.ts";
import { reducedEffectsRoot, stylesheet, stylesheetPath } from "../src/stylesheet.ts";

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

  const wallPagesByName = new Set(["connect", "pairing code", "month view", "add form", "event no longer available", "display access required"]);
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
    // A page of the wall display may reach the packaged client's page server beside its own (#405), whether or not the
    // client shows it. No other page may reach that.
    const reaches = /(?:^|; )connect-src ([^;]*)/.exec(policy)?.[1];
    assert.equal(reaches, wallPagesByName.has(name) ? "'self' http://127.0.0.1:47380" : undefined, name);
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

test("a hidden element stays hidden whatever lays it out, and focus has an outline", () => {
  assert.match(stylesheet, /\[hidden\] \{ display: none !important; \}/);
  assert.match(stylesheet, /:focus-visible \{ outline: 3px solid var\(--color-accent\)/);
  assert.doesNotMatch(stylesheet, /outline:\s*(?:none|0)\b/);
  assert.doesNotMatch(stylesheet, /@import|url\(|@font-face/);
  assert.doesNotMatch(stylesheet, /<\/style/i);
});

/** Each style rule of a stylesheet: the at-rules it lies within, its selector, and its declarations. */
function styleRules(css: string) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: { within: string[]; selector: string; declarations: [string, string][] }[] = [];
  const open: string[] = [];
  let start = 0;
  for (let at = 0; at < text.length; at += 1) {
    if (text[at] === "{") {
      open.push(text.slice(start, at).trim());
      start = at + 1;
    } else if (text[at] === "}") {
      const prelude = open.pop() ?? "";
      if (!prelude.startsWith("@")) {
        const declarations = text.slice(start, at).split(";").map((declaration) => declaration.trim()).filter(Boolean)
          .map((declaration) => {
            const colon = declaration.indexOf(":");
            return [declaration.slice(0, colon).trim(), declaration.slice(colon + 1).trim()] as [string, string];
          });
        rules.push({ within: [...open], selector: prelude, declarations });
      }
      start = at + 1;
    }
  }
  return rules;
}

/**
 * The custom properties the root element ends with when the browser reports the media features in `features` and
 * the root element is also selected by each of `selectors`, read from the stylesheet as served without a browser: a
 * media query holds when one query of its list is a reported feature, so support for any one preference is not
 * needed. Every selector of the root is as specific as :root, so the last rule wins, as in the browser.
 */
function rootProperties(features: string[], selectors: string[] = []) {
  const holds = (condition: string) => {
    const media = /^@media (.*)$/.exec(condition)?.[1];
    return media !== undefined && media.split(",").some((query) => features.includes(query.trim()));
  };
  const roots = new Set([":root", ...selectors]);
  const properties: Record<string, string> = {};
  for (const rule of styleRules(stylesheet)) {
    if (!rule.within.every(holds) || !rule.selector.split(",").some((selector) => roots.has(selector.trim()))) continue;
    for (const [name, value] of rule.declarations) if (name.startsWith("--")) properties[name] = value;
  }
  // A property that names another takes its value, as the browser computes it.
  const resolve = (value: string): string => value.replace(/var\((--[a-z0-9-]+)\)/g, (reference, name: string) =>
    name in properties ? resolve(properties[name]) : reference);
  return Object.fromEntries(Object.entries(properties).map(([name, value]) => [name, resolve(value)]));
}

test("the browser's reduced-motion and reduced-transparency preferences select the same rules as reduced-effects mode, in each theme: every material opaque and unblurred, and no motion", () => {
  for (const [theme, scheme] of [["light", []], ["dark", ["(prefers-color-scheme: dark)"]]] as [Theme, string[]][]) {
    const full = rootProperties(scheme);
    const mode = rootProperties(scheme, [reducedEffectsRoot]);
    const reducedMotion = rootProperties([...scheme, "(prefers-reduced-motion: reduce)"]);
    const reducedTransparency = rootProperties([...scheme, "(prefers-reduced-transparency: reduce)"]);

    assert.deepEqual(reducedMotion, mode, theme);
    assert.deepEqual(reducedTransparency, mode, theme);
    assert.notDeepEqual(mode, full, theme);
    assert.equal(full["--motion"], `${sizes.motion}ms`, theme);
    assert.equal(mode["--motion"], "0s", theme);
    for (const [name, { surface, opacity, blur }] of Object.entries(materials)) {
      assert.match(full[`--${name}`], new RegExp(`^rgb\\([\\d ]+ / ${opacity[theme]}\\)$`), `${theme}: ${name}`);
      if (blur > 0) assert.match(full[`--${name}-backdrop`], new RegExp(`^blur\\(${blur}px\\)`), `${theme}: ${name}`);
      // The dark theme's colours come before the reduced-effects rules, so its translucent materials do not win over them.
      assert.equal(mode[`--${name}`], themes[theme][surface], `${theme}: ${name}`);
      assert.equal(mode[`--${name}-backdrop`], blur > 0 ? "none" : undefined, `${theme}: ${name}`);
    }
    // Behind an event panel the plain page covers the calendar, whose words so do not show through.
    assert.equal(full["--behind"], `blur(${behindPanel.blur}px)`, theme);
    assert.deepEqual([mode["--behind"], mode["--dim"]], ["none", themes[theme]["color.background"]], theme);
  }
  // The rules the preferences select set custom properties of the root element and nothing else.
  const selected = styleRules(stylesheet).filter(({ within }) => within.some((condition) => /prefers-reduced/.test(condition)));
  assert.ok(selected.length > 0);
  for (const { selector, declarations } of selected) {
    assert.equal(selector, ":root");
    for (const [name] of declarations) assert.ok(name.startsWith("--"), `${selector} sets ${name}`);
  }
});

const statedTheme = (theme: Theme) => `[${wallHooks.appearanceTheme}="${theme}"]`;

test("a page that states a wall display's appearance is drawn in its theme whatever the browser's colour-scheme preference, and in reduced-effects mode is opaque and still in that theme, as it is for a browser that asks for reduced motion or reduced transparency", () => {
  const preferences: [string, string[]][] = [["light", []], ["dark", ["(prefers-color-scheme: dark)"]]];
  for (const theme of ["light", "dark"] as Theme[]) {
    const drawnIn = rootProperties(theme === "dark" ? ["(prefers-color-scheme: dark)"] : []);
    for (const [preference, scheme] of preferences) {
      const how = `${theme} stated, ${preference} preferred`;
      const full = rootProperties(scheme, [statedTheme(theme)]);
      assert.deepEqual(full, drawnIn, how);
      const reduced = rootProperties(scheme, [statedTheme(theme), reducedEffectsRoot]);
      assert.equal(reduced["--motion"], "0s", how);
      for (const [name, { surface, blur }] of Object.entries(materials)) {
        assert.equal(reduced[`--${name}`], themes[theme][surface], `${how}: ${name}`);
        assert.equal(reduced[`--${name}-backdrop`], blur > 0 ? "none" : undefined, `${how}: ${name}`);
      }
      // The browser's own preferences still apply over a stated appearance of full effects.
      for (const asked of ["(prefers-reduced-motion: reduce)", "(prefers-reduced-transparency: reduce)"]) {
        assert.deepEqual(rootProperties([...scheme, asked], [statedTheme(theme)]), reduced, `${how}, ${asked}`);
      }
    }
  }
});

test("everything that moves or lets the page show through does so by the tokens that reduced effects replace", () => {
  const rules = styleRules(stylesheet).filter(({ selector }) => !selector.startsWith(":root"));
  const all = rules.flatMap(({ selector, declarations }) => declarations.map(([name, value]) => ({ selector, name, value })));
  const transitions = all.filter(({ name }) => /^transition/.test(name));
  assert.ok(transitions.length > 0);
  for (const { selector, name, value } of transitions) {
    assert.equal(name, "transition", selector);
    for (const part of value.split(",")) assert.match(part.trim(), /^[a-z-]+ var\(--motion\)$/, `${selector}: ${part}`);
  }
  // Motion is a short answer to a press, never decoration.
  assert.deepEqual(all.filter(({ name }) => /^animation/.test(name)), []);
  assert.doesNotMatch(stylesheet, /@keyframes/);
  const filters = all.filter(({ name }) => /backdrop-filter$/.test(name));
  assert.ok(filters.length > 0);
  // Nothing behind an event panel is blurred a second time.
  const behindAPanel = ".over-calendar > .sheet:not([hidden]) + .wall-calendar";
  for (const { selector, value } of filters) {
    if (selector.startsWith(behindAPanel)) assert.equal(value, "none", selector);
    else assert.match(value, /^var\(--(?:glass|frosted)-backdrop\)$/, selector);
  }
  assert.deepEqual(all.filter(({ name }) => name === "filter"), [{ selector: behindAPanel, name: "filter", value: "var(--behind)" }]);
  for (const { selector, value } of all.filter(({ value }) => /var\(--(?:glass|frosted)\)/.test(value))) {
    assert.ok(filters.some((filter) => filter.selector === selector), `${selector} lays a material without its backdrop`);
  }
});

test("each component is drawn in the material DESIGN.md §5 gives it: glass for the toolbar's capsules and the navigation bar, frosted for widgets, solid for everything else, with the wash behind the wall display's main screens alone", () => {
  const rules = styleRules(stylesheet).filter(({ selector }) => !selector.startsWith(":root") && !selector.startsWith("["));
  const drawing = (token: string) => rules.filter(({ declarations }) => declarations.some(([, value]) => value.includes(`var(--${token})`)))
    .map(({ selector }) => selector);
  assert.deepEqual(drawing("glass"), [":is(.wall-calendar header > *, .navigation-bar)"]);
  assert.deepEqual(drawing("frosted"), [".widget"]);
  assert.deepEqual(drawing("panel"), ["main[data-event-panel] > section"]);
  assert.deepEqual(drawing("wash"), [".wall-calendar::before", ".over-calendar::before"]);
  const solid = (selector: string) => {
    const own = rules.filter((rule) => rule.within.length === 0 && rule.selector === selector).flatMap(({ declarations }) => declarations);
    assert.equal(own.findLast(([name]) => name === "background")?.[1], "var(--color-surface-calendar)", selector);
  };
  for (const selector of [".calendar", ".meal-day", "section", ".brand"]) solid(selector);
});

test("every surface that lays a translucent material has the one lens edge, whose rim and shadows are tokens that reduced effects replace", () => {
  const own = (selector: string) => Object.fromEntries(styleRules(stylesheet).filter((rule) => rule.selector === selector).flatMap(({ declarations }) => declarations));
  for (const surfaces of [":is(.wall-calendar header > *, .navigation-bar, .widget)", "main[data-event-panel] > section"]) {
    assert.equal(own(surfaces)["box-shadow"], "var(--lens)");
    assert.equal(own(surfaces).border, "0");
    const rim = own(`${surfaces}::before`);
    assert.equal(rim.background, "var(--rim)");
    assert.equal(rim["pointer-events"], "none");
  }
  // Nothing else draws a rim, and no surface has a border of its own besides.
  assert.equal(stylesheet.split("var(--rim)").length, 3);
});
