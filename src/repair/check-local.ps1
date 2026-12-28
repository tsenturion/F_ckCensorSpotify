$ErrorActionPreference = 'Stop'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$test = Join-Path $env:TEMP ('spotify-filter-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($test)
$main = [IO.File]::ReadAllText("$PSScriptRoot\SpotifyModRepair.cs").Replace('Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData)', 'AppDomain.CurrentDomain.BaseDirectory')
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
        var album = Path.Combine(folder,"Папка","Альбом");
        Directory.CreateDirectory(album);
        StartMusicFilter();
        SaveReport(new LibraryReport { ok=true, total=3, owned=1, done=1, tracks=6, liked=4,
            grey=4, likedGrey=3, lines=new[]{a,b,c} });
        Expect(a,b,c);
        var file = Path.Combine(album,"01. Другой & ИСПОЛНИТЕЛЬ - Песня.wav");
        // Короткий технический WAV с нулевыми отсчётами, без музыкального содержимого.
        using (var stream = new BinaryWriter(File.Create(file))) {
            stream.Write(0x46464952); stream.Write(36 + 1600); stream.Write(0x45564157);
            stream.Write(0x20746d66); stream.Write(16); stream.Write((short)1); stream.Write((short)1);
            stream.Write(8000); stream.Write(16000); stream.Write((short)2); stream.Write((short)16);
            stream.Write(0x61746164); stream.Write(1600); stream.Write(new byte[1600]);
        }
        Expect(b,c);
        if (!File.Exists(file) || new FileInfo(file).Length != 1644) throw new Exception("Изменён WAV");
        Console.WriteLine("Вложенный файл найден, ремикс и одноимённая песня другой группы сохранены.");
        File.Move(file,Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"Перенесено.wav"));
        Expect(a,b,c);
        Console.WriteLine("После перемещения файла строка вернулась автоматически.");
        File.WriteAllText(Path.Combine(Local,"SpotifyModRepair","ignored-tracks.txt"),a);
        refreshMusic.Set();
        Expect(b,c);
        Console.WriteLine("Точное исключение не скрыло ремикс или трек другого исполнителя.");
        var catalog = Path.Combine(Local,"SpotifyModRepair","SoundCloud");
        Directory.CreateDirectory(catalog);
        File.WriteAllText(Path.Combine(catalog,"sources.json"),"{\"" + b + "\":\"SoundCloud · тест\"}");
        refreshMusic.Set();
        Expect(b + "\t| SoundCloud · тест", c + "\t| SoundCloud · ожидает проверки");
        if (!ReadPreviousReport().lines.SequenceEqual(new[]{b,c}))
            throw new Exception("Источник попал в название трека");
        Console.WriteLine("После чтения отчёта сохранены исходные названия без суффиксов.");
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
Remove-Item -LiteralPath (Join-Path $test 'SpotifyModRepair\SoundCloud\sources.json')
[IO.Directory]::Delete((Join-Path $test 'SpotifyModRepair\SoundCloud'),$false)
foreach ($file in @('Main.cs','Export.cs','CheckLocal.cs','CheckLocal.exe','Перенесено.wav','music\Недоступные треки Spotify.txt','SpotifyModRepair\ignored-tracks.txt',"SpotifyModRepair\Logs\$(Get-Date -Format 'yyyy-MM-dd').log")) {
    Remove-Item -LiteralPath (Join-Path $test $file)
}
foreach ($folder in @('SpotifyModRepair\Logs','SpotifyModRepair','music\Папка\Альбом','music\Папка','music')) {
    [IO.Directory]::Delete((Join-Path $test $folder), $false)
}
[IO.Directory]::Delete($test,$false)
