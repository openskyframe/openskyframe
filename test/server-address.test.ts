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

/** The connect page as the wall page's script sees it, opened at an address whose fragment is `fragment`. */
function connectPage(fragment: string, { origin = address, hasAddressField = true } = {}) {
  const addressField = hasAddressField ? { value: "" } : null;
  const submitted: string[] = [];
  connectHandedOverAddress({ origin, fragment, addressField, submit: () => submitted.push(addressField?.value ?? "") });
  return { addressField, submitted };
}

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
