// What the rename, item and meal slot forms say of what they change, once it is told afresh (#453): nothing when it is
// as the form holds it, that another wall display changed it only when that can be said, and that it has changed when
// the answer to a save of the form's own was lost. Told through the connection module's in-memory adapters, with each
// request the module sends answered by the app's own handler for a paired wall display.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as settled } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { connectWallDisplay } from "../src/browser/wall-connection.ts";
import { inMemoryClock, inMemoryNetwork, inMemoryPage, inMemoryStorage, type InMemoryRequest } from "../src/browser/wall-connection-memory.ts";
import { origin, password, postedBy, withFields } from "./series-fixture.ts";

const noon = Date.UTC(2027, 5, 10, 17);
const paused = "Server connection lost. Saving is paused.";

/**
 * Each form, with the field its draft is in, what the household types into it, what another wall display changes the
 * same thing to, and what the error line says of a change: of another wall display's, and after an answer was lost.
 */
const forms = {
  "rename list": {
    name: "List", field: "name", draft: "Weekly groceries", elsewhere: "Saturday market", current: "Current name",
    changed: "Another wall display changed this list. Review the current name before saving your changes.",
    afterLostAnswer: "This list has changed since you opened this form. Review the current name before saving your changes.",
  },
  "edit item": {
    name: "Item", field: "text", draft: "Oat milk", elsewhere: "Milk, 2 litres", current: "Current item",
    changed: "Another wall display changed this list. Review the current item before saving your changes.",
    afterLostAnswer: "This list has changed since you opened this form. Review the current item before saving your changes.",
  },
  "meal slot": {
    name: "Meal slot", field: "entry", draft: "Pizza with salad", elsewhere: "Curry", current: "Current meal entry",
    changed: "Another wall display changed this meal slot. Review the current meal entry before saving yours.",
    afterLostAnswer: "This meal slot has changed since you opened this form. Review the current meal entry before saving yours.",
  },
} as const;
type FormName = keyof typeof forms;
const formNames = Object.keys(forms) as FormName[];

/** A claimed household with one paired wall display, the list Groceries holding Milk, and Tacos for dinner on June 10, 2027. */
async function household(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-"));
  const app = openAdministration({ directory, origin, passwordCost: 1024, now: () => noon });
  t.after(() => {
    app.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const send = (path: string, cookie = "") => app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string> | [string, string][], cookie = "") => app.handle(new Request(origin + path, {
    method: "POST", headers: { Origin: origin, Cookie: cookie }, body: new URLSearchParams(fields),
  }));
  await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
  const admin = (await post("/sign-in", { password })).headers.get("set-cookie")?.split(";")[0] ?? "";
  const wall = (await post("/wall/connect", { serverUrl: origin })).headers.get("set-cookie")?.split(";")[0] ?? "";
  const code = (await (await send("/wall", wall)).text()).match(/<code>([A-F0-9-]+)<\/code>/)?.[1];
  assert.equal((await post("/admin/displays", { code: code ?? "" }, admin)).status, 303);

  const page = async (path: string) => (await send(path, wall)).text();
  /** Opens a page, types into its form, the first or the one with the id given, and has the browser post it. */
  async function submit(path: string, typed: Record<string, string>, id?: string) {
    const form = postedBy(await page(path), { id });
    const answered = await post(form.path, withFields(form.fields, typed), wall);
    assert.equal(answered.status, 303, path);
    return answered.headers.get("location") ?? "";
  }
  const list = await submit("/wall/lists", { name: "Groceries" });
  await submit(list, { text: "Milk" }, "add-item");
  const listId = new URL(origin + list).searchParams.get("list") ?? "";
  const milk = (await page(list)).match(/item=([0-9a-f-]{36})" aria-label="Edit Milk"/)?.[1] ?? "";
  const addresses: Record<FormName, string> = {
    "rename list": `/wall/lists/rename?list=${listId}`,
    "edit item": `/wall/lists/items/edit?list=${listId}&item=${milk}`,
    "meal slot": "/wall/meals/slot?meal-date=2027-06-10&slot=dinner",
  };
  await submit(addresses["meal slot"], { entry: "Tacos" });

  /** Has the app answer a request the module sent, as it answers the wall display's browser: its status and body. */
  async function handle(request: InMemoryRequest) {
    const sent = await app.handle(new Request(origin + request.url, {
      method: request.method,
      headers: { Origin: origin, Cookie: wall, ...(request.asksForJson ? { Accept: "application/json" } : {}) },
      ...(request.form === undefined ? {} : { body: new URLSearchParams(request.form) }),
    }));
    return [sent.status, await sent.text()] as const;
  }

  /** One of the forms on the wall display, as the server rendered it, with `draft` typed into its field. */
  async function open(name: FormName, draft: string = forms[name].draft) {
    const { name: subjectName, field } = forms[name];
    const address = addresses[name];
    const rendered = Object.fromEntries(postedBy(await page(address)).fields);
    const storage = inMemoryStorage();
    const clock = inMemoryClock(noon);
    const network = inMemoryNetwork(clock);
    /** What the household saw at the moment of each instruction. */
    const moments: ReturnType<typeof look>[] = [];
    const wallPage = inMemoryPage({
      kind: "form", action: "Saving", subject: { about: "stored", name: subjectName, staysOnlyWithDraft: true, draftField: field }, address,
    }, () => moments.push(look()));
    const { form } = wallPage;
    function look() {
      const seen = wallPage.seen();
      return {
        draft: seen.fields[field], current: seen.currentEvent, canSubmit: seen.canSubmit, message: seen.message,
        error: form.shown?.error ?? "", fieldInError: form.shown?.fieldInError,
      };
    }
    const { revision, ...fields } = rendered;
    Object.assign(form.fields, fields, { [field]: draft });
    form.revision = revision;
    connectWallDisplay({ storage, clock, network, page: wallPage });

    let answered = 0;
    // What the form changes as it is now was asked for, and is not answered while `holdsQuestions`.
    let holdsQuestions = false;
    const questions: InMemoryRequest[] = [];
    /** The app answers every request sent so far, and each that follows from those. `respond` answers a save in its place. */
    async function answer(respond?: (save: InMemoryRequest) => void | Promise<void>) {
      await settled();
      while (answered < network.requests.length) {
        const request = network.requests[answered++];
        if (holdsQuestions && request.method === "GET" && request.asksForJson) {
          questions.push(request);
          continue;
        }
        if (respond && request.method === "POST") await respond(request);
        else request.reply(...await handle(request));
        await settled();
        await settled();
      }
    }
    await answer();
    return {
      look, moments, form, instructions: wallPage.instructions, answer, questions,
      requests: () => network.requests.length,
      goOffline: () => network.goOffline(),
      async comeOnline() {
        clock.advance(1_000);
        network.comeOnline();
        await answer();
      },
      /** From now on what the form changes is asked for in vain, until `answerQuestion`. */
      holdQuestions() { holdsQuestions = true; },
      /** The app answers the last question that was held, and no other is held. */
      async answerQuestion() {
        holdsQuestions = false;
        questions.at(-1)?.reply(...await handle(questions.at(-1)!));
        await answer();
      },
      /** Time passes with nothing answered but what the app answers at once. */
      async pass(milliseconds: number) {
        for (let passed = 0; passed < milliseconds; passed += 1_000) {
          clock.advance(1_000);
          await answer();
        }
      },
      saves: () => network.requests.filter(({ method }) => method === "POST"),
      focusMoves: () => wallPage.instructions.filter((told) => told.startsWith("focus")),
      async press(respond?: (save: InMemoryRequest) => void | Promise<void>) {
        wallPage.pressSubmit();
        await answer(respond);
      },
      /** The server is lost: the next request, 15 seconds later, fails. */
      async loseServer() {
        clock.advance(15_000);
        await settled();
        while (answered < network.requests.length) {
          network.requests[answered++].fail();
          await settled();
        }
        assert.equal(look().message, paused);
      },
      /** The server answers again: the next request, within 15 seconds, is answered, and each that follows from it. */
      async findServer() {
        for (let waited = 0; answered === network.requests.length; waited += 3_000) {
          assert.ok(waited < 15_000, "Expected the module to ask the server again");
          clock.advance(3_000);
          await settled();
        }
        await answer();
      },
    };
  }

  /** The app stores the save. */
  async function store(save: InMemoryRequest) {
    const [status, body] = await handle(save);
    assert.deepEqual([status, JSON.parse(body).outcome], [200, "applied"]);
  }

  return {
    open,
    /** Another wall display saves something else into what the form changes. */
    changeElsewhere: (name: FormName, value: string = forms[name].elsewhere) => submit(addresses[name], { [forms[name].field]: value }),
    /** What is stored now in what the form changes. */
    stored: async (name: FormName) => Object.fromEntries(postedBy(await page(addresses[name])).fields)[forms[name].field],
    /** The app stores the save, and the connection drops before its answer arrives. */
    async storeAndLoseAnswer(save: InMemoryRequest) {
      await store(save);
      save.fail();
    },
    /** The app stores the save, and something in front of the server answers it in the app's place. */
    async storeAndAnswer(save: InMemoryRequest, status: number, body: string) {
      await store(save);
      save.reply(status, body);
    },
  };
}

/** The current panel's content for a value, as a pattern. */
const showing = (name: FormName, value: string) => new RegExp(`<h2>${forms[name].current}</h2>\\s*<p>${value}</p>`);

for (const name of formNames) {
  const { field, draft, elsewhere, changed, afterLostAnswer } = forms[name];

  test(`the ${name} form that shows the current state after a stale save shows it again with the draft, its button enabled, no error line and no field marked, when the server is lost and answers again and nothing has changed, and the next press saves (#453)`, async (t) => {
    const home = await household(t);
    const opened = await home.open(name);
    await home.changeElsewhere(name);
    await opened.press();
    assert.deepEqual([opened.look().error, opened.look().fieldInError], [changed, field]);

    await opened.loseServer();
    const before = opened.moments.length;
    await opened.findServer();

    const now = opened.look();
    assert.match(now.current ?? "", showing(name, elsewhere));
    assert.deepEqual({ ...now, current: "" }, { draft, current: "", canSubmit: true, message: "", error: "", fieldInError: undefined });
    // The error line said nothing at any moment on the way there either.
    assert.deepEqual(opened.moments.slice(before).map(({ error }) => error).filter(Boolean), []);
    assert.equal(opened.focusMoves().length, 1);

    await opened.press();
    assert.equal(await home.stored(name), draft);
    assert.match(opened.instructions.at(-1) ?? "", /^go to /);
  });

  test(`the ${name} form that shows the current state after a stale save says that another wall display changed it, with its field marked and focus where it was, when it changed again while the server was lost (#453)`, async (t) => {
    const home = await household(t);
    const opened = await home.open(name);
    await home.changeElsewhere(name);
    await opened.press();
    await opened.loseServer();
    await home.changeElsewhere(name, "Something else");
    await opened.findServer();

    const now = opened.look();
    assert.match(now.current ?? "", showing(name, "Something else"));
    assert.deepEqual({ ...now, current: "" }, { draft, current: "", canSubmit: true, message: "", error: changed, fieldInError: field });
    assert.equal(opened.focusMoves().length, 1);
  });

  test(`the ${name} form whose save was stored and its answer lost does not say who made the change when the next press is refused as stale, and the press after that saves with the new revision (#453)`, async (t) => {
    const home = await household(t);
    const opened = await home.open(name);
    await opened.press(home.storeAndLoseAnswer);
    assert.equal(opened.look().message, paused);
    await opened.findServer();
    assert.deepEqual([opened.look().canSubmit, opened.look().error], [true, ""]);
    const held = opened.form.revision;

    await opened.press();
    const now = opened.look();
    assert.match(now.current ?? "", showing(name, draft));
    assert.deepEqual({ ...now, current: "" }, { draft, current: "", canSubmit: true, message: "", error: afterLostAnswer, fieldInError: field });
    assert.deepEqual(opened.focusMoves(), [`focus ${field}`]);
    assert.notEqual(opened.form.revision, held);

    const reviewed = opened.form.revision;
    await opened.press();
    assert.equal(opened.saves().length, 3);
    assert.equal(new URLSearchParams(opened.saves()[2].form).get("revision"), reviewed);
    assert.match(opened.instructions.at(-1) ?? "", /^go to /);
  });

  test(`the ${name} form that showed the current state as the answer to its save was lost does not say who made the change once the server answers again, and focus stays where it was; a later change is another wall display's again (#453)`, async (t) => {
    const home = await household(t);
    const opened = await home.open(name);
    await home.changeElsewhere(name);
    await opened.press();
    await opened.press(home.storeAndLoseAnswer);
    assert.equal(opened.look().message, paused);
    const before = opened.moments.length;

    await opened.findServer();
    const now = opened.look();
    assert.match(now.current ?? "", showing(name, draft));
    assert.deepEqual({ ...now, current: "" }, { draft, current: "", canSubmit: true, message: "", error: afterLostAnswer, fieldInError: field });
    assert.ok(!opened.moments.slice(before).some(({ error }) => error === changed));
    assert.equal(opened.focusMoves().length, 1);

    await home.changeElsewhere(name);
    await opened.press();
    assert.equal(opened.look().error, changed);
  });

  test(`the ${name} form cannot be saved from the server's return until what it changes is told as it is now, so that a change made while the server was lost is reviewed before it is saved over (#453)`, async (t) => {
    const home = await household(t);
    const opened = await home.open(name);
    await home.changeElsewhere(name);
    await opened.press();
    await opened.loseServer();
    await home.changeElsewhere(name, "Something else");
    opened.holdQuestions();
    await opened.findServer();
    assert.equal(opened.questions.length, 1);
    assert.deepEqual(opened.look(), { draft, current: "Unavailable while disconnected", canSubmit: false, message: paused, error: "", fieldInError: undefined });

    const before = opened.requests();
    await opened.press();
    assert.equal(opened.requests(), before);
    await opened.answerQuestion();
    assert.match(opened.look().current ?? "", showing(name, "Something else"));
    assert.deepEqual([opened.look().canSubmit, opened.look().message, opened.look().error], [true, "", changed]);
    assert.equal(opened.saves().length, 1);
    assert.equal(await home.stored(name), "Something else");

    await opened.press();
    assert.equal(await home.stored(name), draft);
  });

  test(`the ${name} form whose own save was stored and its answer lost sends no other save before what it changes is told as it is now, which does not say who made the change (#453)`, async (t) => {
    const home = await household(t);
    const opened = await home.open(name);
    await home.changeElsewhere(name);
    await opened.press();
    await opened.press(home.storeAndLoseAnswer);
    opened.holdQuestions();
    await opened.findServer();
    await opened.press();
    assert.equal(opened.saves().length, 2);

    await opened.answerQuestion();
    assert.deepEqual([opened.look().canSubmit, opened.look().error], [true, afterLostAnswer]);
    assert.match(opened.look().current ?? "", showing(name, draft));
  });

  test(`the ${name} form asks again when what it changes is not told within 4 seconds, one question at a time, and can be saved once it is told (#453)`, async (t) => {
    const home = await household(t);
    const opened = await home.open(name);
    await home.changeElsewhere(name);
    await opened.press();
    await opened.loseServer();
    opened.holdQuestions();
    await opened.findServer();
    // The server goes on answering the snapshot requests meanwhile.
    await opened.pass(3_000);
    assert.equal(opened.questions.length, 1);
    await opened.pass(1_000);
    assert.deepEqual([opened.look().canSubmit, opened.look().message], [false, paused]);
    await opened.pass(3_000);
    assert.equal(opened.questions.length, 2);

    await opened.answerQuestion();
    assert.deepEqual([opened.look().canSubmit, opened.look().message, opened.look().error], [true, "", ""]);
    assert.match(opened.look().current ?? "", showing(name, elsewhere));
    await opened.press();
    assert.equal(await home.stored(name), draft);
  });

  test(`the ${name} form told of another wall display's change after the browser went offline goes on saying so once the server answers again, until the next press (#453)`, async (t) => {
    const home = await household(t);
    const opened = await home.open(name);
    await home.changeElsewhere(name);
    await opened.press();
    await opened.loseServer();
    await home.changeElsewhere(name, "Something else");
    opened.holdQuestions();
    await opened.findServer();
    opened.goOffline();
    await opened.answerQuestion();
    assert.deepEqual([opened.look().error, opened.look().fieldInError], [changed, field]);

    await opened.loseServer();
    await opened.comeOnline();
    assert.deepEqual([opened.look().canSubmit, opened.look().error, opened.look().fieldInError], [true, changed, field]);
    await opened.press();
    assert.equal(await home.stored(name), draft);
  });

  for (const status of [502, 504]) {
    test(`the ${name} form whose save was stored and answered ${status} by something in front of the server says that the server is unavailable, not that it refused the change, and then does not say who made the change (#453)`, async (t) => {
      const home = await household(t);
      const opened = await home.open(name);
      await opened.press((save) => home.storeAndAnswer(save, status, "<h1>Bad gateway</h1>"));
      assert.deepEqual([opened.look().canSubmit, opened.look().message, opened.look().error], [false, "The server is unavailable. Saving is paused.", ""]);

      await opened.findServer();
      await opened.press();
      assert.equal(opened.look().error, afterLostAnswer);
    });
  }
}

/** The item form after a stale save and an outage, with its question about the item as it is now waiting for an answer. */
async function askingAfterOutage(t: TestContext) {
  const home = await household(t);
  const opened = await home.open("edit item");
  await home.changeElsewhere("edit item");
  await opened.press();
  await opened.loseServer();
  opened.holdQuestions();
  await opened.findServer();
  return { opened, question: opened.questions[0] };
}

test("an item form told after an outage that its item is gone says so with its draft, and asks about it no more until the server is lost again (#453)", async (t) => {
  const { opened, question } = await askingAfterOutage(t);
  question.reply(404, { outcome: "missing" });
  await opened.answer();

  const gone = { draft: "Oat milk", current: "Unavailable while disconnected", canSubmit: true, message: "", error: "Item no longer available.", fieldInError: undefined };
  assert.deepEqual(opened.look(), gone);
  await opened.pass(15_000);
  await opened.pass(15_000);
  assert.deepEqual(opened.look(), gone);
  assert.equal(opened.questions.length, 1);

  await opened.loseServer();
  await opened.findServer();
  assert.equal(opened.questions.length, 2);
});

test("an item form whose question after an outage is answered with a server error stays paused and asks again, and with a refusal that says nothing can be saved at the revision it holds (#453)", async (t) => {
  const { opened, question } = await askingAfterOutage(t);
  question.reply(502, "<h1>Bad gateway</h1>");
  await opened.answer();
  assert.deepEqual([opened.look().canSubmit, opened.look().message, opened.look().error], [false, "The server is unavailable. Saving is paused.", ""]);
  await opened.pass(3_000);
  assert.equal(opened.questions.length, 2);

  opened.questions[1].reply(400, "<h1>Bad request</h1>");
  await opened.answer();
  assert.deepEqual([opened.look().canSubmit, opened.look().message, opened.look().error], [true, "", ""]);
  await opened.pass(15_000);
  assert.equal(opened.questions.length, 2);
  await opened.press();
  assert.match(opened.instructions.at(-1) ?? "", /^go to /);
});

test("the meal slot form whose cleared slot was stored and its answer lost says that the slot is now empty without saying who cleared it (#453)", async (t) => {
  const home = await household(t);
  const opened = await home.open("meal slot", "");
  await opened.press(home.storeAndLoseAnswer);
  await opened.findServer();
  await opened.press();

  assert.equal(opened.look().error, "This meal slot has changed since you opened this form and is now empty. Save to plan your meal entry in it.");
  assert.match(opened.look().current ?? "", /This meal slot is now empty\./);
  assert.equal(opened.look().fieldInError, "entry");
});

test("a lost answer is remembered until the form shows a change: neither a save refused while writes are paused nor the news that nothing changed ends it (#453)", async (t) => {
  const home = await household(t);
  const opened = await home.open("meal slot");
  await opened.press(home.storeAndLoseAnswer);
  await opened.findServer();
  await opened.press((save) => save.reply(503, { outcome: "paused", message: "The household is being updated." }));
  assert.equal(opened.look().error, "The household is being updated.");
  await opened.press();
  assert.equal(opened.look().error, forms["meal slot"].afterLostAnswer);

  // A save that was lost before it reached the server: the slot is as the form holds it, until someone changes it.
  await opened.press((save) => save.fail());
  await opened.findServer();
  assert.equal(opened.look().error, "");
  await home.changeElsewhere("meal slot");
  await opened.press();
  assert.equal(opened.look().error, forms["meal slot"].afterLostAnswer);
});

test("a save answered with success and something that is not a change reply counts as one whose answer was lost, since it may have been stored (#453)", async (t) => {
  const home = await household(t);
  const opened = await home.open("rename list");
  await home.changeElsewhere("rename list");
  await opened.press((save) => save.reply(200, "<p>Not a change reply</p>"));
  await opened.findServer();
  await opened.press();
  assert.equal(opened.look().error, forms["rename list"].afterLostAnswer);
});
