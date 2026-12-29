using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

internal static partial class SpotifyModRepair
{
    static readonly AutoResetEvent refreshMusic = new AutoResetEvent(false);
    static LibraryReport lastReport;
    static FileSystemWatcher musicWatcher;
    static Thread musicWorker;

    static void StartMusicFilter()
    {
        if (musicWorker != null) return;
        var folder = Path.GetDirectoryName(Output);
        Directory.CreateDirectory(folder);
        bool useReplacements = File.Exists(Config) && Enabled("extensions", "replacements.js");
        musicWorker = new Thread(() => WatchMusic(folder, useReplacements)) { IsBackground = true };
        musicWorker.SetApartmentState(ApartmentState.STA);
        musicWorker.Start();
        refreshMusic.Set();
    }

    static void MusicChanged(object sender, FileSystemEventArgs e)
    {
        // Запись и атомарная замена самого отчёта не должны вызывать новое сканирование.
        if (String.Equals(e.FullPath, Output, StringComparison.OrdinalIgnoreCase) ||
            e.FullPath.StartsWith(Output + ".", StringComparison.OrdinalIgnoreCase)) return;
        if (e.ChangeType != WatcherChangeTypes.Changed || LocalMusic.AudioFile(e.FullPath))
            refreshMusic.Set();
    }

    static void WatchMusic(string folder, bool useReplacements)
    {
        long version = -1;
        TrackInfo[] pending = null;
        bool unavailable = false;
        while (true)
        {
            try
            {
                if (musicWatcher == null || !musicWatcher.EnableRaisingEvents)
                {
                    if (musicWatcher != null) musicWatcher.Dispose();
                    Directory.CreateDirectory(folder);
                    musicWatcher = new FileSystemWatcher(folder) {
                        IncludeSubdirectories = true,
                        NotifyFilter = NotifyFilters.FileName | NotifyFilters.DirectoryName |
                            NotifyFilters.LastWrite | NotifyFilters.Size
                    };
                    musicWatcher.Created += MusicChanged;
                    musicWatcher.Deleted += MusicChanged;
                    musicWatcher.Changed += MusicChanged;
                    musicWatcher.Renamed += MusicChanged;
                    musicWatcher.Error += (s, e) => {
                        Log("Сбой наблюдения за папкой музыки. Запрошен повторный обход.");
                        refreshMusic.Set();
                    };
                    musicWatcher.EnableRaisingEvents = true;
                }
                // Перенос всей папки или копирование альбома даёт серию событий.
                bool changed = refreshMusic.WaitOne(useReplacements ? 5000 : Timeout.Infinite);
                if (changed) while (refreshMusic.WaitOne(1200)) { }
                var report = Volatile.Read(ref lastReport);
                if (useReplacements)
                {
                    try
                    {
                        var fresh = ReadReplacements(ref version);
                        if (unavailable)
                        {
                            Log("Получены актуальные статусы замен для TXT.");
                            // Во время ожидания мог поступить новый отчёт о серых треках.
                            changed = true;
                        }
                        unavailable = false;
                        if (fresh == null && !changed) continue;
                        if (fresh != null) pending = fresh;
                    }
                    catch (Exception ex)
                    {
                        if (!unavailable) Log("TXT сохранён без изменений. Ожидание статусов замен. " + ex.GetType().Name);
                        unavailable = true;
                        version = -1;
                        continue;
                    }
                }
                else pending = report == null ? null : report.details;
                if (pending == null) continue;
                var index = LocalMusic.Scan(folder);
                if (report == Volatile.Read(ref lastReport))
                    WriteFilteredReport(changed ? report : null, index, pending);
            }
            catch (Exception ex)
            {
                Log("Список сохранён без изменений. Ошибка проверки музыки " + ex.GetType().Name + " " + ex.HResult);
                Thread.Sleep(15000);
                refreshMusic.Set();
            }
        }
    }
}

internal sealed class LocalMusic
{
    static readonly HashSet<string> Formats = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
        ".mp3", ".m4a", ".flac", ".wav", ".ogg", ".opus", ".aac", ".wma", ".alac", ".aif",
        ".aiff", ".ape", ".wv", ".oga", ".mka", ".mpc", ".mp2", ".dsf", ".dff", ".caf"
    };
    static readonly Regex Separator = new Regex(@"\s+[-‐‑–—−]\s+");
    static readonly Regex Numbering = new Regex(@"^\s*(?:\d{1,2}[-.])?\d{1,3}(?:[.)]\s*|\s+-\s+|\s+)");
    static readonly Regex ArtistSplit = new Regex(@"\s*[,;&/]\s*|\s+(?:feat\.?|ft\.?|featuring|x|×)\s+");
    readonly HashSet<string> keys = new HashSet<string>(StringComparer.Ordinal);
    public int Count { get; private set; }
    public int Tagged { get; private set; }

    public static bool AudioFile(string file) { return Formats.Contains(Path.GetExtension(file)); }

    static string Normal(string value)
    {
        var text = value.Normalize(NormalizationForm.FormKC).ToLowerInvariant().Replace('ё','е')
            .Replace('_',' ').Replace('’','\'').Replace('‘','\'');
        text = Regex.Replace(text, @"[\u200b-\u200d\ufeff]", "");
        text = Regex.Replace(text, @"\s*[-‐‑–—−]\s*", "-");
        return Regex.Replace(text, @"\s+", " ").Trim();
    }

    static string Key(string credits, string song)
    {
        var title = Normal(song);
        // Учитываем приглашённых исполнителей независимо от поля, в котором они записаны.
        var feature = Regex.Match(title, @"(?:\s+|^)[(\[]?(?:feat\.?|ft\.?|featuring)\s+([^)\]]+)[)\]]?$");
        if (feature.Success)
        {
            credits += ", " + feature.Groups[1].Value;
            title = title.Substring(0, feature.Index).Trim();
        }
        var names = ArtistSplit.Split(Normal(credits)).Where(s => s.Length > 0)
            .Distinct().OrderBy(s => s, StringComparer.Ordinal);
        return String.Join("\u001f", names) + "\u001e" + title;
    }

    public static string Identity(string line)
    {
        int split = line.IndexOf(" — ", StringComparison.Ordinal);
        return split > 0 ? Key(line.Substring(0, split), line.Substring(split + 3)) : Normal(line);
    }

    public bool Contains(string line) { return keys.Contains(Identity(line)); }

    static string Property(dynamic item, string name)
    {
        object field = item.ExtendedProperty(name);
        var values = field as Array;
        return (values == null ? Convert.ToString(field) : String.Join(", ", values.Cast<object>())).Trim();
    }

    void AddFile(FileInfo file, dynamic folder)
    {
        Count++;
        string title = "", artist = "";
        object entry = null;
        try
        {
            if (folder != null) entry = folder.ParseName(file.Name);
            if (entry != null)
            {
                title = Property(entry, "System.Title");
                artist = Property(entry, "System.Music.Artist");
                if (artist.Length == 0) artist = Property(entry, "System.Music.AlbumArtist");
            }
        }
        catch (COMException) { }
        finally { Release(entry); }
        if (artist.Length > 0 && title.Length > 0)
        {
            Tagged++;
            keys.Add(Key(artist, title));
            return;
        }
        var stem = Path.GetFileNameWithoutExtension(file.Name).Replace('_', ' ').Trim();
        foreach (var name in new[] {stem, Numbering.Replace(stem, "")}.Distinct())
        {
            // Сохраняем пометки о версиях и не делаем выводов по одному названию.
            keys.Add(Key(artist.Length > 0 ? artist : file.Directory.Name, name));
            foreach (Match separator in Separator.Matches(name))
            {
                var left = name.Substring(0, separator.Index);
                var right = name.Substring(separator.Index + separator.Length);
                keys.Add(Key(left, right));
                keys.Add(Key(right, left));
            }
        }
    }

    static void Release(object obj)
    {
        if (obj != null && Marshal.IsComObject(obj)) Marshal.ReleaseComObject(obj);
    }

    public static LocalMusic Scan(string root)
    {
        var index = new LocalMusic();
        var pending = new Stack<DirectoryInfo>();
        pending.Push(new DirectoryInfo(root));
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("Shell.Application"));
        try
        {
            while (pending.Count > 0)
            {
                var dir = pending.Pop();
                object folder = null;
                try
                {
                    foreach (var child in dir.EnumerateFileSystemInfos())
                    {
                        if ((child.Attributes & FileAttributes.ReparsePoint) != 0) continue;
                        var sub = child as DirectoryInfo;
                        if (sub != null) { pending.Push(sub); continue; }
                        var file = child as FileInfo;
                        if (file == null || !AudioFile(file.Name) || file.Length == 0) continue;
                        if (folder == null) folder = shell.NameSpace(dir.FullName);
                        index.AddFile(file, folder);
                    }
                }
                finally { Release(folder); }
            }
        }
        finally { Release((object)shell); }
        return index;
    }
}
