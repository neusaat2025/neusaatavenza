<#
.SYNOPSIS
  Saves the Avenza key (and SQL login, if used) for this Windows account only.
.DESCRIPTION
  Run it as the account the scheduled task uses. Windows encrypts the secrets, and
  no other account or PC can read them. Run it again to replace the key.
#>
[CmdletBinding(SupportsShouldProcess)]
param(
  [Parameter(Mandatory)][string]$ConnectionCode,
  [ValidateSet('windows', 'sql')][string]$SqlAuthentication = 'windows',
  [string]$DataRoot = (Join-Path $env:ProgramData 'Neusaat\AvenzaEsslSync')
)
$ErrorActionPreference = 'Stop'
$apiKey = Read-Host 'Paste the Avenza key (it is shown only once, when it is made)' -AsSecureString
$sqlCredential = $null
if ($SqlAuthentication -eq 'sql') { $sqlCredential = Get-Credential -Message 'Read-only SQL login. Never use sa or the eSSL program''s own login' }
if ($PSCmdlet.ShouldProcess($DataRoot, 'Save the protected secrets and set up this PC')) {
  if (-not (Test-Path -LiteralPath $DataRoot)) { New-Item -ItemType Directory -Path $DataRoot -Force | Out-Null }
  [pscustomobject]@{ apiKey = $apiKey; sqlCredential = $sqlCredential } | Export-Clixml -LiteralPath (Join-Path $DataRoot 'agent-secrets.clixml')
  [ordered]@{ connectionCode = $ConnectionCode; activatedAt = [DateTimeOffset]::UtcNow.ToString('o'); activatedBy = "$env:USERDOMAIN\$env:USERNAME" } |
    ConvertTo-Json | Set-Content -LiteralPath (Join-Path $DataRoot 'activation.json') -Encoding UTF8
  Write-Host 'Saved. Only this Windows account can read the secrets, so the scheduled task must use it too.'
}
