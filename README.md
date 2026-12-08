Purdue Class Schedule → Google Calendar
=====================================

What this is
------------
A tiny client-side tool that converts Purdue class schedules into Google Calendar events and posts them using the Google Calendar REST API. I built this because I needed a quick way to move my class schedule from Unitime to my personal Google Calendar.

Quick start
-----------
1. Clone the repo and open the project directory.
2. Configure a Google OAuth client and set `http://localhost:8080` as an Authorized JavaScript origin (see "Google Cloud Console quick steps" below).
3. Serve the files from a local server:

```bash
python -m http.server 8080
```

4. Open http://localhost:8080 in your browser and follow the UI to paste a schedule, preview, then create calendar events.

Google Cloud Console — quick steps
---------------------------------
1. Open https://console.cloud.google.com and create or select a project.
2. Enable the Google Calendar API: "APIs & Services" → "Library" → search for "Google Calendar API" → Enable.
3. Configure the OAuth consent screen: "APIs & Services" → "OAuth consent screen" → choose "External", set an app name and support email, add the scope `https://www.googleapis.com/auth/calendar`, and save. For private testing keep the app in "Testing".
4. Create credentials: "APIs & Services" → "Credentials" → "Create Credentials" → "OAuth client ID" → "Web application". Add an Authorized JavaScript origin for development:

	- `http://localhost:8080`

5. Copy the **Client ID** into a `.env` file (gitignored; see `.env.example`):

```
GOOGLE_CLIENT_ID=740885833983-xxxxxxxxxxxxxxxxxxxxxxxx.apps.googleusercontent.com
```

   The app reads it at startup from the local server. `js/config.local.js` (`window.CLIENT_ID = '...'`) or editing `js/config.js` also work, and win over `.env`. Keep only non-secret values in this `.env`: the local server serves it to the browser.

**Outlook / Apple Calendar:** on the review screen, click **Download .ics** and import the file (Outlook: Add calendar → Upload from file). This needs no Client ID or sign-in.

Breaks and holidays are computed for any Fall/Spring/Summer term (checked against the Registrar's published calendars by `node test/calendar.test.js`) and can be edited on the review screen before adding.

Example `js/config.js` (local edit):

```javascript
const CLIENT_ID = '740885833983-xxxxxxxxxxxxxxxxxxxxxxxx.apps.googleusercontent.com';
window.CLIENT_ID = CLIENT_ID;
```

Config notes
------------
- Edit `js/config.js` directly to set `CLIENT_ID`. The OAuth Client ID is not a secret and can be stored in the repo if you prefer; only client secrets or other private keys must be kept out of source control.
- The app uses the Google Identity Services token flow (no server-side exchange).


Files of interest
-----------------
- `index.html`: main UI
- `js/app.js`: app wiring and token handling
- `js/parser.js`: schedule parsing logic
- `js/calendar.js`: code that POSTs events to Google Calendar

License
-------
This project is available under the MIT License — see `LICENSE`.