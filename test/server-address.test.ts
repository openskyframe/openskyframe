import assert from "node:assert/strict";
import { test } from "node:test";
import { rememberServerAddress } from "../src/browser/server-address.ts";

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
