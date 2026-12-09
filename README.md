Purdue Class Schedule → Your Calendar
=====================================

A small client-side tool that turns a Purdue UniTime class schedule into recurring calendar events. It adds them straight to Google Calendar, or gives you an `.ics` file for Outlook, Apple Calendar, or any other calendar app. I built it because I needed a quick way to get my schedule out of UniTime and into my own calendar.

What it does
------------
- **Any semester, any year.** Fall, Spring, Summer, and Winter. Events go into a calendar named after the term, like "Purdue Spring 2027".
- **Skips breaks and holidays.** Labor Day, Fall Break, Thanksgiving, MLK Day, Spring Break, Memorial Day, July 4, and the winter closure are computed from the Registrar's pattern. `node test/calendar.test.js` checks them against Purdue's published calendars (Fall 2024 through Spring 2029). They're stamped on a semester calendar; click any day to add or remove it.
- **A live week view.** Your week draws as soon as you paste, one highlighter color per course. Click a class to edit it or leave it out.
- **Edit any class.** Change its days, times, building, room, or instructor. Pick a section from Purdue's listing (api.purdue.io) to fill everything in at once; building codes and instructors are suggested as you type.
- **Course titles and credits** from api.purdue.io, with your total credits in the header.
- **Open in BoilerClasses.** One click opens your sections in BoilerClasses' planner for grades, professors, and open seats.
- **Building addresses.** Each event's location and notes get the building name and address, with the room number in the notes.
- **Google or `.ics`.** Sign in with Google to add events directly, or download an `.ics` file. The `.ics` download needs no sign-in or setup.

Quick start
-----------
1. Clone the repo.
2. (Google Calendar only) Set up a Google OAuth Client ID (see below) and put it in `.env`:

   ```
   GOOGLE_CLIENT_ID=740885833983-xxxxxxxxxxxxxxxxxxxxxxxx.apps.googleusercontent.com
   ```

3. Serve the folder locally:

   ```bash
   python -m http.server 8080
   ```

4. Open http://localhost:8080 and follow the steps:
   1. Pick the year the semester starts.
   2. Paste your schedule. Your week shows up on the right.
   3. Check the days with no class.
   4. Add it to Google Calendar, or download the `.ics` file.

Opening `index.html` directly (`file://`) won't work. Google sign-in needs `http://localhost`.

Copying your schedule from UniTime
----------------------------------
Open your Class Schedule in list view. Click the first row of the table, Shift+click the last row, and press Ctrl+C (⌘C on Mac). Then paste into the box with Ctrl+V.

Outlook, Apple Calendar, and others
-----------------------------------
In step 4, click **Download .ics file**, then import the file:

- **Outlook (web or new Outlook):** Calendar → Add calendar → Upload from file.
- **Outlook (classic desktop):** File → Open & Export → Import/Export → Import an iCalendar (.ics) file.
- **Apple Calendar:** File → Import, or double-click the file.

An import is a one-time copy. If your schedule changes, delete the imported calendar and import a new file.

Google Cloud Console setup
--------------------------
1. Open https://console.cloud.google.com and create or select a project.
2. Enable the Google Calendar API: APIs & Services → Library → "Google Calendar API" → Enable.
3. Configure the OAuth consent screen: APIs & Services → OAuth consent screen.
   - Choose "External" and set an app name and support email.
   - Add the scope `https://www.googleapis.com/auth/calendar`.
   - For private use, keep the app in "Testing" and add yourself as a test user.
4. Create credentials: APIs & Services → Credentials → Create Credentials → OAuth client ID → Web application. Add `http://localhost:8080` as an Authorized JavaScript origin.
5. Copy the Client ID into `.env` as shown above.

Configuration
-------------
The app looks for the Client ID in this order and uses the first one it finds:

1. `js/config.local.js`, containing `window.CLIENT_ID = '...'`
2. `js/config.js`, if you replace its placeholder
3. `.env`, under `GOOGLE_CLIENT_ID=` (or `CLIENT_ID=`)

`.env` and `js/config.local.js` are gitignored. A Client ID isn't a secret: Google checks the Authorized JavaScript origins, not the ID. Still, keep real secrets out of `.env`, because the local server sends that file to the browser. The `.env` option only works when served locally; on a hosted copy, use `js/config.js`.

Development
-----------
There's no build step and no dependencies, just plain `<script>` tags.

- `index.html`: the UI
- `js/app.js`: UI wiring, Google sign-in, and the `.ics` download
- `js/parser.js`: turns a pasted schedule into event objects
- `js/calendar.js`: term naming, break dates, Google Calendar requests, and `.ics` export
- `js/buildings.js`, `js/purdue-api.js`: building addresses, course titles and credits (api.purdue.io), and the BoilerClasses link
- `test/calendar.test.js`: run it with `node test/calendar.test.js`

License
-------
MIT. See `LICENSE`.

This is an unofficial student tool, not affiliated with or endorsed by Purdue University. The BoilerClasses link format is ported from [boilerclasses](https://github.com/boilerclasses/boilerclasses) (MIT).
