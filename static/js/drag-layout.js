/**
 * On-canvas editing for the poster preview.
 *
 * The server reports a normalized bounding box (0-1 fractions of the canvas)
 * for every element it drew. Each box becomes a live handle over the preview:
 *
 *   hover  → outline + label
 *   drag   → move the element (stored in PosterState.offsets, base 740px units)
 *   click  → select it and open a small inline editor next to it
 *   arrows → nudge the selected element (Shift = bigger steps)
 *   Esc    → deselect
 *
 * Inline editors write into the same sidebar inputs the inspector uses, so
 * both views always agree and every change flows through the normal render
 * path (and therefore into undo history).
 */

const DragLayout = {
    boxes: {},          // { name: [x, y, w, h] } normalized 0-1
    outlines: false,    // "Outlines" toggle: always show every handle
    overlay: null,
    popover: null,
    selected: null,
    nudgeTimer: null,

    BASE_WIDTH: 740,

    LABELS: {
        cover: 'Cover',
        artist: 'Artist',
        album: 'Album',
        tracks: 'Tracklist',
        date: 'Date',
        runtime: 'Runtime',
        label: 'Label',
        banner: 'Spotify Code',
        squares: 'Color swatches'
    },

    // Which sidebar input backs each text element
    TEXT_FIELDS: {
        artist: 'edit-artist',
        album: 'edit-album',
        date: 'edit-date',
        label: 'edit-label'
    },

    init() {
        const container = document.querySelector('.poster-container');
        const img = document.getElementById('poster-img');
        if (!container || !img) return;

        container.style.position = 'relative';

        this.overlay = document.createElement('div');
        this.overlay.id = 'drag-layout-overlay';
        this.overlay.className = 'drag-layout-overlay';
        container.appendChild(this.overlay);

        this.popover = document.createElement('div');
        this.popover.className = 'canvas-popover';
        this.popover.hidden = true;
        container.appendChild(this.popover);
        // Clicks inside the popover must not bubble to the "click outside" handler
        this.popover.addEventListener('pointerdown', (e) => e.stopPropagation());

        const dataEl = document.getElementById('element-boxes-data');
        if (dataEl) {
            try {
                this.boxes = JSON.parse(dataEl.textContent) || {};
            } catch (e) {
                this.boxes = {};
            }
        }

        window.addEventListener('resize', () => this.render());
        img.addEventListener('load', () => this.render());

        // Click on empty stage → deselect
        document.addEventListener('pointerdown', (e) => {
            if (!this.selected) return;
            if (e.target.closest('.drag-handle, .canvas-popover, .color-picker-modal, .color-picker-overlay')) return;
            this.select(null);
        });

        document.addEventListener('keydown', (e) => this._onKey(e));

        this.render();
        this._syncResetButton();
    },

    setBoxes(boxes) {
        if (boxes && typeof boxes === 'object') {
            this.boxes = boxes;
            this.render();
        }
        this._syncResetButton();
    },

    // "Outlines" button — show every handle without hovering
    toggle() {
        this.outlines = !this.outlines;
        const btn = document.getElementById('move-elements-btn');
        if (btn) btn.classList.toggle('active', this.outlines);
        if (this.overlay) this.overlay.classList.toggle('show-all', this.outlines);
    },

    reset() {
        if (!window.PosterState) return;
        PosterState.offsets = {};
        this._rerender();
    },

    resetElement(name) {
        if (!window.PosterState || !PosterState.offsets[name]) return;
        const next = Object.assign({}, PosterState.offsets);
        delete next[name];
        PosterState.offsets = next;
        this._rerender();
    },

    render() {
        if (!this.overlay) return;
        this.overlay.innerHTML = '';

        const img = document.getElementById('poster-img');
        if (!img || !img.clientWidth) return;

        // Draw big elements first so smaller ones (text) sit on top and win clicks
        const entries = Object.entries(this.boxes)
            .sort((a, b) => (b[1][2] * b[1][3]) - (a[1][2] * a[1][3]));

        for (const [name, box] of entries) {
            const handle = document.createElement('div');
            handle.className = 'drag-handle';
            if (name === this.selected) handle.classList.add('selected');
            handle.dataset.element = name;
            handle.tabIndex = -1;
            handle.style.left = (box[0] * 100) + '%';
            handle.style.top = (box[1] * 100) + '%';
            handle.style.width = (box[2] * 100) + '%';
            handle.style.height = (box[3] * 100) + '%';
            handle.title = `${this.LABELS[name] || name} — click to edit, drag to move`;

            const tag = document.createElement('span');
            tag.className = 'drag-handle-tag';
            tag.textContent = this.LABELS[name] || name;
            handle.appendChild(tag);

            handle.addEventListener('pointerdown', (e) => this._startDrag(e, handle, name));
            handle.addEventListener('dblclick', (e) => {
                e.preventDefault();
                this.select(name, { focus: true });
            });
            this.overlay.appendChild(handle);
        }

        if (this.selected && !this.boxes[this.selected]) {
            this.select(null);
        } else {
            this._positionPopover();
        }
    },

    // ── Selection + inline editor ──

    select(name, opts = {}) {
        this.selected = name;
        if (this.overlay) {
            this.overlay.querySelectorAll('.drag-handle').forEach(h =>
                h.classList.toggle('selected', h.dataset.element === name));
            this.overlay.classList.toggle('has-selection', !!name);
        }
        if (!name) {
            this.popover.hidden = true;
            this.popover.innerHTML = '';
            return;
        }
        this._buildPopover(name);
        this.popover.hidden = false;
        this._positionPopover();
        if (opts.focus) {
            const input = this.popover.querySelector('input');
            if (input) { input.focus(); input.select(); }
        }
    },

    _buildPopover(name) {
        const p = this.popover;
        const label = this.LABELS[name] || name;
        const moved = window.PosterState && PosterState.offsets && PosterState.offsets[name];
        let body = '';

        if (this.TEXT_FIELDS[name]) {
            const src = document.getElementById(this.TEXT_FIELDS[name]);
            body = `
                <form class="cp-form" data-kind="text">
                    <input type="text" class="cp-input" value="${this._esc(src ? src.value : '')}"
                           placeholder="${label}…" aria-label="${label}">
                    <button type="submit" class="cp-btn primary" title="Apply (Enter)">
                        <svg viewBox="0 0 24 24"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>
                    </button>
                </form>`;
        } else if (name === 'cover') {
            body = `
                <div class="cp-actions">
                    <button type="button" class="cp-btn" data-act="hd">Find HD cover</button>
                    <button type="button" class="cp-btn" data-act="url">Image URL…</button>
                </div>
                <form class="cp-form" data-kind="cover" hidden>
                    <input type="text" class="cp-input" placeholder="https://…" aria-label="Cover image URL">
                    <button type="submit" class="cp-btn primary" title="Apply (Enter)">
                        <svg viewBox="0 0 24 24"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>
                    </button>
                </form>`;
        } else if (name === 'tracks') {
            body = `
                <div class="cp-actions">
                    <button type="button" class="cp-btn" data-act="tracks">Edit track names…</button>
                </div>`;
        } else if (name === 'squares') {
            body = `
                <div class="cp-actions">
                    <button type="button" class="cp-btn" data-act="bg">Background color…</button>
                    <button type="button" class="cp-btn" data-act="fg">Text color…</button>
                </div>`;
        }

        p.innerHTML = `
            <div class="cp-head">
                <span class="cp-title">${label}</span>
                <div class="cp-head-actions">
                    ${moved ? `<button type="button" class="cp-icon" data-act="reset" title="Reset position">
                        <svg viewBox="0 0 24 24"><path d="M12 5V1L7 6l5 5V7c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6H4c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8z"/></svg>
                    </button>` : ''}
                    <button type="button" class="cp-icon" data-act="close" title="Close (Esc)">
                        <svg viewBox="0 0 24 24"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>
                    </button>
                </div>
            </div>
            ${body}
            <div class="cp-hint">Drag to move · ←↑→↓ nudge · Shift for more</div>`;

        p.querySelectorAll('[data-act]').forEach(btn =>
            btn.addEventListener('click', () => this._action(btn.dataset.act, name)));

        p.querySelectorAll('form').forEach(form => {
            form.addEventListener('submit', (e) => {
                e.preventDefault();
                const value = form.querySelector('input').value.trim();
                if (form.dataset.kind === 'text') {
                    const src = document.getElementById(this.TEXT_FIELDS[name]);
                    if (src) src.value = value;
                    if (typeof applyCustomChanges === 'function') applyCustomChanges();
                } else if (form.dataset.kind === 'cover' && value) {
                    const src = document.getElementById('edit-cover-url');
                    if (src) src.value = value;
                    if (typeof applyCustomChanges === 'function') applyCustomChanges();
                }
                this.select(null);
            });
        });
    },

    _action(act, name) {
        switch (act) {
            case 'close':
                this.select(null);
                break;
            case 'reset':
                this.resetElement(name);
                this.select(null);
                break;
            case 'hd': {
                const btn = document.querySelector('.hires-cover-btn');
                if (btn) btn.click();
                this.select(null);
                break;
            }
            case 'url': {
                const form = this.popover.querySelector('form[data-kind="cover"]');
                if (form) {
                    form.hidden = false;
                    form.querySelector('input').focus();
                }
                break;
            }
            case 'tracks':
                this.select(null);
                this._openPanel('tracks');
                break;
            case 'bg':
                this.select(null);
                if (typeof openBackgroundColorPicker === 'function') openBackgroundColorPicker();
                break;
            case 'fg':
                this.select(null);
                if (typeof openTextColorPicker === 'function') openTextColorPicker();
                break;
        }
    },

    _openPanel(key) {
        const panel = document.querySelector(`.panel[data-panel="${key}"]`);
        if (!panel) return;
        panel.open = true;
        panel.classList.add('flash');
        setTimeout(() => panel.classList.remove('flash'), 900);
        panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    },

    _positionPopover() {
        if (!this.selected || !this.popover || this.popover.hidden) return;
        const box = this.boxes[this.selected];
        const img = document.getElementById('poster-img');
        if (!box || !img) return;

        const W = img.clientWidth, H = img.clientHeight;
        const pw = this.popover.offsetWidth || 260;
        const ph = this.popover.offsetHeight || 90;
        const gap = 10;

        // Prefer below the element; flip above if it would run off the poster
        let top = (box[1] + box[3]) * H + gap;
        if (top + ph > H + 40 && box[1] * H - ph - gap > -40) {
            top = box[1] * H - ph - gap;
        }
        let left = (box[0] + box[2] / 2) * W - pw / 2;
        left = Math.max(-20, Math.min(left, W - pw + 20));

        this.popover.style.left = left + 'px';
        this.popover.style.top = top + 'px';
    },

    // ── Dragging ──

    _startDrag(e, handle, name) {
        if (e.button !== undefined && e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        const img = document.getElementById('poster-img');
        if (!img) return;

        const startX = e.clientX;
        const startY = e.clientY;
        const startLeft = handle.offsetLeft;
        const startTop = handle.offsetTop;
        // Keep the element on the poster. The range always includes the start
        // position, so something already hanging off an edge can come back
        // but can't be pushed further out.
        const W = img.clientWidth, H = img.clientHeight;
        const minLeft = Math.min(0, startLeft), maxLeft = Math.max(W - handle.offsetWidth, startLeft);
        const minTop = Math.min(0, startTop), maxTop = Math.max(H - handle.offsetHeight, startTop);
        let dragging = false;
        let left = startLeft, top = startTop;
        handle.setPointerCapture(e.pointerId);

        const onMove = (ev) => {
            const dx = ev.clientX - startX;
            const dy = ev.clientY - startY;
            if (!dragging && Math.hypot(dx, dy) < 4) return;
            if (!dragging) {
                dragging = true;
                handle.classList.add('dragging');
                this.overlay.classList.add('is-dragging');
                this.popover.hidden = true;
            }
            left = Math.max(minLeft, Math.min(maxLeft, startLeft + dx));
            top = Math.max(minTop, Math.min(maxTop, startTop + dy));
            handle.classList.toggle('at-edge',
                left === minLeft || left === maxLeft || top === minTop || top === maxTop);
            handle.style.left = left + 'px';
            handle.style.top = top + 'px';
        };

        const onUp = (ev) => {
            handle.removeEventListener('pointermove', onMove);
            handle.removeEventListener('pointerup', onUp);
            handle.removeEventListener('pointercancel', onUp);
            handle.classList.remove('dragging', 'at-edge');
            this.overlay.classList.remove('is-dragging');

            if (!dragging) {
                // A plain click: select (or toggle off if already selected)
                this.select(this.selected === name ? null : name);
                return;
            }

            // Use the clamped distance, not the raw pointer travel
            const scale = this.BASE_WIDTH / img.clientWidth;
            if (left === startLeft && top === startTop) {
                this.select(name);
                return;
            }
            this._nudge(name, (left - startLeft) * scale, (top - startTop) * scale, true);
            this.select(name);
        };

        handle.addEventListener('pointermove', onMove);
        handle.addEventListener('pointerup', onUp);
        handle.addEventListener('pointercancel', onUp);
    },

    // Shift an element by (dx, dy) base units. Updates the handle immediately,
    // re-renders now (drag) or after a short pause (arrow-key bursts).
    _nudge(name, dx, dy, immediate) {
        if (!window.PosterState) return;
        [dx, dy] = this._clampDelta(name, dx, dy);
        if (!dx && !dy) return;
        const prev = PosterState.offsets[name] || [0, 0];
        const next = [Math.round(prev[0] + dx), Math.round(prev[1] + dy)];
        PosterState.offsets = Object.assign({}, PosterState.offsets, { [name]: next });

        // Move the box locally so the handle tracks before the server answers
        const img = document.getElementById('poster-img');
        const box = this.boxes[name];
        if (box && img) {
            const imgH = img.clientHeight * (this.BASE_WIDTH / img.clientWidth);
            this.boxes[name] = [box[0] + dx / this.BASE_WIDTH, box[1] + dy / imgH, box[2], box[3]];
            this.render();
        }

        clearTimeout(this.nudgeTimer);
        if (immediate) {
            this._rerender();
        } else {
            this.nudgeTimer = setTimeout(() => this._rerender(), 350);
        }
    },

    // Limit a move (base units) so the element's box stays on the canvas.
    // Boxes already partly outside may move back in but not further out.
    _clampDelta(name, dx, dy) {
        const box = this.boxes[name];
        const img = document.getElementById('poster-img');
        if (!box || !img || !img.clientWidth) return [dx, dy];
        const baseH = img.clientHeight * (this.BASE_WIDTH / img.clientWidth);
        const x = box[0] * this.BASE_WIDTH, w = box[2] * this.BASE_WIDTH;
        const y = box[1] * baseH, h = box[3] * baseH;
        const clamp = (d, pos, size, total) => {
            const lo = Math.min(0, pos) - pos;
            const hi = Math.max(total - size, pos) - pos;
            return Math.max(lo, Math.min(hi, d));
        };
        return [clamp(dx, x, w, this.BASE_WIDTH), clamp(dy, y, h, baseH)];
    },

    _onKey(e) {
        if (!this.selected) return;
        const typing = /^(input|textarea|select)$/i.test(e.target.tagName);
        if (e.key === 'Escape') {
            this.select(null);
            return;
        }
        if (typing) return;
        const step = e.shiftKey ? 12 : 2;
        const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
        if (moves[e.key]) {
            e.preventDefault();
            this._nudge(this.selected, moves[e.key][0], moves[e.key][1], false);
        } else if (e.key === 'Enter' && this.TEXT_FIELDS[this.selected]) {
            e.preventDefault();
            const input = this.popover.querySelector('input');
            if (input) { input.focus(); input.select(); }
        }
    },

    _rerender() {
        this._syncResetButton();
        if (typeof updatePosterColor === 'function') {
            updatePosterColor(null, false, false);
        }
    },

    _syncResetButton() {
        const btn = document.getElementById('reset-layout-btn');
        if (!btn) return;
        const any = window.PosterState && Object.keys(PosterState.offsets || {}).length > 0;
        btn.disabled = !any;
    },

    _esc(s) {
        return String(s).replace(/[&<>"']/g, c => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[c]));
    }
};

document.addEventListener('DOMContentLoaded', () => DragLayout.init());
window.DragLayout = DragLayout;
