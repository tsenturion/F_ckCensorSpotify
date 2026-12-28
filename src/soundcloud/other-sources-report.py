"""Сборка дополнительного отчёта о поиске 13 треков вне SoundCloud."""
from __future__ import annotations

import html
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "other-sources.json"
OUTPUT = ROOT / "Другие источники.html"

LABELS = {
    "confirmed": "Подтверждено и скачано",
    "found": "Найдено",
    "candidate": "Кандидат",
    "official_only": "Только официальный сервис",
    "not_found": "Полная копия не найдена",
}


def parts(name: str) -> tuple[str, str]:
    artist, sep, title = name.partition(" — ")
    return (artist, title) if sep else ("", name)


def duration(ms: int) -> str:
    minutes, seconds = divmod(round(int(ms) / 1000), 60)
    return f"{minutes}:{seconds:02}"


def main() -> None:
    data = json.loads(DATA.read_text(encoding="utf-8"))
    tracks = data["tracks"]
    counts = {key: 0 for key in LABELS}
    rows = []
    for index, track in enumerate(tracks, 1):
        status = track["status"]
        counts[status] = counts.get(status, 0) + 1
        artist, title = parts(track["name"])
        links = "".join(
            f'<a class="source" href="{html.escape(link["url"], quote=True)}" target="_blank" '
            f'rel="noopener noreferrer">{html.escape(link["label"])} ↗</a>'
            for link in track.get("links", [])
        )
        if not links:
            links = '<span class="none">Подходящей открытой ссылки нет</span>'
        confidence = (
            f'<span class="confidence">Уверенность: {html.escape(track["confidence"])}</span>'
            if status != "confirmed" and track.get("confidence") not in ("", "—", None)
            else ""
        )
        rows.append(
            f'<article data-status="{status}">'
            f'<div class="num">{index:02}</div>'
            f'<div><strong>{html.escape(title)}</strong><span>{html.escape(artist)}</span>'
            f'<small>Spotify · {duration(track["spotify_ms"])}</small></div>'
            f'<div><p class="note">{html.escape(track["summary"])}</p>'
            f'<div class="links">{links}</div>{confidence}</div>'
            f'<div class="status">{LABELS[status]}</div></article>'
        )
    total = len(tracks)
    document = f"""<!DOCTYPE html>
<html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Другие источники · Недоступные треки</title>
<style>
*{{box-sizing:border-box}}
:root{{color-scheme:dark;--dim:#a7afb8;--line:#30353c;--orange:#ff9968;--green:#8ad9a5;--yellow:#f3cb83;--red:#ff9b9b;--violet:#c0aaff}}
body{{margin:0 auto;padding:44px 4vw 60px;max-width:1420px;background:#111316;color:#f6f7fa;font:15px/1.5 "Segoe UI",sans-serif}}
a{{color:#c6cfd8;text-underline-offset:4px;text-decoration:none}} a:hover{{text-decoration:underline}}
header,section.tools{{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}}
.brand{{font-size:13px;font-weight:700;letter-spacing:.13em;text-transform:uppercase;color:var(--orange)}}
.brand b{{color:var(--green)}} h1{{font-size:clamp(28px,4vw,46px);letter-spacing:-.04em;line-height:1.15;margin:22px 0 10px}}
p{{color:var(--dim);max-width:960px;margin:0 0 12px}}
.meta{{font-size:13px;color:var(--dim)}}
section.tools{{margin:22px 0 17px}} nav{{display:flex;gap:8px;flex-wrap:wrap}}
button{{color:inherit;font:inherit;font-size:14px;padding:8px 13px;border:1px solid #373d44;border-radius:9px;background:#1a1e22;cursor:pointer}}
button b{{margin-left:7px;color:#c3cdd5}} button[aria-pressed=true]{{background:#e8eef2;color:#15191f;border-color:#e8eef2}}
button[aria-pressed=true] b{{color:inherit}}
article{{display:grid;grid-template-columns:38px .9fr 1.55fr 165px;gap:22px;align-items:start;border-top:1px solid var(--line);padding:20px 6px}}
article:hover{{background:#171a1e}} article[hidden]{{display:none}}
.num{{color:#626c77;font-size:14px;font-variant-numeric:tabular-nums;padding-top:2px}}
article div{{min-width:0;overflow-wrap:anywhere}} strong,span,small{{display:block}}
strong{{font-weight:600;line-height:1.35;font-size:16px;margin-bottom:3px}} span{{color:#c2c8ce}} small{{font-size:13px;color:var(--dim);margin-top:5px;font-variant-numeric:tabular-nums}}
.note{{margin:0 0 7px;color:#c7cdd4;font-size:14px;line-height:1.45}} .links{{display:flex;flex-wrap:wrap;gap:6px}}
.source{{display:inline-block;font-size:13px;border:1px solid #3a424a;border-radius:8px;padding:5px 9px;color:#ffd1bb}}
.source:hover{{background:#272d34;text-decoration:none}} .none{{font-size:13px;color:#77818c}}
.confidence{{display:block;margin-top:8px;font-size:12px;color:var(--dim)}}
.status{{font-weight:600;font-size:13px;color:var(--dim);padding-top:2px}}
.status:before{{content:"";display:inline-block;border-radius:50%;height:7px;width:7px;margin:0 7px 2px 0;background:currentColor}}
[data-status=confirmed] .status{{color:var(--green)}} [data-status=found] .status{{color:var(--green)}} [data-status=candidate] .status{{color:var(--yellow)}}
[data-status=official_only] .status{{color:var(--violet)}} [data-status=not_found] .status{{color:var(--red)}}
footer{{margin-top:24px;padding-top:18px;border-top:1px solid var(--line);font-size:13px;color:var(--dim)}}
@media(max-width:1000px){{article{{grid-template-columns:28px 1fr;gap:10px}}article>div:nth-of-type(2),.status{{grid-column:2}}.status{{grid-row:4}}body{{padding:25px 5vw}}}}
</style></head><body><main>
<div class="brand"><b>Spotify</b> &nbsp; / &nbsp; Недоступные треки &nbsp; / &nbsp; Другие источники</div>
<header><h1>Поиск вне SoundCloud</h1><nav><a href="Треки.html">К списку недоступных ↗</a></nav></header>
<p>Дополнительная проверка {total} треков, для которых SoundCloud-сопоставление не дало совпадений. Проверены SoundCloud (включая официальные аккаунты), YouTube через Invidious, Яндекс Музыка, iTunes/Apple Music и официальные страницы релизов. Дата проверки: {html.escape(data["checked_at"])}.</p>
<p>«Подтверждено и скачано» — источник выбран вами и загружен автоматизацией; «Найдено» — официальный публичный источник; «Кандидат» — совпадают название, исполнители и длительность, но источник не официальный либо версия отличается; «Только официальный сервис» — трек есть в каталоге, но для полного доступа нужен вход/подписка; «Полная копия не найдена» — доступны только другие версии, сниппеты или рингтоны. Кандидаты не добавлялись в автоматическую очередь без вашего подтверждения.</p>
<div class="meta">Статусы: подтверждено {counts["confirmed"]} · найдено {counts["found"]} · кандидатов {counts["candidate"]} · только официальный сервис {counts["official_only"]} · не найдено {counts["not_found"]}</div>
<section class="tools"><nav aria-label="Фильтр">
<button data-filter="all" aria-pressed="true">Все<b>{total}</b></button>
<button data-filter="confirmed" aria-pressed="false">Подтверждено<b>{counts["confirmed"]}</b></button>
<button data-filter="found" aria-pressed="false">Найдено<b>{counts["found"]}</b></button>
<button data-filter="candidate" aria-pressed="false">Кандидаты<b>{counts["candidate"]}</b></button>
<button data-filter="official_only" aria-pressed="false">Официальный сервис<b>{counts["official_only"]}</b></button>
<button data-filter="not_found" aria-pressed="false">Не найдено<b>{counts["not_found"]}</b></button>
</nav></section>
<div id="count" class="meta">Показано {total} из {total}</div>
<section id="rows">{"".join(rows)}</section>
<footer>Подтверждённые вами внешние источники загружаются автоматизацией; остальные строки остаются справочными и требуют подтверждения. Ссылки ведут на внешние страницы; доступность и условия прослушивания могут меняться. DRM-потоки не обходились.</footer>
</main><script>
const buttons=[...document.querySelectorAll('button[data-filter]')], rows=[...document.querySelectorAll('article')];
let filter='all';
function redraw(){{let total=0;for(const row of rows){{row.hidden=!(filter==='all'||row.dataset.status===filter);if(!row.hidden)total++;}}
document.getElementById('count').textContent='Показано '+total+' из '+rows.length;}}
for(const button of buttons)button.addEventListener('click',()=>{{filter=button.dataset.filter;
for(const other of buttons)other.setAttribute('aria-pressed',String(other===button));redraw();}});
</script></body></html>
"""
    OUTPUT.write_text(document, encoding="utf-8", newline="")
    print(f"Written: {OUTPUT} ({len(tracks)} tracks)")


if __name__ == "__main__":
    main()
