# Дополнительный модуль SoundCloud

Это необязательная часть F_ckCensorSpotify для продвинутых пользователей.
Основные возможности проекта — замены из F_ckCensor и локальных файлов — работают
без этого модуля.

Модуль предназначен для треков, которых нет в FkCensorData:

1. Расширение `unavailable-tracks.js` собирает названия недоступных треков и
   передаёт их через локальный мост в `SoundCloud\spotify.json`.
2. `match.py` ищет публичные карточки SoundCloud и сохраняет отчёт и кандидатов
   в `Desktop\music\SoundCloud\Треки.html` и `catalog.json`.
3. Пользователь сам проверяет кандидатов и добавляет подтверждённые ссылки в
   `choices.json` или `external-choices.json`.
4. `download.py` скачивает только подтверждённые записи в
   `Desktop\music\SoundCloud\Downloads` и обновляет плейлист `SoundCloud.m3u8`.
5. `SpotifyModRepair` замечает новые файлы и перестаёт считать эти треки
   недоступными.

Модуль не обходит DRM: зашифрованные потоки пропускаются. Для них можно указать
проверенный публичный резерв в `fallbacks.json`.

## Установка

Из корня репозитория:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -WithSoundCloud
```

Или запустите `INSTALL.bat -WithSoundCloud`. Установщик:

- поставит Python-зависимости из `requirements.txt` в
  `%LOCALAPPDATA%\SpotifyModRepair\SoundCloud\packages`;
- скопирует скрипты и пустые шаблоны данных, не трогая существующие данные;
- создаст ярлык автозагрузки `SoundCloud Downloads`;
- запустит фоновый наблюдатель за подтверждениями.

## Подтверждение трека

Формат `choices.json`:

```json
{
  "Исполнитель — Название": {
    "kind": "confirmed",
    "url": "https://soundcloud.com/author/track",
    "note": "Проверено вручную"
  }
}
```

Для подтверждённой копии YouTube используется `external-choices.json`:

```json
{
  "version": 1,
  "tracks": {
    "Исполнитель — Название": {
      "kind": "confirmed",
      "source": "youtube",
      "video_id": "AbCdEfGhIjK",
      "title": "Название ролика",
      "channel": "Канал",
      "duration_ms": 141000
    }
  }
}
```

Публичные Invidious-инстансы и резервные ссылки добавляются в `fallbacks.json`
самим пользователем. Готовых чужих списков в репозитории нет.

## Запуск вручную

```powershell
$sc = "$env:LOCALAPPDATA\SpotifyModRepair\SoundCloud"
& "$env:LOCALAPPDATA\Programs\Python\Python314\python.exe" -I -B -X utf8 "$sc\download.py"
& "$env:LOCALAPPDATA\Programs\Python\Python314\python.exe" -I -B -X utf8 "$sc\download.py" --watch
& "$env:LOCALAPPDATA\Programs\Python\Python314\python.exe" -I -B -X utf8 "$sc\match.py"
```

Состояние загрузок хранится в `downloads.json`, журналы — в `Logs`.
При удалении F_ckCensorSpotify через `UNINSTALL.bat` папка SoundCloud удаляется;
скачанные музыкальные файлы остаются в `Desktop\music\SoundCloud\Downloads`.

## Зависимости

`requirements.txt` закрепляет версии, на которых проверялся модуль. Для обновления
токена SoundCloud используется Selenium с установленным Chrome или Edge.
Учётные данные SoundCloud не запрашиваются и не хранятся.
