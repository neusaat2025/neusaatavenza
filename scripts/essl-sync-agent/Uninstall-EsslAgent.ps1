<#
.SYNOPSIS
  Removes the scheduled task and the agent. Revoke its key in Avenza first.
#>
[CmdletBinding(SupportsShouldProcess, ConfirmImpact = 'High')]
param(
  [string]$InstallRoot = "$env:ProgramFiles\Neusaat\AvenzaEsslSync",
  [string]$DataRoot = "$env:ProgramData\Neusaat\AvenzaEsslSync",
  [string]$TaskName = 'Neusaat Avenza eSSL Sync',
  [switch]$RemoveSecretsAndLogs
)
$ErrorActionPreference = 'Stop'
if ((Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) -and $PSCmdlet.ShouldProcess($TaskName, 'Remove the scheduled task')) {
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
}
if ((Test-Path -LiteralPath $InstallRoot) -and $PSCmdlet.ShouldProcess($InstallRoot, 'Remove the agent')) {
  Remove-Item -LiteralPath $InstallRoot -Recurse -Force
}
if (Test-Path -LiteralPath $DataRoot) {
  if (-not $RemoveSecretsAndLogs) { Write-Host "Secrets and logs are still in $DataRoot. Use -RemoveSecretsAndLogs to remove them." }
  elseif ($PSCmdlet.ShouldProcess($DataRoot, 'Remove the saved secrets and logs')) { Remove-Item -LiteralPath $DataRoot -Recurse -Force }
}
