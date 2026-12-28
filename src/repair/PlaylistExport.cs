using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Text;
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

    static LibraryReport ReadPreviousReport()
    {
        // Суффикс с источником служит только для чтения и не входит в ключ песни.
        var r = new LibraryReport { lines = File.ReadAllLines(Output)
            .Select(line => line.Split('\t')[0]).ToArray() };
        var source = Path.Combine(Local, "SpotifyModRepair", "SoundCloud", "spotify.json");
        if (!File.Exists(source)) return r;
        try
        {
            var json = new JavaScriptSerializer { MaxJsonLength = Limit };
            var data = json.Deserialize<System.Collections.Generic.Dictionary<string, TrackInfo>>(File.ReadAllText(source));
            if (r.lines.All(line => data.ContainsKey(line) && data[line] != null))
                r.details = r.lines.Select(line => new TrackInfo {
                    line = line, album = data[line].album, ms = data[line].ms
                }).ToArray();
        }
        catch (Exception ex) { Log("Не прочитаны сохранённые длительности. " + ex.GetType().Name); }
        return r;
    }

    static string[] WithSources(string[] lines)
    {
        var source = Path.Combine(Local, "SpotifyModRepair", "SoundCloud", "sources.json");
        if (!File.Exists(source)) return lines;
        var json = new JavaScriptSerializer { MaxJsonLength = Limit * 4 };
        var sources = json.Deserialize<System.Collections.Generic.Dictionary<string, string>>(File.ReadAllText(source));
        return lines.Select(line => {
            string value;
            if (!sources.TryGetValue(line, out value) || String.IsNullOrEmpty(value) || value.Any(Char.IsControl))
                value = "SoundCloud · ожидает проверки";
            return line + "\t| " + value;
        }).ToArray();
    }

    static void WriteFilteredReport(LibraryReport r, LocalMusic index)
    {
        var ignores = Path.Combine(Local, "SpotifyModRepair", "ignored-tracks.txt");
        var skipped = new System.Collections.Generic.HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (File.Exists(ignores)) skipped.UnionWith(File.ReadLines(ignores).Select(line => line.Trim()));
        var lines = r.lines.Where(line => !skipped.Contains(line) && !index.Contains(line)).ToArray();
        var text = String.Join("\r\n", WithSources(lines)) + (lines.Length == 0 ? "" : "\r\n");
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
        if (r.ok) Log(String.Format("Любимых {0}, из них недоступно {1}. Своих плейлистов {2} из {3}. " +
            "Проверено позиций с музыкой {4}, недоступно {5}, без повторов {6}, без названия {7}.",
            r.liked, r.likedGrey, r.done, r.total, r.tracks, r.grey, r.lines.Length, r.unnamed));
        Log(String.Format("Список {0}. Аудиофайлов {1}, с тегами {2}, исключено строк {3}, в TXT осталось {4}.",
            changed ? "обновлён" : "без изменений", index.Count, index.Tagged, r.lines.Length - lines.Length, lines.Length));
        if (r.details != null)
        {
            try { UpdateCatalog(r, lines); }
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
