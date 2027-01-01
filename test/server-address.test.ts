import assert from "node:assert/strict";
import { test } from "node:test";
import { wallHandoverUrl } from "../src/browser/wall-addresses.ts";
import { connectHandedOverAddress, rememberServerAddress } from "../src/browser/server-address.ts";

const address = "https://192.168.50.20:8443";

function wallDisplayStorage() {
  const stored = new Map<string, string>();
  return {
    stored,
    storage: () => ({
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => { stored.set(key, value); },
    }),
  };
}

test("opening the month view records the server address the wall display used", () => {
  const { stored, storage } = wallDisplayStorage();

  rememberServerAddress({ origin: address, showsMonthView: true, addressField: null, storage });

  assert.deepEqual([...stored], [["openskyframe.serverUrl", address]]);
});

test("a page that is not the month view records no server address", () => {
  const { stored, storage } = wallDisplayStorage();

  rememberServerAddress({ origin: address, showsMonthView: false, addressField: { value: "" }, storage });

  assert.deepEqual([...stored], []);
});

test("the connect page offers the server address recorded for the address it was opened from", () => {
  const { storage } = wallDisplayStorage();
  rememberServerAddress({ origin: address, showsMonthView: true, addressField: null, storage });
  const addressField = { value: "" };

  rememberServerAddress({ origin: address, showsMonthView: false, addressField, storage });

  assert.equal(addressField.value, address);
});

test("the connect page offers nothing when the server address was recorded for another address", () => {
  const { storage } = wallDisplayStorage();
  rememberServerAddress({ origin: "https://192.168.50.21:8443", showsMonthView: true, addressField: null, storage });
  const addressField = { value: "" };

  rememberServerAddress({ origin: address, showsMonthView: false, addressField, storage });

  assert.equal(addressField.value, "");
});

test("a wall display whose browser blocks storage opens the month view and the connect page without failing", () => {
  const storage = () => { throw new DOMException("The operation is insecure.", "SecurityError"); };
  const addressField = { value: "" };

  rememberServerAddress({ origin: address, showsMonthView: true, addressField: null, storage });
  rememberServerAddress({ origin: address, showsMonthView: false, addressField, storage });

  assert.equal(addressField.value, "");
});

/** The storage of one browser session, shared by the pages of the wall display opened in it. */
function browserSession() {
  const stored = new Map<string, string>();
  return {
    stored,
    session: () => ({
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => { stored.set(key, value); },
      removeItem: (key: string) => { stored.delete(key); },
    }),
  };
}

type Session = ReturnType<typeof browserSession>["session"];

/**
 * A wall page as the wall page's script sees it, opened at `path` with the fragment `fragment`, in a browser session:
 * the connect page unless it has no address field.
 */
function connectPage(fragment: string, { origin = address, hasAddressField = true, codeExpired = false, path = "/wall", session = browserSession().session as Session } = {}) {
  const addressField = hasAddressField ? { value: "" } : null;
  const submitted: string[] = [];
  connectHandedOverAddress({ origin, path, fragment, addressField, codeExpired, submit: () => submitted.push(addressField?.value ?? ""), session });
  return { addressField, submitted };
}

const handedOver = () => new URL(wallHandoverUrl(address)).hash;

test("the connect page opened with the server address the packaged client's setup screen handed over connects with it at once", () => {
  const { hash } = new URL(wallHandoverUrl(address));

  const { addressField, submitted } = connectPage(hash);

  assert.equal(addressField?.value, address);
  assert.deepEqual(submitted, [address]);
});

test("the connect page opened by itself waits for the server address to be entered", () => {
  for (const fragment of ["", "#", "#month=2027-06"]) {
    const { addressField, submitted } = connectPage(fragment);

    assert.equal(addressField?.value, "", fragment);
    assert.deepEqual(submitted, [], fragment);
  }
});

test("the connect page does not connect with a handed-over address that is not the address it was opened from", () => {
  for (const other of ["https://192.168.50.21:8443", address + "/", address + "/wall", "http://192.168.50.20:8443", ""]) {
    const { addressField, submitted } = connectPage("#" + new URLSearchParams({ connect: other }));

    assert.equal(addressField?.value, "", other);
    assert.deepEqual(submitted, [], other);
  }
});

test("a wall page without the connect form ignores a handed-over address", () => {
  const { submitted } = connectPage(new URL(wallHandoverUrl(address)).hash, { hasAddressField: false });

  assert.deepEqual(submitted, []);
});

test("once an address was handed over, the connect page shown again in the same browser session, after a pairing code expired or the pairing was revoked, connects with it at once", () => {
  const { session } = browserSession();
  connectPage(handedOver(), { session });
  // The pairing code page, then the connect page again when the code expired.
  connectPage("", { hasAddressField: false, session });

  const { addressField, submitted } = connectPage("", { session });

  assert.equal(addressField?.value, address);
  assert.deepEqual(submitted, [address]);
});

test("an address handed over to a page without the connect form, such as the calendar of a paired wall display, is remembered for the connect page later in the browser session", () => {
  const { session } = browserSession();
  connectPage(handedOver(), { hasAddressField: false, path: "/wall/calendar", session });
  // The calendar again, then the connect page when the display pairing was revoked.
  connectPage("", { hasAddressField: false, path: "/wall/calendar", session });

  const { submitted } = connectPage("", { session });

  assert.deepEqual(submitted, [address]);
});

test("a remembered address is used only by a connect page at the wall display's own address that is exactly the remembered address", () => {
  const { session, stored } = browserSession();
  connectPage(handedOver(), { hasAddressField: false, session });
  connectPage("", { hasAddressField: false, session });

  for (const origin of ["https://192.168.50.21:8443", "http://192.168.50.20:8443", "https://192.168.50.20:8444"]) {
    const { addressField, submitted } = connectPage("", { origin, session });
    assert.equal(addressField?.value, "", origin);
    assert.deepEqual(submitted, [], origin);
  }
  // The connect page that answers a connect request the server refused, at the connect form's own address.
  assert.deepEqual(connectPage("", { path: "/wall/connect", session }).submitted, []);
  assert.equal(stored.get("openskyframe.handedOverAddress"), address);
});

test("a handed-over address that is not the address the page was opened from is neither used nor remembered", () => {
  const { session, stored } = browserSession();
  connectPage("#" + new URLSearchParams({ connect: "https://192.168.50.21:8443" }), { session });

  assert.deepEqual(connectPage("", { session }).submitted, []);
  assert.equal(stored.has("openskyframe.handedOverAddress"), false);
});

test("without an address handed over in the browser session, the connect page waits for the address however often it is shown", () => {
  const { session } = browserSession();
  for (let shown = 0; shown < 3; shown++) assert.deepEqual(connectPage("", { session }).submitted, []);
});

test("the connect page shown again straight after it connected by itself with the remembered address waits for the household, and connects by itself again after another page", () => {
  const { session } = browserSession();
  connectPage(handedOver(), { hasAddressField: false, session });
  assert.deepEqual(connectPage("", { session }).submitted, [address]);

  // The server answered the connect request with the connect page again, as when the browser keeps no cookie.
  const bounced = connectPage("", { session });
  assert.equal(bounced.addressField?.value, "");
  assert.deepEqual(bounced.submitted, []);

  // The connect page shown again later, after the household connected and the pairing code page was shown.
  connectPage("", { hasAddressField: false, session });
  assert.deepEqual(connectPage("", { session }).submitted, [address]);
});

test("in a browser that blocks session storage, the connect page connects with an address handed over to it and waits for the address otherwise", () => {
  const session = () => { throw new DOMException("The operation is insecure.", "SecurityError"); };

  assert.deepEqual(connectPage(handedOver(), { session }).submitted, [address]);
  assert.deepEqual(connectPage("", { session }).submitted, []);
});

test("the page of an expired pairing code asks for a new one by itself after an address was handed over, once in a row, and waits for a press in any other browser (#310)", () => {
  const expiredCodePage = { hasAddressField: false, codeExpired: true };
  assert.equal(connectPage("", expiredCodePage).submitted.length, 0);
  assert.equal(connectPage(handedOver(), expiredCodePage).submitted.length, 1);

  const { session } = browserSession();
  connectPage(handedOver(), { session });
  connectPage("", { hasAddressField: false, session });
  assert.equal(connectPage("", { ...expiredCodePage, session }).submitted.length, 1);
  assert.equal(connectPage("", { ...expiredCodePage, session }).submitted.length, 0);
  // Refused a code while too many wait: that page is at the address of the request, and waits for the household.
  assert.equal(connectPage("", { ...expiredCodePage, path: "/wall/pairing-code", session }).submitted.length, 0);
});
