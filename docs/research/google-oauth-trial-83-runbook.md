# Google OAuth trial runbook (#83)

This runbook is for the owner. It goes step by step through the trial of spec #83: can a server on a private LAN be authorized for Google Calendar, and keep that authorization, with no public address and no domain owned by the **Household**? Steps marked **owner** need the owner's Google accounts. Steps marked **agent** can be prepared or done by an agent alone. After each step, copy what it asks for into the [evidence record](google-oauth-trial-83-evidence.md), in the row it names.

The trial script and the one-time helper were built by #150. They are in [`google-oauth-trial-83-script/`](google-oauth-trial-83-script/): `trial.ts` runs on the server, `helper.ts` on the administrator's computer. Both need Node 22.18 or later and nothing else: no `npm install`. On the server, run each command from that folder as `node trial.ts <command>`; `node trial.ts help` lists them. Each command prints lines headed with its name in brackets, such as `[refresh]`: the step, the HTTP status and the shape of the reply. Those lines are what to copy into the record. They never hold a token, the client secret or calendar content, except the authorization address that `authorize` prints for the browser, which holds the client identifier and is not to be copied.

Before the owner's session, an agent runs the script end to end against a local stand-in for Google:

```sh
node --test docs/research/google-oauth-trial-83-script/stand-in-check.ts
```

The script keeps its private files in one folder that only its owner can read, outside the repository: `~/.config/openskyframe-google-trial/`, or the folder `OPENSKYFRAME_TRIAL_DIR` names. It refuses a folder inside the repository's working tree. The folder holds `settings.json` (the client identifier and secret), `token.json` (the grant), `testing-token.json` (step 13.1, if kept), and `exchanges/`, the raw replies of the calendar commands and probes, kept for redaction in step 16 and never copied as they are. Delete the folder when the trial ends, unless the owner chooses to keep the grant (row D7).

## Never write down

These never go into the evidence record, a recording, a commit, a ticket, a comment or a chat with an agent:

- any token: an access token, a refresh token, an authorization code, a PKCE verifier, or a redirected address. A redirected address holds the code, so paste it into the trial script only.
- the client secret, and the client identifier.
- the address of either Google account, and any person's name.
- calendar names, event titles, descriptions, guests and locations.
- the server's address and the names of machines on the LAN. Write "a private IPv4 address" or "a `.local` name" instead.

Write instead: the step, what was sent in outline, the HTTP status, the shape of the reply (field names, error reason), and the date and time in UTC. A redacted recording keeps the structure and the field names, and replaces every identifier, address, name, title and description with a placeholder.

## Time box and stop rule

- **Effort:** two working days in total, owner and agent together. **Elapsed:** one more check eight days or more after the consent recorded in row A7.
- **Day 1:** candidate 1, the pasted address. If it has not authorized by the end of day 1, move to candidate 2.
- **Day 2:** candidate 2, the one-time helper. If neither candidate has authorized by the end of day 2, **stop**. Fill in rows D2 and D3 with the failure (which candidate failed at which step) and the options left: the household-domain fallback below, which needs a PRD change, or reopening the scope of Google sync.
- Do not spend time on the routes Google's documentation closes (a Web application client redirecting to the server, the device flow, the out-of-band flow, push notifications). The one exception is the single refusal attempt in step 7.
- Sync work (#84) may start once rows A1, A5 and A7 are observed, before the eight-day check.

**Household-domain fallback, to describe and not run:** a Web application client whose redirect address is a name under a domain the household owns, resolving to the server's private address. It needs no inbound access, but it needs a domain, which the PRD says a household must not be required to have.

## The two candidate flows, in order

Both use one **Desktop app** OAuth client, the authorization code flow with PKCE (`S256`) and a `state` value, and a redirect to a loopback address (`http://127.0.0.1:<port>`) on the **Administrator**'s own computer. A Desktop app client registers no redirect address in the console: Google accepts a loopback IP address on any port.

1. **Loopback redirect, address pasted to the server.** Try this first. Nothing listens on the loopback port. After consent, the browser shows a "can't connect" page. The administrator copies the whole address from the browser's address bar and pastes it into the trial script on the server. The script checks `state` and exchanges the code with the verifier it kept.
2. **Loopback redirect, one-time desktop helper.** Try this only if candidate 1 fails, or if the owner judges it too awkward for a household. It is the same client and the same flow. A small helper on the administrator's computer listens on the loopback port and passes the code to the server. The helper never holds a token.

## Step 1. Prepare the accounts (owner)

- **Account A**, the account to connect. Record in row S1 whether it is a consumer account or a Workspace account. A Workspace administrator can restrict third-party access.
- **Account B**, a second account, used only to share calendars with account A.
- Copy nothing about either account except its kind.

## Step 2. Prepare the four calendars (owner)

In Google Calendar:

1. In account A, create a calendar that A owns: the **owned** calendar.
2. In account B, create three calendars and share each with account A, under **Settings and sharing → Share with specific people**:
   - the **writable** calendar: "Make changes to events";
   - the **read-only** calendar: "See all event details";
   - the **free/busy** calendar: "See only free/busy (hide details)".
3. Accept each share in account A, so that all four appear in A's calendar list.
4. On each of the four, create one single timed event and one daily repeating timed event, with titles that say nothing about the household (for example "Trial single" and "Trial series").

→ Row S4: the four calendars exist and appear in A's calendar list, each with its intended sharing level, and the date.

## Step 3. Create the Google Cloud project (owner)

1. Sign in to the Google Cloud console as account A. Create a **new project** used for nothing else. A neutral name such as "openskyframe-trial" is enough.
2. If the console offers a **Personal mode** project type, do not choose it, but read what it says. Copy into row S2 whether it was offered and what it said about token lifetime, verification and warnings. Google documents that a Personal mode project is bound to one user for good and can never become External, so choosing it would end the trial's External path in that project.

→ Row S1: the project was created as an External-capable project, and the date.

## Step 4. Enable the Calendar API (owner)

**APIs & Services → Library → Google Calendar API → Enable.**

## Step 5. Configure the consent screen (owner)

Under **Google Auth platform** (click **Get started** if the console says it is not configured yet):

1. **Branding:** app name "OpenSkyframe trial". The user support email and the developer contact email are account A's, and they are not copied anywhere. Leave the logo empty: a logo needs brand verification. Leave the home page and the privacy policy empty.
2. **Audience → User type:** **External.**
3. **Audience → Publishing status:** leave it in **Testing.**
4. **Audience → Test users → Add users:** add account A.
5. **Data Access → Add or remove scopes:** add exactly these two:
   - `https://www.googleapis.com/auth/calendar.calendarlist.readonly` ("See the list of Google calendars you're subscribed to")
   - `https://www.googleapis.com/auth/calendar.events` ("View and edit events on all your calendars")

   The console sorts the scopes it has added into non-sensitive, sensitive ("Your sensitive scopes") and restricted ("Your restricted scopes"). Note which section each scope is in. Find `https://www.googleapis.com/auth/calendar` in the picker and note its section too, without adding it.

→ Row S1: each setting chosen (user type, publishing status, one test user).
→ Row S2: the section each Calendar scope was shown in.

## Step 6. Create the Desktop app client (owner)

1. **Google Auth platform → Clients → Create client.** Application type: **Desktop app.** Name: "OpenSkyframe trial desktop".
2. On the server, run `node trial.ts setup` and paste the client identifier, then the client secret, when it asks. The secret is not shown as it is typed. They go straight into the private settings file, outside the repository. Do not save them anywhere else. The loopback redirect port is 8765 and the helper's hand-off port is 8766; to use others, add `--redirect-port <port>` or `--handoff-port <port>`.

→ Row S5: the identifier and secret are kept outside the repository and appear in no file under it and in no ticket.

## Step 7. Record the console's refusal of a LAN redirect (owner)

1. **Create client**, application type **Web application.**
2. Under **Authorized redirect URIs**, add `http://<the server's private IPv4 address>:<port>/callback` and try to save. Copy the console's message, with the address replaced by `<private-ip>`.
3. Replace it with `http://<server-name>.local:<port>/callback` and try to save. Copy the message, with the name replaced by `<name>.local`.
4. Delete this Web application client.

→ Row S3: the console's reply to each of the two addresses.

## Step 8. Check that the server is private (owner, agent can help)

Before authorizing, confirm and note the following: the server has only a private address, the router forwards no inbound port to it, and no domain owned by the household points at it.

→ Row A3.

## Step 9. Authorize, candidate 1: pasted address (owner)

The trial script runs on the server. The browser runs on another device on the LAN, the administrator's computer.

1. Run `node trial.ts authorize`. It prints an authorization address that holds the client identifier, `redirect_uri=http://127.0.0.1:<port>`, the two scopes, `code_challenge_method=S256`, a `state` value, offline access and a consent prompt.
2. Open that address in the browser on the other device. Sign in as account A.
3. Note every screen Google shows, in order: the account chooser, the "Google hasn't verified this app" or testing warning, and the consent screen with the permissions it lists. Note the wording of each permission, not the account.
4. After consent, the browser is sent to `http://127.0.0.1:<port>/?state=…&code=…&scope=…` and shows a connection error. Copy the whole address from the address bar and paste it into the script. Never paste it anywhere else.
5. The script checks `state`, exchanges the code and reports whether a refresh token was returned. It never shows the token. It refuses an address whose `state` does not match, and stores nothing when the exchange is refused.

→ Row A1: whether Google accepted the loopback redirect, what the browser showed after consent, whether the pasted address was exchanged, and whether a refresh token was returned.
→ Row A4: each screen, in order, and the permissions listed.
→ Row A2: one sentence on whether the owner judges pasting the address acceptable for a household.

If step 9 fails, copy the error (status and reason only) into row A1, and on day 2 go to step 10. Otherwise skip step 10.

## Step 10. Authorize, candidate 2: one-time helper (owner)

1. On the server, run `node trial.ts authorize --helper`. It prints the authorization address and waits for the helper on the hand-off port, 8766 unless changed in step 6.
2. Copy `helper.ts` to the administrator's computer and run `node helper.ts --port 8765 --server http://<the server's address>:8766` there. It listens on `127.0.0.1:8765`. The server's address is typed here only, never written down.
3. Repeat steps 9.2 and 9.3.
4. The browser is sent to the helper, which passes the redirected address to the server and stops. The script exchanges the code and the browser shows its answer.

→ Row A2: the same facts as row A1, for the helper form.

## Step 11. Check PKCE and the client secret (agent prepares, owner runs)

With a fresh authorization:

1. Exchange a code **without** the PKCE verifier: `node trial.ts authorize --omit-verifier`, then as in step 9. Expected: refused.
2. Exchange a code with the verifier but **without** the client secret: `node trial.ts authorize --omit-secret`. Google documents the secret as optional for desktop clients. If it is accepted, the grant is stored as usual.

→ Row A6: the status and error reason of each.

## Step 12. Refresh after a restart (owner)

1. Stop the script. Restart the server machine.
2. With no browser involved, run `node trial.ts refresh`.

→ Row A5: a new access token was obtained from the stored refresh token, and the date and time.

## Step 13. Change the publishing state and consent again (owner)

1. Optional: before changing the state, run `node trial.ts keep-testing-token` to copy the grant issued in Testing into a second private file. `node trial.ts refresh --testing` tries it later. A refresh tried with it after day 7 would show the documented seven-day expiry (row F6).
2. **Google Auth platform → Audience → Publish app**, to move from **Testing** to **In production**. Do not submit for verification. Note any message the console shows.
3. Authorize again, by the candidate that worked (`node trial.ts authorize`, or `authorize --helper`). Note whether the warning screen changed, for example to "Google hasn't verified this app".

→ Row A7: the date and time of this consent. The eight-day check counts from it.
→ Row A4: any new or changed warning screen.

## Step 14. Calendar access levels, writes and refusals (owner)

Run the script's calendar commands. They find each calendar by its access level. If several calendars share one (account A may own more than the trial's calendar), `calendars` says so and prints a number for each; name the right one with `--owned <number>`, `--writable <number>`, `--read-only <number>` or `--free-busy <number>` on every later command.

1. `node trial.ts calendars`: list the calendar list. → Row C1: the `accessRole` Google reports for each of the four calendars, and how the primary calendar is marked.
2. `node trial.ts writes`: on the owned calendar and the writable calendar, create, change and delete a test event. → Row C2: the status of each call. If any call fails for lack of scope, add `https://www.googleapis.com/auth/calendar` in step 5, authorize again with `node trial.ts authorize --broad`, which asks for that scope alone, repeat, and note both results.
3. `node trial.ts refusals`: on the read-only calendar and the free/busy calendar, try a create. → Row C3: the status and error reason of each.
4. `node trial.ts free-busy-events`: read the events of the free/busy calendar. → Row C4: the field names an event contains.
5. Note any throttling reply met at any time, and copy the request limits the console shows under **APIs & Services → Google Calendar API → Quotas**. → Row C6.

## Step 15. Revocation (owner)

1. In account A's Google Account, go to **Security → Third-party apps & services**, find the trial app and remove its access.
2. Run `node trial.ts refresh`, then `node trial.ts api-check`, one API call with the old access token. (`node trial.ts revoke` revokes the grant from the server instead, at Google's revocation endpoint; it is not the step asked for here.)

→ Row C5: what the refresh returned (expected `invalid_grant`) and what the API call returned.

3. Authorize again, so that steps 16 and 17 have a live grant. → Row C7. If this is the grant the eight-day check will use, also update row A7 with its time.

## Step 16. API probes (agent prepares, owner runs)

Run each probe command. Each creates its own events on the owned calendar and deletes them at the end, except where deleting is what it observes. An agent redacts the raw replies the script keeps in the private folder's `exchanges/` into recordings afterwards. Each probe fills one row:

| Probe | Command | Row |
| --- | --- | --- |
| a stale revision precondition on a partial update, a whole-resource update and a delete | `node trial.ts probe-p1` | P1 |
| a whole-resource update after a read, changing only the title, of an event with guests, reminders, a conference link and extended properties | `node trial.ts probe-p2` | P2 |
| a create with a client-supplied identifier that already exists, and a delete of an already deleted event | `node trial.ts probe-p3` | P3 |
| an incremental read with a sync cursor after a change and a delete, and with an invalid cursor | `node trial.ts probe-p4` | P4 |
| a changed and a cancelled occurrence of a series, in the change feed and in an expanded windowed read | `node trial.ts probe-p5` | P5 |
| a daily timed series whose clock time falls in a spring-forward gap, and in a fall-back repeat, read as expanded occurrences | `node trial.ts probe-p6` | P6 |
| an event marked private, as account A sees it and as a reader sees it | `node trial.ts probe-p7` | P7 |
| the redacted recordings, and a search of them for every real name, address and title used | by hand | P8 |

`probe-p2` invites `trial-guest@example.com`, a reserved address, with no notice sent. `probe-p6` uses 02:30 daily in `America/New_York` from 2027-03-12, across the spring-forward gap of 2027-03-14, and 01:30 daily from 2027-11-05, across the fall-back repeat of 2027-11-07. Before `probe-p7`, in account B, mark one event on the read-only calendar private; the probe reads it as a reader sees it, and says so if it finds none.

## Step 17. The eight-day check (owner)

Eight days or more after row A7, with the publishing state unchanged since then, run `node trial.ts refresh` once.

→ Row D1: the date and time and the result, or the error returned. If the optional Testing token was kept (step 13.1), try it too with `node trial.ts refresh --testing` and note the result in row F6.

## Step 18. Decide and record (owner, agent drafts)

Apply the spec's decision rule:

- Candidate 1 is recommended if it authorized (A1), refreshed after the restart (A5) and passed the eight-day check (D1).
- Candidate 2 is recommended if only it did.
- If candidate 1 worked but the owner judged it too awkward (A2), the helper is recommended and the pasted form is kept as the documented fallback.
- If neither worked, the gate fails and the owner chooses between the household-domain fallback and reopening the scope of Google sync.

→ Rows D2 to D7, as #155 describes: the decision; every row marked documented, observed or unverified; the amendment to ADR-0001, put to the owner before it is merged; PRD gate O-06a and FEATURES SYN-01 and O-06a; the note to `google-calendar-sync` (#84); and where the client secret and the stored grant were left.

## Filling in a row

Each row of the record has a **Status**, a **Date** and an **Observation**.

- **Status:** `documented` (give the Google page), `observed` (give the date and the recording, if there is one), or `unverified`.
- **Date:** the UTC date, and the time where the row asks for one, such as `2026-12-15 14:05 UTC`.
- **Observation:** what was sent in outline, the status, and the shape of the reply. For example: "`POST /calendars/<writable>/events` → 200, an event with `id`, `etag`, `status: confirmed`". Something a second person could repeat. "It worked" is not an observation.
