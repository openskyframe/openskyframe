// How long the wall display's connection behaviour waits, each value named once.
// Browser source (ADR-0013). Part of the connection module (wall-connection.ts).
import { longestReplacement } from "./last-touch.ts";

/**
 * How long the server has to answer a request in full before the wall display counts it as unreachable. A page the wall
 * display opens is waited for longer while it keeps arriving: there it is the longest the server may send nothing.
 */
export const serverAnswerTimeout = 4000;

/**
 * How long the server lets a password check wait for its turn before it answers that another password is being checked.
 * The server's own limit, named here because the wall display has to wait for at least as long.
 */
export const passwordWaitLimit = 10_000;

/**
 * How long the server has to begin its answer to a post that can carry a password or a wall PIN: the check may wait for
 * its turn, and what follows has the time that any answer has.
 */
export const passwordAnswerTimeout = passwordWaitLimit + serverAnswerTimeout;

/** How long after a form with a draft was sent the page says that it waits for the server: a quick answer shows nothing. */
export const postWaitShownAfter = 1000;

/** How long after a snapshot request has its outcome a live wall page asks again. */
export const refreshInterval = 15_000;

/**
 * How soon the wall display asks again while it is waiting for something to come back: the server, on the
 * disconnected calendar page, or the connection or the permission a form needs before it can be sent.
 */
export const retryInterval = 3000;

/** The longest between two looks at whether the kept snapshot may still be shown. Its 24 hours end at a look of their own. */
export const longestWaitBetweenExpiryChecks = 60_000;

/**
 * How long the browser has to leave a page that was held while the display was idle, before the page asks the server
 * again; and how long after a press the page the household pressed for is waited for before a check can replace the page.
 */
export const longestDeparture = 30_000;

/**
 * How often, and how many times, a page looks whether what its checks wait for has come, before it stops standing there as
 * current: two minutes, for the lock on what the display keeps, or for the service worker. A service worker that was being
 * replaced has held the lock for a minute (#538). The looks are counted and not the time, since nothing comes to a display
 * that sleeps.
 */
export const longestWaitForChecks = { between: 15_000, times: 8 } as const;

/** How long after it says that the calendar is not shown, and after each try, a calendar view tries to open it again (calendar-fallback.ts). */
export const calendarRetryInterval = 60_000;

/**
 * How long the server has to answer such a try in full. It is a whole page, so longer than any other request has. A page
 * that takes longer than this to come would count as opened by somebody, and keep the display from going dark.
 */
export const calendarRetryAnswerTimeout = longestReplacement;

/** These, as the page that says that the calendar is not shown is given them. */
export const calendarRetryTimes = { longestDeparture, retryInterval: calendarRetryInterval, answerTimeout: calendarRetryAnswerTimeout };
