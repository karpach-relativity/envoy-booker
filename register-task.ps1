# Registers a Windows Task Scheduler task that runs book.mjs on the days your office days open.
# The run days are worked out from config.json + config.local.json: each of "bookDays" minus
# "daysAhead" (Wed/Thu with daysAhead 41 -> runs Thu/Fri).
# Re-run this script after you move the folder or change bookDays/daysAhead.
#
#   .\register-task.ps1                          # run days from config.json, at 00:05
#   .\register-task.ps1 -At 06:30                # different time
#   .\register-task.ps1 -Days Tuesday,Wednesday  # override the run days
#   .\register-task.ps1 -Remove                  # delete the task
param(
    [string]$At = '00:05',
    [string[]]$Days,
    [string]$TaskName = 'Envoy desk booker',
    [switch]$Remove
)
$ErrorActionPreference = 'Stop'

if ($Remove) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Host "Removed task '$TaskName'."
    return
}

# Shared settings, overridden by your own config.local.json (desk, and optionally bookDays etc.).
$cfg = Get-Content (Join-Path $PSScriptRoot 'config.json') -Raw | ConvertFrom-Json
$localPath = Join-Path $PSScriptRoot 'config.local.json'
$local = if (Test-Path $localPath) { Get-Content $localPath -Raw | ConvertFrom-Json }
if (-not $local -or -not $local.desk) {
    throw 'No desk is set up yet, so the scheduled run would fail. Run "npm run setup" first.'
}
foreach ($p in $local.PSObject.Properties) {
    $cfg | Add-Member -NotePropertyName $p.Name -NotePropertyValue $p.Value -Force
}

if (-not $Days) {
    $abbr = 'Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'
    $Days = foreach ($d in $cfg.bookDays) {
        $i = [array]::IndexOf($abbr, $d)
        if ($i -lt 0) { throw "Unknown day '$d' in bookDays (use Sun, Mon, Tue, Wed, Thu, Fri, Sat)" }
        [string][System.DayOfWeek]((($i - $cfg.daysAhead) % 7 + 7) % 7)
    }
    Write-Host "Booking $($cfg.bookDays -join '/') $($cfg.daysAhead) days ahead -> runs on $($Days -join ', ')"
}

$node = (Get-Command node).Source
$action = New-ScheduledTaskAction -Execute $node -Argument 'book.mjs' -WorkingDirectory $PSScriptRoot
$trigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek $Days -At $At
# WakeToRun: wake the PC from sleep (needs to be plugged in / allowed by power settings).
# StartWhenAvailable: if the PC was off at that time, run as soon as it is back.
# A run that hits a problem keeps a window open until you answer it, so it may run for days.
# The time limit is just a backstop; StopExisting means the next run replaces an unanswered one
# (and its catch-up covers the days the old one was waiting on).
$settings = New-ScheduledTaskSettingsSet -WakeToRun -StartWhenAvailable `
    -ExecutionTimeLimit (New-TimeSpan -Days 7) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
# The cmdlet's enum has no StopExisting, but Task Scheduler does (value 3); set it directly.
$settings.CimInstanceProperties.Item('MultipleInstances').Value = 3
# Runs as you, only while you are signed in to Windows (locked is fine); no password stored.
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings `
    -Principal $principal -Description 'Books the newly opened Envoy day (see README.md).' -Force | Out-Null

Write-Host "Registered '$TaskName': $($Days -join ', ') at $At, running $node book.mjs in $PSScriptRoot"
Write-Host "Test it now with: Start-ScheduledTask -TaskName '$TaskName'"
