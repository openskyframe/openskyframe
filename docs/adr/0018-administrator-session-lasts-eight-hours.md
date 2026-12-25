# The administrator session lasts eight hours and does not outlast a restart

A successful sign-in opens an **Administrator** session that ends eight hours after that sign-in, whatever use is made of it. Use does not extend it. Signing out removes it on the server at once, so its cookie opens nothing afterwards. Sessions are held in the server's memory, never in the **Household** database, so a server restart ends every session. One browser holds one session: a sign-in that carries a session ends that session before it opens the new one. The session cookie, `__Host-openskyframe-admin`, is bound to this host, sent only over HTTPS and on same-site requests, hidden from page scripts, and carries a Max-Age of eight hours.

Session expiry runs on the clock the administration module is given, so a request-level test asserts the eight hours without waiting.

The reasons:

- Eight hours covers a day's administration without leaving a browser the **Administrator** forgot to sign out of signed in for days.
- A fixed end bounds what one sign-in is worth and makes it simple to state: eight hours, never more.
- Holding sessions in memory keeps session secrets out of the household's data and its **Backup archives**. The cost is signing in again after every restart or update. A restart is also a way to sign every device out.

Three alternatives were rejected. A sliding session, extended by each request, would let a browser left open on the administration page stay signed in indefinitely. A shorter session would interrupt the longer tasks of administration, such as setting up backups or pairing several **Wall displays**, for no gain an eight-hour bound does not already give. A session that survives a restart would put session secrets into the household database and its backups, and would take away the restart as a way to end every session.
