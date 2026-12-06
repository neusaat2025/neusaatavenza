<#
.SYNOPSIS
  Copies the agent to Program Files and adds its scheduled task, switched off.
.DESCRIPTION
  Run as an administrator. It does not create the Windows account or start the sync.
#>
[CmdletBinding(SupportsShouldProcess)]
param(
  [Parameter(Mandatory)][PSCredential]$TaskCredential,
  [string]$InstallRoot = "$env:ProgramFiles\Neusaat\AvenzaEsslSync",
  [string]$DataRoot = "$env:ProgramData\Neusaat\AvenzaEsslSync",
  [string]$TaskName = 'Neusaat Avenza eSSL Sync',
  [switch]$AllowUnsignedDevelopment
)
$ErrorActionPreference = 'Stop'
$principal = New-Object Security.Principal.WindowsPrincipal ([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Open PowerShell as an administrator first.' }

$files = 'Invoke-EsslSync.ps1', 'Initialize-EsslAgent.ps1', 'Install-EsslAgent.ps1', 'Uninstall-EsslAgent.ps1', 'sync-config.example.json', 'README.md', 'dba-bootstrap-template.sql'
foreach ($name in $files | Where-Object { $_ -like '*.ps1' }) {
  $signature = Get-AuthenticodeSignature -LiteralPath (Join-Path $PSScriptRoot $name)
  if (-not $AllowUnsignedDevelopment -and $signature.Status -ne 'Valid') { throw "$name does not have a valid signature." }
}

if ($PSCmdlet.ShouldProcess($InstallRoot, 'Install the agent and add its scheduled task, switched off')) {
  New-Item -ItemType Directory -Path $InstallRoot, $DataRoot -Force | Out-Null
  foreach ($name in $files) { Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination (Join-Path $InstallRoot $name) -Force }
  $config = Join-Path $InstallRoot 'sync-config.json'
  if (-not (Test-Path -LiteralPath $config)) { Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'sync-config.example.json') -Destination $config }

  # Administrators, plus the task account: read-only for the program, and changes only for its own data.
  $account = $TaskCredential.UserName -replace '^\.\\', "$env:COMPUTERNAME\"
  foreach ($grant in @(@($InstallRoot, 'RX'), @($DataRoot, 'M'))) {
    & icacls.exe $grant[0] /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' "${account}:(OI)(CI)$($grant[1])" | Out-Null
    if ($LASTEXITCODE) { throw "Could not limit access to $($grant[0])." }
  }

  $script = Join-Path $InstallRoot 'Invoke-EsslSync.ps1'
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -NonInteractive -File `"$script`" -Mode Run -ConfigPath `"$config`" -DataRoot `"$DataRoot`""
  $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(5) -RepetitionInterval (New-TimeSpan -Minutes 10)
  # Long enough for a full check after a long break. A second run never starts beside it.
  $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 1) -MultipleInstances IgnoreNew -Disable
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -User $account `
    -Password $TaskCredential.GetNetworkCredential().Password -RunLevel Limited -Force | Out-Null
  Write-Host "Installed, with the scheduled task switched off. Next: edit $config, run Initialize-EsslAgent.ps1 as $account, then run Diagnose."
}
