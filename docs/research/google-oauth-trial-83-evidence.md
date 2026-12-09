# Google OAuth trial: evidence record (#83)

This record holds the evidence for spec #83: can a server on a private LAN authorize a **Connected Google account** and keep the grant? The [runbook](google-oauth-trial-83-runbook.md) says which step fills which row. Every row is marked:

- `documented`, with the Google page that says so;
- `observed`, with the date and, where there is one, the recording;
- `unverified`.

Nothing here may contain a token, the client secret or identifier, an account address, a person's name, or calendar content (runbook, "Never write down").

## Outcome

To be written by #155: the recommended flow, the publishing state and the scopes, or the step at which the gate failed. See rows D2 and D3.

## Facts checked against Google's documentation

The rows come from the spec's table, checked on 2026-12-08. On 2026-12-09 every row was re-read against Google's pages, and each row the first check could not settle was looked for again. The Google Cloud help pages on support.google.com ("Manage App Audience", answer 15549945; "Unverified apps", answer 7454865) could still not be read on 2026-12-09: they answer an automated reader with a robot check. The developer pages were read in their place.

| Row | Fact | Status | Where, and what was found | Date | Observation |
| --- | --- | --- | --- | --- | --- |
| F1 | A Web application client's redirect address must use HTTPS, may not be a raw IP address, and must be under a public suffix; localhost is exempt | documented | As on 2026-12-08. That a `.local` or `.lan` name is refused is inferred from the suffix rule, not stated. Row S3 observes the console's reply. | | |
| F2 | A Desktop app client may redirect to a loopback IP address on any port; this stays supported for desktop clients | documented | [OAuth 2.0 for iOS & Desktop Apps](https://developers.google.com/identity/protocols/oauth2/native-app), re-read 2026-12-09: `http://127.0.0.1:port` or `http://[::1]:port`, "start an HTTP listener on a random available port". `localhost` is allowed but "may cause issues with client firewalls". The loopback option is deprecated for Android, Chrome app and iOS clients only. For desktop it is "the recommended mechanism". | | |
| F3 | The out-of-band (copy and paste) flow is blocked | documented | As on 2026-12-08. | | |
| F4 | PKCE is recommended for desktop clients; the client secret is optional in the code exchange | documented | [OAuth 2.0 for iOS & Desktop Apps](https://developers.google.com/identity/protocols/oauth2/native-app), re-read 2026-12-09: "Always use PKCE", `S256` "recommended", `state` "Recommended", `client_secret` "Optional", "Desktop apps are public clients and cannot keep secrets confidential". An exchange without the secret is observed in row A6. | | |
| F5 | The device flow allows no Calendar scope | documented | As on 2026-12-08. | | |
| F6 | External user type in "Testing" issues refresh tokens that expire after seven days when a Calendar scope is requested | documented | [Using OAuth 2.0 to Access Google APIs](https://developers.google.com/identity/protocols/oauth2), "Refresh token expiration", re-read 2026-12-09: an app with "a publishing status of "Testing" is issued a refresh token expiring in 7 days", unless it requests only name, email address and profile. | | |
| F7 | "In production" removes the seven-day expiry | unverified | Looked for again on 2026-12-09. No Google page read states it. The refresh-token section of [Using OAuth 2.0](https://developers.google.com/identity/protocols/oauth2) names the seven-day expiry for "Testing" only, and [OAuth app lifecycle](https://developers.google.com/identity/protocols/oauth2/production-readiness/overview) calls it "the 7-day refresh token expiration limit for apps in the Testing status". Both imply, and neither states, that a published app is free of it. The help page that may state it (answer 15549945) could not be read. Row D1 observes it. | | |
| F8 | An unverified project is usable by its owner past a warning screen, within a user cap | documented | Settled on 2026-12-09, cap included. [OAuth app lifecycle](https://developers.google.com/identity/protocols/oauth2/production-readiness/overview): "Testing": only listed test users, "limited to a hard cap of 100 test users", and they see "a warning UI indicating the app is in testing, rather than the standard unverified app screen". "Published, Unverified": for sensitive or restricted scopes, "unverified app warnings (Danger UI) will be displayed to users, and a hard cap of 100 total users applies". [Sensitive scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification), "personal use": the user and "a few users, all of whom are known personally to you" can advance "through the unverified app screen". [OAuth 2.0 Policies](https://developers.google.com/identity/protocols/oauth2/policies): an app "used by fewer than 100 people" known personally is for personal use and is not a "production" app. Whether the cap counts over the project's lifetime was not found on a page that could be read. Row A4 observes the screens. | | |
| F9 | A refresh token also dies when revoked, when unused for six months, and when more than 100 are issued for one account and client | documented | [Using OAuth 2.0](https://developers.google.com/identity/protocols/oauth2), re-read 2026-12-09: revoked; "not been used for six months"; "a limit of 100 refresh tokens per Google Account per OAuth 2.0 client ID", and a new one beyond it "invalidates the oldest refresh token without warning". The same section adds a larger limit across all clients for one account. | | |
| F10 | Offline access and a consent prompt are needed to receive a refresh token; the token and revoke endpoints; `invalid_grant` for a dead refresh token | documented | As on 2026-12-08. Endpoints re-read 2026-12-09 in [OAuth 2.0 for iOS & Desktop Apps](https://developers.google.com/identity/protocols/oauth2/native-app): authorization `https://accounts.google.com/o/oauth2/v2/auth`, token `https://oauth2.googleapis.com/token`, revoke `https://oauth2.googleapis.com/revoke`. Row C5 observes `invalid_grant`. | | |
| F11 | "See the list of calendars" plus "view and edit events" is enough to list access levels and to read and write events on owned and shared calendars | unverified | Looked for again on 2026-12-09, method by method. [CalendarList: list](https://developers.google.com/workspace/calendar/api/v3/reference/calendarList/list) accepts `calendar.calendarlist.readonly`. [Events: insert](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert) accepts `calendar.events`. No page states that the pair is enough as a whole. The list's `minAccessRole` values are `freeBusyReader`, `reader`, `writer`, `writerWithoutPrivateAccess` and `owner`. That is one level more than the four calendars of the trial produce. Rows C1 and C2 observe it. | | |
| F12 | The sensitivity class of each Calendar scope | unverified | Looked for again on 2026-12-09. [Calendar API scopes](https://developers.google.com/workspace/calendar/api/auth) lists each scope with no class. [Configure the OAuth consent screen](https://developers.google.com/workspace/guides/configure-oauth-consent) says the console sorts scopes into non-sensitive, sensitive (lock icon) and restricted (filled lock). [Sensitive scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification) gives "reading events stored in Google Calendar" as an example of a sensitive scope. No page gives the class of each scope. Row S2 observes it in the console. | | |
| F13 | The rules of a "Personal mode" project | unverified | Partly found on 2026-12-09. [Policy compliance](https://developers.google.com/identity/protocols/oauth2/production-readiness/policy-compliance), "Use separate projects for testing and production": a personal script or app "that only you will use" can be in a project "configured in Personal mode". Such a project "is permanently bound to a single user and can't be transitioned to External (Testing or In production)", so publishing to others needs a separate External project. Nothing found on its token lifetime, warnings or scopes. Row S2 observes what the console offers. | | |
| F14 | Completing a loopback grant from a browser on a different machine than the server, by pasting the redirected address | unverified | Looked for again on 2026-12-09. Nothing found. [OAuth 2.0 for iOS & Desktop Apps](https://developers.google.com/identity/protocols/oauth2/native-app) describes a listener on the same device as the app and does not address another machine. This is what the trial tests, in rows A1 and A2. | | |

## Setup (#151)

| Row | Check | Status | Date | Observation |
| --- | --- | --- | --- | --- |
| S1 | Each console setting chosen, the user type, the publishing state, and whether the connecting account is a consumer or a Workspace account | unverified | | |
| S2 | What the console showed about the sensitivity of each Calendar scope requested, and whether a "Personal mode" project type was offered and what it said about token lifetime | unverified | | |
| S3 | The console's reply to a Web application redirect address at a raw private IP address and at a `.local` name | unverified | | |
| S4 | The four calendars exist and appear in the connecting account's calendar list, each with the sharing level intended | unverified | | |
| S5 | The client identifier and secret are kept outside the repository and appear in no file under it and in no ticket | unverified | | |

## Authorization and refresh after a restart (#152)

| Row | Check | Status | Date | Observation |
| --- | --- | --- | --- | --- |
| A1 | Pasted-address form: whether Google accepted the loopback redirect address, what the browser showed after consent, whether the pasted address could be exchanged for tokens, and whether a refresh token was returned | unverified | | |
| A2 | If the pasted form did not authorize, the same for the helper form; if it did, whether the owner judges it acceptable for a household, in one sentence | unverified | | |
| A3 | The server had no public address, no inbound port forwarded and no household-owned domain during the authorization | unverified | | |
| A4 | Each warning or consent screen Google showed, in order, and the permissions listed on the consent screen for the narrow scope pair | unverified | | |
| A5 | After the server machine was restarted, a new access token was obtained from the stored refresh token with no browser (date and time) | unverified | | |
| A6 | Whether a code exchange without the PKCE verifier was refused, and whether an exchange without the client secret was accepted | unverified | | |
| A7 | The date and time of the consent made in the recommended publishing state, from which the eight-day check counts | unverified | | |

## Access levels, write refusals and revocation (#153)

| Row | Check | Status | Date | Observation |
| --- | --- | --- | --- | --- |
| C1 | The access level Google reports for each of the four calendars, and how the account's primary calendar is marked | unverified | | |
| C2 | Create, change and delete of a test event on the owned and the shared writable calendar with the narrow scope pair, with the status of each call (and with the broad scope, if any failed for lack of scope) | unverified | | |
| C3 | The status and error reason for a create on the read-only calendar and on the free/busy-only calendar | unverified | | |
| C4 | What an event read from the free/busy-only calendar contains, by field name | unverified | | |
| C5 | After revocation in the account's settings, what the refresh returned and what an API call with the old access token returned | unverified | | |
| C6 | The request limits Google documents for the project and per user, and any throttling reply met during the trial | unverified | | |
| C7 | The account was authorized again after revocation, so that #154 and #155 have a live grant | unverified | | |

## Calendar API probes and recordings (#154)

| Row | Check | Status | Date | Observation |
| --- | --- | --- | --- | --- |
| P1 | Whether a partial update with a stale revision precondition was refused, and with what status; the same for a whole-resource update and for a delete | unverified | | |
| P2 | Which fields of an event with guests, reminders, a conference link and extended properties were unchanged after a read and a whole-resource update that changed only the title | unverified | | |
| P3 | The reply to creating an event with a client-supplied identifier that already exists, and to deleting an event that is already deleted | unverified | | |
| P4 | What an incremental read returned for a changed event, a deleted event and an invalid sync cursor | unverified | | |
| P5 | How a changed and a cancelled occurrence of a series appear in the change feed and in an expanded windowed read, by field name | unverified | | |
| P6 | The instant, if any, at which Google places the occurrence of a daily timed series on the date its clock time falls in a spring-forward gap, and which instant it uses in a fall-back repeat | unverified | | |
| P7 | How an event marked private appears to the owning account and to an account with read-only access, by field name | unverified | | |
| P8 | A redacted recording for each of: the calendar list, a full read, an incremental read, an expanded windowed read, a single event, a series with a changed and a cancelled occurrence, a private event, and each error reply; a search of the recordings finds no real calendar name, account address or event title | unverified | | |

## The eight-day check, the decision and the outcome (#155)

| Row | Check | Status | Date | Observation |
| --- | --- | --- | --- | --- |
| D1 | A successful refresh at least eight days after the consent in row A7, and the publishing state for that whole period; or the error returned | unverified | | |
| D2 | The recommended flow, the publishing state and the scopes, or that the gate failed and at which step | unverified | | |
| D3 | Every row of this record is marked documented, observed or unverified, and no row is empty | unverified | | |
| D4 | ADR-0001 states the chosen flow and its conditions, or the failure and the options left, and the owner approved the change | unverified | | |
| D5 | PRD gate O-06a and the FEATURES entries SYN-01 and O-06a state the outcome and link to this record | unverified | | |
| D6 | A note to `google-calendar-sync` (#84) lists each of its assumed facts with the trial's finding, and names every contradicted assumption with the ticket it affects | unverified | | |
| D7 | Where the project's client secret and the stored grant were left: removed from the server, or kept where the owner chose | unverified | | |
