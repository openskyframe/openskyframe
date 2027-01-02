// A link of a wall page pressed on a display whose browser has no service worker ready, or refuses it (#568), told through
// the in-memory adapters: the server is asked for the page first, so that the browser never puts a page of its own, from
// which nothing returns, in the place of the wall page.
import assert from "node:assert/strict";
import { setImmediate as settled } from "node:timers/promises";
import { test } from "node:test";
import { wallPairingPath } from "../src/browser/wall-addresses.ts";
import { connectWallDisplay } from "../src/browser/wall-connection.ts";
import {
  inMemoryClock, inMemoryNetwork, inMemoryPage, inMemoryStorage, type InMemoryRequest, type RenderedView,
} from "../src/browser/wall-connection-memory.ts";

const day = 24 * 60 * 60 * 1000;
const noon = Date.UTC(2027, 5, 1, 12);
const june = "<table><tr><td>Dentist</td></tr></table>";
const [chores, lists] = ["/wall/chores", "/wall/lists"];

const monthView: RenderedView = {
  kind: "calendar", shows: { kind: "month", date: "2027-06-01" }, title: "June 2027", calendarHtml: june, perimeterHtml: "",
  refreshedAt: noon - 20, revision: "revision-1", requestedAt: noon - 30,
};
const listsPage: RenderedView = {
  kind: "form", action: "Saving", address: lists, subject: { about: "stored", name: "List", page: { list: undefined, revision: "1" } },
};
const details: RenderedView = {
  kind: "event details", month: "2027-06", event: "event-7", revision: "revision-1", canEdit: true, calendarBehind: "revision-1",
};
const editForm: RenderedView = {
  kind: "form", action: "Saving", address: "/wall/events/edit?event=event-7&month=2027-06",
  subject: { about: "event", month: "2027-06", event: "event-7" }, calendarBehind: "revision-1",
};
const panels: RenderedView[] = [details, editForm];
const calendar = "/wall/calendar?month=2027-06";

type Worker = "ready" | "installing" | "refused" | "unsupported";

/** Opens a page on a display whose browser refuses the service worker, unless told otherwise, and has its first check answered. */
async function open(view: RenderedView, { worker = "refused" }: { worker?: Worker } = {}) {
  const [storage, clock] = [inMemoryStorage(), inMemoryClock(noon)];
  const network = inMemoryNetwork(clock, { disconnectedPage: worker === "refused" ? "installing" : worker });
  const page = inMemoryPage(view);
  connectWallDisplay({ storage, clock, network, page });
  if (worker === "refused") network.refuseInstallation();
  await settled();
  const isCheck = ({ url }: InMemoryRequest) => url.startsWith("/wall/snapshot") || url.includes("/reply");
  /** The server answers a check with what the page shows. */
  const answer = async (request: InMemoryRequest) => {
    request.reply(200, request.url.includes("/reply") ? { revision: "1" } : {
      version: 1, title: "June 2027", month: "2027-06", calendarHtml: june, refreshedAt: clock.now(), expiresAt: clock.now() + day, canEdit: true,
      revision: "revision-1", ...(request.url.includes("event=") ? { eventState: "current" } : {}),
    });
    await settled();
  };
  let seen = 0;
  /** Settles each check that has not been yet, those that an answer leads to among them. */
  const settleChecks = async (settle: (check: InMemoryRequest) => unknown) => {
    while (seen < network.requests.length) {
      const request = network.requests[seen++];
      if (isCheck(request)) await settle(request);
      await settled();
    }
  };
  const answerChecks = () => settleChecks(answer);
  const pass = async (duration: number) => {
    clock.advance(duration);
    await settled();
  };
  if (worker === "ready" || worker === "refused") await answerChecks();
  let read = 0;
  return {
    storage, clock, network, page, answerChecks, pass,
    failChecks: () => settleChecks((check) => check.fail()),
    /** The requests for a pressed page. */
    tries: () => network.requests.filter((request) => !isCheck(request)),
    /** What the page was told since this was last asked. */
    told() {
      const since = page.instructions.slice(read);
      read = page.instructions.length;
      return since;
    },
  };
}
type Wall = Awaited<ReturnType<typeof open>>;

/** Where a page goes once the server answers its checks again. A check that was sent before that can run out first. */
async function goesOnceTheServerIsBack({ pass, answerChecks, told }: Wall) {
  await pass(2_900);
  await answerChecks();
  await pass(3_000);
  await answerChecks();
  return told().filter((what) => /^go to|^reload|^open/.test(what));
}

/** A page that the server was lost on before anything is pressed. */
async function openLost(view: RenderedView) {
  const wall = await open(view);
  await wall.pass(15_000);
  await wall.failChecks();
  wall.told();
  return wall;
}

const fails: Record<string, (wall: Wall) => Promise<void>> = {
  "cannot be reached": async ({ tries }) => { tries().at(-1)?.fail(); await settled(); },
  "sends nothing for 4 seconds": async ({ pass, page }) => {
    await pass(3_999);
    assert.equal(page.tried().length, 1, "the server has 4 seconds");
    await pass(1);
  },
  "begins its answer and does not end it": async ({ tries, pass }) => { tries().at(-1)?.startReply(200); await pass(4_000); },
};

for (const [what, fail] of Object.entries(fails)) {
  test(`a link pressed on "Connection lost" when the server ${what} leaves the page where it is, which says that the server is unreachable and opens again by itself`, async () => {
    const wall = await openLost(listsPage);
    assert.equal(wall.page.saysConnectionLost(), true);
    assert.equal(wall.page.pressLink(chores), false, "the browser does not open it");
    assert.deepEqual([wall.tries().map(({ url, method, timeout }) => [url, method, timeout]), wall.page.tried(), wall.told()], [[[chores, "GET", 4_000]], [chores], []]);
    await fail(wall);
    assert.deepEqual([wall.page.tried(), wall.told()], [[], ["say unreachable"]]);

    assert.deepEqual(await goesOnceTheServerIsBack(wall), ["go to /wall/lists"]);
  });

  test(`a link pressed on "Calendar not shown" when the server ${what} leaves the page where it is, which says that the server is unreachable, also for its own button`, async () => {
    const wall = await openLost(monthView);
    assert.equal(wall.page.saysNotShown(), true);
    for (const link of [chores, calendar]) {
      assert.equal(wall.page.pressLink(link), false);
      assert.deepEqual([wall.tries().at(-1)?.url, wall.page.tried(), wall.told()], [link, [link], []]);
      await fail(wall);
      assert.deepEqual([wall.page.tried(), wall.told()], [[], ["say unreachable"]]);
    }
    // Such a page opens its calendar again by itself, and asks for nothing here.
    assert.equal(wall.clock.waiting(), 0);
  });

  test(`a link pressed on a page that has not noticed the loss when the server ${what} has the page say what it says when a check fails`, async () => {
    for (const [view, says] of [[monthView, "say not shown"], [listsPage, "say connection lost"], [details, "say connection lost"]] as const) {
      const wall = await open(view);
      wall.told();
      assert.equal(wall.page.pressLink(chores), false);
      assert.deepEqual([wall.page.tried(), wall.told()], [[chores], []]);
      await fail(wall);
      assert.deepEqual([wall.page.tried(), wall.told()], [[], [says, "say unreachable"]]);
    }
  });
}

test("a page that said after a press that the connection is lost asks again after 3 seconds, and opens again once the server answers", async () => {
  const wall = await open(listsPage);
  wall.page.pressLink(chores);
  wall.tries()[0].fail();
  await settled();
  wall.told();
  const asked = wall.network.requests.length;
  await wall.pass(2_999);
  assert.equal(wall.network.requests.length, asked);
  await wall.pass(1);
  await wall.answerChecks();
  assert.equal(wall.told().at(-1), "go to /wall/lists");
});

test("the pressed page opens at the moment the server has answered, whatever the answer is, and only once, also when its link was pressed twice", async () => {
  for (const status of [200, 404, 503]) {
    for (const wall of [await openLost(listsPage), await openLost(monthView), await open(monthView), await open(details)]) {
      wall.told();
      assert.deepEqual([wall.page.pressLink(chores), wall.page.pressLink(chores)], [false, false]);
      await wall.pass(1_000);
      assert.deepEqual([wall.tries().length, wall.told()], [1, []]);
      wall.tries()[0].reply(status, "a page");
      await settled();
      assert.deepEqual([wall.told(), wall.page.tried()], [[`open ${chores}`], []]);
      await wall.pass(4_000);
      assert.deepEqual([wall.told(), wall.tries().length], [[], 1]);
    }
  }
});

test("a second link pressed during a try takes the place of the first, whatever becomes of that", async () => {
  for (const first of ["answered", "failed"]) {
    const wall = await openLost(listsPage);
    wall.page.pressLink(chores);
    await wall.pass(1_000);
    assert.equal(wall.page.pressLink(calendar), false);
    assert.deepEqual([wall.page.tried(), wall.tries().map(({ url }) => url)], [[calendar], [chores, calendar]]);
    if (first === "answered") wall.tries()[0].reply(200, "a page");
    else wall.tries()[0].fail();
    await settled();
    assert.deepEqual([wall.page.tried(), wall.told()], [[calendar], []]);
    wall.tries()[1].reply(200, "a page");
    await settled();
    assert.deepEqual(wall.told(), [`open ${calendar}`]);
  }
});

test("a check that is answered or fails during a try does not take the place of the press", async () => {
  const back = await openLost(listsPage);
  back.page.pressLink(chores);
  await back.pass(3_000);
  await back.answerChecks();
  assert.ok(!back.told().some((told) => /^go to|^reload/.test(told)), "the press comes first");
  back.tries()[0].reply(200, "a page");
  await settled();
  assert.deepEqual(back.told(), [`open ${chores}`]);

  const lost = await open(monthView);
  lost.told();
  await lost.pass(14_000);
  lost.page.pressLink(chores);
  await lost.pass(1_000);
  await lost.failChecks();
  assert.deepEqual([lost.told(), lost.page.tried()], [[], [chores]]);
  await lost.pass(3_000);
  assert.deepEqual(lost.told(), ["say not shown", "say unreachable"]);
});

test("a pairing that turns out to be revoked during a try goes to the pairing page, and the pressed page does not open", async () => {
  const wall = await openLost(listsPage);
  wall.page.pressLink(chores);
  await wall.pass(3_000);
  wall.network.requests.at(-1)?.reply(403);
  await settled();
  wall.tries()[0].reply(200, "a page");
  await settled();
  assert.deepEqual(wall.told().filter((told) => /^go to|^open/.test(told)), [`go to ${wallPairingPath}`]);
  assert.deepEqual(wall.page.tried(), []);
});

test("a try ends when the household leaves the page another way meanwhile, and when the page comes back from the back-forward cache", async () => {
  for (const ends of ["startLeaving", "putAway", "restore"] as const) {
    const wall = await open(listsPage);
    wall.page.pressLink(chores);
    wall.page[ends]();
    assert.deepEqual(wall.page.tried(), [], ends);
    wall.told();
    wall.tries()[0].reply(200, "a page");
    await settled();
    assert.deepEqual(wall.told(), [], ends);
  }
});

test("with a service worker ready, or in a browser that has none at all, the browser opens a pressed link at once", async () => {
  for (const worker of ["ready", "unsupported"] as const) {
    for (const view of [monthView, listsPage, details]) {
      const wall = await open(view, { worker });
      wall.told();
      assert.equal(wall.page.pressLink(chores), true);
      assert.deepEqual([wall.told(), wall.tries(), wall.page.tried()], [[`open ${chores}`], [], []]);
    }
  }
});

test("a link pressed before the service worker is ready is tried, and a page that says then that the server is lost begins to ask at once", async () => {
  const wall = await open(listsPage, { worker: "installing" });
  wall.told();
  assert.equal(wall.page.pressLink(chores), false);
  wall.tries()[0].fail();
  await settled();
  assert.deepEqual(wall.told(), ["say connection lost", "say unreachable"]);
  assert.deepEqual(await goesOnceTheServerIsBack(wall), ["go to /wall/lists"]);
});

test("a service worker that gets ready during a try has the browser open the link after all, which leads to the disconnected calendar when the server is lost", async () => {
  const wall = await open(listsPage, { worker: "installing" });
  wall.told();
  wall.page.pressLink(chores);
  wall.network.installed();
  await settled();
  wall.tries()[0].fail();
  await settled();
  assert.deepEqual(wall.told(), [`open ${chores}`]);
});

// Cancel discards the draft, and Escape and a press outside the panel keep it.
const dismissals = ["discards the draft", "keeps the draft"] as const;
const typed = { title: "Dentist, moved to 3 pm" };

test("an event panel closed without a service worker stays until the server has answered, and then closes as it always does", async () => {
  for (const view of panels) {
    for (const dismissal of dismissals) {
      const wall = await open(view);
      wall.told();
      Object.assign(wall.page.form.fields, typed);
      wall.page.dismiss(dismissal);
      wall.page.dismiss(dismissal);
      assert.deepEqual([wall.tries().map(({ url }) => url), wall.page.tried(), wall.page.panel.closed, wall.told()], [[calendar], ["the panel's way out"], false, []]);
      wall.tries()[0].reply(200, "a page");
      await settled();
      assert.deepEqual([wall.told(), wall.page.panel.closed, wall.page.tried()], [["close panel", `go to ${calendar} and keep its place`], true, []]);
      if (view === editForm) assert.deepEqual(wall.page.panel.keptDraft, dismissal === "keeps the draft" ? typed : undefined);
    }
  }
});

test("an event panel that cannot be closed without the server, with Cancel, Escape or a press outside it, keeps what was typed, on the form and for the next time, and closes once the server answers", async () => {
  for (const dismissal of dismissals) {
    for (const [what, fail] of Object.entries(fails)) {
      const wall = await open(editForm);
      Object.assign(wall.page.form.fields, typed);
      for (const press of [1, 2]) {
        wall.told();
        wall.page.dismiss(dismissal);
        await fail(wall);
        assert.deepEqual([wall.tries().length, wall.page.panel.closed, wall.page.tried()], [press, false, []], what);
        assert.ok(wall.told().every((told) => told === "show form"), what);
        assert.equal(wall.page.seen().message, "Calendar connection lost. Saving is unavailable.");
        assert.deepEqual([wall.page.form.fields, wall.page.panel.keptDraft], [typed, typed], what);
      }
      wall.page.dismiss(dismissal);
      wall.tries().at(-1)?.reply(200, "a page");
      await settled();
      assert.deepEqual([wall.page.panel.closed, wall.page.panel.keptDraft], [true, dismissal === "keeps the draft" ? typed : undefined]);
    }
  }
});

test("the draft of an event panel that cannot be closed without the server is kept with whether the answer to a save of it was lost (#456)", async () => {
  for (const draftAfterLostAnswer of [true, false]) {
    for (const dismissal of dismissals) {
      const wall = await open({ ...editForm, draftAfterLostAnswer });
      Object.assign(wall.page.form.fields, typed);
      wall.page.dismiss(dismissal);
      await fails["cannot be reached"](wall);
      assert.deepEqual([wall.page.panel.keptDraft, wall.page.panel.keptAfterLostAnswer], [typed, draftAfterLostAnswer], dismissal);
    }
  }
});

test("a pairing revoked while the way out of an event panel is tried has every draft forgotten before the page waits for anything or leaves, and the try that fails after that keeps none", async () => {
  for (const dismissal of dismissals) {
    const wall = await open(editForm);
    Object.assign(wall.page.form.fields, typed);
    await wall.pass(13_000);
    wall.told();
    wall.page.dismiss(dismissal);
    await wall.pass(2_000);
    const check = wall.network.requests.at(-1)!;
    assert.match(check.url, /^\/wall\/snapshot/);
    // Another page of the display has the lock on what the display keeps, which the page waits for before it leaves.
    wall.storage.holdLock();
    check.reply(403);
    await settled();
    assert.deepEqual([wall.told(), wall.page.draftsForgotten(), wall.page.panel.keptDraft, wall.page.tried()], [["hide"], true, undefined, []], dismissal);
    wall.tries()[0].fail();
    await settled();
    wall.page.dismiss(dismissal);
    await settled();
    wall.storage.letGoOfLock();
    await settled();
    assert.deepEqual([wall.told(), wall.tries().length, wall.page.panel.keptDraft], [[`go to ${wallPairingPath}`], 1, undefined], dismissal);
  }
});

test("a pairing that turns out to be revoked after an event panel could not be closed takes the draft along that was kept of it, and a way out pressed after that keeps none", async () => {
  for (const dismissal of dismissals) {
    const wall = await open(editForm);
    Object.assign(wall.page.form.fields, typed);
    wall.page.dismiss(dismissal);
    wall.tries()[0].fail();
    await settled();
    assert.deepEqual(wall.page.panel.keptDraft, typed);
    wall.told();
    await wall.pass(3_000);
    wall.network.requests.at(-1)?.reply(403);
    await settled();
    wall.page.dismiss(dismissal);
    await settled();
    assert.deepEqual([wall.told(), wall.tries().length, wall.page.draftsForgotten(), wall.page.panel.keptDraft], [["hide", `go to ${wallPairingPath}`], 1, true, undefined], dismissal);
  }
});

test("an event's details that cannot be closed without the server say that the connection is lost", async () => {
  const wall = await open(details);
  wall.told();
  wall.page.dismiss("keeps the draft");
  wall.tries()[0].fail();
  await settled();
  assert.deepEqual([wall.told(), wall.page.panel.closed, wall.page.tried()], [["say connection lost", "say unreachable"], false, []]);
});

test("with a service worker ready, or in a browser that has none at all, an event panel closes at once, whether the server is there or not", async () => {
  for (const worker of ["ready", "unsupported"] as const) {
    for (const view of panels) {
      for (const dismissal of dismissals) {
        const wall = await open(view, { worker });
        Object.assign(wall.page.form.fields, typed);
        wall.page.dismiss(dismissal);
        assert.deepEqual([wall.page.panel.closed, wall.tries(), wall.page.tried()], [true, [], []]);
        if (view === editForm) assert.deepEqual(wall.page.panel.keptDraft, dismissal === "keeps the draft" ? typed : undefined);
      }
    }
  }
});
