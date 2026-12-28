# Сторонние компоненты и благодарности

Основной код F_ckCensorSpotify распространяется по лицензии
[MITNC-1.1](LICENSE). Сторонние материалы ниже остаются под своими лицензиями;
их условия не заменяются лицензией проекта.

## Код и идеи, использованные в проекте

### adblock.js

Файл `src/extensions/adblock.js` основан на расширении **adblockify** из
[rxri/spicetify-extensions](https://github.com/rxri/spicetify-extensions)
(лицензия MIT). В проекте используется версия, совместимая с актуальным Spotify
1.3.x. Текст лицензии: [licenses/third-party/rxri-spicetify-extensions.txt](licenses/third-party/rxri-spicetify-extensions.txt).

### Движок воспроизведения

Подход к подмене звука через Web Audio с удержанием нативного плеера Spotify на
нулевой громкости и переписыванием состояния адаптирован из
[Tether00/spicetify-my-version](https://github.com/Tether00/spicetify-my-version)
(MIT). Текст лицензии: [licenses/third-party/tether00-spicetify-my-version.txt](licenses/third-party/tether00-spicetify-my-version.txt).

### Нормализация громкости и работа с ней

Идея измерения громкости и приведения замен к целевому уровню, а также
виртуализации громкости и mute взята из
[SVGKNK/SpotCensor](https://github.com/SVGKNK/SpotCensor) (MIT). Наша реализация
выполняет измерение через FFmpeg и использует кубическую кривую громкости
актуального клиента Spotify. Текст лицензии:
[licenses/third-party/spotcensor.txt](licenses/third-party/spotcensor.txt).

### Установщик

Структура установщика для Windows (поиск и установка обычного Spotify вместо
Store-версии, установка Spicetify с резервом через winget, аккуратная работа с
`config-xpui.ini`) вдохновлена
[Kochan29k/spotify-anticensor-addons](https://github.com/Kochan29k/spotify-anticensor-addons)
(MIT). Код установщика F_ckCensorSpotify написан заново под нашу архитектуру.
Текст лицензии: [licenses/third-party/anticensor-addons.txt](licenses/third-party/anticensor-addons.txt).

### Точные соответствия Spotify ID и значки строк

Таблица `data/spotify-matches.json` из
[Kochan29k/spotify-anticensor-addons](https://github.com/Kochan29k/spotify-anticensor-addons)
(MIT) используется как источник проверенных соответствий Spotify ID → трек
F_ckCensor. Она загружается в живой реестр и хранится в `registry.json` в поле
`exact`. Идея получать URI строки из React-пропсов, поскольку в списках Spotify
1.3.x больше нет стабильных ссылок на трек, также взята из этого проекта;
реализация поиска по пропсам и отображения точек написана для нашего интерфейса.
Текст лицензии:
[licenses/third-party/anticensor-addons.txt](licenses/third-party/anticensor-addons.txt).

Таблица Hazzz895/FckCensorData была изучена, но автоматически не подключается:
она лишь частично пересекается с FkCensorData и не даёт проверенных соответствий
Spotify ID.

### Исторические проекты экосистемы

- [vvertax/AntiCensor](https://github.com/vvertax/AntiCensor) — раннее расширение
  автоматической подмены цензурированных треков. Разработка остановлена;
  код проекта не используется.
- [Roylax1337/EeveeAntiCensor](https://github.com/Roylax1337/EeveeAntiCensor) —
  отдельная реализация для iOS на базе EeveeSpotify. Код не используется;
  проект упомянут как часть экосистемы.

## Данные и внешние сервисы

- **F_ckCensor / FkCensorData** —
  [S4YN3X/F_ckCensor](https://github.com/S4YN3X/F_ckCensor) и
  [fcensor-data/FkCensorData](https://github.com/fcensor-data/FkCensorData):
  публичный каталог замен и хранилища аудио. F_ckCensorSpotify не аффилирован
  с проектом и не размещает эти аудиофайлы в репозитории.
- **Spotify** — товарный знак Spotify AB. Проект не связан со Spotify AB.
- **Spicetify** — [spicetify/cli](https://github.com/spicetify/cli), внешняя
  зависимость, устанавливаемая пользователем.
- **FFmpeg** — внешний инструмент, скачивается установщиком с gyan.dev и не
  распространяется в репозитории.
- **Python** — внешняя среда выполнения, скачивается установщиком с python.org.
- **SoundCloud / YouTube / Яндекс Музыка / Apple Music / MusicBrainz** —
  внешние сервисы, используемые только как источники метаданных или публичных
  ссылок в дополнительном модуле. Учётные данные и DRM-обход не используются.

## Зависимости дополнительного модуля SoundCloud

Пакеты из `src/soundcloud/requirements.txt` (`curl_cffi`, `soundcloud-v2`,
`rich`, `selenium`) устанавливаются пользователем отдельно и не входят в
репозиторий. Каждый пакет распространяется под собственной лицензией.
