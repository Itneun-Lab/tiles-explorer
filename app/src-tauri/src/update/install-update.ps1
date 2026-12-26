# Installs a downloaded Tiles Explorer update after the app has ended, puts the previous version back when
# that fails, and starts the app again. The app (src/update/install.rs) writes this file into its updates
# folder and starts it with Windows PowerShell 5.1, passing its values in TILES_UPDATE_* variables.
# It always runs with the user's normal rights. An app that ran as administrator handed the install to such
# a copy (TILES_UPDATE_ELEVATE=1), and is started again as administrator at the end (one more UAC prompt).
#
# Keep this file ASCII: Windows PowerShell 5.1 reads a file without a byte-order mark in the ANSI code page.
# Values (paths with Korean names) arrive through the environment, which is Unicode.

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Get-Setting([string]$Name, [bool]$Required = $true) {
    $value = [Environment]::GetEnvironmentVariable($Name, 'Process')
    if ($Required -and [string]::IsNullOrEmpty($value)) { throw "missing $Name" }
    # Not passed on to the installer or to the app started again.
    [Environment]::SetEnvironmentVariable($Name, $null, 'Process')
    return $value
}

$stateDir = [Environment]::GetEnvironmentVariable('TILES_UPDATE_STATE_DIR', 'Process')
if ([string]::IsNullOrEmpty($stateDir)) { exit 2 }
$logPath = Join-Path $stateDir 'update.log'

$utf8 = New-Object System.Text.UTF8Encoding($false)

# Writes a file, trying again for a second while another program (a virus scanner, an editor) has it open.
function Write-Text([string]$Path, [string]$Text, [bool]$Append) {
    for ($try = 1; $try -le 10; $try++) {
        try {
            if ($Append) { [System.IO.File]::AppendAllText($Path, $Text, $utf8) } else { [System.IO.File]::WriteAllText($Path, $Text, $utf8) }
            return
        } catch {
            if ($try -eq 10) { throw }
            Start-Sleep -Milliseconds 100
        }
    }
}

# Not Add-Content: it fails ("stream was not readable") whenever someone else is reading the log.
function Write-Log([string]$Message) {
    try { Write-Text $logPath ((Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + ' ' + $Message + "`r`n") $true } catch { }
}

try {
    $null = Get-Setting 'TILES_UPDATE_STATE_DIR'
    $appPid = [int](Get-Setting 'TILES_UPDATE_PID')
    $installer = Get-Setting 'TILES_UPDATE_INSTALLER'
    $expectedHash = (Get-Setting 'TILES_UPDATE_SHA256').Trim().ToLowerInvariant()
    $version = Get-Setting 'TILES_UPDATE_VERSION'
    $installDir = (Get-Setting 'TILES_UPDATE_DIR').TrimEnd('\')
    $exe = Get-Setting 'TILES_UPDATE_EXE'
    $hadModulePath = (Get-Setting 'TILES_UPDATE_HAD_PSMODULEPATH' $false) -eq '1'
    $modulePath = Get-Setting 'TILES_UPDATE_PSMODULEPATH' $false
    $elevate = (Get-Setting 'TILES_UPDATE_ELEVATE' $false) -eq '1'
    # Tests only: other registry keys to back up, and no app to start again.
    $regKeySetting = Get-Setting 'TILES_UPDATE_REG_KEYS' $false
    $noRelaunch = (Get-Setting 'TILES_UPDATE_NO_RELAUNCH' $false) -eq '1'
    $setupTimeoutSetting = Get-Setting 'TILES_UPDATE_SETUP_TIMEOUT' $false
    # Tests only: the verb that starts the app as administrator ('open' stands in for an accepted prompt).
    $elevateVerb = Get-Setting 'TILES_UPDATE_ELEVATE_VERB' $false
    if ([string]::IsNullOrEmpty($elevateVerb)) { $elevateVerb = 'RunAs' }
} catch {
    Write-Log ('cannot start: ' + $_.Exception.Message)
    exit 2
}

$system32 = [Environment]::SystemDirectory
$reg = Join-Path $system32 'reg.exe'
$robocopy = Join-Path $system32 'Robocopy.exe'
$regKeys = @('HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\tiles-explorer', 'HKCU\Software\Itneun Lab\tiles-explorer')
if (-not [string]::IsNullOrEmpty($regKeySetting)) { $regKeys = @($regKeySetting -split ';' | Where-Object { $_ -ne '' }) }
$setupTimeout = 600
if (-not [string]::IsNullOrEmpty($setupTimeoutSetting)) { $setupTimeout = [int]$setupTimeoutSetting }

$lockPath = Join-Path $stateDir 'installing.lock'
$resultPath = Join-Path $stateDir 'result.json'
$backupRoot = Join-Path $stateDir 'backup'
$backupApp = Join-Path $backupRoot 'app'
$keysFile = Join-Path $backupRoot 'keys.txt'
# Holds the version being installed. Written before the installer runs and removed with the backup once the
# install is done or undone. Still there: the last install was cut short or could not be undone, and that
# backup is the last whole copy until that version (or a later one) runs.
$keepMarker = Join-Path $backupRoot 'keep'

# Held without sharing until the end: the app checks it at start and quits instead of running mid-install.
try {
    $lock = [System.IO.File]::Open($lockPath, [System.IO.FileMode]::OpenOrCreate, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
} catch {
    Write-Log ('another install is running: ' + $_.Exception.Message)
    exit 3
}

function Save-Result([bool]$Ok, [string]$Stage, $ExitCode, [bool]$Restored) {
    $data = [ordered]@{ version = $version; ok = $Ok; stage = $Stage; exitCode = $ExitCode; restored = $Restored }
    $json = ConvertTo-Json -InputObject $data -Compress
    try { Write-Text $resultPath $json $false }
    catch { Write-Log ('cannot write result: ' + $_.Exception.Message) }
}

function Format-Argument([string]$Value) {
    if ($Value -ne '' -and $Value -notmatch '[\s"]') { return $Value }
    $escaped = $Value -replace '(\\*)"', '$1$1\"'
    $escaped = $escaped -replace '(\\+)$', '$1$1'
    return '"' + $escaped + '"'
}

# Runs a program without a window and returns its exit code (null when it did not end in time).
function Invoke-Program([string]$File, [string[]]$Arguments, [int]$TimeoutSeconds = 300, [bool]$Quiet = $true) {
    $info = New-Object System.Diagnostics.ProcessStartInfo
    $info.FileName = $File
    $info.Arguments = (@($Arguments | ForEach-Object { Format-Argument $_ }) -join ' ')
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $Quiet
    $info.WorkingDirectory = $stateDir
    $process = [System.Diagnostics.Process]::Start($info)
    if (-not $process.WaitForExit($TimeoutSeconds * 1000)) {
        try { $process.Kill() } catch { }
        return $null
    }
    return $process.ExitCode
}

function Get-InstalledVersion {
    if (-not (Test-Path -LiteralPath $exe)) { return '' }
    $text = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($exe).ProductVersion
    if ($text -match '^\s*(\d+)\.(\d+)\.(\d+)') { return ('{0}.{1}.{2}' -f [int]$Matches[1], [int]$Matches[2], [int]$Matches[3]) }
    return ''
}

function Test-KeyExists([string]$Key) {
    return (Invoke-Program $reg @('query', $Key)) -eq 0
}

function Backup-Install {
    if (Test-Path -LiteralPath $backupRoot) { Remove-Item -LiteralPath $backupRoot -Recurse -Force }
    $null = New-Item -ItemType Directory -Force -Path $backupApp
    $code = Invoke-Program $robocopy @($installDir, $backupApp, '/MIR', '/R:2', '/W:1', '/XJ', '/NP', '/NFL', '/NDL', '/NJH', '/NJS')
    if ($null -eq $code -or $code -ge 8) { throw "robocopy backup exit $code" }
    $lines = @()
    for ($i = 0; $i -lt $regKeys.Count; $i++) {
        $key = $regKeys[$i]
        if (Test-KeyExists $key) {
            $file = Join-Path $backupRoot ("key-$i.reg")
            $code = Invoke-Program $reg @('export', $key, $file, '/y')
            if ($code -ne 0) { throw "reg export exit $code" }
            $lines += "1|$key"
        } else {
            $lines += "0|$key"
        }
    }
    [System.IO.File]::WriteAllLines($keysFile, [string[]]$lines, (New-Object System.Text.UTF8Encoding($false)))
}

function Restore-Previous {
    $ok = $true
    if (Test-Path -LiteralPath $backupApp) {
        $code = Invoke-Program $robocopy @($backupApp, $installDir, '/MIR', '/R:5', '/W:2', '/XJ', '/NP', '/NFL', '/NDL', '/NJH', '/NJS')
        if ($null -eq $code -or $code -ge 8) { Write-Log "robocopy restore exit $code"; $ok = $false }
    } else {
        Write-Log 'no backup folder to restore'
        $ok = $false
    }
    if (Test-Path -LiteralPath $keysFile) {
        $lines = [System.IO.File]::ReadAllLines($keysFile)
        for ($i = 0; $i -lt $lines.Count; $i++) {
            $parts = $lines[$i].Split([char[]]@('|'), 2)
            if ($parts.Count -ne 2) { continue }
            $key = $parts[1]
            if (Test-KeyExists $key) {
                $code = Invoke-Program $reg @('delete', $key, '/f')
                if ($code -ne 0) { Write-Log "reg delete exit $code"; $ok = $false }
            }
            if ($parts[0] -eq '1') {
                $code = Invoke-Program $reg @('import', (Join-Path $backupRoot ("key-$i.reg")))
                if ($code -ne 0) { Write-Log "reg import exit $code"; $ok = $false }
            }
        }
    } else {
        Write-Log 'no registry backup to restore'
        $ok = $false
    }
    return $ok
}

$stage = 'wait'
$ok = $false
$exitCode = $null
$changed = $false
$restored = $true
$appStillRunning = $false
$keepOldBackup = Test-Path -LiteralPath $keepMarker
$hold = $null

$rights = 'unknown'
try {
    $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    $rights = if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { 'administrator' } else { 'normal' }
} catch { }
Write-Log "update to $version started (app pid $appPid, rights $rights, reopen as administrator $elevate)"
Save-Result $false 'wait' $null $true
try {
    # Get-Process lists running processes only. An ended app whose handle someone still holds is gone here,
    # where opening it would report "access denied" until the handle closes.
    $deadline = (Get-Date).AddSeconds(60)
    while ((Get-Process -Id $appPid -ErrorAction SilentlyContinue) -and ((Get-Date) -lt $deadline)) { Start-Sleep -Milliseconds 200 }
    if (Get-Process -Id $appPid -ErrorAction SilentlyContinue) { $appStillRunning = $true; throw 'the app did not end' }

    # Document viewers are the same exe. The installer ends every one of them by name; give them a moment.
    $name = [System.IO.Path]::GetFileNameWithoutExtension($exe)
    $session = (Get-Process -Id $PID).SessionId
    $deadline = (Get-Date).AddSeconds(15)
    while ((Get-Date) -lt $deadline) {
        $others = @(Get-Process -Name $name -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $session })
        if ($others.Count -eq 0) { break }
        Start-Sleep -Milliseconds 300
    }

    $stage = 'verify'
    # Open until the installer is done, so the file checked is the file run.
    $hold = [System.IO.File]::Open($installer, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::Read)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $actualHash = -join ($sha.ComputeHash($hold) | ForEach-Object { $_.ToString('x2') })
    $sha.Dispose()
    if ($actualHash -ne $expectedHash) { throw "hash mismatch: $actualHash" }

    $stage = 'backup'
    if ($keepOldBackup) { Write-Log 'keeping the backup left by an install that was cut short or not undone' } else { Backup-Install }

    $stage = 'setup'
    Save-Result $false 'setup' $null $false
    [System.IO.File]::WriteAllText($keepMarker, $version)
    $changed = $true
    # /P: progress window only. /UPDATE: no uninstall of the old version, no shortcuts, no WebView2 step.
    $exitCode = Invoke-Program $installer @('/P', '/UPDATE') $setupTimeout $false
    $installed = Get-InstalledVersion
    Write-Log "installer exit $exitCode, installed version '$installed'"
    if ($exitCode -eq 0 -and $installed -eq $version) {
        $ok = $true
        $stage = 'done'
    }
} catch {
    Write-Log ("failed at ${stage}: " + $_.Exception.Message)
}
if ($null -ne $hold) { $hold.Dispose() }

if ($ok) {
    try { Remove-Item -LiteralPath $backupRoot -Recurse -Force } catch { Write-Log ('cannot remove backup: ' + $_.Exception.Message) }
} elseif ($changed) {
    $restored = Restore-Previous
    if ($restored) {
        Write-Log 'previous version restored'
        try { Remove-Item -LiteralPath $backupRoot -Recurse -Force } catch { }
    } else {
        Write-Log "previous version NOT fully restored; backup kept in $backupRoot"
    }
} elseif (-not $keepOldBackup -and (Test-Path -LiteralPath $backupRoot)) {
    try { Remove-Item -LiteralPath $backupRoot -Recurse -Force } catch { }
}

Save-Result $ok $stage $exitCode $restored
$lock.Dispose()
Write-Log "finished: ok=$ok stage=$stage restored=$restored"

if ($appStillRunning -or $noRelaunch) { exit 0 }
if ($hadModulePath) { $env:PSModulePath = $modulePath } else { Remove-Item Env:PSModulePath -ErrorAction SilentlyContinue }
$env:TILES_UPDATE_RELAUNCH = '1'
if (Test-Path -LiteralPath $exe) {
    $started = $false
    if ($elevate) {
        # A start as administrator gets no variables from here; the argument says the same.
        try {
            Start-Process -FilePath $exe -ArgumentList '--update-relaunched' -WorkingDirectory $installDir -Verb $elevateVerb
            $started = $true
            Write-Log 'the app started again as administrator'
        } catch {
            Write-Log ('not started again as administrator, starting it with normal rights: ' + $_.Exception.Message)
        }
    }
    if (-not $started) {
        try {
            $info = New-Object System.Diagnostics.ProcessStartInfo
            $info.FileName = $exe
            $info.WorkingDirectory = $installDir
            $info.UseShellExecute = $false
            $null = [System.Diagnostics.Process]::Start($info)
        } catch {
            Write-Log ('cannot start the app again: ' + $_.Exception.Message)
        }
    }
} else {
    Write-Log 'the app is missing; not started again'
}
exit 0
