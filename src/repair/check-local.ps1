$ErrorActionPreference = 'Stop'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$test = Join-Path $env:TEMP ('spotify-filter-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($test)
$main = [IO.File]::ReadAllText("$PSScriptRoot\SpotifyModRepair.cs").Replace('Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData)', 'AppDomain.CurrentDomain.BaseDirectory')
$main = $main.Replace('Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData)', 'AppDomain.CurrentDomain.BaseDirectory')
$export = [IO.File]::ReadAllText("$PSScriptRoot\PlaylistExport.cs").Replace('Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory)', 'AppDomain.CurrentDomain.BaseDirectory')
if (!$export.Contains('Path.Combine(AppDomain.CurrentDomain.BaseDirectory,')) { throw 'Не удалось изолировать путь тестового отчёта' }
[IO.File]::WriteAllText("$test\Main.cs", $main)
[IO.File]::WriteAllText("$test\Export.cs", $export)
$source = @'
using System;
using System.IO;
using System.Linq;
using System.Threading;
internal static partial class SpotifyModRepair
{
    static void Expect(params string[] lines)
    {
        for (int i=0; i<70; i++)
        {
            if (File.Exists(Output) && File.ReadAllLines(Output).SequenceEqual(lines)) return;
            Thread.Sleep(100);
        }
        throw new Exception("Содержимое списка не совпадает с ожидаемым");
    }

    public static void CheckFilter()
    {
        string folder = Path.GetDirectoryName(Output);
        if (Path.GetFullPath(folder) != Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "music"))
            throw new Exception("Неверная папка проверки");
        string a = "Исполнитель, Другой — Песня";
        string b = "Исполнитель, Другой — Песня (Remix)";
        string c = "Группа — Песня";
        string idA = new string('A',22), idB = new string('B',22), idC = new string('C',22);
        string prefix = "spotify:track:", link = "\t| https://open.spotify.com/track/";
        var details = new[] {
            new TrackInfo { line=a, uri=prefix+idA },
            new TrackInfo { line=b, uri=prefix+idB },
            new TrackInfo { line=c, uri=prefix+idC }
        };
        var snapshot = new ReplacementSnapshot { size=10, version=1, rows=new[] {
            new ReplacementRow { uri=prefix+idA, artist="Исполнитель, Другой", title="Песня", status="compare" },
            new ReplacementRow { uri=prefix+idB, artist="Исполнитель, Другой", title="Песня (Remix)", status="unverified" },
            new ReplacementRow { uri=prefix+idC, artist="Группа", title="Песня", status="pending" },
            new ReplacementRow { uri=prefix+new string('D',22), artist="Группа", title="Другая запись", status="blocked" },
            new ReplacementRow { uri=prefix+new string('E',22), artist="Группа", title="Готовая", status="done" },
            new ReplacementRow { uri=prefix+new string('F',22), artist="Группа", title="Подходит", status="approved" },
            new ReplacementRow { uri=prefix+new string('G',22), artist="Группа", title="В базе", status="warn" },
            new ReplacementRow { uri=prefix+new string('H',22), artist="Группа", title="Скачанная", status="compare",
                variants=new[]{new ReplacementVariant {kind="local"}} },
            new ReplacementRow { uri=prefix+new string('I',22), artist="Другой & Исполнитель", title="Песня", status="pending" }
        }};
        var skip = new System.Collections.Generic.HashSet<string>();
        var candidates = SpotifyLines(PendingTracks(snapshot),new LocalMusic(),skip);
        if (candidates.Length != 4 || !candidates.Contains(a+link+idA) || !candidates.Contains(b+link+idB)
            || !candidates.Contains(c+link+idC) || !candidates.Contains("Группа — Другая запись"+link+new string('D',22)))
            throw new Exception("Ошибка статусов, ссылок или исключения дублей");
        snapshot.rows[2].status="approved";
        if (SpotifyLines(PendingTracks(snapshot),new LocalMusic(),skip).Length!=3)
            throw new Exception("Подтверждённая замена осталась в TXT");
        Console.WriteLine("Статусы, дубли, локальные привязки и ссылки Spotify проверены.");
        var album = Path.Combine(folder,"Папка","Альбом");
        Directory.CreateDirectory(album);
        StartMusicFilter();
        SaveReport(new LibraryReport { ok=true, total=3, owned=1, done=1, tracks=6, liked=4,
            grey=4, likedGrey=3, lines=new[]{a,b,c}, details=details });
        Expect(c+link+idC,a+link+idA,b+link+idB);
        var file = Path.Combine(album,"01. Другой & ИСПОЛНИТЕЛЬ - Песня.wav");
        // Короткий технический WAV с нулевыми отсчётами, без музыкального содержимого.
        using (var stream = new BinaryWriter(File.Create(file))) {
            stream.Write(0x46464952); stream.Write(36 + 1600); stream.Write(0x45564157);
            stream.Write(0x20746d66); stream.Write(16); stream.Write((short)1); stream.Write((short)1);
            stream.Write(8000); stream.Write(16000); stream.Write((short)2); stream.Write((short)16);
            stream.Write(0x61746164); stream.Write(1600); stream.Write(new byte[1600]);
        }
        Expect(c+link+idC,b+link+idB);
        if (!File.Exists(file) || new FileInfo(file).Length != 1644) throw new Exception("Изменён WAV");
        Console.WriteLine("Вложенный файл найден, ремикс и одноимённая песня другой группы сохранены.");
        File.Move(file,Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"Перенесено.wav"));
        Expect(c+link+idC,a+link+idA,b+link+idB);
        Console.WriteLine("После перемещения файла строка вернулась автоматически.");
        File.WriteAllText(Path.Combine(Local,"SpotifyModRepair","ignored-tracks.txt"),a);
        refreshMusic.Set();
        Expect(c+link+idC,b+link+idB);
        Console.WriteLine("Точное исключение не скрыло ремикс или трек другого исполнителя.");
        musicWatcher.Dispose();
    }
}
internal class CheckLocal { public static void Main() { SpotifyModRepair.CheckFilter(); } }
'@
[IO.File]::WriteAllText("$test\CheckLocal.cs", $source)
& $compiler /nologo /target:exe /main:CheckLocal /platform:x64 /optimize+ /codepage:65001 /reference:System.Web.Extensions.dll /reference:Microsoft.CSharp.dll "/out:$test\CheckLocal.exe" "$test\Main.cs" "$test\Export.cs" "$PSScriptRoot\LocalMusic.cs" "$test\CheckLocal.cs"
if ($LASTEXITCODE -ne 0) {throw 'Ошибка сборки проверки'}
& "$test\CheckLocal.exe"
if ($LASTEXITCODE -ne 0) {throw "Ошибка проверки в папке $test"}
foreach ($file in @('Main.cs','Export.cs','CheckLocal.cs','CheckLocal.exe','Перенесено.wav','music\Недоступные треки Spotify.txt','SpotifyModRepair\ignored-tracks.txt',"SpotifyModRepair\Logs\$(Get-Date -Format 'yyyy-MM-dd').log")) {
    Remove-Item -LiteralPath (Join-Path $test $file)
}
foreach ($folder in @('SpotifyModRepair\Logs','SpotifyModRepair','music\Папка\Альбом','music\Папка','music')) {
    [IO.Directory]::Delete((Join-Path $test $folder), $false)
}
[IO.Directory]::Delete($test,$false)
