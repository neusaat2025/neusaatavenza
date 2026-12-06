param(
  [Parameter(Mandatory=$true)][string]$Serial,
  [Parameter(Mandatory=$true)][ValidatePattern('^[a-zA-Z0-9_-]+$')][string]$Label
)
$ErrorActionPreference = 'Stop'
$diagnosticOutput = Join-Path $PSScriptRoot "../../outputs/mobile-diagnostics/$Label"
New-Item -ItemType Directory -Force -Path $diagnosticOutput | Out-Null
(Get-Date).ToUniversalTime().ToString('o') | Set-Content (Join-Path $diagnosticOutput 'captured-at.txt')
& adb -s $Serial shell getprop ro.product.model | Set-Content (Join-Path $diagnosticOutput 'model.txt')
& adb -s $Serial shell getprop ro.build.version.release | Set-Content (Join-Path $diagnosticOutput 'android.txt')
& adb -s $Serial shell dumpsys battery | Select-String '^  (AC powered|USB powered|Wireless powered|status|level|scale|temperature|voltage|Charge counter):' | ForEach-Object {$_.Line} | Set-Content (Join-Path $diagnosticOutput 'battery.txt')
& adb -s $Serial shell dumpsys package com.medigrand.mgavenza | Select-String 'versionName=|versionCode=' | ForEach-Object {$_.Line} | Set-Content (Join-Path $diagnosticOutput 'app-version.txt')
# Package-scoped system observations only. No reset, simulated unplug or permission changes.
& adb -s $Serial shell dumpsys batterystats com.medigrand.mgavenza | Set-Content (Join-Path $diagnosticOutput 'app-batterystats.txt')
Write-Output $diagnosticOutput
