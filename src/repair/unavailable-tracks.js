(() => {
    'use strict';
    const url = 'http://127.0.0.1:49837/spotify-unavailable/__LOCAL_KEY__/';
    const liked = 'spotify:user:@me:collection';
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    const clean = text => String(text ?? '').replace(/[\u0000-\u001f\u007f\s]+/gu, ' ').trim();
    const normalize = text => clean(text).normalize('NFKC').toLocaleLowerCase('ru-RU')
        .replace(/[\u200b-\u200d\ufeff]/g, '').replace(/[‐‑‒–—−]/g, '-').replace(/\s*-\s*/g, '-');
    const order = new Intl.Collator('ru', {sensitivity:'base', numeric:true});

    async function read(call) {
        let timer;
        try {
            return await Promise.race([call(), new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error('Тайм-аут Spotify')), 25000);
            })]);
        } finally { clearTimeout(timer); }
    }

    async function sources(api) {
        const root = await read(() => api.RootlistAPI.getContents());
        const mine = new Set();
        const all = new Set();
        async function visit(items) {
            if (!Array.isArray(items)) throw new Error('Не получено содержимое папки');
            for (const item of items) {
                if (item.type === 'folder') { await visit(item.items); continue; }
                if (item.type !== 'playlist' || item.uri === liked) continue;
                if (!item.uri) throw new Error('Не получен адрес плейлиста');
                all.add(item.uri);
                let owned = item.isOwnedBySelf;
                if (typeof owned !== 'boolean') {
                    owned = (await read(() => api.PlaylistAPI.getMetadata(item.uri))).isOwnedBySelf;
                }
                if (typeof owned !== 'boolean') throw new Error('Не определён владелец');
                if (owned) mine.add(item.uri);
            }
        }
        await visit(root.items);
        if (!all.size) throw new Error('Медиатека ещё не загружена');
        return {mine:[...mine].sort(), total:all.size};
    }

    async function contents(api, uri) {
        const first = await read(() => api.PlaylistAPI.getContents(uri));
        if (!Array.isArray(first.items) || !Number.isInteger(first.totalLength) ||
            (first.offset ?? 0) !== 0) throw new Error('Неполный ответ Spotify');
        const rows = first.items.slice();
        while (rows.length < first.totalLength) {
            const offset = rows.length;
            const page = await read(() => api.PlaylistAPI.getContents(uri, {offset, limit:500}));
            if (!page.items?.length || page.offset !== offset || page.totalLength !== first.totalLength)
                throw new Error('Плейлист изменился во время чтения');
            rows.push(...page.items);
        }
        if (rows.length !== first.totalLength || (uri === liked && !rows.length))
            throw new Error('Список треков ещё не загружен');
        return rows;
    }

    async function collect(api, report) {
        const start = await sources(api);
        report.total = start.total;
        report.owned = start.mine.length;
        const uris = new Set();
        const unique = new Map();
        const catalog = new Map();
        for (const uri of [liked, ...start.mine]) {
            const rows = await contents(api, uri);
            for (const item of rows) {
                if (!item) throw new Error('Отсутствуют данные трека');
                if (!/^spotify:(track|local):/.test(item.uri || '') && item.type !== 'track') continue;
                const playable = item.playability?.playable ?? item.isPlayable ?? item.playable;
                if (typeof playable !== 'boolean') throw new Error('Не определена доступность трека');
                report.tracks++;
                if (uri === liked) report.liked++;
                if (item.uri?.startsWith('spotify:track:') && !catalog.has(item.uri)) {
                    const image = item.album?.images?.items?.[0] ?? item.album?.images?.[0] ??
                        item.album?.coverArt?.sources?.[0] ?? item.images?.[0];
                    catalog.set(item.uri, {
                        uri:item.uri, title:clean(item.name || item.title),
                        artist:(item.artists?.items ?? item.artists ?? []).map(a=>clean(a.name ?? a.profile?.name)).filter(Boolean).join(', '),
                        album:clean(item.album?.name), playable,
                        img:clean(image?.url || image?.uri || item.album?.imageUri || ''),
                        ms:Number(item.duration?.milliseconds ?? item.duration?.totalMilliseconds ?? item.durationMs) || 0
                    });
                }
                if (playable) continue;
                report.grey++;
                if (uri === liked) report.likedGrey++;
                if (item.uri && uris.has(item.uri)) continue;
                if (item.uri) uris.add(item.uri);
                const artists = (item.artists?.items ?? item.artists ?? [])
                    .map(a => clean(a.name ?? a.profile?.name)).filter(Boolean);
                const title = clean(item.name) || clean(item.title) || clean(item.uri);
                if (!title) throw new Error('Название и адрес трека отсутствуют');
                if (!clean(item.name) && !clean(item.title)) report.unnamed++;
                // Не объединяем ремиксы и разные названия одного исполнителя.
                const key = JSON.stringify([normalize(title), [...new Set(artists.map(normalize))].sort()]);
                if (!unique.has(key)) unique.set(key, {
                    uri: item.uri,
                    line: [...(artists.length ? [artists.join(', ')] : []), title].join(' — '),
                    album: clean(item.album?.name),
                    ms: Number(item.duration?.milliseconds ?? item.duration?.totalMilliseconds ?? item.durationMs) || 0
                });
            }
            if (uri !== liked) report.done++;
            await wait(100);
        }
        const end = await sources(api);
        if (JSON.stringify(start.mine) !== JSON.stringify(end.mine)) throw new Error('Состав медиатеки изменился');
        report.details = [...unique.values()];
        report.lines = [...new Set(report.details.map(item => item.line))].sort(order.compare);
        report.ok = true;
        // В модуле замен учитываются и отмеченные пользователем доступные записи.
        if (typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
            window.dispatchEvent(new CustomEvent('replacements-library', { detail:[...catalog.values()] }));
        }
    }

    async function send(report) {
        const request = report ? {method:'POST',body:JSON.stringify(report)} : {};
        const response = await fetch(url, {...request, mode:'cors',credentials:'omit',
            redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000)});
        if (!response.ok) throw new Error('Нет подтверждения записи');
    }

    let failures = 0;
    async function run() {
        const report = {ok:false, total:0, owned:0, done:0, tracks:0, liked:0, grey:0, likedGrey:0, unnamed:0};
        let next;
        try {
            await send();
            try {
                const api = window.Spicetify?.Platform;
                if (!api?.RootlistAPI?.getContents || !api?.PlaylistAPI?.getContents || !navigator.onLine)
                    throw new Error('Spotify ещё не подключён');
                await collect(api, report);
            } catch (error) {
                report.error = String(error?.message ?? 'Ошибка Spotify').slice(0, 100);
            }
            await send(report);
            if (!report.ok) throw new Error(report.error);
            failures = 0;
            next = 3600000;
        } catch {
            failures++;
            next = failures === 1 ? 15000 : failures === 2 ? 60000 : 300000;
        }
        setTimeout(run, next);
    }
    setTimeout(run, 12000);
})();
