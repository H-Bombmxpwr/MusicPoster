/**
 * "Back" links go to the previous page, like the browser's back button.
 * The link's href (usually home) is only the fallback for when there is no
 * previous page on this site, e.g. someone opened the page from a shared link.
 */
document.addEventListener('click', (e) => {
    const link = e.target.closest('.js-back');
    if (!link || e.defaultPrevented) return;
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;

    let fromThisSite = false;
    try {
        fromThisSite = !!document.referrer &&
            new URL(document.referrer).origin === window.location.origin;
    } catch (err) { /* bad referrer: use the fallback link */ }

    if (fromThisSite && window.history.length > 1) {
        e.preventDefault();
        window.history.back();
    }
});
