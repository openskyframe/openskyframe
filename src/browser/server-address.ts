// Remembers the server address a wall display last showed the calendar from, so that the connect page can offer it.
// Browser source (ADR-0013).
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
