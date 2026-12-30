// The measurement harness (spec #91, #249) in Firefox, against a server that holds the benchmark household: that its
// record is whole and is read from the page's own performance timeline, that a page made slower on purpose shows in it,
// and that an interaction that does not complete fails it by name. No time is held to a limit: what is asserted of one is
// that it is no shorter than the delay the test put into it.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { wallCalendarPath } from "../../src/browser/wall-addresses.ts";
import { wallHooks } from "../../src/browser/wall-markup.ts";
import { startAdministrationServer } from "../../src/server.ts";
import { benchmarkHousehold, benchmarkPassword, copiedDataDirectory } from "../benchmark-fixture.ts";
import { firefoxWallDisplayWith, type WallDisplayBrowser } from "../install-check.ts";
import { measure, measuredFirefox, type MeasurementOptions } from "../measurement.ts";
import { measurementMarks, missingFromRecord, tapInteractions, viewPairs, type MeasurementRecord } from "../measurement-record.ts";
import { MeasurementFailure, switchStep } from "../measurement-run.ts";
import { testCertificates } from "../test-certificates.ts";

/** A server on a copy of the benchmark household, and what the harness is asked with, few samples and one launch. */
async function measuredInstallation(t: TestContext) {
  const directory = copiedDataDirectory(t, (await benchmarkHousehold()).directory);
  const host = process.env.OPENSKYFRAME_TEST_LAN_HOST ?? "127.0.0.1";
  const certificates = testCertificates(directory, host);
  const server = await startAdministrationServer({ directory, host, port: 0, ...certificates });
  t.after(() => server.close());
  const said: string[] = [];
  const asked: MeasurementOptions = {
    address: server.origin, certificateAuthority: join(certificates.caPath), administratorPassword: benchmarkPassword, samples: 1, tapSamples: 2, launches: 1,
    report: (line) => said.push(line),
  };
  return { asked, said };
}

/**
 * The harness's wall display with a script of the test's own on every page, before the page's own. The agenda's events are
 * in its page but not drawn: drawing all of the benchmark household's stops the page for seconds each time, which is for
 * the harness to measure and would be most of this test's time.
 */
function wallDisplayWith<Given>(script: (given: Given) => void, given: Given): WallDisplayBrowser {
  return {
    ...measuredFirefox,
    start: (directory, certificateAuthority, signals, prepare) => measuredFirefox.start(directory, certificateAuthority, signals, async (context) => {
      await prepare?.(context);
      // Playwright's own type of what a script is given does not take a type parameter.
      await context.addInitScript((calendarHook) => {
        const undrawn = new CSSStyleSheet();
        undrawn.replaceSync(`[${calendarHook}^="agenda"] li { display: none !important; }`);
        document.adoptedStyleSheets.push(undrawn);
      }, wallHooks.pairedCalendar);
      await context.addInitScript(script as (given: unknown) => void, given);
    }),
  };
}

test("the record has a value for every interaction, every pair of views and the launch, names its configuration, says its times are the page's own and names the marks, holds what a page made slower on purpose takes, and counts the pages that left their view by themselves and the one that never came to rest", { timeout: 300_000 }, async (t) => {
  const { asked, said } = await measuredInstallation(t);
  const slowed = { launch: 1_100, week: 1_300, frozen: 1_700, press: 700, tapped: 1_200 };
  const record = await measure({
    ...asked,
    wallDisplay: wallDisplayWith(({ slowed, calendar, shownMark }) => {
      const busy = (milliseconds: number) => { for (const until = performance.now() + milliseconds; performance.now() < until;); };
      if (location.pathname === calendar && location.search === "") busy(slowed.launch);
      if (new URLSearchParams(location.search).get("view") === "week") {
        busy(slowed.week);
        // Shown, and then frozen.
        new PerformanceObserver((marks) => { if (marks.getEntriesByName(shownMark).length) busy(slowed.frozen); }).observe({ entryTypes: ["mark"] });
      }
      // The day view leaves by itself the first time, before its snapshot reply and before it answers a tap, as a page does that takes the server for lost.
      if (new URLSearchParams(location.search).get("view") === "day" && !localStorage.getItem("left-once")) {
        localStorage.setItem("left-once", "yes");
        window.fetch = () => new Promise(() => {});
        // Shown, but gone for the current month before it can have answered a tap.
        new PerformanceObserver((marks) => { if (marks.getEntriesByName(shownMark).length) location.replace(calendar); }).observe({ entryTypes: ["mark"] });
      }
      const view = new URLSearchParams(location.search).get("view");
      // Frozen as a tap on the day view comes, before the click.
      if (view === "day") addEventListener("pointerdown", () => busy(slowed.tapped), { capture: true });
      // The agenda never comes to rest the first time: each of its frames comes late, for longer than it is waited for.
      if (view === "agenda" && !localStorage.getItem("restless-once")) {
        localStorage.setItem("restless-once", "yes");
        const late = () => { busy(130); requestAnimationFrame(late); };
        requestAnimationFrame(late);
      }
      // The month leaves by itself once, as its third press comes.
      if (new URLSearchParams(location.search).has("month")) {
        addEventListener("pointerdown", () => {
          const presses = Number(localStorage.getItem("presses") ?? 0) + 1;
          localStorage.setItem("presses", String(presses));
          if (presses === 3) location.replace(calendar + "?view=week");
        }, { capture: true });
      }
      // Shown as pressed late, and drawn back slowly when let go, which is no answer to the press after it.
      const late = new CSSStyleSheet();
      late.replaceSync(`.add-event { transition: background-color 400ms !important; } .add-event:active { transition-delay: ${slowed.press}ms !important; }`);
      document.adoptedStyleSheets.push(late);
    }, { slowed, calendar: wallCalendarPath, shownMark: measurementMarks.viewShown }),
  });
  assert.deepEqual(missingFromRecord(record, 1), []);
  assert.deepEqual(record.tapFeedback.map(({ interaction }) => interaction), tapInteractions);
  assert.deepEqual(record.viewSwitches.map(({ from, to }) => ({ from, to })), viewPairs);
  for (const { samples, times } of record.tapFeedback) assert.deepEqual([samples, times.length], [2, 2]);
  for (const { samples, times } of record.viewSwitches) assert.deepEqual([samples, times.length], [1, 1]);
  assert.equal(record.ended, "complete");
  assert.ok(record.launch);
  assert.equal(record.launch.samples, 1);

  assert.ok(record.leftByThemselves.day >= 1 && record.leftByThemselves.month >= 1, JSON.stringify(record.leftByThemselves));
  assert.ok(record.neverSettled.agenda >= 1, JSON.stringify(record.neverSettled));
  assert.ok(record.viewSwitches.some(({ to, answers, unanswered }) => to === "agenda" && answers === null && unanswered === 1), JSON.stringify(record.viewSwitches));

  assert.match(record.method.times, /page's own performance timeline/);
  assert.deepEqual(Object.keys(record.method.marks), Object.values(measurementMarks));

  const { configuration } = record;
  assert.match(configuration.browser, /^Firefox \d/);
  assert.equal(configuration.nodeVersion, process.version);
  assert.equal(configuration.artefactVersion, "0.1.0-dev");
  assert.equal(configuration.datasetSeed, 91);
  assert.match(configuration.screen, /^1920 x 1080 /);

  // What was made slower is no faster than what it was slowed by, each time, and something that was not is faster.
  const slowSwitches = record.viewSwitches.filter(({ to }) => to === "week");
  const others = record.viewSwitches.filter(({ to }) => to !== "week");
  for (const { from, smallest } of slowSwitches) assert.ok(smallest >= slowed.week, `From ${from} to the week view, slowed by ${slowed.week} ms: ${smallest} ms`);
  for (const { from, times: [shown], answers } of slowSwitches) {
    assert.ok(answers && answers.smallest >= shown + slowed.frozen, `The week view from ${from}, shown after ${shown} ms and then frozen for ${slowed.frozen} ms, answers after ${answers?.smallest} ms`);
  }
  assert.ok(Math.min(...others.map(({ smallest }) => smallest)) < Math.min(...slowSwitches.map(({ smallest }) => smallest)), JSON.stringify(record.viewSwitches));
  for (const { from, to, smallest } of record.viewSwitches.filter(({ from }) => from === "day")) {
    assert.ok(smallest >= slowed.tapped, `From the day view, frozen for ${slowed.tapped} ms as it is tapped, to ${to}: ${smallest} ms`);
  }
  const pressOf = (name: string) => record.tapFeedback.find(({ interaction }) => interaction === name)!.smallest;
  assert.ok(pressOf("press Add event") >= slowed.press, `Add event, slowed by ${slowed.press} ms: ${pressOf("press Add event")} ms`);
  assert.ok(pressOf("press Today") < pressOf("press Add event"));
  assert.ok(record.launch.answers && record.launch.smallest >= slowed.launch, `The launch, slowed by ${slowed.launch} ms: ${record.launch.smallest} ms`);
  assert.equal(said.at(-1), "Unpaired the harness's wall display.");
});

test("a tap that opens nothing and a press that shows nothing each fail the harness, naming the interaction, and it unpairs its wall display", { timeout: 300_000 }, async (t) => {
  const { asked, said } = await measuredInstallation(t);
  const failsAt = async (step: string, wallDisplay: WallDisplayBrowser) => {
    await assert.rejects(measure({ ...asked, tapSamples: 1, completesWithin: 10_000, wallDisplay }),
      (error) => error instanceof MeasurementFailure && error.step === step && error.message.includes(`"${step}"`));
    assert.equal(said.at(-1), "Unpaired the harness's wall display.");
  };
  await failsAt(switchStep({ from: "week", to: "day" }), wallDisplayWith(() => {
    addEventListener("click", (event) => { if ((event.target as Element).textContent === "Day") event.preventDefault(); }, { capture: true });
  }, undefined));
  await failsAt("press Today", wallDisplayWith(() => {
    const unchanging = new CSSStyleSheet();
    unchanging.replaceSync('nav[aria-label="Calendar navigation"] .month-steps a:not(.step) { all: unset !important; }');
    document.adoptedStyleSheets.push(unchanging);
  }, undefined));
});

test("an installation that holds another household than the benchmark household of the seed is refused before anything is measured", { timeout: 120_000 }, async (t) => {
  const { asked } = await measuredInstallation(t);
  await assert.rejects(measure({ ...asked, seed: 7 }),
    (error) => error instanceof MeasurementFailure && error.step === "find the benchmark household of the seed" && /not those of the benchmark household generated from seed 7/.test(error.message));
});

test("the command that is stopped with Ctrl-C ends with the record of what it measured by then, unpairs its wall display and leaves no browser profile", { timeout: 180_000 }, async (t) => {
  const { asked } = await measuredInstallation(t);
  const kept = copiedDataDirectory(t, (await benchmarkHousehold()).directory);
  const [scratch, record, report] = ["scratch", "record.json", "report.md"].map((name) => join(kept, name));
  mkdirSync(scratch);
  // As npm runs it, by a shell, in a process group that Ctrl-C reaches as a whole.
  const command = JSON.parse(readFileSync("package.json", "utf8")).scripts.measure as string;
  const run = spawn("sh", ["-c", `exec ${command} "$@"`, "measure", asked.address, "--certificate-authority", asked.certificateAuthority, "--record", record, "--report", report], {
    detached: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, TMPDIR: scratch, OPENSKYFRAME_ADMINISTRATOR_PASSWORD: benchmarkPassword },
  });
  let output = "";
  for (const stream of [run.stdout, run.stderr]) stream.setEncoding("utf8").on("data", (part: string) => { output += part; });
  const ended = new Promise<number | null>((resolve) => run.on("close", resolve));
  t.after(() => { try { process.kill(-run.pid!, "SIGKILL"); } catch { /* It ended. */ } });
  while (!existsSync(record) && run.exitCode === null) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.ok(existsSync(record), output);
  process.kill(-run.pid!, "SIGINT");
  assert.equal(await ended, 130, output);
  assert.match(output, /Unpaired the harness's wall display\./);
  const left = JSON.parse(readFileSync(record, "utf8")) as MeasurementRecord;
  assert.equal(left.ended, "stopped");
  assert.ok(left.launch && left.launch.samples >= 1);
  assert.match(readFileSync(report, "utf8"), /The run was stopped\. It has 0 of the 100 samples/);
  assert.deepEqual(readdirSync(scratch).filter((name) => name.startsWith("openskyframe-measurement-")), []);
});

test("a control that is below the fold of a small screen with large text is scrolled to before it is pressed", { timeout: 180_000 }, async (t) => {
  const { asked } = await measuredInstallation(t);
  const stop = new AbortController();
  const record = await measure({
    ...asked, tapSamples: 1, completesWithin: 15_000, wallDisplay: firefoxWallDisplayWith({ viewport: { width: 1024, height: 600 }, textSize: 150 }),
    // The switches are not what is tested here.
    stop: stop.signal, keep: ({ tapFeedback }) => { if (tapFeedback.length === tapInteractions.length) stop.abort(); },
  });
  assert.deepEqual(record.tapFeedback.map(({ interaction }) => interaction), tapInteractions);
});
