// What a kiosk check records in the wall page, so that a touch that reached the page is told from a page that replaced
// itself (#405). The page loads itself again when a check with the server finds its calendar changed, which can fall into
// the seconds of a wake: in CI run 52386518722 that was read as a touch. The record is kept for the window, so that it
// outlives the page, and each page that comes adds to it before any script of its own runs.
import type { Page } from "playwright-core";

export type PageRecord = {
  /** By the machine's clock, in milliseconds. */
  at: number;
  /** "recording" as the record begins, "document" as a page comes, "left" as it goes, "visibility", or the press's own event. */
  happened: string;
  address?: string;
  /** How a page came, in the browser's words: "reload", "navigate" or "back_forward". */
  came?: string;
  /** Whether the page before it said that it leaves by itself, which one that is hidden does not. */
  replaced?: boolean;
  /** The calendar's revision, once the page has been read in full. */
  revision?: string;
  /** What was pressed. */
  on?: string;
  visibility: string;
};

const recordKey = "openskyframe.kioskCheck.record";
const presses = ["pointerdown", "mousedown", "touchstart", "click", "keydown"];

/** Runs in the page, on its own: nothing of this file is there. */
function recordInPage([key, pressed]: [string, string[]]) {
  if (window.top !== window || "kioskRecord" in window) return;
  const note = (what: Record<string, unknown>) => {
    try {
      const kept = JSON.parse(sessionStorage.getItem(key) ?? "[]") as unknown[];
      sessionStorage.setItem(key, JSON.stringify([...kept, { at: Date.now(), ...what, visibility: document.visibilityState }]));
    } catch { /* A page that keeps nothing has no record, which the check says. */ }
  };
  Object.assign(window, { kioskRecord: true });
  const address = location.href;
  const [came] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
  let replaced = false;
  try { replaced = sessionStorage.getItem("openskyframe.wall.replacedAt") !== null; } catch { /* As above. */ }
  note({ happened: "document", address, came: came?.type, replaced });
  addEventListener("DOMContentLoaded", () => note({ happened: "read", revision: document.querySelector<HTMLElement>("[data-calendar-revision]")?.dataset.calendarRevision }));
  addEventListener("pagehide", () => note({ happened: "left", address }));
  document.addEventListener("visibilitychange", () => note({ happened: "visibility" }));
  for (const type of pressed) {
    addEventListener(type, ({ target }) => {
      const element = target instanceof Element ? target.closest("a, button, input, select, textarea") ?? target : undefined;
      const name = element?.closest("a, button")?.textContent?.trim().replace(/\s+/g, " ").slice(0, 60);
      note({ happened: type, on: element ? element.localName + (name ? ` "${name}"` : "") : "the page" });
    }, { capture: true });
  }
}

/** Has every page that the window opens from now on record what happens to it, before the page's own scripts can take a press. */
export async function recordPage(page: Page) {
  await page.addInitScript(recordInPage, [recordKey, presses] as [string, string[]]);
  // Given as text: a page's own policy is not Playwright's to bend.
  const inPage = async (expression: string) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("the page did not answer within 10 seconds")), 10_000); });
    try {
      return await Promise.race([page.evaluate(`(() => { if (!("kioskRecord" in window)) throw new Error("the page at " + location.href + " records nothing"); return ${expression}; })()`), late]);
    } finally {
      clearTimeout(timer);
    }
  };
  return {
    /** Forgets what was recorded, and records from here on. */
    async begin() {
      await inPage(`sessionStorage.setItem("${recordKey}", JSON.stringify([{ at: Date.now(), happened: "recording", address: location.href, visibility: document.visibilityState }]))`);
    },
    /** What was recorded since. A page that is just being replaced cannot answer, so it is asked again. */
    async read(): Promise<PageRecord[]> {
      for (let tries = 1; ; tries += 1) {
        try {
          return JSON.parse(String(await inPage(`sessionStorage.getItem("${recordKey}") ?? "[]"`))) as PageRecord[];
        } catch (error) {
          if (tries === 5) throw new Error(`the page's record could not be read: ${error instanceof Error ? error.message : error}`);
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
      }
    },
  };
}

/**
 * What shows that a touch reached the page since the record began, or undefined with nothing that does. The page may
 * have loaded itself again at its own address, any number of times; any press is a touch that reached it, whether or not
 * something came of it, and so is any other way to another page, since the check knows of none.
 */
export function reachedByTouch(record: PageRecord[]) {
  const [start, ...since] = record;
  if (start?.happened !== "recording") return "there is no record of the page from the blank on";
  const pressed = since.filter(({ happened }) => presses.includes(happened));
  const went = since.filter(({ happened, address, came }) => happened === "document" && (came !== "reload" || address !== start.address));
  const told = [
    ...pressed.length ? [`it received ${pressed.map(({ happened, on }) => `${happened} on ${on}`).join(", ")}`] : [],
    ...went.map(({ address, came }) => `it went to ${address} (${came})`),
  ];
  return told.length ? told.join("; ") : undefined;
}

/** The record in one line, each entry with the milliseconds since the first. */
export function toldRecord(record: PageRecord[]) {
  return record.map(({ at, happened, address, came, replaced, revision, on, visibility }) => `${at - record[0]!.at} ms ${[
    [happened, address ?? on].filter(Boolean).join(" "), came, replaced ? "left for by the page itself" : undefined, revision && `revision ${revision}`, visibility,
  ].filter(Boolean).join(", ")}`).join("; ") || "nothing";
}
