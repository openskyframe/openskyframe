// What a log says of an error: its kind and never its message, which can quote what the program was working on, such as
// the piece of a file that is not JSON or the address that is no URL.

/** A code or a class as Node, the operating system and the source write them. An error can carry any text as either. */
const named = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/** How many causes are named, each the cause of the one before it. */
const causesNamed = 3;

function kind(error: unknown): string {
  if (typeof error !== "object" || error === null) return "no-error-object";
  // Its code is a number of the standard's table, and the errors that have one have the table's name.
  if (error instanceof DOMException) return error.code !== 0 && named.test(error.name) ? error.name : "DOMException";
  const { code, errcode, signal } = error as { code?: unknown; errcode?: unknown; signal?: unknown };
  if (typeof code === "string" && named.test(code)) return Number.isInteger(errcode) ? `${code}/${String(errcode)}` : code;
  // Only a program that failed has a signal too, or null in its place.
  if (Number.isInteger(code) && "signal" in error) return `exit-status-${String(code)}`;
  if (typeof signal === "string" && named.test(signal)) return signal;
  const name: unknown = (error as { constructor?: { name?: unknown } }).constructor?.name;
  return typeof name === "string" && named.test(name) ? name : "Error";
}

/**
 * An error's kind: its code, such as `ENOENT`, with SQLite's number for it (`ERR_SQLITE_ERROR/5`), the exit status or
 * the signal of a program that failed, or its class; and after a colon the kind of what caused it, when it says.
 */
export function errorName(error: unknown): string {
  try {
    const kinds = [kind(error)];
    let of = error;
    while (kinds.length <= causesNamed && of instanceof Error && of.cause !== undefined) {
      of = of.cause;
      kinds.push(kind(of));
    }
    return kinds.join(":");
  } catch {
    // An error can be made so that reading it throws.
    return "unnamed-error";
  }
}

/**
 * What a program says of an error that stopped it, when the source threw it in its own words, such as which setting to
 * set: its text, with the kind of what caused it. Only a plain `Error` with no code is taken at its word, since
 * `test/source-contract.test.ts` lists every value that the text of one is made with. Of any other there is only its kind.
 */
export function ownWords(error: unknown): string | undefined {
  if (!(error instanceof Error) || error.constructor !== Error || "code" in error || "status" in error || "signal" in error) return undefined;
  return error.cause === undefined ? error.message : `${error.message.replace(/\.$/, "")} (${errorName(error.cause)}).`;
}

/** A line of an error's stack that names a place in the source or in Node, and nothing else. */
const place = /^ {4}at (?:(?:async |new )*[\w$.<># ]+(?: \[as [\w$]+\])? \()?(?:async )?(?:file:\/\/|node:)[^\s()]+:\d+:\d+\)?$/;

/** Where in the source an error was made. Its text, which the stack begins with and which can hold any line, is left out. */
function places(error: unknown) {
  if (!(error instanceof Error)) return [];
  const { stack, message } = error as { stack?: unknown; message?: unknown };
  if (typeof stack !== "string" || typeof message !== "string") return [];
  return stack.slice(stack.indexOf(message) + message.length).split("\n").filter((line) => place.test(line));
}

/**
 * Has a program that ends by an error nobody caught write the kind of error and its place in the source, and exit with
 * status 1 as Node has it do. Node itself would write the error's text and everything the error carries.
 */
export function reportCrashes(program: string) {
  process.on("uncaughtException", (error: unknown) => {
    try {
      console.error(`${program} stopped unexpectedly: ${errorName(error)}`);
      for (const line of places(error)) console.error(line);
    } finally {
      // Whatever became of the lines: an error thrown here would have Node write both errors in full.
      process.exit(1);
    }
  });
}
