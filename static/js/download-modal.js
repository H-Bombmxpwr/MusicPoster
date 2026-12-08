/**
 * Export dialog + quick save.
 *
 * Every download goes through /download-poster, which renders the poster at
 * the chosen size and returns the file's raw bytes. We turn that into a Blob
 * and click a temporary link — reliable for multi-megabyte files in every
 * browser, unlike the old base64 data: URLs.
 */

const DL_SIZES = {
    low:    { label: 'Small',  scale: 0.5, hint: 'Web & sharing' },
    medium: { label: 'Medium', scale: 1,   hint: 'Phone wallpaper' },
    high:   { label: 'Large',  scale: 2,   hint: 'Prints up to A3' },
    ultra:  { label: 'Ultra',  scale: 3,   hint: 'Large prints' }
};

const DL_FORMATS = {
    png: { label: 'PNG', desc: 'Lossless, best quality' },
    jpg: { label: 'JPG', desc: 'Smaller file, print shops' },
    svg: { label: 'SVG', desc: 'Vector, editable text' }
};

const DL_ASPECT_BASE = {
    poster: [740, 1200],
    square: [740, 740],
    phone: [740, 1316]
};

let downloadModalOpen = false;
let selectedResolution = 'high';
let selectedFormat = 'png';
let selectedDpi = 300;

function openDownloadModal() {
    let modal = document.getElementById('download-modal-overlay');
    if (!modal) {
        modal = createDownloadModal();
        document.body.appendChild(modal);
    }
    setDpi(selectedDpi);   // also refreshes sizes + summary for the current shape
    requestAnimationFrame(() => modal.classList.add('active'));
    downloadModalOpen = true;
    document.body.style.overflow = 'hidden';
    setTimeout(() => modal.querySelector('.resolution-card.selected')?.focus(), 50);
}

function closeDownloadModal() {
    const modal = document.getElementById('download-modal-overlay');
    if (modal) modal.classList.remove('active');
    downloadModalOpen = false;
    setTimeout(() => { document.body.style.overflow = ''; }, 250);
}

function _posterPixels(resolution) {
    const aspect = (window.PosterState && PosterState.aspect) || 'poster';
    const [bw, bh] = DL_ASPECT_BASE[aspect] || DL_ASPECT_BASE.poster;
    const s = DL_SIZES[resolution].scale;
    return [Math.round(bw * s), Math.round(bh * s)];
}

function createDownloadModal() {
    const overlay = document.createElement('div');
    overlay.className = 'download-modal-overlay';
    overlay.id = 'download-modal-overlay';
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) closeDownloadModal();
    });

    const sizeCards = Object.entries(DL_SIZES).map(([key, s]) => `
        <button type="button" class="resolution-card ${key === selectedResolution ? 'selected' : ''}"
                data-resolution="${key}" onclick="selectResolution('${key}')">
            <span class="resolution-card-name">${s.label}</span>
            <span class="resolution-card-size"></span>
            <span class="resolution-card-hint">${s.hint}</span>
        </button>`).join('');

    const formatCards = Object.entries(DL_FORMATS).map(([key, f]) => `
        <button type="button" class="format-card ${key === selectedFormat ? 'selected' : ''}"
                data-format="${key}" onclick="selectFormat('${key}')">
            <span class="format-card-name">${f.label}</span>
            <span class="format-card-desc">${f.desc}</span>
        </button>`).join('');

    overlay.innerHTML = `
        <div class="download-modal" role="dialog" aria-modal="true" aria-labelledby="download-modal-title">
            <div class="download-modal-header">
                <h2 class="download-modal-title" id="download-modal-title">Export poster</h2>
                <button type="button" class="download-modal-close" onclick="closeDownloadModal()" aria-label="Close">
                    <svg viewBox="0 0 24 24"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>
                </button>
            </div>

            <div class="download-option-group">
                <span class="download-option-label">Format</span>
                <div class="format-options">${formatCards}</div>
            </div>

            <div class="download-option-group" id="size-option-group">
                <span class="download-option-label">Size</span>
                <div class="resolution-options">${sizeCards}</div>
            </div>

            <div class="download-option-group" id="dpi-option-group">
                <div class="dpi-header">
                    <span class="download-option-label">Print density</span>
                    <span class="dpi-value"><span id="dpi-value">300</span> DPI</span>
                </div>
                <input type="range" class="dpi-slider" id="dpi-slider"
                       min="72" max="600" value="300" step="1"
                       oninput="updateDpi(this.value)" aria-label="DPI">
                <div class="dpi-presets">
                    <button type="button" class="dpi-preset" data-dpi="72" onclick="setDpi(72)">72</button>
                    <button type="button" class="dpi-preset" data-dpi="150" onclick="setDpi(150)">150</button>
                    <button type="button" class="dpi-preset" data-dpi="300" onclick="setDpi(300)">300</button>
                    <button type="button" class="dpi-preset" data-dpi="600" onclick="setDpi(600)">600</button>
                </div>
            </div>

            <div class="download-summary" id="download-summary"></div>

            <button type="button" class="download-modal-btn" id="modal-download-btn" onclick="downloadWithOptions()">
                <svg viewBox="0 0 24 24"><path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z"/></svg>
                <span>Download</span>
            </button>
            <p class="download-error" id="download-error" role="alert" hidden></p>
        </div>
    `;
    return overlay;
}

function selectResolution(resolution) {
    if (!DL_SIZES[resolution]) return;
    selectedResolution = resolution;
    document.querySelectorAll('.resolution-card').forEach(c =>
        c.classList.toggle('selected', c.dataset.resolution === resolution));
    refreshDownloadSummary();
}

function selectFormat(format) {
    if (!DL_FORMATS[format]) return;
    selectedFormat = format;
    document.querySelectorAll('.format-card').forEach(c =>
        c.classList.toggle('selected', c.dataset.format === format));
    refreshDownloadSummary();
}

function updateDpi(value) {
    selectedDpi = parseInt(value, 10) || 300;
    const el = document.getElementById('dpi-value');
    if (el) el.textContent = selectedDpi;
    document.querySelectorAll('.dpi-preset').forEach(p =>
        p.classList.toggle('selected', parseInt(p.dataset.dpi, 10) === selectedDpi));
    refreshDownloadSummary();
}

function setDpi(value) {
    const slider = document.getElementById('dpi-slider');
    if (slider) slider.value = value;
    updateDpi(value);
}

/**
 * Sizes on the cards follow the poster's shape; the summary line says what
 * the file actually is (DPI doesn't change pixels, only the print size).
 */
function refreshDownloadSummary() {
    document.querySelectorAll('.resolution-card').forEach(card => {
        const [w, h] = _posterPixels(card.dataset.resolution);
        const el = card.querySelector('.resolution-card-size');
        if (el) el.textContent = `${w} × ${h}`;
    });

    const isSvg = selectedFormat === 'svg';
    const dpiGroup = document.getElementById('dpi-option-group');
    if (dpiGroup) dpiGroup.hidden = isSvg;

    const summary = document.getElementById('download-summary');
    if (!summary) return;
    const [w, h] = _posterPixels(selectedResolution);
    if (isSvg) {
        summary.innerHTML = `Vector file at ${w} × ${h}. Text stays editable in Illustrator, Figma or Inkscape. ` +
            `The cover and Spotify code are embedded images, and the paper finish isn't included.`;
    } else {
        const inW = (w / selectedDpi).toFixed(1);
        const inH = (h / selectedDpi).toFixed(1);
        const cmW = (w / selectedDpi * 2.54).toFixed(1);
        const cmH = (h / selectedDpi * 2.54).toFixed(1);
        const quality = selectedDpi >= 300 ? 'sharp print quality'
                      : selectedDpi >= 150 ? 'good for viewing at a distance'
                      : 'screen quality';
        summary.innerHTML = `<strong>${w} × ${h} px</strong> ${DL_FORMATS[selectedFormat].label}. ` +
            `Prints at ${inW} × ${inH} in (${cmW} × ${cmH} cm), ${quality}.`;
    }
}

function _exportState() {
    if (window.PosterState) {
        PosterState.syncFromForm();
        return PosterState.getState();
    }
    return {
        artist: document.getElementById('current-artist')?.value,
        album: document.getElementById('current-album')?.value,
        style: document.getElementById('poster-style')?.value || 'classic',
        background: document.getElementById('current-background-color')?.value,
        text: document.getElementById('current-text-color')?.value,
        tabulated: document.getElementById('tabulated')?.checked || false,
        dotted: document.getElementById('dotted')?.checked || false,
        custom_cover_url: document.getElementById('edit-cover-url')?.value.trim() || null,
        removed_tracks: [],
        custom_tracks: {}
    };
}

/**
 * Render on the server and save the file. Resolves true on success.
 */
async function requestPosterDownload(resolution, format, dpi) {
    const postData = _exportState();
    if (!postData.artist || !postData.album) {
        throw new Error('Missing artist or album information');
    }
    Object.assign(postData, { resolution, format, dpi });

    const response = await fetch('/download-poster', {
        method: 'POST',
        body: JSON.stringify(postData),
        headers: { 'Content-Type': 'application/json' }
    });
    if (!response.ok) {
        let msg = `Export failed (${response.status})`;
        try { msg = (await response.json()).error || msg; } catch (e) { /* not JSON */ }
        throw new Error(msg);
    }

    const blob = await response.blob();
    const headerName = response.headers.get('X-Filename');
    const filename = headerName ? decodeURIComponent(headerName) : `poster.${format}`;
    saveBlob(blob, filename);
    return true;
}

function saveBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
    // Revoking immediately can cancel the download in Safari/Firefox
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

async function downloadWithOptions() {
    const btn = document.getElementById('modal-download-btn');
    const err = document.getElementById('download-error');
    if (err) err.hidden = true;
    if (btn) {
        btn.disabled = true;
        btn.classList.add('loading');
        btn.querySelector('span').textContent = 'Rendering…';
    }
    try {
        await requestPosterDownload(selectedResolution, selectedFormat, selectedDpi);
        closeDownloadModal();
    } catch (e) {
        console.error('Export failed:', e);
        if (err) {
            err.textContent = `${e.message}. Please try again.`;
            err.hidden = false;
        }
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.classList.remove('loading');
            btn.querySelector('span').textContent = 'Download';
        }
    }
}

/**
 * Top-bar "Quick save": large PNG at 300 DPI, no dialog.
 */
async function quickDownload(event) {
    if (event) event.preventDefault();
    const btn = document.getElementById('download-link');
    if (btn?.classList.contains('busy')) return;
    const label = btn?.querySelector('span');
    const original = label?.textContent;
    btn?.classList.add('busy');
    if (label) label.textContent = 'Saving…';
    try {
        await requestPosterDownload('high', 'png', 300);
    } catch (e) {
        console.error('Quick save failed:', e);
        alert('Could not save the poster. Please try again.');
    } finally {
        btn?.classList.remove('busy');
        if (label) label.textContent = original;
    }
}

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && downloadModalOpen) closeDownloadModal();
});

document.addEventListener('DOMContentLoaded', () => {
    const quick = document.getElementById('download-link');
    if (quick) quick.addEventListener('click', quickDownload);
});
