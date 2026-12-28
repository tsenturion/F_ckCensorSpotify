(() => {
    'use strict';
    if (document.querySelector('style.spotify-ad-guard')) return;
    const style = document.createElement('style');
    style.className = 'spotify-ad-guard';
    style.dataset.status = 'waiting';
    style.textContent = `
        [data-testid="ad-companion-card"], [data-testid="ads-video-player-npv"],
        [data-testid="canvas-ad-container"], [data-testid="canvas-ad-player"],
        [data-testid="embedded-ad-carousel"], [data-testid="embedded-ad"],
        [data-testid="embedded-ad-html-display"], [data-testid="home-ad-card"],
        [data-testid="home-ads-container"], [data-testid="standalone-video-ad-player"],
        [data-testid="survey-ad"], [data-testid="video-player-ad-wrapper"],
        [data-testid="hpto-parent-container"], #leaderboard-ad-element, #view-billboard-ad {
            display: none !important;
        }`;
    document.head.appendChild(style);

    // В журнал попадают только тип события и время, без данных аккаунта и треков.
    const journal = 'spotify-ad-guard:events';
    function log(event) {
        try {
            const now = Date.now();
            let entries;
            try { entries = JSON.parse(localStorage.getItem(journal) || '[]'); } catch { entries = []; }
            if (!Array.isArray(entries)) entries = [];
            entries = entries.filter(row => row?.at > now - 29 * 86400000).slice(-49);
            if (event) entries.push({at: now, event});
            localStorage.setItem(journal, JSON.stringify(entries));
        } catch { /* Плеер может работать с отключённым локальным хранилищем. */ }
    }

    function isAd(state) {
        const item = state?.item;
        return state?.isAd === true || item?.isAd === true || item?.type === 'ad' ||
            item?.provider === 'ad' || item?.metadata?.is_ad === 'true' ||
            /^spotify:(ad|advertisement):/.test(item?.uri || '');
    }

    let saved = null;
    let previousAd = false;
    let lastFailure = 0;
    const local = () => window.Spicetify?.Platform?.ConnectDevicesAPI?.getActiveDevice?.()?.isLocal === true;
    const player = () => window.Spicetify?.Player;
    function restore() {
        if (!saved || !local()) return;
        const vol = player().getVolume();
        if (!Number.isFinite(vol)) return;
        // Если пользователь сам изменил громкость, сохраняем его выбор.
        if (vol === 0) {
            player().setVolume(saved.volume);
            log('Громкость музыки восстановлена');
        } else if (Date.now() - saved.since < 1500) return;
        saved = null;
    }
    function check() {
        try {
            const p = player();
            if (!p || !local()) return;
            const state = p.data ?? p.origin?.getState?.();
            if (!state?.item && !state?.isAd) return;
            const ad = isAd(state);
            if (ad && !previousAd) {
                const vol = p.getVolume();
                if (!Number.isFinite(vol)) return;
                if (vol > 0 && vol <= 1) {
                    saved = {volume: vol, since: Date.now()};
                    p.setVolume(0);
                    log('Звук рекламной вставки отключён');
                }
            } else if (!ad && saved) restore();
            previousAd = ad;
        } catch {
            if (Date.now() - lastFailure > 60000) {
                log('Ошибка проверки состояния плеера');
                lastFailure = Date.now();
            }
        }
    }

    function init(attempt = 0) {
        const p = player();
        if (!p?.addEventListener || !window.Spicetify?.Platform?.ConnectDevicesAPI?.getActiveDevice ||
            !window.Spicetify?.Platform?.PlaybackAPI) {
            if (attempt < 120) setTimeout(() => init(attempt + 1), 500);
            else { style.dataset.status = 'unavailable'; log('Нет доступа к локальному плееру'); }
            return;
        }
        p.addEventListener('songchange', check);
        p.addEventListener('onplaypause', check);
        setInterval(check, 500);
        setInterval(() => log(), 12 * 3600000);
        window.addEventListener('pagehide', restore);
        style.dataset.status = 'ready';
        log('Резервная защита загружена');
        check();
    }
    init();
})();
