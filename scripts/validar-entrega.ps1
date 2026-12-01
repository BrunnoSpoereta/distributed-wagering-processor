$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
$logDir = Join-Path (Split-Path (Get-Location).Path -Parent) ('validacao-wagering-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
$env:SQS_CONSUMER_ENABLED = 'false'
$env:BACKGROUND_WORKERS_ENABLED = 'false'
foreach ($tool in @('bun','docker')) { if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "Missing executable: $tool" } }
function Invoke-Check {
    param([string]$Name, [string]$Executable, [string[]]$Arguments)
    Write-Host "`n=== $Name ===" -ForegroundColor Cyan
    # Windows PowerShell may wrap native stderr as ErrorRecord; use exit code.
    $previousPreference = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        & $Executable @Arguments 2>&1 | Tee-Object -FilePath (Join-Path $logDir "$Name.log")
        $exitCode = $LASTEXITCODE
    } finally { $ErrorActionPreference = $previousPreference }
    if ($exitCode -ne 0) { throw "$Name failed (exit $exitCode). Logs: $logDir" }
}
Invoke-Check 'install' 'bun' @('install','--frozen-lockfile')
Invoke-Check 'docker' 'docker' @('compose','up','-d','--wait')
Invoke-Check 'migrations' 'bun' @('run','migration:up')
foreach ($name in @('format','lint','typecheck','build','test:unit','test:integration','test:concurrency')) {
    $safeName = $name.Replace(':','-')
    Invoke-Check $safeName 'bun' @('run',$name)
}
Write-Host "Validation commands completed. Review test summaries and skips. Logs: $logDir" -ForegroundColor Green
