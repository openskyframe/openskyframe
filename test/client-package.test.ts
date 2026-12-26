// The packaged client's .deb as its build describes it: the version Debian orders it by and what it depends on. The
// pinned Node runtime it carries is checked as the server package's is (test/server-package.test.ts). CI builds the
// package itself, installs it in Debian 13 and runs the install check with it as the wall display.
import assert from "node:assert/strict";
import { test } from "node:test";
import { clientControl } from "../packaging/client-package.ts";
import { nodeArchiveName } from "../packaging/server-package.ts";

test("the client package carries the release's version as Debian orders it, depends on Debian's Firefox ESR, certutil and what the kiosk session runs, the tools that blank the display after idle, and names the pinned Node's archive for its architecture", () => {
  assert.match(clientControl("0.1.0-dev", "arm64", 120_000), /^Version: 0\.1\.0~dev\nArchitecture: arm64\n/m);
  assert.match(clientControl("1.4.2-rc.1", "amd64", 120_000), /^Version: 1\.4\.2~rc\.1$/m);
  assert.match(clientControl("0.1.0-dev", "amd64", 120_000), /^Depends: firefox-esr, libnss3-tools, adduser, labwc, squeekboard, swayidle, wlopm, wlrctl, libpam-systemd, dbus-user-session$/m);
  assert.equal(nodeArchiveName("24.23.0", "arm64"), "node-v24.23.0-linux-arm64.tar.xz");
  assert.equal(nodeArchiveName("24.23.0", "amd64"), "node-v24.23.0-linux-x64.tar.xz");
});
