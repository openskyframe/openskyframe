// Remembers the server address a wall display last showed the calendar from, so that the connect page can offer it;
// and connects at once with the address the packaged client's setup screen handed over, on that first page and, for
// the rest of the browser session, whenever the wall display is back at its connect page. Browser source (ADR-0013).
import { connectHandoverParameter, wallPairingPath } from "./wall-addresses.ts";

const serverAddressKey = "openskyframe.serverUrl";
/** The address handed over in this browser session, kept in session storage. */
const handedOverAddressKey = "openskyframe.handedOverAddress";
/** Kept in session storage from a connect form submitted by itself until the next wall page runs. */
const connectSubmittedKey = "openskyframe.connectSubmitted";

export type ServerAddressPage = {
  /** The address this page was opened from. */
  origin: string;
  showsMonthView: boolean;
  /** The connect page's server address field. Other pages have none. */
  addressField: { value: string } | null;
  /** The wall display's storage. Throws in a browser that blocks storage. */
  storage(): {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
  };
};

export function rememberServerAddress({ origin, showsMonthView, addressField, storage }: ServerAddressPage) {
  try {
    if (showsMonthView) storage().setItem(serverAddressKey, origin);
    if (addressField && storage().getItem(serverAddressKey) === origin) addressField.value = origin;
  } catch {
    // A browser that blocks local storage can still use the pairing cookie.
  }
}

type SessionStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

export type HandoverPage = {
  /** The address this page was opened from. */
  origin: string;
  /** The path of the page's address. */
  path: string;
  /** The fragment of the page's address, with its "#", or "" when it has none. */
  fragment: string;
  /** The connect page's server address field. Other pages have none. */
  addressField: { value: string } | null;
  /** The page is the one of a wall display whose pairing code expired. Its form needs no address. */
  codeExpired: boolean;
  /** Submits the form of the connect page, or of the page of an expired code, from the page itself. */
  submit(): void;
  /** The storage of this browser session, which ends when the wall display's window closes. Throws in a browser that blocks storage. */
  session(): SessionStorage;
};

/**
 * On a wall page opened with a handed-over server address that is exactly the address the page was opened from,
 * remembers that address for the browser session; on the connect page, enters it and submits the form, as the
 * household would. The packaged client's setup screen hands it over once the household has entered, tested and saved
 * it there (ADR-0011).
 *
 * Later in the same browser session, when a pairing code expired or the display pairing was revoked and the wall
 * display is back at its connect page or at the page of an expired code, at the wall display's own address, that page
 * asks for a new code in the same way, so that one is shown without a press or the address being entered again, as long as it
 * is still exactly the address the page was opened from. It does so once: a connect page shown again straight after
 * a form submitted by itself, as when the browser keeps no cookie, waits for the household. Any other connect page
 * waits for the address.
 */
export function connectHandedOverAddress({ origin, path, fragment, addressField, codeExpired, submit, session }: HandoverPage) {
  const handedOver = new URLSearchParams(fragment.slice(1)).get(connectHandoverParameter) === origin;
  let remembered = false;
  let submittedJustBefore = false;
  try {
    const storage = session();
    submittedJustBefore = storage.getItem(connectSubmittedKey) !== null;
    storage.removeItem(connectSubmittedKey);
    if (handedOver) storage.setItem(handedOverAddressKey, origin);
    else remembered = storage.getItem(handedOverAddressKey) === origin;
  } catch {
    // A browser that blocks session storage connects with an address handed over to this page only.
  }
  if (!addressField && !codeExpired) return;
  if (!handedOver && !(remembered && path === wallPairingPath && !submittedJustBefore)) return;
  try {
    session().setItem(connectSubmittedKey, "1");
  } catch {
    // Nothing is kept: no page connects by itself without an address handed over to it.
  }
  if (addressField) addressField.value = origin;
  submit();
}
