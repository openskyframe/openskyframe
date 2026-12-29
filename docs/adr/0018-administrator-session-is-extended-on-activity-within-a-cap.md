# The administrator session is extended on activity within a cap and does not outlast a restart

A successful sign-in opens an **Administrator** session that ends 24 hours after its last request, the idle limit, and 7 days after its sign-in whatever its activity, the cap. Each request that needs the session extends it, also one for `/`, which leads a signed-in browser to administration, and the reply sends the session cookie again with the lifetime the session then has, which never reaches past the cap. Requests that need no session do not extend one that the browser also carries: the **Wall display**'s pages, whose scripts ask the server by themselves, the stylesheet and script files. Neither does a request that a page of another origin sent: a post is refused, and a GET that the browser marks so in `Sec-Fetch-Site`, such as one from another port of this host, is answered without extending the session. Signing out removes the session on the server at once, so its cookie opens nothing afterwards, and a reply still being written then does not send the cookie again. Sessions are held in the server's memory, never in the **Household** database, so a server restart ends every session. One browser holds one session: a sign-in that carries a session ends that session before it opens the new one. The session cookie, `__Host-openskyframe-admin`, is bound to this host, sent only over HTTPS and on same-site requests, and hidden from page scripts.

Session expiry runs on the clock the administration module is given, so a request-level test asserts both limits without waiting. That is the server's own clock, so setting it back lengthens both limits, as it did the eight hours before them.

The reasons:

- An **Administrator** who is working is not cut off, and does not lose a form that is open when a fixed time after sign-in has passed.
- Both limits are longer than the 20 hours that WCAG 2.2 success criterion 2.2.1 exempts, so no page has to warn before a session ends ([the accessibility record](../accessibility/wcag-2.2-record.md), finding F6).
- The cap bounds what one sign-in, or a stolen cookie, is worth.
- Holding sessions in memory keeps session secrets out of the household's data and its **Backup archives**. The cost is signing in again after every restart or update. A restart is also a way to sign every device out.

This changes what this record first decided, a session that ended eight hours after its sign-in and that use did not extend. The owner accepted the cost with the change (#311): a browser left signed in stays usable for up to 24 hours after its last request, and for up to 7 days while someone uses it.

Three alternatives were rejected. A session extended without a cap would let a browser in regular use, or a stolen cookie, stay signed in indefinitely. A warning before the end, with an action to stay signed in, would keep a shorter session but interrupt the **Administrator** for it. A session that survives a restart would put session secrets into the household database and its backups, and would take away the restart as a way to end every session.
