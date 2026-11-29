# AGY-HUD one-line uninstaller for Windows (PowerShell 5.1+ and PowerShell 7+).
#
# Usage:
#   irm https://h.512.pub/u | iex
#   # or direct GitHub raw:
#   irm https://raw.githubusercontent.com/skywalker512/agy-hud/main/scripts/uninstall.ps1 | iex
#
# Optional environment variables:
#   $env:AGY_HUD_TARGET    Custom plugin install directory (default: ~\.gemini\config\plugins\agy-hud)
#   $env:AGY_HUD_SETTINGS  Custom Antigravity CLI settings.json (default: ~\.gemini\antigravity-cli\settings.json)
#   $env:AGY_HUD_PURGE='1' Also remove local calibration & cache under ~\.gemini\antigravity\sidecar_data\agy-hud
#   $env:AGY_HUD_FORCE='1' Override plugin.json safety check when removing a corrupted target directory

$ErrorActionPreference = 'Stop'

$HomeDir = [Environment]::GetFolderPath('UserProfile')
if (-not $HomeDir) { $HomeDir = $HOME }

$Target = if ($env:AGY_HUD_TARGET) { $env:AGY_HUD_TARGET.Trim() } else { Join-Path $HomeDir '.gemini\config\plugins\agy-hud' }
$SettingsPath = if ($env:AGY_HUD_SETTINGS) { $env:AGY_HUD_SETTINGS.Trim() } else { Join-Path $HomeDir '.gemini\antigravity-cli\settings.json' }
$AppDataDir = if ($env:ANTIGRAVITY_APP_DATA_DIR) { $env:ANTIGRAVITY_APP_DATA_DIR.Trim() } else { Join-Path $HomeDir '.gemini\antigravity' }
$Purge = ($env:AGY_HUD_PURGE -match '^(1|true|yes)$')
$Force = ($env:AGY_HUD_FORCE -match '^(1|true|yes)$')

function Write-Info([string]$Message) {
    Write-Host "[agy-hud] $Message"
}

function Write-Warn([string]$Message) {
    Write-Host "[agy-hud] WARNING: $Message" -ForegroundColor Yellow
}

function Write-Err([string]$Message) {
    Write-Host "[agy-hud] ERROR: $Message" -ForegroundColor Red
}

function Remove-StatuslineConfig {
    if (-not (Test-Path -LiteralPath $SettingsPath -PathType Leaf)) {
        return
    }
    try {
        $raw = Get-Content -LiteralPath $SettingsPath -Raw -Encoding UTF8
        if ([string]::IsNullOrWhiteSpace($raw)) { return }
        $obj = $raw | ConvertFrom-Json
        if ($null -eq $obj -or $null -eq $obj.statusLine) { return }
        $cmd = [string]$obj.statusLine.command
        if ([string]::IsNullOrWhiteSpace($cmd)) { return }

        $isAgyHud = ($cmd -match '(?i)agy-hud') -or ($cmd -match '(?i)hud_panel[/\\]statusline\.(ts|mjs|js)')
        if (-not $isAgyHud) {
            Write-Info "Preserved non-AGY-HUD /statusline configuration in: $SettingsPath"
            return
        }

        $obj.PSObject.Properties.Remove('statusLine')
        $json = ($obj | ConvertTo-Json -Depth 16) + "`n"
        $dir = Split-Path -Parent $SettingsPath
        $tmp = Join-Path $dir (".settings.agy-hud-$PID-" + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + '.tmp')
        $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
        [System.IO.File]::WriteAllText($tmp, $json, $utf8NoBom)
        Move-Item -LiteralPath $tmp -Destination $SettingsPath -Force
        Write-Info "Removed AGY-HUD /statusline entry from: $SettingsPath"
    } catch {
        Write-Warn "Could not update $SettingsPath automatically ($($_.Exception.Message)); check 'statusLine' manually if enabled."
    }
}

function Remove-PluginDir {
    $normTarget = $Target.TrimEnd('\', '/')
    $normHome = $HomeDir.TrimEnd('\', '/')
    if ([string]::IsNullOrWhiteSpace($normTarget) -or $normTarget -match '^[A-Za-z]:$' -or $normTarget -eq $normHome) {
        Write-Err "Refused to remove unsafe target path: '$Target'"
        exit 1
    }

    if (-not (Test-Path -LiteralPath $Target)) {
        Write-Info "Plugin directory not found (already removed): $Target"
        return
    }

    $item = Get-Item -LiteralPath $Target -Force
    $isReparse = ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0
    if ($isReparse) {
        if ($item.PSIsContainer) {
            [System.IO.Directory]::Delete($Target, $false)
        } else {
            Remove-Item -LiteralPath $Target -Force
        }
        Write-Info "Removed AGY-HUD dev link: $Target"
        return
    }

    if (-not $Force) {
        $manifestPath = Join-Path $Target 'plugin.json'
        $valid = $false
        if (Test-Path -LiteralPath $manifestPath -PathType Leaf) {
            try {
                $manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
                if ($manifest.name -eq 'agy-hud') { $valid = $true }
            } catch {
                $valid = $false
            }
        }
        if (-not $valid) {
            Write-Err "Refused to remove $Target : not an agy-hud plugin directory (set `$env:AGY_HUD_FORCE='1' to override)."
            exit 1
        }
    }

    Remove-Item -LiteralPath $Target -Recurse -Force
    Write-Info "Removed AGY-HUD plugin from: $Target"
}

function Remove-LocalData {
    $sidecarData = Join-Path $AppDataDir 'sidecar_data\agy-hud'
    $localeDir = Join-Path $AppDataDir '.agy-hud-cache'
    $localeCache = Join-Path $localeDir 'locale.json'

    if ($Purge) {
        if (Test-Path -LiteralPath $sidecarData) {
            Remove-Item -LiteralPath $sidecarData -Recurse -Force
            Write-Info "Purged local sidecar data: $sidecarData"
        }
        if (Test-Path -LiteralPath $localeCache -PathType Leaf) {
            Remove-Item -LiteralPath $localeCache -Force
            try {
                if ((Get-ChildItem -LiteralPath $localeDir -Force | Measure-Object).Count -eq 0) {
                    Remove-Item -LiteralPath $localeDir -Force
                }
            } catch { }
            Write-Info "Purged locale cache: $localeCache"
        }
    } elseif (Test-Path -LiteralPath $sidecarData) {
        Write-Info "Kept local calibration/cache at $sidecarData (re-run with `$env:AGY_HUD_PURGE='1' to wipe)."
    }
}

Write-Info 'Uninstalling AGY-HUD...'
Remove-StatuslineConfig
Remove-PluginDir
Remove-LocalData
Write-Info 'AGY-HUD uninstalled cleanly. Restart Antigravity if the side pane is still open.'
