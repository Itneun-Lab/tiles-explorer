# Integration test for install-update.ps1 with fake installers, a fake app exe and test registry keys under
# HKCU\Software\TilesExplorerUpdateTest. Touches nothing of an installed Tiles Explorer.
#   powershell -NoProfile -ExecutionPolicy Bypass -File app\src-tauri\src\update\install-update.test.ps1

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$script = Join-Path $PSScriptRoot 'install-update.ps1'
$powershell = Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\powershell.exe'
$temp = (Get-Item -LiteralPath ([IO.Path]::GetTempPath())).FullName
$root = Join-Path $temp ('tiles-update-it-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
$regBase = 'HKCU\Software\TilesExplorerUpdateTest\' + (Split-Path $root -Leaf)
$regUninstall = "$regBase\Uninstall"
$regSettings = "$regBase\Settings"
$failures = New-Object System.Collections.Generic.List[string]

function Check([bool]$Condition, [string]$Name) {
    if ($Condition) { Write-Host "  ok   $Name" } else { Write-Host "  FAIL $Name"; $failures.Add($Name) }
}

function New-FakeExe([string]$Path, [string]$Version) {
    $source = @"
using System; using System.IO; using System.Reflection; using System.Collections;
[assembly: AssemblyVersion("$Version.0")]
[assembly: AssemblyFileVersion("$Version.0")]
[assembly: AssemblyInformationalVersion("$Version")]
public static class Program {
    public static void Main() {
        var lines = new System.Text.StringBuilder();
        lines.AppendLine("ARGS=" + string.Join(" ", Environment.GetCommandLineArgs(), 1, Environment.GetCommandLineArgs().Length - 1));
        foreach (DictionaryEntry e in Environment.GetEnvironmentVariables()) {
            var key = (string)e.Key;
            if (key.StartsWith("TILES_") || key == "PSModulePath") lines.AppendLine(key + "=" + e.Value);
        }
        File.WriteAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "launched.txt"), lines.ToString());
    }
}
"@
    $provider = New-Object Microsoft.CSharp.CSharpCodeProvider
    $options = New-Object System.CodeDom.Compiler.CompilerParameters
    $options.GenerateExecutable = $true
    $options.OutputAssembly = $Path
    $options.CompilerOptions = '/target:winexe'
    $result = $provider.CompileAssemblyFromSource($options, $source)
    if ($result.Errors.HasErrors) { throw ($result.Errors | Out-String) }
}

function Remove-TestKeys {
    $ErrorActionPreference = 'Continue'
    & reg.exe delete $regBase /f 2>&1 | Out-Null
    & reg.exe delete 'HKCU\Software\TilesExplorerUpdateTest' /f 2>&1 | Out-Null
}

function Get-Version([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return '' }
    return [Diagnostics.FileVersionInfo]::GetVersionInfo($Path).ProductVersion
}

function Get-RegValue([string]$Key, [string]$Name) {
    $item = Get-ItemProperty -LiteralPath ('Registry::HKEY_CURRENT_USER\' + $Key.Substring(5)) -Name $Name -ErrorAction SilentlyContinue
    if ($null -eq $item) { return $null }
    return $item.$Name
}

function Get-Sha256([string]$Path) {
    $sha = [Security.Cryptography.SHA256]::Create()
    $stream = [IO.File]::OpenRead($Path)
    try { return -join ($sha.ComputeHash($stream) | ForEach-Object { $_.ToString('x2') }) } finally { $stream.Dispose(); $sha.Dispose() }
}

# The fake installers wait with a copy of ping under a name only this run uses, so it can be ended alone.
$waitExe = Join-Path $root 'tiles-update-test-wait.exe'
function Stop-Waits { Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $waitExe } | Stop-Process -Force -ErrorAction SilentlyContinue }
$new = Join-Path $root 'new\tiles-fake.exe'
$old = Join-Path $root 'old\tiles-fake.exe'

# A fresh "installed" v2.1.0: exe, a data file, the two registry keys. Returns the scenario's paths.
function New-Scenario([string]$Name, [string]$InstallerBody) {
    $dir = Join-Path $root $Name
    $install = Join-Path $dir 'install'
    $state = Join-Path $dir 'state'
    $null = New-Item -ItemType Directory -Force -Path $install, $state
    Copy-Item -LiteralPath $old -Destination (Join-Path $install 'tiles-fake.exe')
    Set-Content -LiteralPath (Join-Path $install 'old-only.txt') -Value 'old' -Encoding ASCII
    Remove-TestKeys
    & reg.exe add $regUninstall /v DisplayVersion /d 2.1.0 /f | Out-Null
    & reg.exe add $regSettings /v Keep /d yes /f | Out-Null
    $installer = Join-Path $state 'tiles-explorer_2.1.1_x64-update.cmd'
    $body = $InstallerBody.Replace('{INSTALL}', $install).Replace('{NEW}', $new).Replace('{STATE}', $state).Replace('{REG}', $regUninstall).Replace('{WAIT}', $waitExe)
    Set-Content -LiteralPath $installer -Value ("@echo off`r`n" + $body) -Encoding ASCII
    return [pscustomobject]@{ Dir = $dir; Install = $install; State = $state; Installer = $installer; Exe = (Join-Path $install 'tiles-fake.exe') }
}

function Invoke-Update($Scenario, [hashtable]$Extra = @{}, [string]$KillWhen = '') {
    # The "app" that has to end first.
    $app = Start-Process -FilePath $powershell -ArgumentList '-NoProfile', '-Command', 'Start-Sleep -Milliseconds 1500' -WindowStyle Hidden -PassThru
    $values = @{
        TILES_UPDATE_PID = [string]$app.Id
        TILES_UPDATE_INSTALLER = $Scenario.Installer
        TILES_UPDATE_SHA256 = (Get-Sha256 $Scenario.Installer)
        TILES_UPDATE_VERSION = '2.1.1'
        TILES_UPDATE_DIR = $Scenario.Install
        TILES_UPDATE_EXE = $Scenario.Exe
        TILES_UPDATE_STATE_DIR = $Scenario.State
        TILES_UPDATE_HAD_PSMODULEPATH = '1'
        TILES_UPDATE_PSMODULEPATH = 'C:\original\modules'
        TILES_UPDATE_REG_KEYS = "$regUninstall;$regSettings"
        TILES_UPDATE_NO_RELAUNCH = '1'
    }
    foreach ($key in $Extra.Keys) { $values[$key] = $Extra[$key] }
    foreach ($key in $values.Keys) { if ($null -ne $values[$key]) { [Environment]::SetEnvironmentVariable($key, $values[$key], 'Process') } }
    try {
        $process = Start-Process -FilePath $powershell -ArgumentList '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', "`"$script`"" -WindowStyle Hidden -PassThru
        if ($KillWhen) {
            # Ends the script and its installer the way a crash or Task Manager would, once Setup has begun.
            $deadline = (Get-Date).AddSeconds(60)
            while (-not (Test-Path -LiteralPath $KillWhen) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 100 }
            # A child that ends on its own between taskkill's listing and its kill is reported on stderr, which
            # Windows PowerShell turns into a terminating error under 'Stop' (seen once in CI). The kill itself is fine.
            & { $ErrorActionPreference = 'Continue'; & taskkill.exe /PID $process.Id /T /F 2>&1 | Out-Null }
        }
        if (-not $process.WaitForExit(120000)) { $process.Kill(); throw 'install-update.ps1 did not finish' }
    } finally {
        foreach ($key in $values.Keys) { [Environment]::SetEnvironmentVariable($key, $null, 'Process') }
    }
    $resultPath = Join-Path $Scenario.State 'result.json'
    $result = $null
    if (Test-Path -LiteralPath $resultPath) { $result = Get-Content -LiteralPath $resultPath -Raw | ConvertFrom-Json }
    $logPath = Join-Path $Scenario.State 'update.log'
    $log = if (Test-Path -LiteralPath $logPath) { Get-Content -LiteralPath $logPath -Raw } else { '' }
    return [pscustomobject]@{ Exit = $process.ExitCode; Result = $result; Log = $log }
}

function Test-OldRestored($s, [string]$Label) {
    Check ((Get-Version $s.Exe) -eq '2.1.0') "$Label - exe is 2.1.0 again"
    Check (Test-Path -LiteralPath (Join-Path $s.Install 'old-only.txt')) "$Label - removed file is back"
    Check (-not (Test-Path -LiteralPath (Join-Path $s.Install 'new-only.txt'))) "$Label - file added by setup is gone"
    Check ((Get-RegValue $regUninstall 'DisplayVersion') -eq '2.1.0') "$Label - uninstall key restored"
    Check ((Get-RegValue $regUninstall 'Extra') -eq $null) "$Label - value added by setup is gone"
    Check ((Get-RegValue $regSettings 'Keep') -eq 'yes') "$Label - settings key kept"
}

$installGood = @'
copy /y "{NEW}" "{INSTALL}\tiles-fake.exe" >nul
del "{INSTALL}\old-only.txt"
echo new> "{INSTALL}\new-only.txt"
echo %* > "{STATE}\setup-args.txt"
reg add "{REG}" /v DisplayVersion /d 2.1.1 /f >nul
reg add "{REG}" /v Extra /d 1 /f >nul
exit /b 0
'@
$installBroken = $installGood.Replace('exit /b 0', 'exit /b 1')
$installNoChange = @'
echo ran> "{STATE}\setup-ran.txt"
exit /b 0
'@
$installHangs = @'
copy /y "{NEW}" "{INSTALL}\tiles-fake.exe" >nul
del "{INSTALL}\old-only.txt"
echo new> "{INSTALL}\new-only.txt"
reg add "{REG}" /v DisplayVersion /d 2.1.1 /f >nul
reg add "{REG}" /v Extra /d 1 /f >nul
"{WAIT}" -n 30 127.0.0.1 >nul
exit /b 0
'@
$installHalfThenHangs = @'
del "{INSTALL}\old-only.txt"
echo new> "{INSTALL}\new-only.txt"
reg add "{REG}" /v Extra /d 1 /f >nul
echo started> "{STATE}\setup-started.txt"
"{WAIT}" -n 30 127.0.0.1 >nul
exit /b 0
'@
$installBreaksBackup = $installBroken.Replace('exit /b 1', "rmdir /s /q `"{STATE}\backup\app`"`r`nexit /b 1")

try {
    $null = New-Item -ItemType Directory -Force -Path (Split-Path $new), (Split-Path $old)
    Copy-Item -LiteralPath (Join-Path ([Environment]::SystemDirectory) 'PING.EXE') -Destination $waitExe
    New-FakeExe $new '2.1.1'
    New-FakeExe $old '2.1.0'

    Write-Host 'success'
    $s = New-Scenario 'success' $installGood
    $r = Invoke-Update $s
    Check ($r.Exit -eq 0) 'script exit 0'
    Check ($null -ne $r.Result -and $r.Result.ok -eq $true -and $r.Result.stage -eq 'done') 'result ok, stage done'
    Check ((Get-Version $s.Exe) -eq '2.1.1') 'exe is 2.1.1'
    Check ((Get-Content -LiteralPath (Join-Path $s.State 'setup-args.txt') -Raw).Trim() -eq '/P /UPDATE') 'setup ran with /P /UPDATE'
    Check (-not (Test-Path -LiteralPath (Join-Path $s.State 'backup'))) 'backup removed after success'
    Check (-not (Test-Path -LiteralPath (Join-Path $s.Install 'launched.txt'))) 'no relaunch when asked not to'
    Check ($r.Log -match 'installer exit 0' -and $r.Log -match 'finished: ok=True stage=done') 'update.log records every step'

    Write-Host 'update.log open in another program'
    # Add-Content failed here ("stream was not readable") and the log kept only its first line.
    $s = New-Scenario 'logopen' $installGood
    $reader = New-Object System.IO.FileStream((Join-Path $s.State 'update.log'), [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::Read, ([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete))
    try { $r = Invoke-Update $s } finally { $reader.Dispose() }
    Check ($r.Result.ok -eq $true -and (Get-Version $s.Exe) -eq '2.1.1') 'update still done'
    Check ($r.Log -match 'started' -and $r.Log -match 'installer exit 0' -and $r.Log -match 'finished: ok=True stage=done') 'update.log still records every step'

    Write-Host 'setup fails'
    $s = New-Scenario 'fails' $installBroken
    $r = Invoke-Update $s
    Check ($r.Result.ok -eq $false -and $r.Result.stage -eq 'setup' -and $r.Result.exitCode -eq 1 -and $r.Result.restored -eq $true) 'result failed at setup, exit 1, restored'
    Test-OldRestored $s 'setup fails'
    Check (-not (Test-Path -LiteralPath (Join-Path $s.State 'backup'))) 'backup removed after restore'

    Write-Host 'setup exits 0 without installing (refused downgrade, abort)'
    $s = New-Scenario 'nochange' $installNoChange
    $r = Invoke-Update $s
    Check (Test-Path -LiteralPath (Join-Path $s.State 'setup-ran.txt')) 'setup ran'
    Check ($r.Result.ok -eq $false -and $r.Result.stage -eq 'setup' -and $r.Result.exitCode -eq 0) 'exit 0 with the old version is a failure'
    Check ((Get-Version $s.Exe) -eq '2.1.0') 'exe still 2.1.0'

    Write-Host 'setup stopped half-way'
    $s = New-Scenario 'hangs' $installHangs
    $r = Invoke-Update $s @{ TILES_UPDATE_SETUP_TIMEOUT = '4' }
    # The killed setup's child keeps the scenario folder open.
    Stop-Waits
    Check ($r.Result.ok -eq $false -and $r.Result.stage -eq 'setup' -and $null -eq $r.Result.exitCode -and $r.Result.restored -eq $true) 'timed out setup restored'
    Test-OldRestored $s 'setup stopped'

    Write-Host 'hash mismatch'
    $s = New-Scenario 'hash' $installGood
    $r = Invoke-Update $s @{ TILES_UPDATE_SHA256 = ('0' * 64) }
    Check ($r.Result.ok -eq $false -and $r.Result.stage -eq 'verify' -and $r.Result.restored -eq $true) 'result failed at verify'
    Check (-not (Test-Path -LiteralPath (Join-Path $s.State 'setup-args.txt'))) 'setup never ran'
    Check ((Get-Version $s.Exe) -eq '2.1.0') 'exe untouched'
    Check (-not (Test-Path -LiteralPath (Join-Path $s.State 'backup'))) 'no backup left'

    Write-Host 'restore impossible'
    $s = New-Scenario 'norestore' $installBreaksBackup
    $r = Invoke-Update $s
    Check ($r.Result.ok -eq $false -and $r.Result.restored -eq $false) 'result says not restored'
    Check (Test-Path -LiteralPath (Join-Path $s.State 'backup\keep')) 'marker kept with the backup'
    Check (Test-Path -LiteralPath (Join-Path $s.State 'backup\keys.txt')) 'registry backup kept'

    Write-Host 'script killed during setup, then tried again'
    $s = New-Scenario 'killed' $installHalfThenHangs
    $r = Invoke-Update $s @{} (Join-Path $s.State 'setup-started.txt')
    Stop-Waits
    Check ($r.Result.ok -eq $false -and $r.Result.stage -eq 'setup' -and $r.Result.restored -eq $false) 'result left at setup, not restored'
    Check ((Get-Content -LiteralPath (Join-Path $s.State 'backup\keep') -Raw) -eq '2.1.1') 'backup marked with the version being installed'
    Check (-not (Test-Path -LiteralPath (Join-Path $s.Install 'old-only.txt'))) 'install folder left half-changed'
    # The next try must restore the copy made before the first try, not the half-changed folder.
    Set-Content -LiteralPath $s.Installer -Value ("@echo off`r`n" + $installBroken.Replace('{INSTALL}', $s.Install).Replace('{NEW}', $new).Replace('{STATE}', $s.State).Replace('{REG}', $regUninstall)) -Encoding ASCII
    $r = Invoke-Update $s
    Check ($r.Result.ok -eq $false -and $r.Result.restored -eq $true) 'second try failed and restored'
    Test-OldRestored $s 'after the cut-short install'
    Check (-not (Test-Path -LiteralPath (Join-Path $s.State 'backup'))) 'backup removed once restored'

    Write-Host 'another install holds the lock'
    $s = New-Scenario 'locked' $installGood
    $lock = [IO.File]::Open((Join-Path $s.State 'installing.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
    try { $r = Invoke-Update $s } finally { $lock.Dispose() }
    Check ($r.Exit -eq 3) 'script exits 3'
    Check ((Get-Version $s.Exe) -eq '2.1.0') 'nothing installed'

    Write-Host 'starts the app again with a clean environment'
    $s = New-Scenario 'relaunch' $installGood
    $r = Invoke-Update $s @{ TILES_UPDATE_NO_RELAUNCH = $null }
    $launched = Join-Path $s.Install 'launched.txt'
    $deadline = (Get-Date).AddSeconds(10)
    while (-not (Test-Path -LiteralPath $launched) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 200 }
    Check (Test-Path -LiteralPath $launched) 'the new exe was started'
    if (Test-Path -LiteralPath $launched) {
        $text = Get-Content -LiteralPath $launched -Raw
        Check ($text -match 'TILES_UPDATE_RELAUNCH=1') 'relaunch marker set'
        Check ($text -match 'PSModulePath=C:\\original\\modules') 'original PSModulePath put back'
        Check ($text -notmatch 'TILES_UPDATE_(PID|INSTALLER|SHA256|DIR|EXE|STATE_DIR|VERSION|ELEVATE)') 'script values not passed on'
        Check ($text -match '(?m)^ARGS=\r?$') 'started without arguments'
    }
    Check ($r.Log -match 'rights (normal|administrator), reopen as administrator False') 'update.log records the rights it ran with'

    Write-Host 'starts the app again as administrator when it was handed the install'
    $s = New-Scenario 'reopen-admin' $installGood
    $r = Invoke-Update $s @{ TILES_UPDATE_NO_RELAUNCH = $null; TILES_UPDATE_ELEVATE = '1'; TILES_UPDATE_ELEVATE_VERB = 'open' }
    $launched = Join-Path $s.Install 'launched.txt'
    $deadline = (Get-Date).AddSeconds(10)
    while (-not (Test-Path -LiteralPath $launched) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 200 }
    Check (Test-Path -LiteralPath $launched) 'the new exe was started'
    if (Test-Path -LiteralPath $launched) {
        $text = Get-Content -LiteralPath $launched -Raw
        Check ($text -match '(?m)^ARGS=--update-relaunched\r?$') 'started with --update-relaunched'
        Check ($text -notmatch 'TILES_UPDATE_ELEVATE') 'elevation values not passed on'
    }
    Check ($r.Log -match 'reopen as administrator True' -and $r.Log -match 'the app started again as administrator') 'update.log records the start as administrator'

    Write-Host 'starts the app with normal rights when the start as administrator is refused'
    $s = New-Scenario 'reopen-refused' $installGood
    $r = Invoke-Update $s @{ TILES_UPDATE_NO_RELAUNCH = $null; TILES_UPDATE_ELEVATE = '1'; TILES_UPDATE_ELEVATE_VERB = 'tiles-no-such-verb' }
    $launched = Join-Path $s.Install 'launched.txt'
    $deadline = (Get-Date).AddSeconds(10)
    while (-not (Test-Path -LiteralPath $launched) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 200 }
    Check (Test-Path -LiteralPath $launched) 'the new exe was started anyway'
    if (Test-Path -LiteralPath $launched) {
        $text = Get-Content -LiteralPath $launched -Raw
        Check ($text -match 'TILES_UPDATE_RELAUNCH=1' -and $text -match '(?m)^ARGS=\r?$') 'started the plain way'
    }
    Check ($r.Log -match 'not started again as administrator') 'update.log records the refusal'
    Check ($r.Result.ok -eq $true) 'the install itself still counts as done'
} finally {
    Stop-Waits
    Remove-TestKeys
    Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
}

if ($failures.Count -gt 0) { Write-Host "$($failures.Count) failed"; exit 1 }
Write-Host 'all passed'
exit 0
