# Run only the backend's local regression suites. Cargo resolves from its cache.
# Every fixture must use local inputs, temporary storage and loopback providers.
param(
    [switch]$ArchitectureOnly,
    [switch]$LibraryOnly,
    [switch]$IntegrationOnly,
    [string]$LibraryBinary,
    [string]$IntegrationBinDir
)

$ErrorActionPreference = 'Stop'
if (($LibraryOnly -and $IntegrationOnly) -or ($ArchitectureOnly -and ($LibraryOnly -or $IntegrationOnly))) { throw 'Choose at most one test subset.' }
$root = Split-Path -Parent $PSScriptRoot
$backend = Join-Path $root 'backend'
$runId = (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + [guid]::NewGuid().ToString('N').Substring(0,8)
$reportDir = Join-Path $root "target\offline-regression\$runId"
$null = New-Item -ItemType Directory -Path $reportDir -Force
$utf8 = [Text.UTF8Encoding]::new($false)
$requiredNames = @(Get-Content -LiteralPath (Join-Path $PSScriptRoot 'offline-regression-baseline.txt') -Encoding UTF8)
$report = [ordered]@{
    started_utc = [DateTime]::UtcNow.ToString('o')
    status = 'running'
    library = !$IntegrationOnly -and !$ArchitectureOnly
    integrations = !$LibraryOnly -and !$ArchitectureOnly
    passed = 0
    failed = 0
    missing = 0
    suites = @()
}

# Coverage floor per reviewed module. Test cases are discovered from the actual
# binary, so additions within these modules are automatically exercised.
$baseline = [ordered]@{
    'agent::engine::capabilities::' = 4
    'agent::engine::delivery::' = 40
    'agent::engine::learning::' = 14
    'agent::engine::loop_policy_tests::' = 15
    'agent::engine::turn_evidence::' = 6
    'agent::state::tool_protocol::' = 3
    'api::chat::automatic_tests::' = 7
    'api::chat::context_resolution::' = 8
    'api::chat::images::' = 4
    'api::chat::memory_capture::' = 6
    'api::chat::question_workflow::' = 8
    'api::chat::recovery::' = 6
    'api::chat::restart::' = 4
    'api::chat::tests::' = 41
    'api::chat::tool_scope_tests::' = 5
    'interaction::chat_understanding::' = 29
    'software::tests::' = 40
    'tools::basic_services::tests::' = 8
    'tools::schedule_todo::tests::' = 3
    'tools::software::tests::' = 1
}

function Invoke-OfflineProcess([string]$Program, [string[]]$Arguments, [string]$LogName, [switch]$Compile) {
    $info = [Diagnostics.ProcessStartInfo]::new()
    $info.FileName = $Program
    $info.WorkingDirectory = $backend
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.StandardOutputEncoding = $utf8
    $info.StandardErrorEncoding = $utf8
    # Arguments are Rust test names, target names and fixed Cargo flags.
    $info.Arguments = $Arguments -join ' '
    $envs = $info.EnvironmentVariables
    foreach ($key in @($envs.Keys)) {
        if ($key -match '^(YILIAN_|YI_LIAN_|OPENAI_|DEEPSEEK_|ANTHROPIC_)|(_API_KEY|_TOKEN|_SECRET|_BASE_URL)$') {
            $envs.Remove($key)
        }
    }
    $envs['CARGO_BUILD_JOBS'] = '1'
    if ($LogName -eq 'architecture_boundaries-build') { $envs['CARGO_MANIFEST_DIR'] = $backend }
    $envs['CARGO_INCREMENTAL'] = '0'
    $envs['CARGO_NET_OFFLINE'] = 'true'
    $envs['RUST_TEST_THREADS'] = '1'
    foreach ($key in 'HTTP_PROXY','HTTPS_PROXY','ALL_PROXY') { $envs[$key] = 'http://127.0.0.1:9' }
    $envs['NO_PROXY'] = 'localhost,127.0.0.1,::1'
    if (!$Compile) {
        $sandbox = Join-Path $reportDir 'sandbox'
        foreach ($key in 'TEMP','TMP','APPDATA','LOCALAPPDATA','YILIAN_DATA_DIR','YILIAN_WORKSPACE') {
            $path = Join-Path $sandbox $key
            $null = New-Item -ItemType Directory -Path $path -Force
            $envs[$key] = $path
        }
    }
    $child = [Diagnostics.Process]::Start($info)
    try {
        $stdout = $child.StandardOutput.ReadToEndAsync()
        $stderr = $child.StandardError.ReadToEndAsync()
        $child.WaitForExit()
        $log = Join-Path $reportDir "$LogName.log"
        [IO.File]::WriteAllText($log, $stdout.Result + [Environment]::NewLine + $stderr.Result, $utf8)
        if ($child.ExitCode -ne 0) { throw "$LogName exited with $($child.ExitCode). See $log" }
        return $stdout.Result
    } finally {
        $child.Dispose()
    }
}

function Get-OfflineTestBinary([string]$Name) {
    if ($Name -eq 'architecture_boundaries') {
        # This source-only suite uses std and CARGO_MANIFEST_DIR. Run it
        # before compiling the large workspace, even with cached fixtures.
        $exe = "..\target\offline-regression\$runId\$Name.exe"
        $null = Invoke-OfflineProcess (Get-Command rustc.exe).Source @('--edition=2021','--test','tests/architecture_boundaries.rs','-o',$exe) "$Name-build" -Compile
        return (Join-Path $reportDir "$Name.exe")
    }
    if ($Name -eq 'yilian_backend') {
        if ($LibraryBinary) { return (Resolve-Path -LiteralPath $LibraryBinary).Path }
        $target = @('--lib')
    } else {
        if ($IntegrationBinDir) { return (Resolve-Path -LiteralPath (Join-Path $IntegrationBinDir "$Name.exe")).Path }
        $target = @('--test', $Name)
    }
    $flags = @('test','--profile','test','--locked','--offline','-j','1','--no-run',
        '--config','profile.test.package.yilian-backend.codegen-units=512',
        '--message-format=json-render-diagnostics') + $target
    Write-Host "Compiling $Name (one Cargo job)"
    $output = Invoke-OfflineProcess (Get-Command cargo.exe).Source $flags "$Name-build" -Compile
    foreach ($line in $output -split '\r?\n') {
        if (!$line.Contains('"compiler-artifact"') -or !$line.Contains($Name)) { continue }
        $row = $line | ConvertFrom-Json
        if ($row.target.name -eq $Name -and $row.profile.test -and $row.executable) {
            return (Resolve-Path -LiteralPath $row.executable).Path
        }
    }
    throw "Cargo produced no test executable for $Name."
}

function Invoke-OfflineSuite([string]$Name) {
    $program = Get-OfflineTestBinary $Name
    $suite = [ordered]@{ name=$Name; binary_sha256=(Get-FileHash -LiteralPath $program -Algorithm SHA256).Hash; selected=@(); excluded=@(); missing=@(); failed=@(); passed=0 }
    $report.suites += $suite
    $listing = Invoke-OfflineProcess $program @('--list','--format=terse') "$Name-list"
    foreach ($line in $listing -split '\r?\n') {
        if ($line -notmatch '^(.+): test$') { continue }
        $test = $Matches[1]
        if ($Name -eq 'yilian_backend' -and $test -notmatch '^(agent::engine::|agent::state::tool_protocol::|api::chat::|interaction::chat_understanding::|modules::settings::application::basic_services::|software::tests::|tools::(basic_services|schedule_todo|software)::tests::)') { continue }
        if ($test -match '(^|::)(live_|online_|paid_)|(_live|_online|_paid)(::|$)' -and
            !($Name -eq 'yilian_backend' -and $requiredNames -ccontains $test)) {
            $suite.excluded += $test
            continue
        }
        if ($test -notmatch '^[\w:]+$') { throw "Unexpected Rust test name $test" }
        $suite.selected += $test
    }
    if (!$suite.selected.Count) { throw "No offline tests discovered in $Name." }
    $expected = switch ($Name) {
        'architecture_boundaries' { 'domain_layers_do_not_import_transport'; 'v1_does_not_reach_into_v2'; 'no_new_files_above_the_line_budget'; 'no_removed_facade_paths'; 'cross_module_globs_are_allowlisted' }
        'yilian_backend' {
            if (@($requiredNames | Sort-Object -Unique).Count -lt 318) { throw 'Incomplete offline regression baseline.' }
            $requiredNames
        }
        'chat_composition_offline' { 'image_then_memory_offline'; 'failed_vision_cannot_create_a_memory' }
        'chat_dynamic_offline' { 'late_read_and_new_delivery_can_be_planned_without_replaying_the_first_read' }
        'chat_vision_offline' { 'truncated_vision_retries_before_memory'; 'repeated_truncation_cannot_reach_memory'; 'normal_stop_with_a_missing_goal_requires_reinspection' }
    }
    foreach ($required in $expected) {
        if ($suite.selected -cnotcontains $required) {
            $suite.missing += $required
            $report.missing++
        }
    }
    if ($suite.missing.Count) { throw "Missing required tests: $($suite.missing -join ', ')" }
    if ($Name -eq 'yilian_backend') {
        foreach ($prefix in $baseline.Keys) {
            $count = @($suite.selected | Where-Object { $_.StartsWith($prefix) }).Count
            if ($count -lt $baseline[$prefix]) { throw "Coverage below baseline for $prefix ($count of $($baseline[$prefix]))" }
        }
    }
    Write-Host "Running $($suite.selected.Count) offline tests in $Name"
    # Keep exact test names below the Windows command-line length limit.
    for ($start=0; $start -lt $suite.selected.Count; $start+=100) {
        $last = [Math]::Min($start+99, $suite.selected.Count-1)
        $chunk = @($suite.selected[$start..$last])
        $flags = @('--exact','--format=pretty','--color=never','--test-threads=1') + $chunk
        $part = "$Name-$start"
        $failure = $null
        try { $output = Invoke-OfflineProcess $program $flags $part }
        catch {
            $failure = $_
            $output = [IO.File]::ReadAllText((Join-Path $reportDir "$part.log"), $utf8)
        }
        $seen = @{}
        foreach ($line in $output -split '\r?\n') {
            if ($line -match '^test (.+) \.\.\. (ok|FAILED|ignored)') {
                $test = $Matches[1]
                if ($seen.ContainsKey($test) -or $chunk -cnotcontains $test) { throw "Unexpected or duplicate result $test" }
                $seen[$test] = $true
                if ($Matches[2] -eq 'ok') { $suite.passed++; $report.passed++ }
                else { $suite.failed += $test; $report.failed++ }
            }
        }
        foreach ($test in $chunk) {
            if (!$seen.ContainsKey($test)) { $suite.missing += $test; $report.missing++ }
        }
        if ($failure) { throw $failure }
        if ($suite.failed.Count -or $suite.missing.Count) { throw "Failed, ignored or missing tests in $part." }
    }
}

try {
    Invoke-OfflineSuite 'architecture_boundaries'
    if ($report.library) { Invoke-OfflineSuite 'yilian_backend' }
    if ($report.integrations) {
        $fixtures = @(Get-ChildItem -LiteralPath (Join-Path $backend 'tests') -Filter 'chat_*_offline.rs' -File | Sort-Object Name | ForEach-Object { $_.BaseName })
        foreach ($required in 'chat_composition_offline','chat_dynamic_offline','chat_vision_offline') {
            if ($fixtures -notcontains $required) { throw "Missing required fixture $required" }
        }
        foreach ($fixture in $fixtures) { Invoke-OfflineSuite $fixture }
    }
    $report.status = 'passed'
    Write-Host "Passed $($report.passed) offline tests."
} catch {
    $report.status = 'failed'
    $report.error = $_.Exception.Message
    throw
} finally {
    $report.finished_utc = [DateTime]::UtcNow.ToString('o')
    $summary = Join-Path $reportDir 'summary.json'
    [IO.File]::WriteAllText($summary, ($report | ConvertTo-Json -Depth 8), $utf8)
    Write-Host "Offline regression summary $summary"
}
