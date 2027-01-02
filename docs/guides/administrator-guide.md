# Administrator guide

This guide describes OpenSkyframe 0.1.0. It takes the administrator from an installed server to a working household: claim it, add household profiles, pair the wall displays, decide what they show and may edit, and arrange their layout. It also says where to look when something is wrong.

The [wall display guide](wall-display.md) is for everyone else in the household: what they see and can do at the wall.

Administration shows the version your server runs. Read the guide that came with that version.

Words in **bold** are words you see on the screen. Other terms are those of the [glossary](../../GLOSSARY.md).

## Requirements

OpenSkyframe supports one runtime, Node.js 24.23.0, which the runtime image, the native server package and the packaged client carry, so no Node.js of your own is needed; the server refuses to start on a Node.js outside the range it supports, and running it on any Node.js other than the one carried is not a supported installation.

Before you start, you need:

- a server installed and running, by the Compose path or the native server path. The [README](../../README.md#install-the-native-server-package) has the native server package, and [`compose.yaml`](../../packaging/compose/compose.yaml) says at its top how to install the Compose path;
- the server's HTTPS address on your LAN, and its certificate [trusted](#trust-the-servers-certificate) in every browser that opens it;
- a device with a browser for each wall display, or a machine with the [packaged client](../../README.md#use-the-packaged-client-as-the-wall-display).

Do administration in a browser of your own, not in the browser of a wall display.

## Trust the server's certificate

The server's certificate comes from a certificate authority made for your household, which no browser knows yet. Every browser that opens the server has to trust it: your own, and the one on each wall display. If you gave the server a certificate that your devices trust already, skip this.

1. Find the certificate authority file on the server:
   - on the Compose path, `ca.pem` in the certificate directory, which is `/srv/openskyframe/tls` unless `OPENSKYFRAME_TLS_DIR` in `.env` names another. The `set-up-certificates` step of the installation put it there;
   - on the native server path, `/etc/openskyframe/tls/ca.pem`. `openskyframe-setup` put it there.
2. Copy the file to the device in a way you trust, such as a USB drive. Copy only `ca.pem`, never a `.key` file.
3. Trust it on the device:
   - in Firefox, open Settings, Privacy & Security, Certificates, View Certificates, Authorities, add the file and let it identify websites. [Mozilla's instructions](https://support.mozilla.org/en-US/kb/setting-certificate-authorities-firefox);
   - in another browser, add it to the certificate authorities the browser or the device's system trusts;
   - in the packaged client, choose the file on the client's own setup screen, beside the server's address.

A certificate warning on a wall display means that this step is missing there. Do not click past it.

## Claim the household

A new server belongs to nobody until someone claims it with its one-time setup code. Only a person who can run commands on the server can show the code.

First show the setup code. On the Compose path, as root in the installation directory:

<!-- run by: compose setup-code -->
```sh
docker compose exec openskyframe node src/command.ts setup-code
```

On the native server path, as root:

<!-- run by: native setup-code -->
```sh
openskyframe setup-code
```

Then claim the household:

1. Open the server's address in your browser. It shows **Claim this installation**.
2. Enter the **Setup code**.
3. Choose an **Administrator password** of 15 to 256 characters, and keep it in a password manager.
4. Choose the **Household timezone**. Event times are shown in it, and it decides which date is today.
5. Choose **Create administrator**.

The code stops working once the household is claimed.

Choose the timezone with care: OpenSkyframe 0.1.0 has no page or command that changes it. You can [change the password](#change-the-administrator-password) later, and [reset it on the server](#when-the-password-is-forgotten) if nobody knows it any more.

## Sign in

Open the server's address and enter the administrator password under **Administrator sign-in**. You arrive at **Household administration**, where the rest of this guide begins.

A sign-in ends 24 hours after your last request, and 7 days after you signed in however much you use it. **Sign out** ends it at once. Restarting the server signs every browser out.

### Change the administrator password

1. In Household administration, find **Administrator password**.
2. Type the **Current password**.
3. Type the **New password**, of 15 to 256 characters, and the same again under **New password again**.
4. Choose **Change password**.

The new password counts at once, at sign-in and at every wall display. Every other browser is signed out, and yours stays signed in. Nothing else changes: the wall displays stay paired, and the wall PIN and the recovery key stay as they are.

A backup archive keeps the password the household had when the archive was made, and restoring it brings that password back. So if [backups](#backups-restore-and-updates) are set up, make a new one after a change.

### When the password is forgotten

No page can show or reset it. The person who looks after the server sets a new one there, with the server stopped: [reset a forgotten administrator password](../installation/backup-restore-and-update.md#reset-a-forgotten-administrator-password) has the commands. Everything else in the household stays as it was.

### When sign-in is refused

After five wrong passwords in a row, a refusal period begins: sign-in is refused for one minute, even with the correct password. Each further wrong password after a period has ended starts a longer one, of 2, 4, 8 and then 15 minutes. A correct password outside a refusal period clears the count. A wrong **Current password**, typed to change the password, counts in the same way.

A browser you have signed in from within the last year keeps a count of its own. All other browsers share one. So when the page says **Sign-in is refused for 1 minute in browsers the administrator has not signed in from before.**, sign in from a browser you have used before, or wait.

If someone keeps entering wrong passwords and you have no such browser, restarting the server is not enough, because the shared count fills again. Block everyone else first, then restart the server and sign in.

If the wrong passwords come through a tunnel or a port your router forwards, close that way in. Otherwise, let only your own device reach the server's port. These commands work on both installation paths, as root on the server, where `nft` comes from the `nftables` package. Set `device` to your device's IPv4 address, such as `device=192.168.1.30`, and `port` to the server's port, such as `port=8443`:

<!-- run by: native block-others -->
```sh
nft -f - <<EOF
add table inet openskyframe_block
delete table inet openskyframe_block
table inet openskyframe_block {
  chain incoming {
    type filter hook prerouting priority raw;
    iif lo accept
    ip saddr $device tcp dport $port accept
    tcp dport $port drop
  }
}
EOF
```

If `nft` reports an error, nothing was changed. If your own device cannot reach the server afterwards, correct `device` and run the commands again: they replace the earlier block.

Restart the server, with `docker compose restart openskyframe` in the installation directory on the Compose path, or `systemctl restart openskyframe` on the native server path. Sign in, which makes your browser one that keeps its own count. Then let everyone in again:

<!-- run by: native unblock-others -->
```sh
nft delete table inet openskyframe_block
```

While the block is there, the wall displays cannot reach the server either.

A reboot of the server's machine removes the block and lets everyone reach the server again. If that happens before you have signed in, set `device` and `port` again, run the blocking commands again, and restart the server once more.

## Add household profiles

A household profile is a person that events and chores can be for: a name and a colour. It is not an account, and it grants no access.

1. Under Household administration, open **Household profiles**.
2. Under **Add a profile**, type a **Name** of up to 24 characters and choose a **Colour**.
3. Choose **Add profile**.

A household has at most 12 profiles, each with a name of its own. **Move earlier** and **Move later** change their order, and **Edit** changes a name or colour.

**Delete** first shows how many events, series and changed occurrences the profile is assigned to. Deleting the profile removes it from them, and the events themselves stay. When something else still needs the profile, such as a chore assigned to it, the page says so and does not delete it.

## Decide what wall displays show and may edit

The settings under **Native calendar** hold for every wall display.

**Calendar visibility** has three choices:

- **Full details** shows each event with everything entered for it. A new household starts with this.
- **Busy only** shows when something is on, and nothing about what it is.
- **Hidden** leaves the calendar's events out.

**Allow wall editing** lets anyone at a paired wall display add, change and delete events. It is off in a new household, and it works only together with **Full details**.

Choose **Save calendar settings** to apply both. The wall display's navigation bar then says **Calendar editing permitted** or **Calendar read-only**.

The calendar is edited at a wall display only; administration has no page for events. Leave wall editing off only when the calendar should stay as it is.

Lists, meals and completing chores do not depend on this setting: anyone at a paired wall display can use them.

## Pair a wall display

A device shows the household's calendar only after you approve it. In an ordinary browser on the wall display:

1. Make the browser [trust the server's certificate](#trust-the-servers-certificate).
2. Use a regular browser profile that keeps cookies and site data, not a private window. Turn off password saving in it, as the [README](../../README.md#pair-a-wall-display) describes, so that the browser never offers the administrator password to someone standing at the wall.
3. Open the server's address followed by `/wall`. It shows **Connect this wall display**.
4. Enter the server's HTTPS address as the **Server URL** and choose **Connect display**. The page shows a pairing code.

Then, in your own browser, within 5 minutes:

5. Under **Waiting to pair**, in Household administration's **Wall displays**, compare the codes, and choose **Approve** beside the one that the wall display shows.

Approve no display whose code the wall does not show: anyone who can reach the server can ask to pair. **Check for waiting displays** brings the list up to date. It shows at most 10 displays, and says how many more are waiting. For one that is not listed, type its code under **Pairing code** and choose **Approve display**, which works for any waiting display.

The wall display opens the calendar by itself, and administration lists it by number, such as **Wall display 1**. If administration says **This request approved nothing. That wall display may already be approved, or its code expired or was replaced by a new one.**, or of a typed code **That pairing code is invalid, expired, or already used.**, see what the wall shows now. If it shows the calendar, it is paired. If it shows a code, compare it and approve that one. If it shows **Pairing code expired**, choose **Show a new code** there and approve that one. If it shows **Connect this wall display**, enter the **Server URL** again and choose **Connect display** there for a new code.

At most 5 displays wait at once from one address. One more gets no code, and its page says **Too many wall displays are waiting to pair. Try again in a few minutes.** Approve those of your own displays that wait, or let the codes expire, and choose **Connect display** on it again. Behind a proxy or a tunnel, all displays can share one address.

The packaged client asks for the server's address and `ca.pem` on its own setup screen, and then shows its pairing code by itself. Approve it as in step 5.

To take a display's access away, choose **Revoke** beside it. A display that can reach the server then loses the calendar and goes back to pairing. One that cannot reach the server may show its last calendar, read-only, for up to 24 hours after its last contact.

## The administrator password at a wall display

Anyone at a wall display with wall editing can add events and series, and change or delete a single event or one occurrence of a series. Two things need you, because they change more than one entry at once:

- changing or deleting an entire series, which includes making a single event repeat;
- deleting an entire shared list.

For these the wall display asks for the **Administrator password**. It authorizes that one action, and the page adds: **It does not sign this wall display in.**

After five wrong passwords in a row at one wall display, a refusal period begins there, as long as the ones at sign-in. The page says **Too many wrong passwords were entered at this wall display.** and in how many minutes to try again. Only these actions are refused, only at that display, and the rest of the calendar goes on working.

## Set each display's theme, effects and idle settings

Each wall display has its own settings beside its number under **Wall displays**.

**Theme** is **Light** or **Dark**. **Effects** is **Full** or **Reduced**: reduced makes every surface opaque and stops blur and animation, which suits a slow machine or someone who is disturbed by motion. Choose **Save appearance**. A new display starts light with full effects.

With **Reduced**, a still picture of the calendar takes the place of the moving screensaver, at the same time.

**When idle** says what the display does once nobody touches it:

- **Screensaver, then dark**, which a new display starts with;
- **Screensaver only**;
- **Dark only**.

**Screensaver after** and **Dark after** are minutes since the last touch, from 1 to 1440. A new display starts its screensaver after 10 minutes and goes dark after 360 minutes, which is six hours. When it does both, dark must come later than the screensaver. Choose **Save idle settings**.

A touch brings the calendar back and does nothing else.

In an ordinary browser, dark is a black page and the screen stays powered. A kiosk with the packaged client also switches the screen off, and on again at a touch. When the wall page cannot tell the kiosk that it is dark, as with the server lost, the screen goes off about 2 minutes later. The idle time on the packaged client's own setup screen counts only until the display is paired; from then on, the settings here do.

### Night hours

A display can be dark at night, whatever its other idle settings are. Enter the times under **Night starts** and **Night ends**, such as 10 PM and 6 AM, and choose **Save idle settings**. They are times in the household timezone, by the server's clock; a kiosk whose wall page has fallen silent goes by its own. A new display has no night hours, and leaving both empty means none.

In its night hours:

- no screensaver starts, and one that is running goes dark as they begin;
- the display is dark after 2 minutes without a touch, or sooner if **Dark after** is shorter and in use;
- a touch still brings the calendar back.

When they end, the calendar comes back without a touch, and a kiosk switches its screen on again.

## Arrange the wall layout

Every paired wall display shows the one layout of the household: the calendar in the middle, up to four regions around it that hold widgets, and the navigation bar.

1. Under **Wall layout**, open **Edit the wall layout**.
2. Start from a layout preset if you like: **Right rail**, **Top strip** or **Left agenda**.
3. For each region, choose **Turn on** or **Turn off** and its size, and add, move or remove widgets. Each region shows how many of its units are used.
4. Choose the **Navigation bar position**, then **Move**.
5. Check the drawing under **The wall display with this draft**.
6. Choose **Save wall layout**.

Nothing changes on a wall display until you save. If the draft does not fit, the page lists each problem to fix first. **Restore default** puts the first layout back into the draft.

**Hide widgets** turns calendar-only mode on: every wall display shows the calendar without its regions, and the arrangement is kept. **Show widgets** brings the regions back. Anyone at a paired wall display can do the same from its navigation bar.

## Let the wall layout be changed at a wall display

Without a wall PIN, the layout is changed only in administration. To let someone change it at the wall without giving them your password, set a wall PIN:

1. Under **Wall PIN**, enter 4 to 8 digits.
2. Choose **Set wall PIN**.

Each paired wall display then offers **Edit layout** in its navigation bar. The PIN is typed with each save. It authorizes that one save and opens nothing else.

After five wrong PINs in a row at one wall display, a refusal period begins for the PIN there, and the page says **Too many wrong wall PINs were entered at this wall display.** Wrong PINs and wrong administrator passwords are counted apart.

**Change wall PIN** replaces the PIN. **Remove wall PIN** takes **Edit layout** away again.

## Set up chores

You decide which chores there are; anyone at a paired wall display marks them done.

1. In administration, open **Chores**.
2. Under **Add a chore**, enter a **Title** and, if you like, **Notes**.
3. Under **Assigned to**, choose a household profile, or the household for a shared chore that one completion covers.
4. Choose a **Schedule**: **Once on a date**, **Every day** or **Every week on the weekdays selected**.
5. Choose **Add chore**.

**Edit** changes a chore; a new schedule or assignment applies from tomorrow. **Archive** retires a chore for good and keeps its history: an archived chore cannot be edited or brought back.

**Overdue chores** lists what nobody completed by its date, and lets you skip what no longer needs doing. **Chore history** shows each month, and undoes a skip.

## Backups, restore and updates

Set up backups before you rely on the household's data. They are off in a new household, and an update cannot start without them.

1. Under **Backups**, choose **Set up backups**. The next page shows the recovery key, once.
2. Save the recovery key off the server.
3. Type it back under **Type the recovery key** and choose **Confirm recovery key**.

Backups are on only after step 3. If you stop earlier, nothing is stored and no backup is ever written. Administration then still says **Backups are not set up.**

All of it is described in one place, [Backups, restore, updates and recovery](../installation/backup-restore-and-update.md):

- [set up backups and keep the recovery key](../installation/backup-restore-and-update.md#set-up-backups-and-keep-the-recovery-key);
- [choose where backup archives go](../installation/backup-restore-and-update.md#where-backup-archives-go);
- [restore onto a fresh server](../installation/backup-restore-and-update.md#restore-onto-a-fresh-server);
- [reset a forgotten administrator password](../installation/backup-restore-and-update.md#reset-a-forgotten-administrator-password);
- [update](../installation/backup-restore-and-update.md#update), and [finish or roll back an unfinished update](../installation/backup-restore-and-update.md#finish-or-roll-back-an-unfinished-update).

An update that has completed cannot be undone in place. A new version can change the household database, as the one that brought night hours did, and an earlier version does not open a database that a later one has changed. To go back:

1. [Copy the `pre-update` archive off the server](../installation/backup-restore-and-update.md#copy-a-backup-archive-off-the-server) first. Unless you chose another backup destination, it is only on that server's disk, and only the three newest `on-demand` and `pre-update` archives are kept.
2. Keep the old server, with its data, until the restore has worked.
3. Restore the archive onto a fresh server with the earlier version. What the household entered since the update is not in it.

After a restore onto a fresh server, access has to be given again:

- The fresh server has a certificate authority of its own. [Trust its certificate](#trust-the-servers-certificate) in your browser and on every wall display, the packaged clients included.
- Every browser signs in again, with the administrator password the household had when the archive was made. If that is an old one, change it again.
- Each wall display is paired again. Its theme, effects and idle settings are set again, and its profile filter, which is chosen at the display, hides nobody until it is chosen again.
- Each integration needs fresh authorization. A backup archive carries no live credentials, and not the key of the integration secret store.

## Diagnostics, logs and the version

**OpenSkyframe version:** in Household administration says what your server runs. **About OpenSkyframe** adds the licence, the notices and where to get the source of that version.

**Diagnostics** shows what the installation is running and has been doing: its versions, its backups, its last update and restore, and how many wall displays are paired. Choose **Download the diagnostics report** to attach it to a request for help. It holds no household content and no secret. When the server does not start, print the same report [from the server's shell](../installation/backup-restore-and-update.md#read-the-diagnostics-report).

The server also writes a log. On the Compose path, as root in the installation directory:

<!-- run by: compose server-log -->
```sh
docker compose logs openskyframe
```

On the native server path, as root:

<!-- run by: native server-log -->
```sh
journalctl --unit openskyframe.service
```

The server's log holds the time, in UTC, and the outcome of each start, stop and migration, and of each backup the server writes by itself or when you ask for one in administration, with a reason when something failed. It holds each request that failed (at most twenty in each counted minute), with its path, or `not-served` for an address the server does not have, and usually the kind of error. It holds the outcome of each recovery key check and of each time you confirm the backup destination too, and it notes a widget that could not be shown and a browser the server could not remember as one you signed in from. Node.js adds a warning about an experimental feature at each start, which needs nothing from you.

Two things are not in it:

- The restore, password reset and update commands, with the backup taken before an update, write their lines to the terminal you run them in. Copy those lines if you need them. **Diagnostics** keeps how the last update ended and when the household was last restored.
- On the Compose path, the log belongs to the server's container. A restart keeps it. An update, a rollback or a changed setting in `.env` makes a new container, and the earlier lines are gone.

Neither the log nor those lines ever hold event content, the names of household profiles, passwords, the wall PIN, pairing or setup codes, recovery keys or tokens.

To ask whether the server is working, [read its health reply](../installation/backup-restore-and-update.md#read-the-health-reply).
