# A forgotten administrator password is reset on the server, with the server stopped

Whoever can run commands on the server machine as its administrator may reset the **Administrator** password. The command `reset-administrator-password` asks for the new password itself and stores it in place of the old one, as a change in **Household** administration does. It needs neither the old password nor the **Recovery key**. No page and no network request can start a reset: the sign-in page only says that it is done on the server, and names the command.

The server must be stopped. The command refuses while a server holds the lock on the data directory, as a **Restore** does, and while an update is unfinished or under way. It looks before it asks, so that nobody types a password for nothing, and again once the password was given, and then holds the lock until the password is stored.

The reasons:

- A person who can run commands there as the server's administrator can already read and replace the household database, so the command gives them nothing new. The **Setup code** rests on the same proof ([first-run administration](0006-first-run-administration-on-a-private-lan.md)).
- Administrator sessions and the counts of wrong passwords are held in the server's memory ([sessions](0018-administrator-session-is-extended-on-activity-within-a-cap.md), [wrong passwords](0019-wrong-passwords-at-sign-in-counted-per-recognized-browser.md)), where a command, a process of its own, does not reach them. The start that follows ends every session and every **Refusal period**, the one the forgotten password probably started included. **Recognized browsers** are stored and stay recognized, as after a change of the password, and the start clears their counts too. ADR-0019 says what that allows somebody who knew the old password.
- A rollback puts back the household database as it was before the update, and with it the old password. So an update is finished first.

At a terminal the password is asked for twice, since it is not shown. From any other input it is read once, as one line. It is never an argument, which the shell's history keeps and other accounts can see. It is stored exactly as typed, spaces at its ends included. Bytes that are not text and control characters, such as those of an arrow key, are refused, because they could not be typed on the sign-in page.

The command does not hold the lock while it waits for someone to type. In a container a command outlives the terminal it was started from: a prompt left behind by a closed terminal would otherwise keep the server from starting, for as long as nobody finds it. A server started meanwhile, or an update, wins: the command then refuses after the password was typed.

It also gives up when a line has not been given within 15 minutes. The time starts again at each prompt, not at each key, and applies to piped input too. A restore and `open-archive` have the same limit for the recovery key. A restore keeps holding the lock while it waits: two restores that replace the household could otherwise overlap, and one would delete the household the other set aside. So the container of a restore left at its prompt keeps the server from starting for up to 15 minutes, unless it is removed.

The cost is a stop and a start of the server, during which the **Wall displays** show the disconnected calendar.

Two alternatives were rejected. A reset with the server running would need a way for the server to notice the new password, end its sessions and clear its counts by itself. A one-time code from the command, typed in the browser to choose a new password, would be more comfortable with a password manager there, but would be a second secret that opens the household from the network.
