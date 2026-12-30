// The part of the kiosk session's check (kiosk-blanking.ts) in which a waiting wall display is approved while its screen
// has no power (#513): from the list of waiting displays, and by its typed code. The session's backstop powered the
// screen off by the minute saved on the setup screen, and the page that waits does not know of it.
import type { Page } from "playwright-core";

export interface KioskApproval {
  /** Household administration, with the administrator signed in. */
  admin: Page;
  /** The page of the kiosk's one window. */
  wall: Page;
  /** Opens the client's start page in it, which goes on to a pairing code. */
  startPairing(): Promise<void>;
  /** Touches the display, so that its screen has power and its window is shown. */
  displayAwake(): Promise<void>;
  /** Waits, with no touch, until the backstop has powered the screen off. */
  poweredDown(): Promise<unknown>;
  displayPower(): Promise<string>;
  windowMinimized(): Promise<boolean>;
  until<T>(what: string, seconds: number, read: () => Promise<T | undefined>): Promise<T>;
  report(line: string): void;
}

/** Longer than the minute saved on the setup screen, by which the backstop goes until the display is paired. */
const staysOnFor = 80_000;

/** Leaves the kiosk's wall display paired, with its screen on and the calendar shown. */
export async function approvedInTheDark({ admin, wall, startPairing, displayAwake, poweredDown, displayPower, windowMinimized, until, report }: KioskApproval) {
  const administration = new URL("/admin", admin.url()).href;
  async function shownCode() {
    await displayAwake();
    await startPairing();
    await wall.getByRole("heading", { name: "Pair this wall display" }).waitFor();
    return (await wall.locator("code").innerText()).trim();
  }
  for (const [how, approve] of [
    ["from the list of waiting displays", (code: string) => admin.getByRole("button", { name: `Approve the wall display showing ${code}`, exact: true }).click()],
    ["by its typed code", async (code: string) => {
      await admin.getByLabel("Pairing code").fill(code);
      await admin.getByRole("button", { name: "Approve display" }).click();
    }],
  ] as const) {
    const code = await shownCode();
    await poweredDown();
    if (!await windowMinimized()) throw new Error("the window of the display that waits for approval is still shown on the blank display");
    await admin.goto(administration);
    await approve(code);
    await admin.getByRole("status").filter({ hasText: /Wall display \d+ approved\./ }).waitFor();
    const approved = Date.now();
    // The hidden page asks every 3 seconds whether it is approved, and Firefox may slow it down to once a minute.
    await until(`the display approved ${how} being powered up with its window shown, with no touch`, 150, async () =>
      (await displayPower()) === "on" && !await windowMinimized() ? true : undefined);
    const lit = Date.now();
    await wall.locator("[data-paired-calendar]").waitFor({ timeout: 10_000 });
    report(`Passed: a display approved ${how} while its screen had no power has its calendar on the lit screen ${((lit - approved) / 1_000).toFixed(0)} seconds later, with no touch.`);
    if (how === "by its typed code") return;

    while (Date.now() - lit < staysOnFor) {
      if ((await displayPower()) !== "on") throw new Error(`the approved display was powered down ${((Date.now() - lit) / 1_000).toFixed(0)} seconds after it was lit, by the time that passed before the approval`);
      await new Promise((resolve) => setTimeout(resolve, 5_000));
    }
    report(`Passed: it is still on ${staysOnFor / 1_000} seconds later, longer than the setup screen's minute.`);
    await admin.goto(administration);
    await admin.getByRole("button", { name: /^Revoke wall display/ }).click();
    await admin.getByRole("button", { name: /^Revoke wall display/ }).waitFor({ state: "detached" });
    // The page learns of it by itself, and leaves for the start of pairing.
    await wall.locator("[data-paired-calendar]").waitFor({ state: "detached", timeout: 90_000 });
  }
}
