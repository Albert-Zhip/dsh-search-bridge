[CmdletBinding()]
param(
    [string]$DshHome = $env:DSH_HOME,
    [string]$DshBin = "",
    [string]$Profile = "desktop",
    [switch]$Repair
)

$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($DshHome)) {
    throw "DSH_HOME is not set. Pass -DshHome <migrated-dsh-data-dir>."
}

$profileDir = Join-Path $DshHome "profiles\$Profile"
if (-not (Test-Path $profileDir)) {
    throw "Profile directory not found: $profileDir"
}

function Resolve-DshBin {
    param([string]$Explicit)
    if (-not [string]::IsNullOrWhiteSpace($Explicit)) { return (Resolve-Path $Explicit).Path }
    $cmd = Get-Command dsh -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $candidates = @(
        "D:\dsh\resources\runtime\cli\bin\dsh.cmd",
        (Join-Path $env:LOCALAPPDATA "Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd")
    )
    foreach ($item in $candidates) {
        if (Test-Path $item) { return $item }
    }
    throw "Could not locate dsh.cmd. Pass -DshBin <path-to-dsh.cmd>."
}

$stalePattern = 'Users[\\/]{1,2}[^\\/]+[\\/]{1,2}\.dsh|AppData[\\/]{1,2}Local[\\/]{1,2}pnpm[\\/]{1,2}store'
$findings = @()

$checkFiles = @(
    (Join-Path $profileDir "node_modules\.modules.yaml"),
    (Join-Path $profileDir "node_modules\.pnpm-workspace-state-v1.json")
)

$binDir = Join-Path $profileDir "node_modules\.bin"
if (Test-Path $binDir) {
    $checkFiles += (Get-ChildItem $binDir -File -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName)
}

foreach ($file in $checkFiles) {
    if (-not (Test-Path $file)) { continue }
    $matches = Select-String -Path $file -Pattern $stalePattern -ErrorAction SilentlyContinue
    foreach ($m in $matches) {
        $findings += [PSCustomObject]@{
            File = $file
            Line = $m.LineNumber
            Text = $m.Line.Trim()
        }
    }
}

Write-Host "Audited profile: $profileDir"
Write-Host "Stale C:/old-home path hits: $($findings.Count)"

if ($findings.Count -gt 0) {
    $findings | Select-Object -First 25 | Format-Table -AutoSize
}

if (-not $Repair) {
    if ($findings.Count -gt 0) {
        Write-Host "Run again with -Repair (after closing DeepSeek Harness) to rebuild node_modules cleanly from the current drive's pnpm store." -ForegroundColor Yellow
    } else {
        Write-Host "No stale migration paths detected." -ForegroundColor Green
    }
    exit 0
}

$running = Get-Process "*DeepSeek*" -ErrorAction SilentlyContinue
if ($running) {
    throw "DeepSeek Harness appears to be running (PID: $($running.Id -join ', ')). Close it first before running -Repair."
}

$dshCmd = Resolve-DshBin -Explicit $DshBin
Write-Host "Rebuilding $profileDir\node_modules with locked versions..." -ForegroundColor Cyan
$env:DSH_HOME = $DshHome
& $dshCmd plugin --profile $Profile install --frozen-lockfile --force
if ($LASTEXITCODE -ne 0) {
    throw "pnpm rebuild failed with exit code $LASTEXITCODE"
}

Write-Host "Verifying normal lockfile check..." -ForegroundColor Cyan
& $dshCmd plugin --profile $Profile install --frozen-lockfile
if ($LASTEXITCODE -ne 0) {
    throw "Post-repair verification failed with exit code $LASTEXITCODE"
}

Write-Host "Repair completed cleanly." -ForegroundColor Green
