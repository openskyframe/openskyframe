// The Firefox suite in groups of files (#303): each group is a list of test files, test/groups/browser/<group>.txt, one
// to a line (#427), a script test:browser:<group> of package.json that runs the files of the list and stops
// itself after 10 minutes, and a CI job of its own, so that no one run comes near that limit as tests arrive.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { listedFiles } from "./group-lists.ts";

const scripts: Record<string, string> = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).scripts;
const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
const suiteFiles = readdirSync(new URL("browser/", import.meta.url)).filter((name) => name.endsWith(".test.ts")).map((name) => `test/browser/${name}`);

const groupPrefix = "test:browser:";
const groupCommand = "timeout --signal=TERM --kill-after=10s 600s sh scripts/test-group.sh browser/";
const groups = Object.keys(scripts).filter((name) => name.startsWith(groupPrefix)).map((name) => name.slice(groupPrefix.length));

// test/check-groups.test.ts alone checks the lists of the application tests, and is in one of them itself, so a list that
// lost its line would drop it unnoticed. This file is in the other list, and the two look after each other.
test("the test of the application tests' lists is in one of them, and this test in another, so neither can drop out unnoticed", () => {
  const listOf = (file: string) => readdirSync(new URL("groups/", import.meta.url)).filter((name) => name.endsWith(".txt") && listedFiles(name.slice(0, -".txt".length)).includes(file));
  const [guard, own] = [listOf("test/check-groups.test.ts"), listOf("test/browser-groups.test.ts")];
  assert.equal(guard.length, 1, "Expected test/check-groups.test.ts in exactly one list of the application tests");
  assert.equal(own.length, 1, "Expected test/browser-groups.test.ts in exactly one list of the application tests");
  assert.notDeepEqual(guard, own, "Expected the two in different lists");
});

const filesOf = (group: string) => listedFiles(`browser/${group}`);

test("each group runs the files of its own list and stops itself after 10 minutes, and no list is without a group", () => {
  for (const group of groups) assert.equal(scripts[groupPrefix + group], groupCommand + group);
  assert.deepEqual(readdirSync(new URL("groups/browser/", import.meta.url)).sort(), groups.map((group) => `${group}.txt`).sort());
});

test("the README names the command of every group, and no other", () => {
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  const named = Array.from(readme.matchAll(/`npm run test:browser:([a-z-]+)`/g), ([, group]) => group);
  assert.deepEqual([...new Set(named)].sort(), [...groups].sort());
});

test("every file of the Firefox suite is in exactly one group", () => {
  assert.ok(groups.length > 1, "Expected the Firefox suite in more than one group");
  const grouped = groups.flatMap(filesOf);
  assert.deepEqual(grouped.filter((file) => !suiteFiles.includes(file)), [], "Expected every grouped file to be a file of the suite");
  assert.deepEqual(suiteFiles.filter((file) => !grouped.includes(file)), [], "Expected every file of the suite in a group");
  assert.deepEqual(grouped.filter((file, at) => grouped.indexOf(file) !== at), [], "Expected no file in more than one group");
});

test("each of the three parts of the walk of every page, in a light colour scheme and in a dark one, is a group of its own, so each stays well under the limit (#409)", () => {
  const walks = {
    "light-walk": "test/browser/touch-targets.test.ts", "light-walk-continued": "test/browser/touch-targets-continued.test.ts",
    "light-walk-last": "test/browser/touch-targets-last.test.ts", "dark-walk": "test/browser/touch-targets-dark.test.ts",
    "dark-walk-continued": "test/browser/touch-targets-dark-continued.test.ts", "dark-walk-last": "test/browser/touch-targets-dark-last.test.ts",
  };
  for (const [group, walk] of Object.entries(walks)) {
    assert.ok(groups.includes(group), `Expected a group ${group}`);
    assert.deepEqual(filesOf(group), [walk]);
  }
});

test("the navigation bar is a group of its own, and the regions, the layout editor, the lists widget and the chores widget in the narrowest region (#444, #454) and the picture that covers a month view nobody touches are a group of their own apart from it and from the walk of every page in a light colour scheme, so each stays well under the limit (#355)", () => {
  const groupOf = (file: string) => groups.find((group) => filesOf(group).includes(file));
  const navigationBar = groupOf("test/browser/navigation-bar.test.ts");
  const layout = groupOf("test/browser/layout-editor.test.ts");
  assert.ok(navigationBar && layout);
  assert.deepEqual(filesOf(navigationBar), ["test/browser/navigation-bar.test.ts"]);
  assert.deepEqual(filesOf(layout), ["test/browser/chores-widget.test.ts", "test/browser/layout-editor.test.ts", "test/browser/lists-widget.test.ts", "test/browser/wall-regions.test.ts"]);
  assert.notEqual(groupOf("test/browser/touch-targets.test.ts"), layout);
});

test("the soak test's runs in Firefox that pass and are stopped, and those that lose their server or cannot tell which wall display is their own, are a group each, so each stays well under the limit (#440)", () => {
  for (const file of ["test/browser/soak.test.ts", "test/browser/soak-server-and-pairing.test.ts"]) {
    const group = groups.find((each) => filesOf(each).includes(file));
    assert.ok(group, `Expected ${file} in a group`);
    assert.deepEqual(filesOf(group), [file]);
  }
});

test("the measurement harness's runs in Firefox, against the whole benchmark household, are a group of their own, as no other group has room for them (#249)", () => {
  const group = groups.find((each) => filesOf(each).includes("test/browser/measurement.test.ts"));
  assert.ok(group);
  assert.deepEqual(filesOf(group), ["test/browser/measurement.test.ts"]);
});

test("the lists pages when the server is lost, and their Edit layout link as a wall PIN is set and removed (#315), are, with a chore pressed as the server is lost, a group of their own, apart from the navigation bar, and the meals and chores pages when the server is lost, with the meal plan at narrow widths, are another, so each stays well under the limit", () => {
  const groupOf = (file: string) => groups.find((group) => filesOf(group).includes(file));
  const lists = groupOf("test/browser/lists-wall-pin.test.ts");
  assert.ok(lists);
  // A chore pressed as the server is lost (#469) is here because the group of the disconnected calendar had no more room.
  assert.deepEqual(filesOf(lists), ["test/browser/chores-outage.test.ts", "test/browser/lists-disconnected.test.ts", "test/browser/lists-wall-pin.test.ts"]);
  assert.notEqual(groupOf("test/browser/navigation-bar.test.ts"), lists);
  const meals = groupOf("test/browser/meals-disconnected.test.ts");
  assert.ok(meals);
  // What the wall page tells the packaged client (#405) is here because CI had the most room in this group (run 52433303613).
  assert.deepEqual(filesOf(meals), ["test/browser/chores-disconnected.test.ts", "test/browser/kiosk-link.test.ts", "test/browser/meal-plan-width.test.ts", "test/browser/meals-disconnected.test.ts", "test/browser/signs-of-life.test.ts"]);
});

test("reconnecting, with a lists page that answers a form, is a group apart from the disconnected calendar, and what the event panel keeps of an unfinished event, with a save whose answer was lost, is a group apart from the panel, so each stays well under the limit", () => {
  const groupOf = (file: string) => groups.find((group) => filesOf(group).includes(file));
  const reconnect = groupOf("test/browser/reconnect.test.ts");
  const drafts = groupOf("test/browser/event-panel-drafts.test.ts");
  const panel = groupOf("test/browser/event-panel.test.ts");
  assert.ok(reconnect && drafts && panel);
  assert.deepEqual(filesOf(reconnect), ["test/browser/all-day-place-kept.test.ts", "test/browser/lists-posted-page.test.ts", "test/browser/reconnect.test.ts"]);
  // The content a page opens with (#466) is here because CI had the most room in this group, and so is the review of an
  // event that another wall display changed (#469).
  assert.deepEqual(filesOf(drafts), ["test/browser/content-at-once.test.ts", "test/browser/event-panel-drafts.test.ts", "test/browser/review-changed-event.test.ts"]);
  // The saves whose answer was lost (#456) are of the same forms, and are with the control for an event's time (#570),
  // whose group has the room that the drafts' no longer has.
  const times = groupOf("test/browser/event-time.test.ts");
  assert.ok(times);
  assert.deepEqual(filesOf(times), ["test/browser/event-time.test.ts", "test/browser/lost-answer.test.ts"]);
  assert.deepEqual(filesOf(panel), ["test/browser/all-day-place.test.ts", "test/browser/event-panel.test.ts", "test/browser/on-screen-keyboard.test.ts"]);
});

test("the bars that float over the calendar, whose check walks every control of every view in three frames and at two text sizes, are a group of their own with the meal that just fits between them (#473), so the layout group stays well under the limit", () => {
  const bars = groups.find((group) => filesOf(group).includes("test/browser/floating-bars.test.ts"));
  assert.ok(bars);
  assert.deepEqual(filesOf(bars), ["test/browser/floating-bars.test.ts", "test/browser/meal-that-just-fits.test.ts"]);
});

test("a page with a draft or a password, pressed while the server is lost or slow, which takes longer than an answer may, is a group of its own (#472)", () => {
  const lost = groups.find((group) => filesOf(group).includes("test/browser/lost-server-drafts.test.ts"));
  assert.ok(lost);
  assert.deepEqual(filesOf(lost), ["test/browser/lost-server-drafts.test.ts", "test/browser/lost-server-passwords.test.ts"]);
});

test("the install check, the certificate setup (spec #90) and the on-screen keyboard run apart from the group of the page checks, which took more than five and a half minutes with them, so that group stays well under the limit", () => {
  const groupOf = (file: string) => groups.find((group) => filesOf(group).includes(file));
  const pages = groupOf("test/browser/page-semantics.test.ts");
  assert.ok(pages);
  for (const file of ["test/browser/install-check.test.ts", "test/browser/certificate-setup.test.ts", "test/browser/on-screen-keyboard.test.ts"]) {
    assert.ok(groupOf(file), `Expected ${file} in a group`);
    assert.notEqual(groupOf(file), pages, `Expected ${file} apart from the group of the page checks`);
  }
});

test("the month view, the install check and the certificate setup are a group of their own, as is the month fitting the screen (#134, #443), apart from the dark theme, pairing and the disconnected calendar and from the pages group, and the picture and the dark that cover a wall display nobody touches, the places of the picture's dates, and the calendar that a touch of it shows after a change, are a group each, apart from the layout, so each stays well under the limit (#360, #364, #386)", () => {
  const groupOf = (file: string) => groups.find((group) => filesOf(group).includes(file));
  const monthView = groupOf("test/browser/month-view.test.ts");
  const connection = groupOf("test/browser/disconnected-calendar.test.ts");
  assert.ok(monthView && connection);
  assert.deepEqual(filesOf(monthView), ["test/browser/all-day-room.test.ts", "test/browser/certificate-setup.test.ts", "test/browser/day-view-place.test.ts", "test/browser/install-check.test.ts", "test/browser/month-view.test.ts"]);
  const monthFit = groupOf("test/browser/month-fit.test.ts");
  assert.ok(monthFit);
  assert.deepEqual(filesOf(monthFit), ["test/browser/month-fit.test.ts", "test/browser/month-never-scrolls.test.ts", "test/browser/profile-filter.test.ts"]);
  // Today's number (#515), in both themes and on the disconnected calendar too, is here: CI had the most room in this group.
  assert.deepEqual(filesOf(connection), ["test/browser/dark-theme.test.ts", "test/browser/disconnected-calendar.test.ts",
    "test/browser/kept-snapshot-markup.test.ts", "test/browser/today-number.test.ts", "test/browser/wall-display.test.ts"]);
  assert.notEqual(groupOf("test/browser/keyboard-only.test.ts"), monthView);
  const idleDisplay = groupOf("test/browser/idle-month-view.test.ts");
  assert.ok(idleDisplay);
  assert.deepEqual(filesOf(idleDisplay), ["test/browser/idle-month-view.test.ts", "test/browser/idle-server-lost.test.ts"]);
  // Its rounds go on for minutes of the picture with the server stopped (#573).
  const reckoning = groupOf("test/browser/idle-reckoning.test.ts");
  assert.ok(reckoning);
  assert.deepEqual(filesOf(reckoning), ["test/browser/idle-reckoning.test.ts"]);
  const idleDark = groupOf("test/browser/idle-dark.test.ts");
  assert.ok(idleDark);
  assert.deepEqual(filesOf(idleDark), ["test/browser/idle-dark.test.ts", "test/browser/idle-picture-look.test.ts", "test/browser/idle-settings.test.ts"]);
  const night = groupOf("test/browser/idle-night.test.ts");
  assert.ok(night);
  // The least height of the hours (#473) is here because CI had the most room in this group (run 52650854018).
  assert.deepEqual(filesOf(night), ["test/browser/all-day-low-window.test.ts", "test/browser/idle-night.test.ts"]);
  const places = groupOf("test/browser/idle-picture-places.test.ts");
  assert.ok(places);
  // The narrow week, on the page and in the picture (#534), is here because CI had room in this group (run 52882939816).
  assert.deepEqual(filesOf(places), ["test/browser/idle-picture-places.test.ts", "test/browser/narrow-week.test.ts"]);
  const changed = groupOf("test/browser/idle-changed-calendar.test.ts");
  assert.ok(changed);
  assert.deepEqual(filesOf(changed), ["test/browser/idle-changed-calendar.test.ts"]);
});

test("npm run test:browser runs every group, each under its own limit", () => {
  assert.equal(scripts["test:browser"], groups.map((group) => `npm run ${groupPrefix}${group}`).join(" && "));
});

test("CI runs each group of the Firefox suite as a job of its own", () => {
  const firefox = workflow.match(/^  firefox:\n((?: {4}.*\n|\n)*)/m)?.[1];
  assert.ok(firefox, "Expected a firefox job in the CI workflow");
  const listed = firefox.match(/^ {8}group: \[(.*)\]$/m);
  assert.ok(listed, "Expected a matrix of groups in the CI workflow");
  assert.deepEqual(JSON.parse(`[${listed[1]}]`), groups);
  // The pinned Node runs each group on the native ARM64 runner too (spec #90).
  const arm = [...firefox.matchAll(/^ {10}- \{ node: pinned, group: ([\w-]+), runner: ubuntu-24\.04-arm \}$/gm)].map((entry) => entry[1]);
  assert.deepEqual(arm, groups, "Expected each group on the ARM64 runner with the pinned Node");
  assert.match(workflow, /GROUP: \$\{\{ matrix\.group \}\}/);
  assert.match(workflow, /npm run "test:browser:\$3"\n {10}' _ "\$PATH" "\$HOME" "\$GROUP"/);
});
