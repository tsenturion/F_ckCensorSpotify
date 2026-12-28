import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import download as dl


class SelectionTests(unittest.TestCase):
    def test_only_confirmed_valid_soundcloud_links(self):
        choices = {
            "A — B": {"kind": "confirmed", "url": "https://soundcloud.com/a/b"},
            "C — D": {"kind": "maybe", "url": "https://soundcloud.com/c/d"},
            "E — F": {"kind": "confirmed", "url": "https://example.com/e/f"},
            "G — H": {"kind": "confirmed", "url": "https://soundcloud.com/g/h?token=x"},
            "I — J": {"rejected": ["https://soundcloud.com/i/j"]},
        }
        self.assertEqual([name for name, _ in dl.confirmed_tracks(choices)], ["A — B"])

    def test_filename_components_are_safe(self):
        self.assertEqual(dl.safe_component('Bad<>:"/\\|?* name  '), "Bad name")
        self.assertEqual(dl.safe_component("CON"), "_CON")
        self.assertEqual(dl.safe_component("..."), "Без названия")
        long_name = "я" * 300
        self.assertLessEqual(len(dl.safe_component(long_name, 110)), 110)
        self.assertEqual(
            dl.stem_for("Исполнитель — Название: версия / live?"),
            "Исполнитель - Название версия live",
        )

    def test_metadata_parts(self):
        self.assertEqual(dl.parts("A, B — C — D"), ("A, B", "C — D"))
        self.assertEqual(dl.parts("без разделителя"), ("", "без разделителя"))


class StreamSelectionTests(unittest.TestCase):
    def test_candidates_prefer_highest_available_and_skip_snips(self):
        track = {
            "media": {
                "transcodings": [
                    {"url": "u96", "preset": "aac_96k", "snipped": False},
                    {"url": "u160", "preset": "aac_160k", "snipped": False},
                    {"url": "u160b", "preset": "aac_160k", "snipped": False},
                    {"url": "uabr", "preset": "abr_sq", "snipped": False},
                    {"url": "usnip", "preset": "aac_160k", "snipped": True},
                    {"url": "ump3", "preset": "mp3_1_0", "snipped": False},
                ]
            }
        }
        values = [item["url"] for _, item in dl.TrackDownloader._candidates(track)]
        self.assertEqual(values, ["u160", "u160b", "ump3", "u96", "uabr"])

    def test_extension(self):
        self.assertEqual(
            dl.TrackDownloader._extension({"preset": "aac_160k", "format": {"mime_type": "audio/mp4; codecs=mp4a.40.2"}}),
            "m4a",
        )
        self.assertEqual(
            dl.TrackDownloader._extension({"preset": "mp3_1_0", "format": {"mime_type": "audio/mpeg"}}),
            "mp3",
        )

    def test_encrypted_transcodings_are_never_download_candidates(self):
        encrypted = {
            "media": {
                "transcodings": [
                    {
                        "url": "cbc",
                        "preset": "aac_160k",
                        "snipped": False,
                        "format": {"protocol": "cbc-encrypted-hls", "mime_type": "audio/mp4"},
                    },
                    {
                        "url": "ctr",
                        "preset": "aac_160k",
                        "snipped": False,
                        "format": {"protocol": "ctr-encrypted-hls", "mime_type": "audio/mp4"},
                    },
                ]
            }
        }
        self.assertEqual(dl.TrackDownloader._candidates(encrypted), [])
        self.assertTrue(dl.TrackDownloader._drm_only(encrypted))
        mixed = {
            "media": {
                "transcodings": encrypted["media"]["transcodings"]
                + [
                    {
                        "url": "plain",
                        "preset": "aac_96k",
                        "snipped": False,
                        "format": {"protocol": "hls", "mime_type": "audio/mp4"},
                    }
                ]
            }
        }
        self.assertEqual([item["url"] for _, item in dl.TrackDownloader._candidates(mixed)], ["plain"])
        self.assertFalse(dl.TrackDownloader._drm_only(mixed))

    def test_fallback_entry_matches_original_confirmation(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "track.m4a").write_bytes(b"x" * 2048)
            entry = {
                "status": "downloaded",
                "file": "track.m4a",
                "size": 2048,
                "url": "https://www.youtube.com/watch?v=12345678901",
                "confirmed_url": "https://soundcloud.com/a/b",
            }
            with patch.object(dl, "OUTPUT", root):
                self.assertTrue(dl.entry_is_current(entry, "https://soundcloud.com/a/b"))
                self.assertFalse(dl.entry_is_current(entry, "https://soundcloud.com/a/changed"))
                self.assertFalse(dl.entry_is_current(None, "https://soundcloud.com/a/b"))

    def test_existing_file_validation_and_traversal(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "track.m4a").write_bytes(b"x" * 2048)
            with patch.object(dl, "OUTPUT", root):
                self.assertTrue(
                    dl.file_is_valid({"status": "downloaded", "file": "track.m4a", "size": 2048})
                )
                self.assertFalse(
                    dl.file_is_valid({"status": "failed", "file": "track.m4a", "size": 2048})
                )
                self.assertFalse(
                    dl.file_is_valid({"status": "downloaded", "file": "..\\track.m4a", "size": 2048})
                )
                self.assertFalse(
                    dl.file_is_valid({"status": "downloaded", "file": "track.m4a", "size": 2047})
                )
                self.assertFalse(
                    dl.file_is_valid({"status": "downloaded", "file": "other.m4a", "size": 2048})
                )

    def test_state_locks_are_exclusive(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "run.lock"
            with dl.file_lock(path) as first:
                self.assertTrue(first)
                with dl.file_lock(path) as second:
                    self.assertFalse(second)
            with dl.file_lock(path) as again:
                self.assertTrue(again)


class StateAndReportTests(unittest.TestCase):
    def test_failed_attempt_keeps_existing_file_only_for_same_url(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "ok.m4a").write_bytes(b"x" * 2048)
            state = {
                "tracks": {
                    "A — B": {
                        "url": "https://soundcloud.com/a/b",
                        "status": "downloaded",
                        "file": "ok.m4a",
                        "size": 2048,
                        "attempts": 1,
                    }
                }
            }
            with patch.object(dl, "OUTPUT", root):
                dl._record_failure(
                    state,
                    "A — B",
                    "https://soundcloud.com/a/b",
                    "network timeout",
                )
                self.assertEqual(state["tracks"]["A — B"]["status"], "downloaded")
                self.assertEqual(state["tracks"]["A — B"]["attempts"], 2)
                dl._record_failure(
                    state,
                    "A — B",
                    "https://soundcloud.com/x/y",
                    "new version unavailable",
                )
                self.assertEqual(state["tracks"]["A — B"]["status"], "failed")
                self.assertEqual(state["tracks"]["A — B"]["attempts"], 1)

    def test_name_collisions_do_not_overwrite_other_files(self):
        downloader = object.__new__(dl.TrackDownloader)
        downloader.state = {
            "tracks": {
                "A — B": {"url": "https://soundcloud.com/a/one", "file": "A - B.m4a"},
                "A — C": {"url": "https://soundcloud.com/a/two", "file": "A - C.m4a"},
            }
        }
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            with patch.object(dl, "OUTPUT", root):
                first = downloader._target("A — C", "https://soundcloud.com/a/two", "m4a")
                self.assertEqual(first.name, "A - C.m4a")
                second = downloader._target("X — Y", "https://soundcloud.com/x/y", "m4a")
                self.assertEqual(second.name, "X - Y.m4a")
                (root / "X - Y.m4a").write_bytes(b"x" * 2048)
                third = downloader._target("X — Y", "https://soundcloud.com/x/y", "m4a")
                self.assertEqual(third.name, "X - Y [2].m4a")

    def test_report_escapes_names_and_tracks_progress(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            output = root / "Downloads"
            output.mkdir()
            (output / "A - B.m4a").write_bytes(b"x" * 2048)
            report = root / "report.html"
            confirmed = [
                ("A <script> — B", {"url": "https://soundcloud.com/a/b"}),
                ("C — D", {"url": "https://soundcloud.com/c/d"}),
            ]
            state = {
                "updated_at": dl.iso_now(),
                "tracks": {
                    "A <script> — B": {
                        "url": "https://soundcloud.com/a/b",
                        "file": "A - B.m4a",
                        "status": "downloaded",
                        "size": 2048,
                        "duration_ms": 61000,
                        "format": "aac_160k",
                    }
                },
            }
            with patch.object(dl, "OUTPUT", output), patch.object(dl, "REPORT", report):
                dl.build_report(confirmed, state, {})
            text = report.read_text(encoding="utf-8")
            self.assertIn("&lt;script&gt;", text)
            self.assertNotIn("A <script>", text)
            self.assertIn("Готово: 1 из 2", text)
            self.assertIn('http-equiv="refresh"', text)
            self.assertIn("A - B.m4a", text)
            self.assertIn("Ожидает", text)

    def test_report_complete_has_no_autorefresh(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            output = root / "Downloads"
            output.mkdir()
            (output / "A - B.m4a").write_bytes(b"x" * 2048)
            report = root / "report.html"
            confirmed = [("A — B", {"url": "https://soundcloud.com/a/b"})]
            state = {
                "updated_at": dl.iso_now(),
                "tracks": {
                    "A — B": {
                        "url": "https://soundcloud.com/a/b",
                        "file": "A - B.m4a",
                        "status": "downloaded",
                        "size": 2048,
                        "duration_ms": 61000,
                        "format": "aac_160k",
                    }
                },
            }
            with patch.object(dl, "OUTPUT", output), patch.object(dl, "REPORT", report):
                dl.build_report(confirmed, state, {})
            text = report.read_text(encoding="utf-8")
            self.assertIn("Готово: 1 из 1", text)
            self.assertNotIn('http-equiv="refresh"', text)

    def test_report_discloses_replacement_source(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            output = root / "Downloads"
            output.mkdir()
            (output / "A - B.m4a").write_bytes(b"x" * 2048)
            report = root / "report.html"
            confirmed = [("A — B", {"url": "https://soundcloud.com/a/b"})]
            state = {
                "updated_at": dl.iso_now(),
                "tracks": {
                    "A — B": {
                        "url": "https://www.youtube.com/watch?v=12345678901",
                        "confirmed_url": "https://soundcloud.com/a/b",
                        "file": "A - B.m4a",
                        "status": "downloaded",
                        "size": 2048,
                        "duration_ms": 61000,
                        "format": "youtube-aac-140",
                        "replacement": True,
                        "replacement_note": "Основная публикация только с DRM",
                    }
                },
            }
            with patch.object(dl, "OUTPUT", output), patch.object(dl, "REPORT", report):
                dl.build_report(confirmed, state, {})
            text = report.read_text(encoding="utf-8")
            self.assertIn("Заменено источников: 1", text)
            self.assertIn("Источник заменён", text)
            self.assertIn("Основная публикация только с DRM", text)
            self.assertIn("Сохранено из резервного источника", text)
            self.assertIn("youtube.com/watch?v=12345678901", text)

    def test_report_external_primary_source_has_youtube_label(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            output = root / "Downloads"
            output.mkdir()
            (output / "A - B.m4a").write_bytes(b"x" * 2048)
            report = root / "report.html"
            confirmed = [
                ("A — B", {"url": "https://www.youtube.com/watch?v=12345678901"})
            ]
            state = {
                "updated_at": dl.iso_now(),
                "tracks": {
                    "A — B": {
                        "url": "https://www.youtube.com/watch?v=12345678901",
                        "confirmed_url": "https://www.youtube.com/watch?v=12345678901",
                        "file": "A - B.m4a",
                        "status": "downloaded",
                        "size": 2048,
                        "duration_ms": 61000,
                        "format": "youtube-aac-140",
                        "source": "youtube",
                        "replacement": False,
                    }
                },
            }
            with patch.object(dl, "OUTPUT", output), patch.object(dl, "REPORT", report):
                dl.build_report(confirmed, state, {})
            text = report.read_text(encoding="utf-8")
            self.assertIn("Источник на YouTube", text)
            self.assertNotIn("Источник заменён", text)
            self.assertIn("Заменено источников: 0", text)

    def test_playlist_contains_only_existing_files(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            output = root / "Downloads"
            output.mkdir()
            (output / "A - B.m4a").write_bytes(b"x" * 2048)
            playlist = output / "SoundCloud.m3u8"
            state = {
                "tracks": {
                    "A — B": {
                        "status": "downloaded",
                        "file": "A - B.m4a",
                        "size": 2048,
                        "duration_ms": 125000,
                    },
                    "C — D": {"status": "failed"},
                }
            }
            confirmed = [
                ("A — B", {"url": "https://soundcloud.com/a/b"}),
                ("C — D", {"url": "https://soundcloud.com/c/d"}),
            ]
            with patch.object(dl, "OUTPUT", output), patch.object(dl, "PLAYLIST", playlist):
                dl.build_playlist(confirmed, state)
            text = playlist.read_text(encoding="utf-8-sig")
            self.assertIn("#EXTINF:125,A - B", text)
            self.assertIn("A - B.m4a", text)
            self.assertNotIn("C - D", text)


class FallbackConfigurationTests(unittest.TestCase):
    def test_fallbacks_use_confirmed_tracks_and_safe_public_sources(self):
        choices = {
            "A — B": {"kind": "confirmed", "url": "https://soundcloud.com/a/b"},
            "C — D": {"kind": "confirmed", "url": "https://soundcloud.com/c/d"},
        }
        data = {
            "version": 1,
            "instances": ["https://invidious.example/", "https://invidious.example", "http://bad.example"],
            "sources": {
                "A — B": {
                    "kind": "soundcloud",
                    "url": "https://soundcloud.com/reupload/a-b",
                    "note": "Проверенная пользователем копия",
                    "duration_ms": 61000,
                },
                "C — D": {
                    "kind": "youtube",
                    "video_id": "AbCdEfGhIjK",
                    "url": "https://www.youtube.com/watch?v=AbCdEfGhIjK",
                    "note": "Проверенная пользователем копия",
                    "duration_ms": 62000,
                },
            },
        }
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "fallbacks.json"
            path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
            with patch.object(dl, "FALLBACKS", path):
                fallbacks, instances = dl.load_fallbacks()
        confirmed = dict(dl.confirmed_tracks(choices))
        self.assertTrue(set(fallbacks) <= set(confirmed))
        self.assertEqual(instances, ["https://invidious.example"])
        self.assertEqual(len(fallbacks), 2)
        for name, item in fallbacks.items():
            self.assertIn(item.get("kind"), ("soundcloud", "youtube"), name)
            if item["kind"] == "soundcloud":
                self.assertRegex(item.get("url", ""), dl.URL_RE)
                self.assertNotEqual(item["url"], confirmed[name]["url"])
            else:
                self.assertRegex(item.get("video_id", ""), dl.VIDEO_RE)
                self.assertEqual(item["url"], "https://www.youtube.com/watch?v=" + item["video_id"])
            self.assertTrue(item.get("note"))
            self.assertGreaterEqual(int(item.get("duration_ms", 0)), 60000, name)


class ExternalChoiceTests(unittest.TestCase):
    def test_only_confirmed_youtube_external_entries_are_queued(self):
        data = {
            "tracks": {
                "A — B": {
                    "kind": "confirmed",
                    "source": "youtube",
                    "video_id": "AbCdEfGhIjK",
                },
                "C — D": {"kind": "suggested", "video_id": "12345678901"},
                "E — F": {"kind": "confirmed", "source": "youtube", "video_id": "bad"},
                "G — H": {"kind": "confirmed", "source": "other", "video_id": "12345678901"},
            }
        }
        result = dl.confirmed_external(data)
        self.assertEqual(len(result), 1)
        name, choice = result[0]
        self.assertEqual(name, "A — B")
        self.assertEqual(choice["url"], "https://www.youtube.com/watch?v=AbCdEfGhIjK")

    def test_external_download_marks_source_as_primary_when_confirmed(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            output = root / "Downloads"
            output.mkdir()
            state = {"version": 1, "tracks": {}}
            downloader = object.__new__(dl.TrackDownloader)
            downloader.meta = {}
            downloader.state = state
            video_id = "AbCdEfGhIjK"
            source_url = "https://www.youtube.com/watch?v=" + video_id

            def fake_fetch(url, path):
                path.write_bytes(b"x" * 2048)
                return 2048

            def fake_ffmpeg(raw, temp, name, info, source_url):
                temp.write_bytes(b"x" * 2048)

            def fake_probe(path, name, expected_ms, *, require_tags=True):
                return {"duration": 61.0, "size": 2048, "codec": "aac"}, {}

            downloader._fetch_audio = fake_fetch
            downloader._ffmpeg = fake_ffmpeg
            downloader._probe = fake_probe
            with (
                patch.object(dl, "OUTPUT", output),
                patch.object(dl, "STATE", root / "downloads.json"),
                patch.object(dl, "LOGS", root / "Logs"),
            ):
                entry = downloader.download_external(
                    "A — B",
                    source_url,
                    {
                        "video_id": video_id,
                        "title": "Source title",
                        "channel": "Source channel",
                        "duration_ms": 61000,
                        "note": "confirmed by user",
                    },
                    ["https://example.invalid"],
                    replacement=False,
                    note="confirmed by user",
                )
            self.assertEqual(entry["source"], "youtube")
            self.assertFalse(entry["replacement"])
            self.assertEqual(entry["confirmed_url"], source_url)
            self.assertEqual(entry["replacement_note"], "confirmed by user")
            self.assertEqual(entry["status"], "downloaded")
            self.assertTrue((output / entry["file"]).exists())
            self.assertEqual(entry["size"], 2048)


if __name__ == "__main__":
    unittest.main(verbosity=2)
