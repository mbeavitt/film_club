# Darwin Film Club Poster Generator

You can make a poster using our default template using this web tool:

**https://mbeavitt.github.io/film_club/**

## How to use it

1. Open the link above in any web browser.
2. Fill in the fields on the left - the event details at the top, then each film's date, title and director. The poster updates live as you type.
   - Tip: type the first film's date (e.g. `22 Mar`) and the other dates auto-fill one week apart. You can still edit them by hand.
3. Tweak the look if you like (all optional):
   - Seed - a number that picks the background design. Same number = same background; hit "Random" for a different one.
   - Background sliders (Count / Size / Spread / Opacity) - adjust the coloured glow blobs behind the text. Hover over each for a hint.
4. Save your poster:
   - Export JPEG - a shareable image for WhatsApp etc.
   - Print PDF - an A4 sheet; pick the layout from the dropdown next to the button: 1 × A4, 2 × A5 side-by-side, or 4 × A6 in a grid (with cut guides)

## Cinema trip signup

A signup page for cinema trips (spaces-left counter, waitlist, email confirmations, one-click cancel):

**https://mbeavitt.github.io/film_club/signup/**

The backend is a Google Sheet with Apps Script. Setup and how to run each trip are in [`signup/README.md`](signup/README.md).

### For whoever maintains this

The whole app is a single self-contained file, [`index.html`](index.html). It's hosted for free on GitHub Pages from the `main` branch. To change anything, edit `index.html`, commit, and push - the live site should update within a about a minute.

`past_posters/` holds previously generated schedules for reference :)
