using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Threading;

[assembly: AssemblyTitle("Spotify Mod Repair")]
[assembly: AssemblyDescription("Восстановление модов Spicetify после обновлений Spotify")]
[assembly: AssemblyVersion("1.6.0.0")]

internal static partial class SpotifyModRepair
{
    static readonly string Roaming = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
    static readonly string Local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
    static readonly string Spotify = Path.Combine(Roaming, "Spotify", "Spotify.exe");
    static readonly string Apps = Path.Combine(Roaming, "Spotify", "Apps");
    static readonly string Archive = Path.Combine(Apps, "xpui.spa");
    static readonly string Cli = Path.Combine(Local, "spicetify", "spicetify.exe");
    static readonly string Config = Path.Combine(Roaming, "spicetify", "config-xpui.ini");
    static readonly string LogDir = Path.Combine(Local, "SpotifyModRepair", "Logs");
    static readonly int Session = Process.GetCurrentProcess().SessionId;
    static DateTime lastCleanup, nextTry, windowStart;
    static string currentBuild;
    static int attempts;
    static Process replacements;
    static DateTime nextReplacements;

    static string FindPython()
    {
        string[] candidates = {
            Path.Combine(Local, "Programs", "Python", "Python314", "python.exe"),
            Path.Combine(Local, "Programs", "Python", "Python313", "python.exe"),
            Path.Combine(Local, "Programs", "Python", "Python312", "python.exe"),
            Path.Combine(Local, "Programs", "Python", "Python311", "python.exe"),
            Path.Combine(Local, "Programs", "Python", "Python310", "python.exe"),
            Path.Combine(Local, "SpotifyModRepair", "Python", "python.exe")
        };
        foreach (var candidate in candidates)
            if (File.Exists(candidate)) return candidate;
        foreach (var folder in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator))
        {
            try
            {
                if (String.IsNullOrWhiteSpace(folder)) continue;
                var candidate = Path.Combine(folder.Trim().Trim('"'), "python.exe");
                if (File.Exists(candidate)) return candidate;
            }
            catch (ArgumentException) { }
        }
        return "";
    }

    static void CheckReplacements()
    {
        if ((replacements != null && !replacements.HasExited) || DateTime.UtcNow < nextReplacements) return;
        nextReplacements = DateTime.UtcNow.AddSeconds(35);
        string folder = Path.Combine(Local,"SpotifyModRepair","Replacements");
        string script = Path.Combine(folder,"service.py");
        string python = FindPython();
        if (!File.Exists(script) || String.IsNullOrEmpty(python) || !Enabled("extensions","replacements.js")) return;
        if (replacements != null) replacements.Dispose();
        using (var self = Process.GetCurrentProcess())
        {
            replacements = Process.Start(new ProcessStartInfo(python,
                "-I -B -X utf8 \"" + script + "\" " + self.Id) {
                UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = folder
            });
        }
        Log("Запущена проверка базы замен.");
    }

    static void Log(string message)
    {
        try
        {
            Directory.CreateDirectory(LogDir);
            var now = DateTime.Now;
            File.AppendAllText(Path.Combine(LogDir, now.ToString("yyyy-MM-dd") + ".log"),
                now.ToString("HH:mm:ss") + "  " + message + Environment.NewLine, Encoding.UTF8);
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    static void Cleanup()
    {
        if (lastCleanup == DateTime.Today) return;
        lastCleanup = DateTime.Today;
        if (!Directory.Exists(LogDir)) return;
        foreach (var file in Directory.GetFiles(LogDir, "????-??-??.log"))
            if (File.GetLastWriteTime(file).Date <= lastCleanup.AddDays(-30)) File.Delete(file);
    }

    static Process FindProcess(string exe)
    {
        Process found = null;
        foreach (var p in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(exe)))
        {
            try
            {
                var module = (found == null && p.SessionId == Session && !p.HasExited) ? p.MainModule : null;
                if (module != null && String.Equals(module.FileName, exe, StringComparison.OrdinalIgnoreCase))
                {
                    found = p;
                    continue;
                }
            }
            catch (InvalidOperationException) { }
            catch (System.ComponentModel.Win32Exception) { }
            p.Dispose();
        }
        return found;
    }

    static bool Running(string exe)
    {
        using (var process = FindProcess(exe)) return process != null;
    }

    static bool Enabled(string key, string value)
    {
        return File.ReadLines(Config).Any(line => {
            var pair = line.Split(new [] {'='}, 2);
            return pair.Length == 2 && pair[0].Trim() == key &&
                pair[1].Split('|').Any(item => item.Trim() == value);
        });
    }

    static bool Applied()
    {
        var folder = Path.Combine(Apps, "xpui");
        var index = Path.Combine(folder, "index.html");
        if (File.Exists(Archive) || !File.Exists(index)) return false;
        var html = File.ReadAllText(index);
        if (Enabled("extensions", "replacements.js") && (!html.Contains("extensions/replacements.js") ||
            !File.Exists(Path.Combine(folder, "extensions", "replacements.js")))) return false;
        if (!html.Contains("extensions/adblock.js") ||
            !File.Exists(Path.Combine(folder, "extensions", "adblock.js"))) return false;
        if (Enabled("extensions", "spotify-ad-guard.js") && (!html.Contains("extensions/spotify-ad-guard.js") ||
            !File.Exists(Path.Combine(folder, "extensions", "spotify-ad-guard.js")))) return false;
        if (Enabled("extensions", "unavailable-tracks.js") && (!html.Contains("extensions/unavailable-tracks.js") ||
            !File.Exists(Path.Combine(folder, "extensions", "unavailable-tracks.js")))) return false;
        return !Enabled("custom_apps", "lyrics-plus") || (html.Contains("lyrics-plus") &&
            File.Exists(Path.Combine(folder, "spicetify-routes-lyrics-plus.js")));
    }

    static bool RunCli(string args)
    {
        var start = new ProcessStartInfo(Cli, args) {
            UseShellExecute = false, CreateNoWindow = true,
            WorkingDirectory = Path.GetDirectoryName(Cli), RedirectStandardInput = true
        };
        using (var child = Process.Start(start))
        {
            child.StandardInput.Close();
            if (!child.WaitForExit(120000))
            {
                Log("Spicetify ещё занят через две минуты. Повторный запуск отложен.");
                return false;
            }
            Log("spicetify " + args + ", код завершения " + child.ExitCode);
            return child.ExitCode == 0;
        }
    }

    static void Check()
    {
        if (!File.Exists(Archive) || DateTime.UtcNow < nextTry) return;
        if (!File.Exists(Spotify) || !File.Exists(Cli) || !File.Exists(Config))
        {
            nextTry = DateTime.UtcNow.AddMinutes(2);
            return;
        }
        // Пока обновление распаковывается, версия в настройках может быть прежней.
        var login = Path.Combine(Apps, "login.spa");
        if (!File.Exists(login) || File.GetLastWriteTimeUtc(Archive) > DateTime.UtcNow.AddSeconds(-5) ||
            File.GetLastWriteTimeUtc(login) > DateTime.UtcNow.AddSeconds(-5) || Running(Cli)) return;
        var build = FileVersionInfo.GetVersionInfo(Spotify).ProductVersion;
        var prefs = Path.Combine(Roaming, "Spotify", "prefs");
        if (String.IsNullOrEmpty(build) || !File.Exists(prefs) ||
            !File.ReadLines(prefs).Any(s => s.StartsWith("app.last-launched-version=\"" + build + ".", StringComparison.Ordinal)
                || s == "app.last-launched-version=\"" + build + "\"")) return;
        // Не включаем заново расширение, если пользователь убрал его из конфигурации.
        if (!Enabled("extensions", "adblock.js") ||
            !File.Exists(Path.Combine(Roaming, "spicetify", "Extensions", "adblock.js")))
        {
            nextTry = DateTime.UtcNow.AddMinutes(2);
            return;
        }
        if (build != currentBuild || DateTime.UtcNow >= windowStart.AddHours(12))
        {
            currentBuild = build;
            attempts = 0;
            windowStart = DateTime.UtcNow;
        }
        if (attempts >= 3)
        {
            Log("Три попытки за 12 часов. Проверка приостановлена для этой версии.");
            nextTry = DateTime.UtcNow.AddMinutes(30);
            return;
        }
        if (!Running(Spotify)) return;
        ++attempts;
        nextTry = DateTime.UtcNow.AddMinutes(attempts * 2);
        Log("Обнаружен штатный интерфейс Spotify " + build + ". Восстановление, попытка " + attempts + ".");
        if (!RunCli("-q -n apply") || !Applied())
        {
            Log("Не удалось подтвердить подключение расширений. Перезапуск отменён.");
            return;
        }
        Log("Блокировщик и настроенные модули подключены к интерфейсу.");
        if (Running(Spotify) && !Running(Cli) && RunCli("-q restart"))
            Log("Spotify перезапущен после восстановления.");
        nextTry = DateTime.UtcNow.AddSeconds(15);
    }

    static void Launch()
    {
        // Запуск уже открытого клиента через spicetify apply прервал бы воспроизведение.
        // При повторном нажатии сам Spotify активирует уже открытое окно.
        if (!Running(Spotify) && File.Exists(Archive) && File.Exists(Cli) &&
            File.Exists(Config) && !Running(Cli) && Enabled("extensions", "adblock.js"))
        {
            try { RunCli("-q -n apply"); }
            catch (Exception ex) { Log("Не удалось подготовить моды до запуска. " + ex.Message); }
        }
        using (Process.Start(new ProcessStartInfo(Spotify) {
            UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(Spotify)
        })) { }
    }

    static void FollowSpotify(bool justLaunched, bool watch = false)
    {
        bool attached = false;
        while (true)
        {
            using (var process = FindProcess(Spotify))
            {
                if (process == null)
                {
                    if (watch)
                    {
                        attached = false;
                        Thread.Sleep(2000);
                        continue;
                    }
                    if (!justLaunched && !attached) return;
                    // При обновлении окно может на короткое время сменить процесс.
                    int wait = justLaunched || File.Exists(Archive) ? 50 : 8;
                    for (int i = 0; i < wait && !Running(Spotify); i++) Thread.Sleep(100);
                    if (!Running(Spotify)) break;
                    continue;
                }
                if (!attached) Log("Spotify запущен. Начата проверка модов.");
                attached = true;
                justLaunched = false;
                do
                {
                    try { Cleanup(); Check(); StartPlaylistExport(); CheckReplacements(); }
                    catch (Exception ex)
                    {
                        Log("Ошибка проверки. " + ex.GetType().Name + " " + ex.Message);
                        nextTry = DateTime.UtcNow.AddMinutes(2);
                    }
                } while (!process.WaitForExit(5000));
            }
            if (watch)
            {
                if (attached) Log("Spotify закрыт. Ожидание нового запуска.");
                attached = false;
                Thread.Sleep(1000);
                continue;
            }
            break;
        }
        if (attached) Log("Spotify закрыт. Проверка завершена.");
    }

    static int Main(string[] args)
    {
        if (args.Length == 1 && args[0] == "--status") return Applied() ? 0 : 1;
        bool launch = args.Length == 1 && args[0] == "--launch";
        bool watch = args.Length == 1 && args[0] == "--watch";
        if (args.Length != 0 && !launch && !watch) return 2;
        bool created;
        using (var single = new Mutex(true, @"Local\SpotifyModRepair_CurrentUser", out created))
        {
            try
            {
                if (launch) Launch();
                if (created) FollowSpotify(launch, watch);
                return 0;
            }
            catch (Exception ex)
            {
                Log("Ошибка запуска или завершения проверки. " + ex.Message);
                return 1;
            }
            finally
            {
                if (exportListener != null) exportListener.Close();
                if (musicWatcher != null) musicWatcher.Dispose();
            }
        }
    }
}
