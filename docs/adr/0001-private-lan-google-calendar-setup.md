# Google Calendar setup on a private LAN

In v0.1, a household must be able to authorize Google Calendar using its own OAuth credentials with OpenSkyframe running on a separate LAN server. This keeps self-hosted setup independent of public inbound access and a domain owned by the household. The household can authorize one Google account and select multiple calendars available to it, including calendars shared with that account.

The feasibility test must demonstrate that a household can authorize the connection and that the LAN server can refresh access after a restart. It should cover an owned calendar, a shared writable calendar, and a shared read-only calendar. A desktop helper is an acceptable setup path if it can be run once on the administrator's computer and the server can then sync and refresh access on its own. The OAuth flow is still open pending that test.
