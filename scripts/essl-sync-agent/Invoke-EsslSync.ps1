<#
.SYNOPSIS
  Sends eSSL attendance punches to Neusaat Avenza.
.DESCRIPTION
  Discover  Looks for local SQL Server databases that may hold punches. Read-only.
  Diagnose  Checks the settings, the database and the Avenza key. Sends nothing.
  Run       Sends punches. Used by the scheduled task.

  Avenza says where to start, and saves each batch completely or not at all. If a
  run stops, the next one reads the same punches from eSSL again, so nothing has
  to be kept on this PC. Sending a punch twice is harmless.
#>
[CmdletBinding()]
param(
  [ValidateSet('Discover', 'Diagnose', 'Run')][string]$Mode = 'Diagnose',
  [string]$ConfigPath = (Join-Path $PSScriptRoot 'sync-config.json'),
  [string]$DataRoot = (Join-Path $env:ProgramData 'Neusaat\AvenzaEsslSync')
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$AgentVersion = '3.0.0'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$SecretPath = Join-Path $DataRoot 'agent-secrets.clixml'
$ActivationPath = Join-Path $DataRoot 'activation.json'
$LogRoot = Join-Path $DataRoot 'logs'

# ---------------------------------------------------------------------- log

function Protect-LogText([string]$Text) {
  $Text -replace 'avzbio_[0-9a-fA-F]+', '[REDACTED]' `
    -replace '(?i)(password|pwd|api[-_ ]?key|authorization|secret|user id|uid)\s*[:=]\s*[^\s,;]+', '$1=[REDACTED]'
}

function Write-AgentLog([string]$Message, [ValidateSet('INFO', 'WARN', 'ERROR')][string]$Level = 'INFO') {
  $line = '[{0}] [{1}] {2}' -f [DateTimeOffset]::Now.ToString('o'), $Level, (Protect-LogText $Message)
  Write-Host $line
  if (-not (Test-Path -LiteralPath $LogRoot)) { New-Item -ItemType Directory -Path $LogRoot -Force | Out-Null }
  Add-Content -LiteralPath (Join-Path $LogRoot ('sync-{0:yyyyMMdd}.log' -f (Get-Date))) -Value $line -Encoding UTF8
}

# ----------------------------------------------------------------- settings

function Assert-Config($Config) {
  foreach ($name in 'avenza', 'essl', 'sync', 'security') {
    if (-not $Config.PSObject.Properties[$name]) { throw "Missing configuration section: $name" }
  }
  if ($Config.avenza.apiUrl -notmatch '^https://') { throw 'avenza.apiUrl must use HTTPS.' }
  if ([string]::IsNullOrWhiteSpace($Config.avenza.connectionCode)) { throw 'avenza.connectionCode is missing.' }
  if ($Config.essl.provider -ne 'sqlserver') { throw 'Only SQL Server is supported. For other databases, use the eSSL Parallel Database export to SQL Server.' }
  # These names go into the query text, so only plain names are allowed.
  $columns = $Config.essl.columns
  $required = @($Config.essl.database, $Config.essl.schema, $Config.essl.table, $columns.sourceRecordId, $columns.userId, $columns.logDate)
  $optional = @($columns.direction, $columns.deviceId, $columns.verifyMode, $columns.sourceUpdatedAt | Where-Object { $_ })
  foreach ($name in $required + $optional) {
    if ($name -notmatch '^[A-Za-z_][A-Za-z0-9_]*\z') { throw "Unsafe or missing SQL name: $name" }
  }
  if ($Config.sync.batchSize -lt 1 -or $Config.sync.batchSize -gt 500) { throw 'sync.batchSize must be between 1 and 500.' }
  $null = [TimeZoneInfo]::FindSystemTimeZoneById([string]$Config.essl.sourceTimeZone)
}

function Read-Config {
  if (-not (Test-Path -LiteralPath $ConfigPath)) { throw "Configuration not found: $ConfigPath" }
  $config = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
  Assert-Config $config
  $config
}

function Read-Secrets {
  if (-not (Test-Path -LiteralPath $SecretPath)) { throw 'Protected secrets not found. Run Initialize-EsslAgent.ps1 as the scheduled task account.' }
  Import-Clixml -LiteralPath $SecretPath
}

function ConvertFrom-Secure([Security.SecureString]$Value) {
  $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Value)
  try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
}

# ----------------------------------------------------------------- database

function Invoke-Sql($Config, $Secrets, [string]$Sql, [hashtable]$Parameters = @{}) {
  $builder = New-Object System.Data.SqlClient.SqlConnectionStringBuilder
  $builder['Data Source'] = $Config.essl.sqlServerInstance
  $builder['Initial Catalog'] = $Config.essl.database
  $builder['Encrypt'] = [bool]$Config.essl.encrypt
  $builder['TrustServerCertificate'] = [bool]$Config.essl.trustServerCertificate
  $builder['Connect Timeout'] = 10
  if ($Config.essl.authentication -eq 'windows') { $builder['Integrated Security'] = $true }
  else {
    if (-not $Secrets.sqlCredential) { throw 'The SQL login has not been saved. Run Initialize-EsslAgent.ps1 with -SqlAuthentication sql.' }
    $builder['User ID'] = $Secrets.sqlCredential.UserName
    $builder['Password'] = ConvertFrom-Secure $Secrets.sqlCredential.Password
  }
  $connection = New-Object System.Data.SqlClient.SqlConnection $builder.ConnectionString
  try {
    $connection.Open()
    $command = $connection.CreateCommand()
    $command.CommandText = $Sql
    $command.CommandTimeout = 120
    foreach ($key in $Parameters.Keys) { $null = $command.Parameters.AddWithValue($key, $Parameters[$key]) }
    $table = New-Object System.Data.DataTable
    $null = (New-Object System.Data.SqlClient.SqlDataAdapter $command).Fill($table)
    return , $table
  }
  finally { $connection.Dispose() }
}

function Invoke-Discovery {
  $report = [ordered]@{ generatedAt = [DateTimeOffset]::Now.ToString('o'); host = $env:COMPUTERNAME; instances = @(); candidateTables = @(); notes = @() }
  $read = {
    param([string]$Instance, [string]$Database, [string]$Sql)
    $connection = New-Object System.Data.SqlClient.SqlConnection "Server=$Instance;Database=$Database;Integrated Security=True;Encrypt=True;TrustServerCertificate=True;Connect Timeout=3"
    try {
      $connection.Open()
      $table = New-Object System.Data.DataTable
      $null = (New-Object System.Data.SqlClient.SqlDataAdapter $Sql, $connection).Fill($table)
      return , $table
    }
    finally { $connection.Dispose() }
  }
  $services = Get-CimInstance Win32_Service -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq 'MSSQLSERVER' -or $_.Name -like 'MSSQL$*' }
  foreach ($service in $services) {
    $instance = if ($service.Name -eq 'MSSQLSERVER') { $env:COMPUTERNAME } else { '{0}\{1}' -f $env:COMPUTERNAME, $service.Name.Substring(6) }
    $report.instances += [ordered]@{ instance = $instance; state = $service.State }
    if ($service.State -ne 'Running') { continue }
    try { $databases = & $read $instance 'master' 'SELECT name FROM sys.databases WHERE database_id > 4 AND state = 0 ORDER BY name' }
    catch { $report.notes += "Windows sign-in did not work for ${instance}: $($_.Exception.Message)"; continue }
    foreach ($row in $databases.Rows) {
      $database = [string]$row.name
      try {
        # Columns are grouped here, not in SQL, so older versions of SQL Server work too.
        $columns = & $read $instance $database.Replace(';', '') 'SELECT TABLE_SCHEMA, TABLE_NAME, COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS ORDER BY TABLE_SCHEMA, TABLE_NAME, ORDINAL_POSITION'
        foreach ($group in $columns.Rows | Group-Object { '{0}.{1}' -f $_.TABLE_SCHEMA, $_.TABLE_NAME }) {
          $names = @($group.Group | ForEach-Object { [string]$_.COLUMN_NAME })
          $hasUser = @($names | Where-Object { $_ -in 'userid', 'employeeid', 'employeecode', 'deviceusercode' }).Count
          $hasTime = @($names | Where-Object { $_ -in 'logdate', 'punchtime', 'attendancedatetime' }).Count
          if ($hasUser -and $hasTime) { $report.candidateTables += [ordered]@{ instance = $instance; database = $database; table = $group.Name; columns = $names -join ', ' } }
        }
      }
      catch { $report.notes += "Could not look inside ${database}: $($_.Exception.Message)" }
    }
  }
  $report.notes += 'This is only a guide. Ask the eSSL vendor or your database administrator to confirm the table.'
  $report | ConvertTo-Json -Depth 6
}

# ------------------------------------------------------------------ punches

<# The time with the offset of the PC that wrote it, whatever time zone this PC uses. #>
function ConvertTo-SourceTime([DateTime]$Value, [TimeZoneInfo]$Zone) {
  $local = [DateTime]::SpecifyKind($Value, [DateTimeKind]::Unspecified)
  [DateTimeOffset]::new($local, $Zone.GetUtcOffset($local)).ToString('o')
}

function ConvertTo-Direction([string]$Value) {
  switch -Regex ($Value.Trim()) {
    '^(0|in|i|check\s*in)$' { return 'in' }
    '^(1|out|o|check\s*out)$' { return 'out' }
    default { return 'unknown' }
  }
}

function Get-Punches($Config, $Secrets, [DateTime]$From, [DateTime]$To, [TimeZoneInfo]$Zone) {
  $c = $Config.essl.columns
  $text = { param($Column, $Size) if ($Column) { "CAST([$Column] AS NVARCHAR($Size))" } else { 'NULL' } }
  $updated = if ($c.sourceUpdatedAt) { "[$($c.sourceUpdatedAt)]" } else { 'NULL' }
  $sql = "SELECT CAST([$($c.sourceRecordId)] AS NVARCHAR(200)) SourceRecordId, CAST([$($c.userId)] AS NVARCHAR(100)) EmployeeCode, " +
    "[$($c.logDate)] PunchTime, $(& $text $c.direction 20) Direction, $(& $text $c.deviceId 100) DeviceId, " +
    "$(& $text $c.verifyMode 50) VerifyMode, $updated SourceUpdatedAt " +
    "FROM [$($Config.essl.schema)].[$($Config.essl.table)] " +
    "WHERE [$($c.logDate)] >= @from AND [$($c.logDate)] < @to ORDER BY [$($c.logDate)], [$($c.sourceRecordId)]"
  foreach ($row in (Invoke-Sql $Config $Secrets $sql @{ '@from' = $From; '@to' = $To }).Rows) {
    if ([string]::IsNullOrWhiteSpace([string]$row.SourceRecordId)) { throw 'A row has no record ID, so it could be sent twice. Nothing more was sent.' }
    [pscustomobject][ordered]@{
      sourceRecordId  = [string]$row.SourceRecordId
      sourceUpdatedAt = if ($row.SourceUpdatedAt -is [DBNull]) { $null } else { ConvertTo-SourceTime ([DateTime]$row.SourceUpdatedAt) $Zone }
      employeeCode    = ([string]$row.EmployeeCode).Trim()
      punchTime       = ConvertTo-SourceTime ([DateTime]$row.PunchTime) $Zone
      direction       = ConvertTo-Direction ([string]$row.Direction)
      deviceId        = if ($row.DeviceId -is [DBNull]) { $null } else { [string]$row.DeviceId }
      deviceLocation  = $Config.avenza.deviceLocation
      verifyMode      = if ($row.VerifyMode -is [DBNull]) { $null } else { [string]$row.VerifyMode }
    }
  }
}

# ------------------------------------------------------------------- Avenza

function Invoke-Avenza($Config, $Secrets, [string]$Method, [string]$Path, $Body = $null) {
  $uri = [Uri]($Config.avenza.apiUrl.TrimEnd('/') + '/biometric-sync' + $Path)
  if ($uri.Scheme -ne 'https') { throw 'HTTPS is required.' }
  $request = @{
    Uri = $uri; Method = $Method; TimeoutSec = [int]$Config.avenza.timeoutSeconds; MaximumRedirection = 0; ErrorAction = 'Stop'
    Headers = @{ 'X-API-Key' = (ConvertFrom-Secure $Secrets.apiKey) }; UserAgent = "Neusaat-eSSL-Agent/$AgentVersion"
  }
  if ($null -ne $Body) {
    # As bytes: Windows PowerShell does not send text as UTF-8.
    $request.Body = [Text.Encoding]::UTF8.GetBytes(($Body | ConvertTo-Json -Depth 8 -Compress))
    $request.ContentType = 'application/json; charset=utf-8'
  }
  Invoke-RestMethod @request
}

<# The HTTP status of a failed request, or 0 when there was no answer. #>
function Get-HttpStatus($ErrorRecord) {
  $response = $ErrorRecord.Exception.PSObject.Properties['Response']
  if ($response -and $response.Value) { [int]$response.Value.StatusCode } else { 0 }
}

function Send-Batch($Config, $Secrets, [object[]]$Punches, [string]$SyncFrom, [bool]$Last) {
  $cursor = [string]$Punches[-1].sourceRecordId
  $body = [ordered]@{
    connectionCode = $Config.avenza.connectionCode; batchId = [Guid]::NewGuid().ToString(); cursor = $cursor
    hostName = $env:COMPUTERNAME; agentVersion = $AgentVersion; syncFrom = $SyncFrom; syncTo = [DateTimeOffset]::UtcNow.ToString('o')
    lastBatch = $Last; punches = @($Punches)
  }
  for ($attempt = 1; ; $attempt++) {
    try { $receipt = Invoke-Avenza $Config $Secrets POST '' $body; break }
    catch {
      $status = Get-HttpStatus $_
      # Waiting will not fix a refused key or a wrong setting.
      $final = $status -ge 400 -and $status -lt 500 -and $status -notin 408, 429
      if ($final -or $attempt -ge [int]$Config.sync.retryCount) { throw "Avenza did not accept the batch (HTTP $status). The next run will try again. $($_.Exception.Message)" }
      Start-Sleep -Seconds ([Math]::Min(120, [int]$Config.sync.retryDelaySeconds * [Math]::Pow(2, $attempt - 1)))
    }
  }
  if ($receipt.acknowledgedCursor -ne $cursor) { throw 'Avenza did not confirm the whole batch. The next run will try again.' }
  $rejected = @($receipt.rejected)
  if ($rejected.Count) {
    $reasons = ($rejected | Group-Object reason | ForEach-Object { '{0} x {1}' -f $_.Count, $_.Name }) -join '; '
    Write-AgentLog "Avenza did not accept $($rejected.Count) punch(es): $reasons" WARN
  }
  $receipt
}

<#
  Reads a day at a time, so there is no limit on the number of rows. Always holds
  one batch back, so the very last one can be marked as the end of the run.
#>
function Invoke-Sync($Config, $Secrets) {
  $code = [Uri]::EscapeDataString($Config.avenza.connectionCode)
  $start = Invoke-Avenza $Config $Secrets GET "/watermark?connectionCode=$code"
  $zone = [TimeZoneInfo]::FindSystemTimeZoneById([string]$Config.essl.sourceTimeZone)
  $since = [DateTimeOffset]::Parse([string]$start.watermark, [Globalization.CultureInfo]::InvariantCulture)
  $syncFrom = $since.ToString('o')
  $from = [TimeZoneInfo]::ConvertTime($since, $zone).DateTime
  # A little ahead, because device clocks drift.
  $end = [TimeZoneInfo]::ConvertTime([DateTimeOffset]::UtcNow, $zone).DateTime.AddMinutes(10)
  $size = [int]$Config.sync.batchSize
  $waiting = New-Object System.Collections.Generic.List[object]
  $totals = @{ read = 0; added = 0; updated = 0; rejected = 0 }
  $send = {
    param([object[]]$Punches, [bool]$Last)
    $receipt = Send-Batch $Config $Secrets $Punches $syncFrom $Last
    $totals.added += $receipt.added; $totals.updated += $receipt.updated; $totals.rejected += @($receipt.rejected).Count
  }
  while ($from -lt $end) {
    $to = $from.AddDays(1)
    if ($to -gt $end) { $to = $end }
    foreach ($punch in @(Get-Punches $Config $Secrets $from $to $zone)) {
      $totals.read++
      if ($waiting.Count -eq $size) { & $send $waiting.ToArray() $false; $waiting.Clear() }
      $waiting.Add($punch)
    }
    $from = $to
  }
  if ($waiting.Count) { & $send $waiting.ToArray() $true }
  Write-AgentLog "Finished. Read $($totals.read), added $($totals.added), updated $($totals.updated), not accepted $($totals.rejected). Full check: $($start.fullCheck)."
  $totals
}

function Test-Agent($Config, $Secrets) {
  $c = $Config.essl.columns
  $null = Invoke-Sql $Config $Secrets "SELECT TOP (1) [$($c.sourceRecordId)], [$($c.userId)], [$($c.logDate)] FROM [$($Config.essl.schema)].[$($Config.essl.table)]"
  $code = [Uri]::EscapeDataString($Config.avenza.connectionCode)
  $answer = Invoke-Avenza $Config $Secrets GET "/watermark?connectionCode=$code"
  if ([int]$answer.activeMappingCount -lt 1) { throw 'No device codes are set up for this connection in Avenza.' }
  [ordered]@{ database = 'ok'; avenza = 'ok'; connection = $Config.avenza.connectionCode; deviceCodes = $answer.activeMappingCount; nextReadFrom = $answer.watermark } | ConvertTo-Json
}

function Assert-ReadyToRun($Config) {
  if (-not (Test-Path -LiteralPath $ActivationPath)) { throw 'This PC has not been set up. Run Initialize-EsslAgent.ps1.' }
  $activation = Get-Content -LiteralPath $ActivationPath -Raw | ConvertFrom-Json
  if ($activation.connectionCode -cne $Config.avenza.connectionCode) { throw 'This PC was set up for a different connection.' }
  $user = "$env:USERDOMAIN\$env:USERNAME"
  if ($Config.security.allowedTaskUser -and $user -ine $Config.security.allowedTaskUser) { throw "Only $($Config.security.allowedTaskUser) may run this." }
  $signature = Get-AuthenticodeSignature -LiteralPath $PSCommandPath
  if (-not $Config.security.allowUnsignedDevelopment -and $signature.Status -ne 'Valid') { throw "The script's signature is not valid: $($signature.Status)" }
}

# --------------------------------------------------------------------- main

if ($Mode -eq 'Discover') { Invoke-Discovery; exit 0 }
$mutex = $null
$owned = $false
try {
  $config = Read-Config
  $secrets = Read-Secrets
  if ($Mode -eq 'Diagnose') { Test-Agent $config $secrets; exit 0 }
  Assert-ReadyToRun $config
  $mutex = New-Object Threading.Mutex($true, 'Global\NeusaatAvenzaEsslSync', [ref]$owned)
  if (-not $owned) { throw 'Another sync is already running.' }
  if (Test-Path -LiteralPath $LogRoot) {
    Get-ChildItem -LiteralPath $LogRoot -Filter 'sync-*.log' | Where-Object LastWriteTime -lt (Get-Date).AddDays(-[int]$config.sync.logRetentionDays) | Remove-Item -Force
  }
  $totals = Invoke-Sync $config $secrets
  if ($totals.rejected) { exit 2 } else { exit 0 }
}
catch {
  Write-AgentLog $_.Exception.Message ERROR
  exit 1
}
finally {
  if ($mutex) { if ($owned) { $mutex.ReleaseMutex() }; $mutex.Dispose() }
}
