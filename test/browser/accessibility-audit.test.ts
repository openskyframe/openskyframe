import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startAdministrationServer } from "../../src/server.ts";
import { assertNoWcagViolations, audit, reviewedElsewhere } from "./accessibility-audit.ts";
import { assertPageStructure } from "./page-semantics.ts";
import { describeShortContrast, measureContrast } from "./rendered-contrast.ts";
import { launchTrustedFirefox, testCertificates } from "./support.ts";

/** What a failed check found, one finding per item. */
async function findings(check: Promise<unknown>) {
  const error = await check.then(() => undefined, (error: unknown) => error);
  assert.ok(error instanceof assert.AssertionError, "Expected the check to fail");
  return error.actual as string[];
}

test("the automated audit fails a page on a WCAG 2.2 A or AA violation and on anything it leaves for review that no named check decides, and never puts its engine in what the server sends", { timeout: 60_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-audit-browser-"));
  const certificates = testCertificates(directory);
  let server: Awaited<ReturnType<typeof startAdministrationServer>> | undefined;
  let browser: Awaited<ReturnType<typeof launchTrustedFirefox>> | undefined;
  t.after(async () => {
    await browser?.close();
    await server?.close();
    rmSync(directory, { recursive: true, force: true });
  });
  server = await startAdministrationServer({ directory: join(directory, "data"), host: "127.0.0.1", port: 0, ...certificates });
  browser = await launchTrustedFirefox(join(directory, "firefox"), certificates.caPath, { viewport: { width: 1920, height: 1080 } });
  const page = await browser.newPage();
  await page.goto(server.origin);
  await page.getByRole("heading", { name: "Claim this installation" }).waitFor();
  await assertNoWcagViolations(page, "claim");
  // The engine is evaluated by the test alone: the page neither loads nor allows it.
  assert.equal(await page.evaluate(() => [...document.scripts].some((script) => /axe/i.test(script.src + script.text))), false);

  // What the page's own markup and style objects can do wrong, which its policy allows a script to do: an image
  // without a text alternative (1.1.1), a page in no language (3.1.1), text at 1.2:1 on an opaque surface (1.4.3), and
  // a link that says nothing (2.4.4, 4.1.2).
  await page.evaluate(() => {
    const main = document.querySelector("main")!;
    main.insertAdjacentHTML("beforeend", '<img src="/missing.png"><p class="faint">Faint text</p><a href="/elsewhere"></a>');
    Object.assign(main.querySelector<HTMLElement>(".faint")!.style, { color: "#eeeeee", backgroundColor: "#ffffff" });
    document.documentElement.removeAttribute("lang");
  });
  const found = await findings(assertNoWcagViolations(page, "claim"));
  assert.deepEqual([...new Set(found.map((finding) => finding.split(" ")[1]))].sort(), ["color-contrast", "html-has-lang", "image-alt", "link-name"]);
  assert.ok(found.every((finding) => finding.startsWith("claim: ")), `Expected each finding to name its page: ${found.join("; ")}`);
  assert.ok(found.some((finding) => finding.includes("color-contrast") && finding.includes(".faint")), `Expected the faint text to be named: ${found.join("; ")}`);

  // A video the engine cannot tell has captions (1.2.2), which it leaves for review, and which no named check decides.
  await page.evaluate(() => {
    document.documentElement.lang = "en";
    for (const added of document.querySelectorAll("main img, main .faint, main a[href='/elsewhere']")) added.remove();
    document.querySelector("main")!.insertAdjacentHTML("beforeend", '<video src="/missing.webm" controls></video>');
  });
  const { violations, incomplete } = await audit(page);
  assert.deepEqual(violations, []);
  const undecided = incomplete.map(({ id }) => id).filter((id) => !(id in reviewedElsewhere));
  assert.ok(undecided.length > 0, "Expected the video left for review");
  const unreviewed = await findings(assertNoWcagViolations(page, "claim"));
  assert.ok(unreviewed.length > 0 && unreviewed.every((finding) => undecided.includes(finding.split(" ")[1])), unreviewed.join("; "));
});

// The refusals the walk does not open are the administration page's shell with a heading and at most one link, and
// have no control the walk could measure: "Page unavailable" stands for them (docs/accessibility/wcag-2.2-record.md).
test("a refusal page, in light, in dark and in reduced-effects mode, has no WCAG 2.2 A or AA violation the audit finds, its text reaches its contrast, and it has its title, heading and main landmark", { timeout: 60_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-refusal-browser-"));
  const certificates = testCertificates(directory);
  let server: Awaited<ReturnType<typeof startAdministrationServer>> | undefined;
  let browser: Awaited<ReturnType<typeof launchTrustedFirefox>> | undefined;
  t.after(async () => {
    await browser?.close();
    await server?.close();
    rmSync(directory, { recursive: true, force: true });
  });
  server = await startAdministrationServer({ directory: join(directory, "data"), host: "127.0.0.1", port: 0, ...certificates });
  browser = await launchTrustedFirefox(join(directory, "firefox"), certificates.caPath, { viewport: { width: 1920, height: 1080 } });
  const page = await browser.newPage();
  await page.goto(server.origin + "/no-such-page");
  await page.getByRole("heading", { name: "Page unavailable" }).waitFor();
  for (const [screen, media] of [
    ["page unavailable", { colorScheme: "light", reducedMotion: "no-preference" }],
    ["page unavailable in dark", { colorScheme: "dark", reducedMotion: "no-preference" }],
    ["page unavailable in reduced-effects mode", { colorScheme: "light", reducedMotion: "reduce" }],
  ] as const) {
    await page.emulateMedia(media);
    await assertNoWcagViolations(page, screen);
    assert.deepEqual(describeShortContrast(screen, (await measureContrast(page)).short), []);
    await assertPageStructure(page, screen);
  }
});
