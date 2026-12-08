"""Today's Top Albums: a poster wall generated in the background and cached.

Posters are rendered once (random style, auto colors from the cover) and
written to static/top50/. The manifest carries a timestamp; after TTL_SECONDS a
visit kicks off a background regeneration while the stale wall keeps serving.

Chart source: Apple Music's daily US Top Albums chart (public RSS JSON), with
each entry matched to its Spotify album. Spotify blocked their own editorial
playlists (incl. Top 50 USA) from the API in Nov 2024, so that path is only a
fallback for TOP50_PLAYLIST_ID mirrors; last resort is Spotify New Releases.
"""
import json
import os
import random
import re
import threading
import time
from datetime import datetime, timezone

import requests

from src.spotify_client import get_spotify
from src.album import Album
from src.helper import Utility, POSTER_STYLES
from src.surprise import SurpriseMe

CACHE_DIR = os.path.join('static', 'top50')
MANIFEST_PATH = os.path.join(CACHE_DIR, 'manifest.json')
MATCHES_PATH = os.path.join(CACHE_DIR, 'matches.json')  # chart entry → Spotify album
CHART_SOURCE = 'Top Albums · USA'
RETRY_AFTER_FAILURE = 30 * 60  # don't re-hammer Spotify after a failed refresh
TTL_SECONDS = 24 * 3600  # the chart moves daily, so refresh daily
MANIFEST_VERSION = 2  # bump to invalidate cached walls built from an older source
PLAYLIST_ID = os.getenv('TOP50_PLAYLIST_ID', '37i9dQZEVXbLRQDuF5jeBp')

_status = {'running': False, 'done': 0, 'total': 0, 'current': None, 'error': None, 'failed_at': 0}
_lock = threading.Lock()


APPLE_CHART_URL = os.getenv(
    'TOP50_CHART_URL',
    'https://rss.marketingtools.apple.com/api/v2/us/music/most-played/50/albums.json')


def _norm(s):
    """Lowercase, drop bracketed edition tags and punctuation for fuzzy compare."""
    s = (s or '').lower()
    s = re.sub(r'[\(\[][^)\]]*[\)\]]', ' ', s)
    s = re.sub(r'\b(deluxe|edition|expanded|version|remaster(ed)?)\b', ' ', s)
    s = re.sub(r'[^a-z0-9]+', ' ', s)
    return ' '.join(s.split())


def _match_on_spotify(sp, artist, title):
    """Find the Spotify album for a chart entry. Returns a dict or None."""
    want_title, want_artist = _norm(title), _norm(artist)
    queries = [f'album:{title} artist:{artist}', f'{title} {artist}']
    for q in queries:
        try:
            res = sp.search(q=q[:250], type='album', limit=10, market='US')
        except Exception as e:
            print(f"Top50 search failed for {artist} - {title}: {e}")
            continue
        candidates = (res.get('albums') or {}).get('items') or []
        best, best_score = None, 0
        for a in candidates:
            if not a:
                continue
            got_title = _norm(a.get('name'))
            got_artists = [_norm(x.get('name')) for x in a.get('artists', [])]
            score = 0
            if got_title == want_title:
                score += 3
            elif want_title and (want_title in got_title or got_title in want_title):
                score += 2
            if any(ga and (ga in want_artist or want_artist in ga) for ga in got_artists):
                score += 2
            elif want_artist.startswith('various'):
                score += 1
            # Prefer the exact edition (e.g. Deluxe) when names match verbatim
            if (a.get('name') or '').lower() == title.lower():
                score += 1
            if score > best_score:
                best, best_score = a, score
        if best and best_score >= 4:
            return {
                'id': best['id'],
                'name': best.get('name', title),
                'artist': best['artists'][0]['name'] if best.get('artists') else artist,
            }
    return None


def _fetch_chart_albums():
    """Return (source_label, [{'id','name','artist','rank'}, ...]).

    Primary: Apple Music's daily US Top Albums chart (public, no auth),
    matched to Spotify album ids. Fallbacks: a configured Spotify playlist
    (only works for user-maintained mirrors since Spotify locked editorial
    playlists in Nov 2024), then Spotify US New Releases.
    """
    sp = get_spotify()

    try:
        resp = requests.get(APPLE_CHART_URL, timeout=15)
        resp.raise_for_status()
        results = resp.json()['feed']['results']
        # Most of the chart carries over day to day; reuse earlier matches so a
        # refresh only searches Spotify for albums that are new to the chart.
        cache = _load_json(MATCHES_PATH) or {}
        albums, seen = [], set()
        for rank, r in enumerate(results, start=1):
            key = f"{r.get('artistName', '')}||{r.get('name', '')}"
            match = cache.get(key)
            if match is None:
                match = _match_on_spotify(sp, r.get('artistName', ''), r.get('name', ''))
                if match:
                    cache[key] = match
            match = dict(match) if match else None
            if match and match['id'] not in seen:
                seen.add(match['id'])
                match['rank'] = rank
                albums.append(match)
        _save_json(MATCHES_PATH, cache)
        if len(albums) >= 10:
            return CHART_SOURCE, albums
        print(f"Top50: only matched {len(albums)} chart albums; trying fallbacks")
    except Exception as e:
        print(f"Top50 Apple chart unavailable ({e}); trying fallbacks")

    try:
        items = sp.playlist_items(PLAYLIST_ID, limit=50)['items']
        albums, seen = [], set()
        for it in items or []:
            track = (it or {}).get('track') or {}
            al = track.get('album') or {}
            if al.get('id') and al['id'] not in seen:
                seen.add(al['id'])
                albums.append({
                    'id': al['id'],
                    'name': al.get('name', ''),
                    'artist': al['artists'][0]['name'] if al.get('artists') else '',
                    'rank': len(albums) + 1,
                })
        if albums:
            return 'Top 50 · USA', albums
    except Exception as e:
        print(f"Top50 playlist unavailable ({e}); falling back to US new releases")

    releases = sp.new_releases(country='US', limit=50)['albums']['items']
    albums = [{
        'id': a['id'],
        'name': a.get('name', ''),
        'artist': a['artists'][0]['name'] if a.get('artists') else '',
        'rank': i,
    } for i, a in enumerate((a for a in releases if a), start=1)]
    return 'New Releases · USA', albums


def _load_json(path):
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return None


def _save_json(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f)
    os.replace(tmp, path)


def load_manifest():
    return _load_json(MANIFEST_PATH)


def manifest_fresh(manifest):
    return (bool(manifest)
            and manifest.get('version') == MANIFEST_VERSION
            and (time.time() - manifest.get('generated_at', 0)) < TTL_SECONDS)


def get_status():
    status = dict(_status)
    manifest = load_manifest()
    status['ready'] = bool(manifest)
    status['fresh'] = manifest_fresh(manifest)
    return status


def _generate():
    try:
        os.makedirs(CACHE_DIR, exist_ok=True)
        source, albums = _fetch_chart_albums()

        # The chart couldn't be read (network / rate limit). If we already have
        # a real chart wall, keep serving it rather than swapping in the much
        # less relevant fallback; try again after a cooldown.
        previous = load_manifest()
        if source != CHART_SOURCE and previous and previous.get('source') == CHART_SOURCE:
            _status['error'] = f'chart unavailable, kept previous wall (got {source})'
            _status['failed_at'] = time.time()
            print(f"Top50: {_status['error']}")
            return

        _status.update(done=0, total=len(albums), error=None)
        surprise = SurpriseMe()
        items = []

        for entry in albums:
            _status['current'] = entry.get('name')
            try:
                album = Album('', '', album_id=entry['id'])
                if not album.album_found:
                    continue

                style = random.choice(POSTER_STYLES)
                utility = Utility(album, resolution='low', style=style)
                colors = utility.get_cover_colors(6)
                bg = colors[0]
                txt = surprise.find_contrasting_color(colors[1:], bg)
                bg_hex = '#%02x%02x%02x' % tuple(bg[:3])
                txt_hex = '#%02x%02x%02x' % tuple(txt[:3])

                album.setColors(bg_hex, txt_hex)
                poster = utility.buildPoster()
                filename = f"{album.album_id}.webp"
                poster.convert('RGB').save(
                    os.path.join(CACHE_DIR, filename), 'WEBP', quality=80)

                items.append({
                    'rank': entry.get('rank'),
                    'id': album.album_id,
                    'name': album.album_name,
                    'artist': album.artist_name,
                    'style': style,
                    'background': bg_hex,
                    'text': txt_hex,
                    'file': filename,
                })
            except Exception as e:
                print(f"Top50 poster failed for {entry.get('name')}: {e}")
            finally:
                _status['done'] += 1

        manifest = {
            'version': MANIFEST_VERSION,
            'generated_at': time.time(),
            'generated_iso': datetime.now(timezone.utc).strftime('%B %d, %Y'),
            'source': source,
            'items': items,
        }
        _save_json(MANIFEST_PATH, manifest)
        if source != CHART_SOURCE:
            # Served a fallback; retry the real chart after the cooldown
            _status['failed_at'] = time.time()
        print(f"Top50 wall generated: {len(items)} posters from {source}")
    except Exception as e:
        _status['error'] = str(e)
        _status['failed_at'] = time.time()
        print(f"Top50 generation failed: {e}")
    finally:
        _status['running'] = False
        _status['current'] = None


def ensure_top50(force=False):
    """Return the current manifest (possibly stale or None). If it's missing,
    stale, or force=True, kick off a background regeneration — the caller
    keeps serving whatever exists meanwhile."""
    manifest = load_manifest()
    if not force:
        fresh = manifest_fresh(manifest)
        # A fallback wall is "fresh" by age but should upgrade to the real chart
        if fresh and manifest.get('source') == CHART_SOURCE:
            return manifest
        if manifest and time.time() - _status['failed_at'] < RETRY_AFTER_FAILURE:
            return manifest

    with _lock:
        if not _status['running']:
            _status['running'] = True
            _status['done'] = 0
            _status['total'] = 0
            _status['current'] = None
            _status['error'] = None
            threading.Thread(target=_generate, daemon=True).start()

    return manifest
