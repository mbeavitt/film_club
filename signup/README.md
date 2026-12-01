# Cinema trip signup

A signup page for film club cinema trips: film still, showtime, meeting point, a
spaces-left counter, first come first served with an automatic waitlist,
one-click cancelling, and a contact list for messaging everyone.

- `index.html` is the page, served by GitHub Pages at `https://mbeavitt.github.io/film_club/signup/`.
- `Code.gs` is the backend. It runs as Google Apps Script attached to a Google Sheet, which holds the trip settings and the signups.

Open `index.html` with `API_URL` left empty (or add `?demo` to the URL) to try it with made-up data.

## One-time setup (about 5 minutes)

1. Create a new Google Sheet, for example "Film Club signups".
2. Go to **Extensions → Apps Script**, delete what's there, paste in all of `Code.gs`, and save.
3. In the function dropdown pick **setup** and press **Run**. Accept the permission prompts (it needs your Sheet and permission to send email as you). This creates the **Event** and **Signups** tabs.
4. **Deploy → New deployment → Web app**. Set *Execute as*: **Me**, *Who has access*: **Anyone**. Copy the web app URL (it ends in `/exec`).
5. Paste that URL into `const API_URL = '...'` near the bottom of `index.html`, then commit and push.
6. Optional, for the film still: get a free API key at themoviedb.org (Settings → API; use the short "API Key", not the long Read Access Token), then in Apps Script go to **Project Settings → Script properties** and add `TMDB_KEY` with the key. Without it, the page shows a plain dark header and the title links to a Letterboxd search. You can also paste any image link into `image_url` on the Event tab.

If you change `Code.gs` later, use **Deploy → Manage deployments → Edit → New version** so the URL stays the same.

## Each new trip

Edit the **Event** tab. Give it a new `event_id` (any name, such as `dune-jan-2027`) so the counter starts from zero, then update the film, showtime, capacity and so on. Old signups stay in the Signups tab under their old `event_id`.

- **Capacity:** raise it at any time. The waitlist moves up automatically the next time someone opens the page, or use **Film Club → Move people off the waitlist**. People who move up get an email.
- **Open at a set time:** put a date and time in `opens_at`. Until then the page shows only a countdown (no film, time or counter) and signups are refused by the server, so it can't be got round from the browser. When the countdown ends, open pages load the trip automatically. Leave it blank to open straight away. Try it with `?demo&soon`.
- **Close signups:** set `open` to `FALSE`.
- **WhatsApp:** put a group invite link in `whatsapp_link`. It's shown to people who get a space.

## Privacy

`privacy.html` (linked from the form and the bottom of the page) promises that signups are deleted within a month of the trip. Once a trip is done and you've switched `event_id` to the next one, use **Film Club → Delete signups from past trips**. It keeps only the current trip's signups.

## Messaging everyone

In the Sheet, **Film Club → Show contact list** shows the going and waitlist emails (comma-separated, ready for BCC) and the phone numbers.

## How it works

- Signing up and cancelling run inside a script lock, so two people can't take the last space at once.
- Each signup gets a random token. The page remembers it in the browser, so returning shows "You're in" with a cancel button. The confirmation email also has a cancel link (`?cancel=<token>`), which asks for a confirming tap so that email link-scanners can't cancel anyone by accident.
- Signing up twice with the same email returns the existing signup.
- Emails go from your Google account. Google's free accounts allow about 100 emails a day, which is plenty here.
