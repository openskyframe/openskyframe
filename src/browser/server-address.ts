// Remembers the server address a wall display last showed the calendar from, so that the connect page can offer it;
// and connects at once with the address the packaged client's setup screen handed over. Browser source (ADR-0013).
import { connectHandoverParameter } from "./wall-addresses.ts";

const serverAddressKey = "openskyframe.serverUrl";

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

export type HandoverPage = {
  /** The address this page was opened from. */
  origin: string;
  /** The fragment of the page's address, with its "#", or "" when it has none. */
  fragment: string;
  /** The connect page's server address field. Other pages have none. */
  addressField: { value: string } | null;
  /** Submits the connect page's form from the page itself. */
  submit(): void;
};

/**
 * On the connect page opened with a handed-over server address that is exactly the address the page was opened from,
 * enters that address and submits the form, as the household would. The packaged client's setup screen hands it over
 * once the household has entered, tested and saved it there (ADR-0011). Any other connect page waits for the address.
 */
export function connectHandedOverAddress({ origin, fragment, addressField, submit }: HandoverPage) {
  if (!addressField) return;
  if (new URLSearchParams(fragment.slice(1)).get(connectHandoverParameter) !== origin) return;
  addressField.value = origin;
  submit();
}
