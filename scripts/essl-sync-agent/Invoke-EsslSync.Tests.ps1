# Run with: Invoke-Pester .\Invoke-EsslSync.Tests.ps1   (Pester 3, which comes with Windows)
# Loads only the agent's functions, so nothing connects to SQL Server or Avenza.

$scriptPath = Join-Path $PSScriptRoot 'Invoke-EsslSync.ps1'
$source = Get-Content -LiteralPath $scriptPath -Raw
$example = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'sync-config.example.json') -Raw
$tree = [System.Management.Automation.Language.Parser]::ParseInput($source, [ref]$null, [ref]$null)
foreach ($function in $tree.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $false)) {
  . ([scriptblock]::Create($function.Extent.Text))
}
$AgentVersion = 'test'

function New-TestConfig {
  $config = $example | ConvertFrom-Json
  $config.avenza.connectionCode = 'HQ-1'
  $config.essl.database = 'Essl'
  $config.sync.batchSize = 3
  $config.sync.retryDelaySeconds = 0
  $config
}

<# Rows as SQL Server returns them, at these times. #>
function New-Rows([DateTime[]]$Times) {
  $table = New-Object System.Data.DataTable
  foreach ($name in 'SourceRecordId', 'EmployeeCode', 'Direction', 'DeviceId', 'VerifyMode') { $null = $table.Columns.Add($name, [string]) }
  foreach ($name in 'PunchTime', 'SourceUpdatedAt') { $null = $table.Columns.Add($name, [DateTime]) }
  foreach ($time in $Times) { $null = $table.Rows.Add("id-$($time.Ticks)", ' 0007 ', 'IN', [DBNull]::Value, 'face', $time, [DBNull]::Value) }
  return , $table
}

Describe 'Settings' {
  It 'accepts the example once it is filled in' { { Assert-Config (New-TestConfig) } | Should Not Throw }
  It 'refuses the example as it is' { $c = $example | ConvertFrom-Json; $c.essl.database = 'bad name'; { Assert-Config $c } | Should Throw }
  It 'needs HTTPS' { $c = New-TestConfig; $c.avenza.apiUrl = 'http://api.example.com'; { Assert-Config $c } | Should Throw 'HTTPS' }
  It 'refuses SQL in any column name, including the optional ones' {
    foreach ($column in 'userId', 'direction', 'sourceUpdatedAt') {
      foreach ($bad in 'x] FROM y --', "ok`n") {
        $c = New-TestConfig
        $c.essl.columns.$column = $bad
        { Assert-Config $c } | Should Throw 'Unsafe'
      }
    }
  }
  It 'limits the batch size' { $c = New-TestConfig; $c.sync.batchSize = 501; { Assert-Config $c } | Should Throw '500' }
  It 'keeps no secrets in the settings file' { $example | Should Not Match '(?i)"(apiKey|password)"' }
  It 'checks certificates and signatures unless told otherwise' {
    $c = $example | ConvertFrom-Json
    $c.essl.trustServerCertificate | Should Be $false
    $c.security.allowUnsignedDevelopment | Should Be $false
  }
}

Describe 'Reading punches' {
  $zone = [TimeZoneInfo]::FindSystemTimeZoneById('India Standard Time')

  It 'uses the eSSL time zone, not this PC''s' {
    ConvertTo-SourceTime ([DateTime]'2026-11-25 09:05:30') $zone | Should Be '2026-11-25T09:05:30.0000000+05:30'
    ConvertTo-SourceTime ([DateTime]::SpecifyKind('2026-11-25 09:05:30', 'Utc')) $zone | Should Be '2026-11-25T09:05:30.0000000+05:30'
  }
  It 'understands the usual in and out values' {
    foreach ($v in 'in', 'IN ', '0', 'Check In', 'checkin', 'i') { ConvertTo-Direction $v | Should Be 'in' }
    foreach ($v in 'out', 'Out', '1', 'Check Out', 'o') { ConvertTo-Direction $v | Should Be 'out' }
    foreach ($v in '', 'break', '255') { ConvertTo-Direction $v | Should Be 'unknown' }
  }
  It 'keeps leading zeroes, and sends nothing for empty values' {
    Mock Invoke-Sql { New-Rows ([DateTime]'2026-11-25 09:00') }
    $punch = Get-Punches (New-TestConfig) $null ([DateTime]'2026-11-25') ([DateTime]'2026-11-26') $zone
    $punch.employeeCode | Should BeExactly '0007'
    $punch.direction | Should Be 'in'
    $punch.deviceId | Should Be $null
    $punch.sourceUpdatedAt | Should Be $null
  }
  It 'stops if a row has no record ID' {
    Mock Invoke-Sql { $t = New-Rows ([DateTime]'2026-11-25 09:00'); $t.Rows[0].SourceRecordId = ' '; return , $t }
    { Get-Punches (New-TestConfig) $null ([DateTime]'2026-11-25') ([DateTime]'2026-11-26') $zone } | Should Throw 'record ID'
  }
}

Describe 'A run' {
  $zone = [TimeZoneInfo]::FindSystemTimeZoneById('India Standard Time')
  Mock Write-AgentLog { $script:logged += "$Message`n" }
  Mock Start-Sleep { $script:waits++ }

  function Start-TestRun([int]$Rows, [scriptblock]$OnSend = { $null }) {
    $script:sent = New-Object System.Collections.Generic.List[object]
    $script:windows = New-Object System.Collections.Generic.List[object]
    $script:logged = ''
    $script:waits = 0
    $script:onSend = $OnSend
    $since = [DateTimeOffset]::UtcNow.AddDays(-7)
    $first = [TimeZoneInfo]::ConvertTime($since, $zone).DateTime
    $script:times = @(for ($i = 0; $i -lt $Rows; $i++) { $first.AddMinutes(5 + $i * 1000) })
    $script:watermark = $since.ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
    Invoke-Sync (New-TestConfig) $null
  }
  Mock Invoke-Sql {
    $script:windows.Add(@($Parameters['@from'], $Parameters['@to']))
    New-Rows @($script:times | Where-Object { $_ -ge $Parameters['@from'] -and $_ -lt $Parameters['@to'] })
  }
  Mock Invoke-Avenza {
    if ($Method -eq 'GET') { return [pscustomobject]@{ watermark = $script:watermark; fullCheck = $true } }
    $script:sent.Add(($Body | ConvertTo-Json -Depth 8 -Compress | ConvertFrom-Json))
    $answer = & $script:onSend $script:sent.Count
    if ($answer) { return $answer }
    [pscustomobject]@{ acknowledgedCursor = $Body.cursor; added = @($Body.punches).Count; updated = 0; rejected = @() }
  }

  It 'reads every moment once, a day at a time, with no row limit' {
    $null = Start-TestRun 0
    $script:windows.Count | Should BeGreaterThan 7
    for ($i = 1; $i -lt $script:windows.Count; $i++) { $script:windows[$i][0] | Should Be $script:windows[$i - 1][1] }
    $source | Should Not Match 'TOP \(\$'
    $script:sent.Count | Should Be 0
  }
  It 'sends every punch once, and marks only the last batch as last' {
    foreach ($count in 1, 3, 4, 10) {
      $totals = Start-TestRun $count
      $totals.added | Should Be $count
      @($script:sent | ForEach-Object { $_.punches } | Select-Object -ExpandProperty sourceRecordId -Unique).Count | Should Be $count
      @($script:sent | Where-Object { $_.lastBatch }).Count | Should Be 1
      $script:sent[$script:sent.Count - 1].lastBatch | Should Be $true
      foreach ($batch in $script:sent) { @($batch.punches).Count -le 3 | Should Be $true }
    }
  }
  It 'sends a list even for a single punch' {
    $null = Start-TestRun 1
    , $script:sent[0].punches | Should BeOfType [object[]]
  }
  It 'tries again with the same batch id after a connection problem' {
    $null = Start-TestRun 1 { param($n) if ($n -eq 1) { throw 'The connection was closed' } }
    $script:sent.Count | Should Be 2
    $script:sent[0].batchId | Should Be $script:sent[1].batchId
    $script:waits | Should Be 1
  }
  It 'gives up after the set number of tries' {
    { Start-TestRun 1 { throw 'The connection was closed' } } | Should Throw 'next run'
    $script:sent.Count | Should Be 4
  }
  It 'does not keep trying a refused key' {
    Mock Get-HttpStatus { 401 }
    { Start-TestRun 1 { throw 'Unauthorized' } } | Should Throw 'HTTP 401'
    $script:sent.Count | Should Be 1
  }
  It 'stops if Avenza did not confirm the whole batch, and sends no more' {
    { Start-TestRun 7 { [pscustomobject]@{ acknowledgedCursor = 'other'; added = 0; updated = 0; rejected = @() } } } | Should Throw 'did not confirm'
    $script:sent.Count | Should Be 1
  }
  It 'carries on when some punches are not accepted, and says why' {
    $totals = Start-TestRun 4 { param($n) if ($n -eq 1) {
        [pscustomobject]@{ acknowledgedCursor = $script:sent[0].cursor; added = 2; updated = 0; rejected = @([pscustomobject]@{ sourceRecordId = 'a'; reason = 'Too old' }) }
      } }
    $totals.rejected | Should Be 1
    $script:sent.Count | Should Be 2
    $script:logged | Should Match '1 x Too old'
  }
}

Describe 'Safety' {
  It 'hides keys and passwords in the log' {
    Protect-LogText 'key avzbio_0123abcd failed; Password=abc123; User ID=sa' | Should Not Match '0123abcd|abc123|=sa'
  }
  It 'reports no status when there was no answer' {
    try { throw 'plain error' } catch { Get-HttpStatus $_ | Should Be 0 }
  }
  It 'only checks by default' { $source | Should Match "\`$Mode = 'Diagnose'" }
  It 'only ever reads from the database' { $source | Should Not Match '\b(INSERT INTO|UPDATE \[|DELETE FROM|DROP|TRUNCATE|MERGE)\b' }
  It 'keeps no punches on this PC' { $source | Should Not Match 'spool|Export-Clixml' }
  It 'does not follow redirects' { $source | Should Match 'MaximumRedirection = 0' }
  It 'has no errors in any script' {
    foreach ($file in Get-ChildItem -LiteralPath $PSScriptRoot -Filter '*.ps1') {
      $errors = $null
      $null = [System.Management.Automation.Language.Parser]::ParseFile($file.FullName, [ref]$null, [ref]$errors)
      $errors.Count | Should Be 0
    }
  }
}
