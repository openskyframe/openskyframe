import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { firstUnusedPaletteKey, prepareHouseholdProfiles } from "../../src/household-profiles.ts";
import { prepareSharedLists } from "../../src/shared-lists.ts";
import { withDatabase } from "../recorded-household.ts";
import { auditedBeyondTheWalk } from "./accessibility-audit.ts";
import { assertEveryPageIsOpened, browserVisitor, servedPages, type PageAddress, type Visitor } from "./page-coverage.ts";
import { allowWallEditing, approveShownPairingCode, claimHousehold, unclaimedHousehold } from "./support.ts";
import { unwalkedPages, walkedPages } from "./touch-target-walk.ts";

/** A fixture application: a page for each address, each a body of links and forms; an address it does not have is answered as plain text. */
function fixtureApplication(pages: Record<string, string>): Visitor {
  const origin = "https://fixture.test";
  return {
    name: "fixture",
    async get(address) {
      const url = new URL(address, origin);
      const body = pages[url.pathname];
      return body === undefined ? { url: url.href, contentType: "text/plain", body: "Not found" }
        : { url: url.href, contentType: "text/html; charset=utf-8", body: `<!DOCTYPE html><html lang="en"><body>${body}</body></html>` };
    },
  };
}

const application = {
  "/": '<a href="/calendar">Calendar</a> <a href="/styles.css">Styles</a> <form method="post" action="/sign-out"><button>Sign out</button></form>',
  "/calendar": '<a href="/calendar?month=2027-05">Next month</a> <a href="/">Home</a> <a href="https://elsewhere.test/help">Help</a>',
};
const audited: PageAddress[] = ["/", "/calendar"];
const exceptions = [{ address: "/sign-out", reason: "Answers every post with a redirect to the sign-in page, which the audit opens." }] as const;

/** The finding of a failed check, one item for each page or exception named. */
function findings(check: () => void) {
  try {
    check();
  } catch (error) {
    assert.ok(error instanceof assert.AssertionError);
    return error.actual;
  }
  assert.fail("Expected the check to fail");
}

test("the check of the pages a check opens fails naming a page added to the application without adding it to the check's list, and passes once the list has it", async () => {
  const served = await servedPages([{ visitor: fixtureApplication(application), startAt: ["/"] }]);
  assertEveryPageIsOpened("the audit", served, audited, exceptions);

  const withChores = { ...application, "/": application["/"] + ' <a href="/chores?week=2027-W18">Chores</a>', "/chores": "<h1>Chores</h1>" };
  const servedWithChores = await servedPages([{ visitor: fixtureApplication(withChores), startAt: ["/"] }]);
  assert.deepEqual(findings(() => assertEveryPageIsOpened("the audit", servedWithChores, audited, exceptions)), ["/chores (fixture, linked from /)"]);
  assertEveryPageIsOpened("the audit", servedWithChores, [...audited, "/chores"], exceptions);
});

test("the check fails on an exception without its reason, and on one for a page the check opens or the application does not serve", async () => {
  const served = await servedPages([{ visitor: fixtureApplication(application), startAt: ["/"] }]);
  assert.deepEqual(findings(() => assertEveryPageIsOpened("the audit", served, audited, [{ address: "/sign-out", reason: " " }])),
    [{ address: "/sign-out", reason: " " }]);
  assert.deepEqual(findings(() => assertEveryPageIsOpened("the audit", served, audited, [...exceptions, { address: "/calendar", reason: "Opened anyway." }])), ["/calendar"]);
  assert.deepEqual(findings(() => assertEveryPageIsOpened("the audit", served, audited, [...exceptions, { address: "/meals", reason: "Not served." }])), ["/meals"]);
});

/**
 * The pages the audit does not open: the walk's exceptions, with their reasons, but for any a test of the audit's own
 * opens. The audit runs on every entry of the walk, so it has no exception of its own.
 */
const unauditedPages = unwalkedPages.filter(({ address }) => !auditedBeyondTheWalk.has(address));

test("every page the application serves, to an unclaimed installation, a browser that is not signed in or paired, a wall display waiting for approval, the administrator and a paired wall display, is opened by the touch-target walk and by the automated audit, or has its written reason not to be", { timeout: 120_000 }, async (t) => {
  const { admin, wall, origin, setupCode, dataDirectory, now } = await unclaimedHousehold(t);
  assert.ok(setupCode);
  const as = (name: string, page: Page) => browserVisitor(name, page.context(), origin);
  const served = new Map<PageAddress, string>();
  const crawl = async (visitors: Parameters<typeof servedPages>[0]) => {
    for (const [address, from] of await servedPages(visitors)) if (!served.has(address)) served.set(address, from);
  };

  await crawl([{ visitor: as("an unclaimed installation", admin), startAt: ["/", "/wall"] }]);
  await claimHousehold(admin, origin, setupCode);
  await crawl([{ visitor: as("a browser not signed in or paired", wall), startAt: ["/", "/wall"] }]);
  await wall.goto(origin + "/wall");
  await wall.getByLabel("Server URL").fill(origin);
  await wall.getByRole("button", { name: "Connect display" }).click();
  await wall.getByRole("heading", { name: "Pair this wall display" }).waitFor();
  await crawl([{ visitor: as("a wall display waiting for approval", wall), startAt: ["/", "/wall"] }]);
  await approveShownPairingCode(admin, wall);
  await allowWallEditing(admin);
  // A wall PIN, so that the navigation bar offers Edit layout; and a household with something of each kind, so that
  // each page that shows one links to that one's own pages: two profiles, a list with items checked and unchecked, a
  // single event and a series.
  await admin.getByLabel("Wall PIN", { exact: true }).fill("2468");
  await admin.getByRole("button", { name: "Set wall PIN" }).click();
  await admin.getByRole("status").filter({ hasText: "Wall PIN saved." }).waitFor();
  const hour = 60 * 60 * 1000;
  const at = (offset: number) => new Date(now() + offset).toISOString();
  withDatabase(dataDirectory, (database) => {
    const profiles = prepareHouseholdProfiles(database);
    for (const name of ["Parent", "Teen"]) assert.equal(profiles.add(name, firstUnusedPaletteKey(profiles.list())).status, "saved");
    database.exec("BEGIN IMMEDIATE");
    const lists = prepareSharedLists(database);
    lists.create("groceries", "Groceries");
    for (const [id, text] of [["milk", "Milk"], ["bread", "Bread"], ["eggs", "Eggs"]]) lists.addItem("groceries", id, text);
    lists.mark("groceries", "bread", now());
    database.exec("COMMIT");
    database.exec(`
      INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone)
      VALUES ('dentist', 'timed', '${at(hour)}', '${at(2 * hour)}', 'Dentist', '', '', 'America/Chicago');
      INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone,
        recurrence_frequency, recurrence_weekdays, recurrence_end_date, recurrence_count)
      VALUES ('reading', 'timed', '${at(-48 * hour)}', '${at(-47 * hour)}', 'Reading time', '', '', 'America/Chicago', 'daily', NULL, NULL, NULL);
    `);
  });
  await crawl([
    { visitor: as("the administrator", admin), startAt: ["/", "/admin", "/wall"] },
    { visitor: as("a paired wall display", wall), startAt: ["/wall"] },
  ]);

  assertEveryPageIsOpened("the touch-target walk", served, walkedPages.keys(), unwalkedPages);
  assertEveryPageIsOpened("the automated audit", served, [...walkedPages.keys(), ...auditedBeyondTheWalk.keys()], unauditedPages);
});
