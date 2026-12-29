# Album Poster

[![Live site](https://img.shields.io/badge/live-album.hxr.life-ff6b35)](https://album.hxr.life/)
[![Python](https://img.shields.io/badge/python-3.11+-3776ab)](https://www.python.org/)
[![Flask](https://img.shields.io/badge/flask-3.x-000000)](https://flask.palletsprojects.com/)

Album Poster turns any album or playlist on Spotify into a printable poster. It pulls the cover art,
tracklist, release date, runtime and label from the Spotify Web API, suggests a color palette taken from
the artwork, and renders the poster on the server with Pillow.

**Try it at [album.hxr.life](https://album.hxr.life/).**

| Classic | Standard | Frame | Basic | Full Cover |
|:-------:|:--------:|:-----:|:-----:|:----------:|
| ![Classic](examples/classic.png) | ![Standard](examples/standard.png) | ![Frame](examples/frame.png) | ![Basic](examples/basic.png) | ![Full Cover](examples/fullcover.png) |

<sub>All examples: <em>HAN</em> by Berhana.</sub>

## Features

- **Search** by artist and album with autocomplete, or paste a Spotify album or playlist link.
- **Five layouts**, plus a choice of fonts, paper finishes and aspect ratios.
- **On-canvas editing**: click any element on the poster to edit it, drag to reposition it, and use the arrow keys to nudge it.
- **Text and tracklist edits**: change the artist, title, date and label, and rename, hide or un-truncate individual tracks.
- **Colors** suggested from the cover art, plus a custom color picker and an eyedropper.
- **HD covers** through [covers.musichoarders.xyz](https://covers.musichoarders.xyz). Picking a cover applies it straight to the poster.
- **Undo history** for every change, and share links that rebuild the exact poster.
- **Export** in high resolution at a configurable size and format.
- **Today's Top Albums**: a wall of posters for the current US top albums chart, refreshed daily.
- **Community gallery** of user-submitted posters.

## How it works

| Piece | Implementation |
|---|---|
| Album data | Spotify Web API through `spotipy`, with one shared client-credentials token and an in-memory cache |
| Color palette | Adaptive palette quantization of the cover art (`src/helper.py`) |
| Rendering | Pillow. Each layout reports element bounding boxes, which drive the drag-to-edit overlay |
| Chart wall | Apple Music's public Top Albums feed, matched to Spotify and rendered in a background thread (`src/top50.py`) |
| Gallery storage | Google Drive, through a service account |

## Running locally

**Requirements:** [uv](https://docs.astral.sh/uv/) and a Spotify app from the
[Spotify developer dashboard](https://developer.spotify.com/dashboard).

```bash
git clone https://github.com/H-Bombmxpwr/MusicPoster.git
cd MusicPoster
cp keys.env.example keys.env   # then add your Spotify credentials
uv sync
uv run python app.py           # http://localhost:5000
```

To render a single poster without the web app, edit the artist and album in `local.py`, then run:

```bash
uv run python local.py
```

### Configuration

Settings are read from `keys.env` locally or from environment variables in production.

| Variable | Required | Purpose |
|---|:---:|---|
| `SPOTIPY_CLIENT_ID`, `SPOTIPY_CLIENT_SECRET` | yes | Spotify API credentials |
| `FLASK_SECRET_KEY` | yes | Session signing |
| `SPOTIPY_REDIRECT_URI` | | Only needed for "Sign in with Spotify" (personal top albums) |
| `SITE_URL` | | Public origin for canonical links, Open Graph tags and `sitemap.xml`; defaults to `https://album.hxr.life` |
| `GOOGLE_SERVICE_ACCOUNT_BASE64`, `DRIVE_FOLDER_ID` | | Community gallery storage |
| `TOP50_REFRESH_KEY` | | Requires `?key=` on `/top50-refresh` |
| `TOP50_CHART_URL` | | Overrides the chart feed (defaults to the Apple Music US Top Albums feed) |
| `PORT` | | Port for the dev server (default 5000) |

> **Spotify sign-in:** Spotify keeps new apps in Development Mode, where only accounts added in the
> developer dashboard can sign in. Everything else on the site uses app-level credentials and works
> for everyone.

### Deployment

The `Procfile` runs the app with Gunicorn (`web: gunicorn app:app`) and works on Heroku-style hosts.
Install production dependencies with `uv sync --locked --no-dev` to use the reviewed versions in `uv.lock`.

### Dependency security

Security updates are recorded in `uv.lock`, with minimum versions in `pyproject.toml` to prevent
resolving back to the affected releases. Dependabot checks the uv project daily for updates.

To audit the locked dependencies for the current Python environment:

```bash
uv export --locked --no-dev --no-emit-project --output-file /tmp/musicposter-requirements.txt
uv tool run --from pip-audit==2.10.1 pip-audit --requirement /tmp/musicposter-requirements.txt --disable-pip
```

As of December 28, 2026, all available package fixes have been applied. One advisory remains in
Pillow 13.0.0: [CVE-2026-137940 / GHSA-rr9w-vmjp-9cg9](https://github.com/advisories/GHSA-rr9w-vmjp-9cg9).
It affects integer division/modulo in `PIL.ImageMath`; no patched release is listed. The application
does not import or call `ImageMath`. This advisory is **not suppressed**, so the audit currently exits
nonzero for it. Upgrade Pillow again when a patched release is available, and reassess before adding
any ImageMath-based processing. GitHub's alert count will update after the dependency changes are pushed
and the repository is rescanned.

Run the compatibility checks after upgrades:

```bash
uv run --locked python -m unittest discover -s tests -v
```

These exercise the Flask pages plus all five poster layouts, all three shapes, raster exports,
textures and editable SVG export without using live Spotify or Google Drive credentials.

### Search indexing

- Set `SITE_URL=https://album.hxr.life` in production (or your new public origin if the domain changes).
  Canonical URLs stay on this domain even when the app is accessed through a hosting-provider alias.
- `/robots.txt` advertises `/sitemap.xml` and leaves public pages, CSS, JavaScript and images crawlable.
  Editor and account pages remain crawlable so search engines can read their `noindex` instructions.
- `/sitemap.xml` lists the seven public pages and unique album permalinks from the cached Top Albums wall.
  It omits styling parameters, account pages and transient editor pages. `/home` permanently redirects to `/`.
- Public pages have descriptions, canonical links and social preview metadata. The homepage includes
  WebSite and WebApplication structured data; album and playlist permalinks retain distinct canonical URLs.
- The homepage introduces the album poster maker. `/spotify-playlist-poster` includes a direct playlist
  creation form and explains playlist limits. `/album-poster-printing` explains formats, actual export
  sizes and print preparation. Both are linked from the homepage and have breadcrumb structured data.

After deploying, submit `https://album.hxr.life/sitemap.xml` in the existing Google Search Console
property under **Sitemaps**. Use **URL Inspection → Test live URL** for the homepage, `/about`,
`/mosaic`, `/spotify-playlist-poster`, `/album-poster-printing` and a shared poster, then request indexing for the updated pages. Check the Page Indexing
report for errors and the Performance report for searches and clicks over time. These improvements
help discovery and understanding; they do not guarantee a particular search ranking.
Google recommends allowing at least a few weeks to evaluate SEO changes; some can take months.
See [Google's SEO Starter Guide](https://developers.google.com/search/docs/fundamentals/seo-starter-guide).

Run the offline SEO checks (external services are mocked):

```bash
uv run python -m unittest discover -s tests -v
```

## Project layout

```
app.py                 Flask routes
src/album.py           Spotify album and playlist loading
src/helper.py          Poster rendering for every layout
src/top50.py           Daily chart wall
templates/             Jinja templates (home, editor, gallery, about)
static/js/             Editor scripts (state, drag layout, history, cover picker, ...)
static/css/            Stylesheets (editor.css holds the editor layout)
```

## A note on printing

Posters include album artwork and other material owned by the artists and labels. They're meant for
personal use. Check the rights before you sell prints.

## Credits

- Graphic design by Noah Sprovieri and Katie Ulinski.
- The Standard, Frame, Basic and Full Cover layouts are adapted from [Posterfy](https://github.com/avictormorais/posterfy) by avictormorais.
- HD cover search by [covers.musichoarders.xyz](https://covers.musichoarders.xyz).
- Thanks to everyone who has submitted posters or code.

Built by [Hunter](https://hxr.life).
