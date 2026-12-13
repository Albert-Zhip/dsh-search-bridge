[CmdletBinding()]
param(
    [string]$DshHome = $env:DSH_HOME,
    [string]$DshBin = "",
    [ValidateSet("both", "desktop", "headless")]
    [string]$Profile = "both",
    [bool]$IncludeWebSearchBase = $true,
    [string]$LocalPackagePath = "",
    [switch]$DryRun
)

$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($DshHome)) {
    $DshHome = Join-Path $env:USERPROFILE ".dsh"
}

function Resolve-DshBin {
    param([string]$Explicit)
    if (-not [string]::IsNullOrWhiteSpace($Explicit)) {
        if (-not (Test-Path $Explicit)) {
            throw "Specified -DshBin not found: $Explicit"
        }
        return (Resolve-Path $Explicit).Path
    }
    $cmd = Get-Command dsh -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $candidates = @(
        "D:\dsh\resources\runtime\cli\bin\dsh.cmd",
        (Join-Path $env:LOCALAPPDATA "Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd"),
        (Join-Path $env:ProgramFiles "DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd")
    )
    foreach ($item in $candidates) {
        if (Test-Path $item) { return $item }
    }
    throw "Could not locate dsh.cmd automatically. Pass -DshBin <path-to-dsh.cmd>."
}

function Invoke-Step {
    param([string]$Label, [scriptblock]$Action)
    if ($DryRun) {
        Write-Host "[DryRun] $Label" -ForegroundColor Yellow
        return
    }
    Write-Host "[Run] $Label" -ForegroundColor Cyan
    & $Action
}

$dshCmd = Resolve-DshBin -Explicit $DshBin
$cacheFile = Join-Path $DshHome "cache\dsh-web-search\cache.json"
$bridgeSpec = if (-not [string]::IsNullOrWhiteSpace($LocalPackagePath)) {
    (Resolve-Path $LocalPackagePath).Path
} else {
    "dsh-search-bridge"
}

Write-Host "DSH_HOME : $DshHome"
Write-Host "DSH_BIN  : $dshCmd"
Write-Host "Profile  : $Profile"
Write-Host "Cache    : $cacheFile"
Write-Host "Package  : $bridgeSpec"

$profilesToInstall = if ($Profile -eq "both") { @("desktop", "headless") } else { @($Profile) }

foreach ($p in $profilesToInstall) {
    if ($IncludeWebSearchBase) {
        Invoke-Step "dsh plugin --profile $p add @fffangchenghao/dsh-web-search" {
            $env:DSH_HOME = $DshHome
            & $dshCmd plugin --profile $p add "@fffangchenghao/dsh-web-search"
            if ($LASTEXITCODE -ne 0) {
                throw "Failed installing @fffangchenghao/dsh-web-search into profile '$p' (exit $LASTEXITCODE). If you migrated DSH_HOME across drives, run repair-dsh-migration.ps1 first."
            }
        }
    }
    Invoke-Step "dsh plugin --profile $p add $bridgeSpec" {
        $env:DSH_HOME = $DshHome
        & $dshCmd plugin --profile $p add $bridgeSpec
        if ($LASTEXITCODE -ne 0) {
            throw "Failed installing $bridgeSpec into profile '$p' (exit $LASTEXITCODE)."
        }
    }
}

if ($profilesToInstall -contains "headless") {
    $headlessPatchPath = Join-Path $DshHome "profiles\headless\cordis.patch.yml"
    $headlessPatchContent = @"
# Managed by dsh-search-bridge setup script.
# Enables DeepSeek account reuse in headless mode and keeps search cache inside DSH_HOME.
- id: credentials
  disabled: false
- id: authorization
  disabled: false
- id: deepseek-account
  disabled: false
- id: agent-default-model
  config:
    provider: deepseek-account
    model: deepseek-flash
- id: web
  config:
    searchProvider: bing
    fetchProvider: http-proxy
- id: web-search-bing
  config:
    cacheFile: $cacheFile
"@
    Invoke-Step "Write headless cordis.patch.yml -> $headlessPatchPath" {
        $dir = Split-Path -Parent $headlessPatchPath
        if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
        Set-Content -Path $headlessPatchPath -Value $headlessPatchContent -Encoding UTF8
    }
}

$dshNode = Join-Path $DshHome "dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"
$nodeCmd = if (Test-Path $dshNode) { $dshNode } else { "node" }
$bridgeMcp = Join-Path $DshHome "profiles\headless\node_modules\dsh-search-bridge\mcp\server.mjs"
$webSearchMcp = Join-Path $DshHome "profiles\headless\node_modules\@fffangchenghao\dsh-web-search\mcp\server.mjs"

$mcpSnippet = @{
    mcpServers = @{
        "dsh-search-bridge" = @{
            command = $nodeCmd
            args = @($bridgeMcp)
        }
        "dsh-web-search" = @{
            command = $nodeCmd
            args = @($webSearchMcp)
        }
    }
} | ConvertTo-Json -Depth 5

Write-Host ""
Write-Host "=== Setup complete ===" -ForegroundColor Green
Write-Host "1. Test headless search:"
Write-Host "   & `"$dshCmd`" --profile headless --permission-mode read-only `"Use web_search or dblp_author_papers to check recent papers`""
Write-Host ""
Write-Host "2. Register MCP servers in Antigravity / Up.computer / Claude Code / Codex / Cursor:"
Write-Host $mcpSnippet
