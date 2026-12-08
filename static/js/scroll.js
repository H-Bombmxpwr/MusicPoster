/**
 * Home page poster columns.
 *
 * Each column is a track holding the poster list twice, animated with a CSS
 * transform from 0 to -50% on a loop: GPU-composited, sub-pixel smooth, and
 * seamless because the second half is identical to the first.
 *
 * Every slot has a fixed aspect ratio (all posters are 740×1200), so images
 * loading in never change the layout; they just fade in.
 */

(function () {
    const SECONDS_PER_POSTER = 7;   // scroll speed
    const MAX_TILT = 14;            // degrees, hover tilt

    function buildColumn(container, sources, reverse) {
        if (!container || !sources.length) return;

        const track = document.createElement('div');
        track.className = 'poster-track' + (reverse ? ' reverse' : '');

        // One "set" must be at least a screen tall or the loop shows a gap
        const approxSlot = 290; // px: 160px-wide poster + spacing
        const repeats = Math.max(1, Math.ceil((window.innerHeight + approxSlot) / (sources.length * approxSlot)));
        const set = [];
        for (let r = 0; r < repeats; r++) set.push(...sources);

        const makeItem = (src, eager) => {
            const item = document.createElement('div');
            item.className = 'poster-item';
            const img = document.createElement('img');
            img.alt = '';
            img.decoding = 'async';
            img.loading = eager ? 'eager' : 'lazy';
            img.addEventListener('load', () => item.classList.add('loaded'), { once: true });
            img.addEventListener('error', () => item.classList.add('loaded'), { once: true });
            img.src = '/thumb/' + src + '?w=240';
            item.appendChild(img);
            return item;
        };

        // First copy loads eagerly (it's what you see); the duplicate half
        // reuses the same URLs, so the browser serves it from cache.
        set.forEach(src => track.appendChild(makeItem(src, true)));
        set.forEach(src => track.appendChild(makeItem(src, false)));

        track.style.animationDuration = (set.length * SECONDS_PER_POSTER) + 's';
        // Desync the two columns
        track.style.animationDelay = (-Math.random() * set.length * SECONDS_PER_POSTER) + 's';

        container.appendChild(track);
        initTilt(container);
    }

    function initTilt(container) {
        container.addEventListener('mousemove', (e) => {
            const item = e.target.closest('.poster-item');
            if (!item) return;
            const rect = item.getBoundingClientRect();
            const px = (e.clientX - rect.left) / rect.width - 0.5;
            const py = (e.clientY - rect.top) / rect.height - 0.5;
            item.style.transform =
                `perspective(600px) rotateY(${px * MAX_TILT * 2}deg) rotateX(${-py * MAX_TILT * 2}deg) scale(1.06)`;
            item.style.zIndex = '3';
        });
        container.addEventListener('mouseout', (e) => {
            const item = e.target.closest('.poster-item');
            if (!item || item.contains(e.relatedTarget)) return;
            item.style.transform = '';
            item.style.zIndex = '';
        });
    }

    document.addEventListener('DOMContentLoaded', () => {
        const posters = Array.isArray(window.SCROLL_POSTERS) ? window.SCROLL_POSTERS : [];
        if (!posters.length) return;
        // Columns are hidden on narrow screens; don't download anything there
        if (window.matchMedia('(max-width: 900px)').matches) return;

        const left = posters.filter((_, i) => i % 2 === 0);
        const right = posters.filter((_, i) => i % 2 === 1);
        buildColumn(document.querySelector('.poster-scroll-container.left'), left, false);
        buildColumn(document.querySelector('.poster-scroll-container.right'), right.length ? right : left, true);
    });
})();
