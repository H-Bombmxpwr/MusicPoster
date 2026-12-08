/**
 * HD cover search via covers.musichoarders.xyz (COV).
 *
 * Uses COV's documented "remote" protocol: opening the site with
 * remote.port=browser puts it in puppet mode, and clicking a cover posts a
 * message back to window.opener:
 *
 *     JSON.stringify({ type: "pick", action: "primary", bigCoverUrl, ... })
 *
 * so a picked cover lands on the poster with no copy/paste. Their terms ask
 * integrations to credit the site with its full address — see the note under
 * the cover buttons in result.html.
 */

const COV_ORIGIN = 'https://covers.musichoarders.xyz';

// COV reads enabled sources from ?sources= or, failing that, from its own
// localStorage — which is empty in a fresh popup and produces "At least one
// source must be selected". COV allows at most 9 active sources, so keep
// this list to 9, ordered by typical cover resolution.
const COV_SOURCES = [
    'applemusic', 'qobuz', 'tidal', 'deezer', 'amazonmusic',
    'bandcamp', 'spotify', 'discogs', 'musicbrainz'
].join(',');

let coverPickerWindow = null;
let coverPickedThisSession = false;

/**
 * Open the picker. Must run synchronously inside the click handler: Safari
 * and fullscreen macOS windows turn delayed window.open calls into blocked
 * popups or plain tabs.
 */
function openCoverPicker() {
    const artist = document.getElementById('edit-artist')?.value.trim() ||
                   document.getElementById('current-artist')?.value || '';
    const album = document.getElementById('edit-album')?.value.trim() ||
                  document.getElementById('current-album')?.value || '';

    if (!artist && !album) {
        alert('Please search for an album first');
        return;
    }

    const params = new URLSearchParams({
        artist: artist,
        album: album,
        country: 'us',
        resolution: '1000',
        sources: COV_SOURCES,
        'remote.port': 'browser',
        'remote.agent': 'AlbumPoster/1.0',
        'remote.text': 'Click a cover to use it on your poster'
    });
    const url = `${COV_ORIGIN}/?${params.toString()}`;

    // Size the popup to fit the screen and centre it over the current window
    const width = Math.min(1100, (window.screen.availWidth || 1200) - 80);
    const height = Math.min(780, (window.screen.availHeight || 900) - 80);
    const baseX = window.screenX ?? window.screenLeft ?? 0;
    const baseY = window.screenY ?? window.screenTop ?? 0;
    const left = Math.max(0, Math.round(baseX + (window.outerWidth - width) / 2));
    const top = Math.max(0, Math.round(baseY + (window.outerHeight - height) / 2));

    if (coverPickerWindow && !coverPickerWindow.closed) {
        coverPickerWindow.focus();
        return;
    }

    coverPickedThisSession = false;
    coverPickerWindow = window.open(
        url,
        'CoverPicker',
        `popup=yes,width=${width},height=${height},left=${left},top=${top},resizable=yes,scrollbars=yes`
    );

    if (!coverPickerWindow) {
        promptForManualUrl('Your browser blocked the popup. Allow popups for this site, or paste an image link below.');
        return;
    }

    coverPickerWindow.focus();
    showCoverPickerLoading();
    pollPopupClose();
}

/**
 * Messages from the COV popup (JSON strings per their protocol)
 */
window.addEventListener('message', function(event) {
    if (event.origin !== COV_ORIGIN) return;

    let data = event.data;
    if (typeof data === 'string') {
        try {
            data = JSON.parse(data);
        } catch (e) {
            return;
        }
    }
    if (!data || typeof data !== 'object' || data.type !== 'pick') return;

    const coverUrl = data.bigCoverUrl || data.smallCoverUrl;
    if (!coverUrl) return;

    coverPickedThisSession = true;
    applyCoverFromPicker(coverUrl);
});

/**
 * Apply a picked cover: fill the URL field, close the popup, re-render
 */
function applyCoverFromPicker(coverUrl) {
    const coverInput = document.getElementById('edit-cover-url');
    if (coverInput) {
        coverInput.value = coverUrl;
    }

    const customCoverInput = document.getElementById('custom-cover-input');
    if (customCoverInput) {
        customCoverInput.style.display = 'block';
    }

    if (coverPickerWindow && !coverPickerWindow.closed) {
        coverPickerWindow.close();
    }
    window.focus();

    hideCoverPickerLoading();
    clearCoverHint();
    showCoverAppliedMessage();
    if (typeof applyCustomChanges === 'function') {
        applyCustomChanges();
    }
}

function showCoverPickerLoading() {
    const btn = document.querySelector('.hires-cover-btn');
    if (btn && !btn.classList.contains('loading')) {
        btn.classList.add('loading');
        btn.dataset.originalText = btn.innerHTML;
        btn.innerHTML = `
            <svg class="spin" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
                <path d="M12 4V2A10 10 0 0 0 2 12h2a8 8 0 0 1 8-8z"/>
            </svg>
            Picker open…
        `;
    }
}

function hideCoverPickerLoading() {
    const btn = document.querySelector('.hires-cover-btn');
    if (btn && btn.dataset.originalText) {
        btn.classList.remove('loading');
        btn.innerHTML = btn.dataset.originalText;
        delete btn.dataset.originalText;
    }
}

function showCoverAppliedMessage() {
    const section = document.querySelector('.album-cover-section');
    if (!section) return;

    section.querySelector('.cover-applied-msg')?.remove();

    const msg = document.createElement('div');
    msg.className = 'cover-applied-msg';
    msg.innerHTML = `
        <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
            <path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/>
        </svg>
        New cover applied.
    `;
    section.appendChild(msg);
    setTimeout(() => msg.remove(), 4000);
}

/**
 * When the popup closes without a pick, offer the manual paste route
 */
function pollPopupClose() {
    if (!coverPickerWindow) return;
    if (coverPickerWindow.closed) {
        coverPickerWindow = null;
        hideCoverPickerLoading();
        if (!coverPickedThisSession) {
            promptForManualUrl('No cover picked. You can also right-click a cover, copy its image address, and paste it here.');
        }
        return;
    }
    setTimeout(pollPopupClose, 500);
}

function clearCoverHint() {
    document.querySelector('.album-cover-section .cover-hint-msg')?.remove();
}

function promptForManualUrl(text) {
    const customCoverInput = document.getElementById('custom-cover-input');
    if (customCoverInput) {
        customCoverInput.style.display = 'block';
    }

    const section = document.querySelector('.album-cover-section');
    if (!section) return;

    clearCoverHint();
    const msg = document.createElement('div');
    msg.className = 'cover-hint-msg';
    msg.innerHTML = `
        <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
            <path d="M11 7h2v2h-2zm0 4h2v6h-2zm1-9C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8 8 3.59 8 8-3.59 8-8 8z"/>
        </svg>
        <span></span>
    `;
    msg.querySelector('span').textContent = text;
    section.appendChild(msg);
    setTimeout(() => msg.remove(), 12000);
}

// Close the picker if the editor goes away
window.addEventListener('beforeunload', () => {
    if (coverPickerWindow && !coverPickerWindow.closed) coverPickerWindow.close();
});

document.addEventListener('DOMContentLoaded', function() {
    const hiresBtn = document.querySelector('.hires-cover-btn');
    if (hiresBtn) {
        hiresBtn.addEventListener('click', function(e) {
            e.preventDefault();
            openCoverPicker();
        });
    }
});
