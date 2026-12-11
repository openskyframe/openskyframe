# Wrong passwords at sign-in are counted per recognized browser, never by client address

The sign-in page follows the **Refusal periods** of a **Wall display**: four consecutive wrong passwords are allowed, the fifth starts a refusal period of one minute, and each further one starts the next, of two, four, eight and then fifteen minutes. During a period a sign-in is refused without its password being checked, even a correct one, and neither counts nor extends the period. A correct password outside a period clears the count. Counts are held in the server's memory, so a restart clears them. Sign-in and each wall display are counted apart, in both directions.

A **Recognized browser** has a count of its own, and all other browsers share one count. Each successful sign-in gives the browser a fresh random token in a cookie, `__Host-openskyframe-browser`, and withdraws the one it presented. The token is valid for 365 days. It grants nothing but its own count: it is not a session and opens no page, so signing out leaves it in place. A token that is made up, replaced or expired is treated as none. The household database keeps only the token's hash and when it was issued, so a browser stays recognized across a restart. A **Backup archive** leaves recognized browsers out, so after a **Restore** every browser is in the shared count until it signs in again.

The client's address is not used, and no forwarded-address header is read. The reasons:

- Behind a tunnel or a proxy every request can arrive from the same address, so the address does not tell the **Administrator** from a stranger.
- A forwarded-address header is only as trustworthy as a proxy setting that an installer can get wrong without noticing. As it is, there is nothing to configure.
- An attacker with many addresses would escape a count kept for each address.

## The trade-off accepted

Anyone who can reach the sign-in page can keep the shared count in a refusal period, and so keep out every browser the **Administrator** has not signed in from. Their wrong passwords cannot refuse a recognized browser or a wall display. An administrator with no recognized browser restarts the server, which clears the counts, and signs in. That needs access to the server, which a stranger does not have.

Recognition makes a sign-in write to the household database. If that write fails, the sign-in fails. During an update's **Write pause** nothing is written: a sign-in still succeeds, but does not make the browser recognized, and a browser that already was keeps the token it has.

## The setup claim has no limit

Wrong **Setup codes** are never counted or refused for a time. The code is 18 random bytes, too long to guess, and a wrong one costs no password check. A limit there would let a stranger who finds the setup page keep the installer from claiming the installation.
