// What a log says of an error: its kind and never its message, which can quote what the program was working on, such as
// the piece of a file that is not JSON or the address that is no URL.

/** A code or a class as Node, the operating system and the source write them. An error can carry any text as either. */
const named = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/**
 * An error's kind: its code, such as `ENOENT`, with SQLite's number for it (`ERR_SQLITE_ERROR/5`), the exit status or
 * the signal of a program that failed, or its class.
 */
export function errorName(error: unknown): string {
  if (typeof error !== "object" || error === null) return "no-error-object";
  const { code, errcode, signal } = error as { code?: unknown; errcode?: unknown; signal?: unknown };
  if (typeof code === "string" && named.test(code)) return Number.isInteger(errcode) ? `${code}/${String(errcode)}` : code;
  if (Number.isInteger(code)) return `exit-status-${String(code)}`;
  if (typeof signal === "string" && named.test(signal)) return signal;
  const name: unknown = (error as { constructor?: { name?: unknown } }).constructor?.name;
  return typeof name === "string" && named.test(name) ? name : "Error";
}

const errorsOfTheLanguage: readonly unknown[] = [TypeError, SyntaxError, RangeError, ReferenceError, EvalError, URIError, AggregateError];

/**
 * What a program says of an error that stopped it: the text of an error the source throws in its own words, such as
 * which setting to set, and the kind of any other. An error of the source's own is an `Error`, or a class of it, with no
 * code or exit status; `test/source-contract.test.ts` lists every value such a text is made with.
 */
export function ownWords(error: unknown): string | undefined {
  if (!(error instanceof Error) || errorsOfTheLanguage.includes(error.constructor)) return undefined;
  return "code" in error || "status" in error || "signal" in error ? undefined : error.message;
}

/** A line of an error's stack that names a place in the source or in Node, and nothing else. */
const place = /^ {4}at (?:(?:async |new )*[\w$.<># ]+(?: \[as [\w$]+\])? \()?(?:async )?(?:file:\/\/|node:)[^\s()]+:\d+:\d+\)?$/;

/** Where in the source an error was made. Its text, which the stack begins with and which can hold any line, is left out. */
function places(error: unknown) {
  if (!(error instanceof Error) || typeof error.stack !== "string") return [];
  const after = error.stack.indexOf(error.message) + error.message.length;
  return error.stack.slice(after).split("\n").filter((line) => place.test(line));
}

/**
 * Has a program that ends by an error nobody caught write the kind of error and its place in the source, and exit with
 * status 1 as Node has it do. Node itself would write the error's text and everything the error carries.
 */
export function reportCrashes(program: string) {
  process.on("uncaughtException", (error: unknown) => {
    console.error([`${program} stopped unexpectedly: ${errorName(error)}`, ...places(error)].join("\n"));
    process.exit(1);
  });
}
