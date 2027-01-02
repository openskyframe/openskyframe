# Using the wall display

This guide is for everyone in the household who uses the wall display. It describes OpenSkyframe v0.1. To see which version yours runs, tap **About** in the navigation bar, the bar at the bottom or top of the screen.

Words in **bold** are words you see on the screen. "The administrator" is whoever holds the household's administrator password. The [administrator guide](administrator-guide.md) is for them.

- [What is on the screen](#what-is-on-the-screen)
- [Look at the calendar](#look-at-the-calendar)
- [Add an event](#add-an-event)
- [Change or delete an event](#change-or-delete-an-event)
- [Events that repeat](#events-that-repeat)
- [Chores](#chores)
- [Shared lists](#shared-lists)
- [Meals](#meals)
- [When the connection is lost](#when-the-connection-is-lost)
- [When nobody touches the screen](#when-nobody-touches-the-screen)
- [What you cannot do here, and who can](#what-you-cannot-do-here-and-who-can)
- [When something looks wrong](#when-something-looks-wrong)

## What is on the screen

- The calendar is in the middle, with its own buttons above it.
- Widgets stand around it. Unless the administrator arranged them differently, they are on the right: the clock, **Up next** with the next events, and **Today** with what is left of today.
- The navigation bar leads to **Calendar**, **Chores**, **Lists**, **Meals** and **About**.

**Hide widgets** in the navigation bar gives the calendar their room, and **Show widgets** brings them back. This changes every wall display in the household, not only the one you are at.

The navigation bar also says whether you can change the calendar here: **Calendar editing permitted** or **Calendar read-only**. Chores, lists and meals can be changed either way.

## Look at the calendar

Choose a calendar view above the calendar:

| Calendar view | What it shows |
| --- | --- |
| **Month** | One month. Each event is one line, with its start time and title. |
| **Week** | Sunday to Saturday, with each event placed against the hours. |
| **Day** | One day, with each event placed against the hours. |
| **Agenda** | Four weeks, as a list of the days that have something on them. |

- The arrows go back or on by one month, week, day or four weeks. **Today** returns to today.
- Tap a date to open its day view.
- Tap an event to see its details. **Return to calendar** closes them.
- An event marked ↻ repeats.
- An event that says only **Busy** is on a calendar whose details the administrator keeps off the wall display.

### When a day is full

In the month view, "+2 more" on a date means that two things did not fit: events, or meals if the calendar shows them. Meals make room first, so that events stay in sight as long as they can. Tap it to open that day and see everything. When OpenSkyframe fills a full HD screen, the whole month is always in sight, so there is nothing to scroll. On a smaller screen, in a browser window that shows its toolbars, or with larger text, you may have to scroll it.

In the week view, up to three rows of all-day events fit above the hours. "2 more" there, or among the hours, opens the day. In the day view, "2 more" among the hours opens the agenda. In both views the all-day events stay in place while you scroll the hours. Only when they would take more than half of the room do they scroll away together with the hours: scroll up to see them all.

### See one person's events

If the household has profiles, their names are above the calendar. Tap a name to hide that person's events, and tap it again to show them. **No profile** does the same for events that are for nobody in particular. An event for two people stays until both are hidden. Events that say only **Busy** always stay, because the wall display does not tell whose they are.

While anything is hidden, a line above the calendar says what, and **Show everyone** brings it all back. This changes only the wall display you are at.

## Add an event

You can add events while the navigation bar says **Calendar editing permitted**.

1. Tap **Add event** above the calendar.
2. Enter a **Title**.
3. Under **Event type**, choose **Timed** and set **Start** and **End**, or choose **All day** and set **First day** and **Last day**.
4. If it repeats, choose how often under **Repeats**. See [Events that repeat](#events-that-repeat).
5. Under **For**, tick who it is for. This is there only if the household has profiles.
6. Add a **Location** or **Notes** if you like.
7. Tap **Save event**. The calendar then says **Event saved.**

To set a day, tap the arrows beside it, or the day itself to choose from its month. Minus and plus change a time, and go on while you hold them. For **End**, tap how long the event lasts, or **Other** for a day and a time of its own.

**Cancel** closes the form and discards what you typed. A tap outside the form also closes it, but keeps what you typed for up to 24 hours: open the same form again and it is back.

## Change or delete an event

1. Tap the event in the calendar.
2. To change it, tap **Edit**, make your changes and tap **Save event**.
3. To delete it, tap **Delete**, check that it is the right event and tap **Delete event**. A deleted event cannot be brought back here.

If someone changed the same event at another wall display meanwhile, yours is not saved over theirs. The form shows the event as it is now together with what you typed. Check it and save again. If they deleted it, the screen says that it is **no longer available**, and what you typed is gone too.

## Events that repeat

An event that repeats is called a series. Each time it happens is an occurrence.

**Start a series.** While adding an event, choose **Daily**, **Weekly**, **Monthly** or **Yearly** under **Repeats**. For a weekly series, tick the weekdays. Under **Ends**, choose **Never**, **On a date** or **After a number of occurrences**. This needs no password. An all-day event that repeats lasts one day each time.

**Change or delete one occurrence.** Tap it. To change it, tap **Edit this occurrence**, make your changes and tap **Save occurrence**. To delete it, tap **Delete this occurrence** and then **Delete occurrence**. Only that occurrence changes, and no password is needed.

**Change or delete the entire series.** Tap any of its occurrences. To change the series, tap **Edit entire series**, make your changes, enter the **Administrator password** and tap **Save series**. To delete it, tap **Delete entire series**, enter the **Administrator password** and tap **Delete series**.

**Turn a single event into a series.** Tap it, then tap **Make this repeat**, choose how often, enter the **Administrator password** and tap **Save series**.

### Why the entire series needs the password

Anyone can walk up to a shared screen. Changing one occurrence affects one date. Changing the series affects every date at once, past ones included, so OpenSkyframe asks for the administrator's approval. The password approves that one change and does not sign the wall display in.

If you don't have the password, ask the administrator to come and enter it, or change only the occurrences you need.

After five wrong passwords in a row, the wall display refuses the password for a minute, and for longer after each further wrong one, up to 15 minutes. The message says how long to wait.

### Good to know before you change a series

- Occurrences that were changed or deleted on their own stay that way. If one no longer fits the series as you changed it, you first see **Review occurrences this edit removes**. Saving there removes those changes for good. **Cancel** goes back to the form.
- To change only the occurrences from some date on, end this series on a date and add a new one.

## Chores

Tap **Chores** in the navigation bar. Today's chores are grouped by who they are for. **Household** means a shared chore: once anyone has done it, it is done for everybody.

- Tap **Complete** when a chore is done. Tap **Undo** if that was a mistake.
- A chore nobody completed on its day moves to **Overdue** and stays there until someone completes it or the administrator skips it.
- If the household has profiles, tap a name at the top to see only that person's chores, and **Show everyone** to see them all.

If there is a **Chores** widget beside the calendar that lists chores, tapping one there completes it.

## Shared lists

Tap **Lists** in the navigation bar, then a list to open it.

- **Make a list:** on the **Lists** page, enter a **List name** and tap **Create list**.
- **Add an item:** open the list, enter the **Item** and tap **Add item**.
- **Check an item off:** tap **Check off**. It moves to **Checked items**. **Uncheck** puts it back in its old place.
- **Put items in order:** tap **Move up** or **Move down**.
- **Change or remove an item:** tap **Edit** or **Remove**. **Remove** takes the item away at once.
- **Clear what is done:** tap **Remove checked items** and confirm. They cannot be brought back.
- **Rename the list:** tap **Rename list**.
- **Delete the list:** tap **Delete list**. This needs the administrator password, because the entire list goes and cannot be brought back.

If there is a **Shared list** widget beside the calendar, tapping an item there checks it off.

## Meals

Tap **Meals** in the navigation bar to see the week's meal plan. Every day has a meal slot for **Breakfast**, **Lunch**, **Dinner** and **Snack**.

- **Plan a meal:** tap its slot, enter one line under **Meal entry** and tap **Save meal**.
- **Clear a meal:** tap its slot, empty the line and tap **Save meal**.
- **See another week:** tap **Previous week**, **This week** or **Next week**.

To see meals on the calendar, tap **Meals** above the calendar. Tap it again to hide them. This changes every wall display in the household. Tap a meal on the calendar to change it.

## When the connection is lost

The wall display gets everything from the household's OpenSkyframe server. If it cannot reach the server, it goes on showing the calendar as it last received it. This is the disconnected calendar snapshot. You can tell by the words **Disconnected · Calendar read-only**, and by **Last refreshed** with the time.

**What still shows:** the calendar as it was, with its meals if they were on it, the clock, **Up next** and **Today**.

**What does not:** the calendar is the only thing the wall display keeps. The widgets for chores, shared lists and meals say **Unavailable while disconnected**, and the **Chores**, **Lists** and **Meals** pages cannot be opened, until the server is reached again.

**Why you cannot change anything:** the wall display has only a copy to look at, and the calendar itself is on the server. A change made to the copy could clash with one made somewhere else meanwhile. Opening an event or choosing another calendar view needs the server too.

**What to do:** usually nothing. The wall display keeps trying and goes back to the live calendar by itself. **Try again** makes it try at once. If it stays disconnected, tell the administrator.

After 24 hours without the server, the snapshot is cleared, and the page says **Connection lost** where the calendar was. By then the wall display can no longer tell whether it may still show those events.

If you were in the middle of something:

- A button you tapped as the connection went, such as **Complete** or **Check off**, may not have counted. The screen then says **The change may not have been saved.** Once the calendar is live, look whether it was, and tap again if not.
- What you typed into an event is kept, but an administrator password never is. The form either stays on the screen until you can save, or closes and has your words again when you next open it.
- If you had just tapped a save button, look whether the change is there before you enter it again. It may have been saved.

## When nobody touches the screen

Unless the administrator set it differently:

- **After 10 minutes,** a moving picture of your calendar covers the screen: its dates and events fall into a heap, with a large clock in sight, and are put back in order. A wall display set to reduced effects shows a still picture of the calendar with the time instead. Pages without a calendar, such as **Chores**, **Lists** and **Meals**, get no picture and stay as they are until the screen goes black.
- **After 6 hours,** the screen goes black. On some wall displays its power goes off too.

Touch the screen to wake it. That first touch does nothing else, so tap again for what you want. Two quick taps count as one touch, so leave a moment between them.

**At night,** a wall display that has night hours goes dark within 2 minutes after the last touch, without the moving picture first. A touch still wakes it, and when the night hours end the screen comes back by itself.

The administrator sets [these times](administrator-guide.md#set-each-displays-theme-effects-and-idle-settings) and the [night hours](administrator-guide.md#night-hours) for each wall display. A new one has no night hours.

**Connection lost** over the moving or still picture means only that the server cannot be reached now. The calendar may well still be there: touch the screen to see it.

## What you cannot do here, and who can

The administrator does most of these in household administration. Those are the server's own pages, opened in a browser on another device and signed in to with the administrator password. The wall display has no link to them. The [administrator guide](administrator-guide.md) describes them.

| You want to | Who can, and where |
| --- | --- |
| Change the calendar when it says **Calendar read-only** | The administrator permits it with **Allow wall editing** in household administration. |
| See the details of an event that says **Busy** | The administrator sets **Calendar visibility** in household administration. |
| Change or delete an entire series, or make an event repeat | Whoever has the administrator password, at the wall display. |
| Delete an entire shared list | Whoever has the administrator password, at the wall display. |
| Add, change or stop a chore, or say who it is for | The administrator, under **Chores** in household administration. |
| Skip an overdue chore, or see chores from earlier days | The administrator, under **Overdue chores** and **Chore history** on that page. |
| Add, rename or delete a person's profile | The administrator, under **Household profiles** in household administration. |
| Move, add or remove widgets | The administrator, under **Wall layout** in household administration. If the navigation bar shows **Edit layout**, whoever has the wall PIN can do it at the wall display. |
| Change the light or dark theme, or when the screen goes black | The administrator, under **Wall displays** in household administration. |
| Connect a new wall display | The administrator approves its pairing code under **Wall displays** in household administration. |

## When something looks wrong

| What you see | What to do |
| --- | --- |
| A black screen | Touch it. If it stays black, tell the administrator. |
| **Disconnected · Calendar read-only**, or **Connection lost** where the calendar was | See [When the connection is lost](#when-the-connection-is-lost). |
| **Connection lost** over a moving or still picture of the calendar | The server cannot be reached now. Touch the screen to see the calendar. |
| **Calendar not shown** where the calendar was, without the widgets | The page did not load properly. The wall display opens it again by itself about once a minute. To try at once, tap **Open the calendar again**. If the words stay, tell the administrator. |
| Someone's events are missing | Look above the calendar for a line that starts with **Hidden:**, and tap **Show everyone**. |
| **The household is being updated. Nothing was changed. Try again in a few minutes.** | Wait a few minutes and try again. |
| **Pair this wall display** and a code | This wall display is not connected to your household. The administrator has to approve the code before it expires. |
| **Pairing code expired** | Tap **Show a new code**, and ask the administrator to approve that one. |
| **Connect this wall display** or **Display access required** | See [Connect the wall display again](#connect-the-wall-display-again). |

### Connect the wall display again

This wall display is not connected to your household, or no longer is.

1. On **Display access required**, tap **Connect a wall display** first.
2. On **Connect this wall display**, enter the **Server URL**. Ask the administrator for it if it is not filled in.
3. Tap **Connect display**. The screen then shows **Pair this wall display** and a new code.
4. Ask the administrator to approve the code before it expires.
