# Wrong passwords at sign-in are counted per recognized browser, never by client address

The sign-in page follows the **Refusal periods** of a **Wall display**: four consecutive wrong passwords are allowed, the fifth starts a refusal period of one minute, and each further one starts the next, of two, four, eight and then fifteen minutes. During a period a sign-in is refused without its password being checked, even a correct one, and neither counts nor extends the period. A correct password outside a period clears the count. Counts are held in the server's memory, so a restart clears them. Sign-in and each wall display are counted apart, in both directions.

Changing the administrator password in Household administration asks for the current one, also of a signed-in **Administrator**, and a wrong one counts as a wrong password at sign-in from the same browser does: in the same count, with the same refusal periods. It is the same secret tried from the same browser, so a count of its own would give a browser left signed in twice the guesses. During a period both a change and a sign-in from that browser are refused, and a correct password in either clears the count. A change that is refused for another reason, because of the new password, a **Write pause** or another check under way, checks and counts nothing.

A **Recognized browser** has a count of its own, and all other browsers share one count. Each successful sign-in gives the browser a fresh random token in a cookie, `__Host-openskyframe-browser`. The token it presented stays valid until the browser first presents the new one, at the administration page the sign-in leads to or at a later sign-in, and is withdrawn then. A sign-in sent twice at once, or a reply lost after the password was checked, therefore never leaves a recognized browser holding only a token the server has withdrawn. Every token issued to one browser, one after another, carries the same lineage, a random name, and the browser's count is kept for that lineage, so the token kept for a while and the one that replaces it share one count and holding both gains nothing. Only a hash of the whole token is stored, so a made-up token that names a lineage is not valid. Each token is valid for 365 days from when it was issued. It grants nothing but its count: it is not a session and opens no page, so signing out leaves it in place. A token that is made up, withdrawn or expired is treated as none. The household database keeps only the token's hash and when it was issued, so a browser stays recognized across a restart. A **Backup archive** leaves recognized browsers out, so after a **Restore** every browser is in the shared count until it signs in again. A change of the administrator password leaves recognized browsers recognized: recognition opens nothing, and forgetting them would put the administrator's own devices in the count that strangers can fill.

This changes what #111 first asked for, that the token a browser presents becomes invalid as soon as its sign-in succeeds: a browser that never received the new token would then have been left in the shared count.

The client's address is not used, and no forwarded-address header is read. The reasons:

- Behind a tunnel or a proxy every request can arrive from the same address, so the address does not tell the **Administrator** from a stranger.
- A forwarded-address header is only as trustworthy as a proxy setting that an installer can get wrong without noticing. As it is, there is nothing to configure.
- An attacker with many addresses would escape a count kept for each address.

Wall displays waiting to pair are limited by the address of their connection, with these weaknesses accepted: see [wall display pairing](0005-wall-display-pairing-and-protected-actions.md).

## The trade-off accepted

Anyone who can reach the sign-in page can keep the shared count in a refusal period, and so keep out every browser the **Administrator** has not signed in from. Their wrong passwords cannot refuse a recognized browser or a wall display: an administrator with a recognized browser signs in from it as usual.

An administrator with no recognized browser cannot simply wait or restart. A restart clears the counts, but while the attack goes on the attacker fills the shared count again within seconds, because an empty password counts without a check. The way back in is to block outside access to the sign-in page first, for example at the tunnel provider, then restart the server and sign in. That needs control of the server or of the route to it, which a stranger does not have. Where the administrator reaches the server only through that route, as on a hosted preview behind a tunnel, stopping the tunnel cuts the administrator off too, so the block has to let the administrator through, such as an access rule at the tunnel provider that admits only them.

Recognition makes a sign-in write to the household database. If that write fails, the sign-in still succeeds: the browser is sent no new token and keeps the one it has, and the operational log gets one line, `step=recognized-browser outcome=not-recognized`, that holds no token or hash. A correct password is never refused for the sake of recognition. During an update's **Write pause** nothing is written: a sign-in still succeeds, but does not make the browser recognized, and a browser that already was keeps the token it has.

## The setup claim has no limit

Wrong **Setup codes** are never counted or refused for a time. The code is 18 random bytes, too long to guess, and a wrong one costs no password check. A limit there would let a stranger who finds the setup page keep the installer from claiming the installation.
