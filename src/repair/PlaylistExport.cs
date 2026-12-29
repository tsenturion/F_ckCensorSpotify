using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;

internal static partial class SpotifyModRepair
{
    const string Origin = "https://xpui.app.spotify.com";
    const string Endpoint = "http://127.0.0.1:49837/spotify-unavailable/";
    const int Limit = 2 * 1024 * 1024;
    static readonly string Output = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
        "music", "Недоступные треки Spotify.txt");
    static HttpListener exportListener;
    static DateTime retryListener;
    static DateTime nextCatalogCheck;

    public sealed class TrackInfo
    {
        public string line { get; set; }
        public string uri { get; set; }
        public string album { get; set; }
        public int ms { get; set; }
    }

    public sealed class LibraryReport
    {
        public bool ok { get; set; }
        public int total { get; set; }
        public int owned { get; set; }
        public int done { get; set; }
        public int tracks { get; set; }
        public int liked { get; set; }
        public int grey { get; set; }
        public int likedGrey { get; set; }
        public int unnamed { get; set; }
        public string error { get; set; }
        public string[] lines { get; set; }
        public TrackInfo[] details { get; set; }
    }

    static void StartPlaylistExport()
    {
        if ((exportListener != null && exportListener.IsListening) || DateTime.UtcNow < retryListener) return;
        retryListener = DateTime.UtcNow.AddMinutes(1);
        var keyFile = Path.Combine(Local, "SpotifyModRepair", "export.key");
        if (!File.Exists(keyFile) || !Enabled("extensions", "unavailable-tracks.js")) return;
        Guid key;
        if (!Guid.TryParseExact(File.ReadAllText(keyFile).Trim(), "N", out key)) return;
        var address = Endpoint + key.ToString("N") + "/";
        var listener = new HttpListener();
        try
        {
            listener.Prefixes.Add(address);
            listener.Start();
            StartMusicFilter();
            exportListener = listener;
            var thread = new Thread(() => ReceiveReports(listener, address));
            thread.IsBackground = true;
            thread.Start();
            Log("Приём списка недоступных треков включён для локального Spotify.");
        }
        catch (Exception ex)
        {
            listener.Close();
            Log("Не запущен приём списка треков. " + ex.GetType().Name + " " + ex.HResult);
        }
    }

    static void ReceiveReports(HttpListener listener, string address)
    {
        try
        {
            while (listener.IsListening)
            {
                var context = listener.GetContext();
                var request = context.Request;
                using (var response = context.Response)
                {
                    if (!IPAddress.IsLoopback(request.RemoteEndPoint.Address) ||
                        request.Url.AbsoluteUri != address || request.Headers["Origin"] != Origin)
                    {
                        response.StatusCode = 403;
                        continue;
                    }
                    response.Headers["Access-Control-Allow-Origin"] = Origin;
                    response.Headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
                    response.Headers["Access-Control-Allow-Private-Network"] = "true";
                    response.Headers["Cache-Control"] = "no-store";
                    response.StatusCode = 204;
                    if (request.HttpMethod == "GET" || request.HttpMethod == "OPTIONS") continue;
                    if (request.HttpMethod != "POST" || request.ContentLength64 < 1 || request.ContentLength64 > Limit)
                    {
                        response.StatusCode = 400;
                        continue;
                    }
                    try
                    {
                        using (var reader = new StreamReader(request.InputStream, new UTF8Encoding(false, true)))
                        {
                            var json = new JavaScriptSerializer { MaxJsonLength = Limit, RecursionLimit = 5 };
                            SaveReport(json.Deserialize<LibraryReport>(reader.ReadToEnd()));
                        }
                    }
                    catch (Exception ex)
                    {
                        response.StatusCode = 500;
                        Log("Не удалось сохранить список треков. " + ex.GetType().Name + " " + ex.HResult);
                    }
                }
            }
        }
        catch (ObjectDisposedException) { }
        catch (Exception ex) { if (listener.IsListening) Log("Ошибка приёма отчёта. " + ex.GetType().Name); }
        finally { listener.Close(); }
    }

    static void SaveReport(LibraryReport r)
    {
        if (r == null) throw new InvalidDataException();
        if (!r.ok)
        {
            string reason = (r.error ?? "Ошибка чтения").Replace('\r', ' ').Replace('\n', ' ');
            Log("Список не обновлён. Получено своих плейлистов " + r.done + " из " + r.owned +
                ". " + reason.Substring(0, Math.Min(reason.Length, 100)));
            return;
        }
        if (r.lines == null || r.total < 1 || r.done != r.owned || r.owned < 0 || r.owned > r.total ||
            r.liked <= 0 || r.tracks < r.liked || r.grey > r.tracks || r.grey < r.lines.Length ||
            (r.grey > 0 && r.lines.Length == 0) || r.likedGrey > r.grey ||
            r.lines.Any(line => String.IsNullOrWhiteSpace(line) || line.Any(Char.IsControl)) ||
            r.lines.Distinct(StringComparer.OrdinalIgnoreCase).Count() != r.lines.Length)
            throw new InvalidDataException();

        // Полный отчёт нужен для возврата строки при переносе аудиофайла из папки.
        Interlocked.Exchange(ref lastReport, r);
        refreshMusic.Set();
    }

    public sealed class ReplacementVariant
    {
        public string kind { get; set; }
    }

    public sealed class ReplacementRow
    {
        public string uri { get; set; }
        public string title { get; set; }
        public string artist { get; set; }
        public string status { get; set; }
        public ReplacementVariant[] variants { get; set; }
    }

    public sealed class ReplacementSnapshot
    {
        public bool same { get; set; }
        public long version { get; set; }
        public int size { get; set; }
        public ReplacementRow[] rows { get; set; }
    }

    static readonly Regex SpotifyUri = new Regex(@"\Aspotify:track:([A-Za-z0-9]{22})\z");
    static readonly HashSet<string> Confirmed = new HashSet<string>(StringComparer.Ordinal) {
        "warn", "approved", "done"
    };

    static TrackInfo[] PendingTracks(ReplacementSnapshot snapshot)
    {
        if (snapshot == null || snapshot.rows == null || snapshot.size < 1 || snapshot.version < 1)
            throw new InvalidDataException("Нет полного снимка медиатеки");
        var tracks = new List<TrackInfo>();
        foreach (var row in snapshot.rows)
        {
            if (row == null || String.IsNullOrWhiteSpace(row.status) || !SpotifyUri.IsMatch(row.uri ?? "") ||
                String.IsNullOrWhiteSpace(row.artist) || String.IsNullOrWhiteSpace(row.title))
                throw new InvalidDataException("Неполная строка модуля замен");
            if (Confirmed.Contains(row.status)) continue;
            // Модуль узнаёт привязанный или переименованный файл даже при разных тегах.
            if (row.variants != null && row.variants.Any(v => v != null && v.kind == "local")) continue;
            tracks.Add(new TrackInfo { line = row.artist + " — " + row.title, uri = row.uri });
        }
        return tracks.ToArray();
    }

    // Запрашиваем только изменения. При недоступной службе не затираем готовый TXT.
    static TrackInfo[] ReadReplacements(ref long version)
    {
        var keyFile = Path.Combine(Local, "SpotifyModRepair", "Replacements", "local.key");
        Guid key;
        if (!Guid.TryParseExact(File.ReadAllText(keyFile).Trim(), "N", out key)) throw new InvalidDataException();
        var request = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:49838/" + key.ToString("N") + "/status");
        request.Method = "POST";
        request.Proxy = null;
        request.AllowAutoRedirect = false;
        request.Timeout = request.ReadWriteTimeout = 3000;
        request.Headers["Origin"] = Origin;
        request.ContentType = "application/json";
        request.ServicePoint.Expect100Continue = false;
        var body = Encoding.UTF8.GetBytes("{\"version\":" + version.ToString(CultureInfo.InvariantCulture) + "}");
        request.ContentLength = body.Length;
        using (var stream = request.GetRequestStream()) stream.Write(body, 0, body.Length);
        using (var response = request.GetResponse())
        using (var reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
        {
            var json = new JavaScriptSerializer { MaxJsonLength = Limit * 16, RecursionLimit = 12 };
            var snapshot = json.Deserialize<ReplacementSnapshot>(reader.ReadToEnd());
            if (snapshot != null && snapshot.same) return null;
            var tracks = PendingTracks(snapshot);
            version = snapshot.version;
            return tracks;
        }
    }

    static string[] SpotifyLines(TrackInfo[] tracks, LocalMusic index, HashSet<string> skipped)
    {
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var ids = new HashSet<string>(StringComparer.Ordinal);
        var result = new List<TrackInfo>();
        foreach (var track in tracks)
        {
            if (track == null || String.IsNullOrWhiteSpace(track.line) || track.line.Any(Char.IsControl))
                throw new InvalidDataException("Нет названия трека");
            var match = SpotifyUri.Match(track.uri ?? "");
            if (!match.Success || skipped.Contains(track.line) || index.Contains(track.line)) continue;
            var id = match.Groups[1].Value;
            if (ids.Contains(id) || !seen.Add(LocalMusic.Identity(track.line))) continue;
            ids.Add(id);
            result.Add(track);
        }
        // Сортируем только подписи, чтобы суффикс ссылки не менял порядок версий.
        return result.OrderBy(t => t.line, StringComparer.Create(CultureInfo.GetCultureInfo("ru-RU"), true))
            .Select(t => t.line + "\t| https://open.spotify.com/track/" + t.uri.Substring("spotify:track:".Length))
            .ToArray();
    }

    static void WriteFilteredReport(LibraryReport r, LocalMusic index, TrackInfo[] tracks)
    {
        var ignores = Path.Combine(Local, "SpotifyModRepair", "ignored-tracks.txt");
        var skipped = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (File.Exists(ignores)) skipped.UnionWith(File.ReadLines(ignores).Select(line => line.Trim()));
        var lines = SpotifyLines(tracks, index, skipped);
        var text = String.Join("\r\n", lines) + (lines.Length == 0 ? "" : "\r\n");
        var changed = !File.Exists(Output) || File.ReadAllText(Output) != text;
        if (changed)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(Output));
            string tmp = Output + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                File.WriteAllText(tmp, text, new UTF8Encoding(true));
                if (File.Exists(Output)) File.Replace(tmp, Output, null);
                else File.Move(tmp, Output);
            }
            finally { if (File.Exists(tmp)) File.Delete(tmp); }
        }
        if (r != null && r.ok) Log(String.Format("Любимых {0}, из них недоступно {1}. Своих плейлистов {2} из {3}. " +
            "Проверено позиций с музыкой {4}, недоступно {5}, без повторов {6}, без названия {7}.",
            r.liked, r.likedGrey, r.done, r.total, r.tracks, r.grey, r.lines.Length, r.unnamed));
        Log(String.Format("Список Spotify {0}. Аудиофайлов {1}, с тегами {2}, кандидатов {3}, в TXT осталось {4}.",
            changed ? "обновлён" : "без изменений", index.Count, index.Tagged, tracks.Length, lines.Length));
        // Отчёт SoundCloud по-прежнему формируется отдельно и только для серых треков.
        if (r != null && r.details != null)
        {
            try { UpdateCatalog(r, r.lines.Where(line => !skipped.Contains(line) && !index.Contains(line)).ToArray()); }
            catch (Exception ex) { Log("Не удалось запустить сверку с SoundCloud. " + ex.GetType().Name); }
        }
    }

    static void UpdateCatalog(LibraryReport r, string[] lines)
    {
        var folder = Path.Combine(Local, "SpotifyModRepair", "SoundCloud");
        var python = FindPython();
        string script = Path.Combine(folder, "match.py");
        if (!Directory.Exists(folder)) return;
        var metadata = r.details.Where(t => t != null && !String.IsNullOrEmpty(t.line))
            .GroupBy(t => t.line).ToDictionary(g => g.Key, g => g.First());
        var data = lines.ToDictionary(line => line, line => new {
            ms = metadata[line].ms, album = metadata[line].album
        });
        var json = new JavaScriptSerializer { MaxJsonLength = Limit }.Serialize(data);
        var source = Path.Combine(folder, "spotify.json");
        bool dirty = !File.Exists(source) || File.ReadAllText(source) != json;
        if (!dirty && DateTime.UtcNow < nextCatalogCheck) return;
        if (dirty)
        {
            File.WriteAllText(source + ".tmp", json, new UTF8Encoding(false));
            if (File.Exists(source)) File.Replace(source + ".tmp", source, null);
            else File.Move(source + ".tmp", source);
        }
        if (String.IsNullOrEmpty(python) || !File.Exists(script)) return;
        nextCatalogCheck = DateTime.UtcNow.AddMinutes(50);
        using (Process.Start(new ProcessStartInfo(python, "-I -B -X utf8 \"" + script + "\"") {
            UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = folder
        })) { }
    }
}
