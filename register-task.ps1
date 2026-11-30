# Registers a Windows Task Scheduler task that runs book.mjs on the days your office days open.
# The run days are worked out from config.json: each of "bookDays" minus "daysAhead"
# (Wed/Thu with daysAhead 42 -> runs Wed/Thu; with 41 -> runs Thu/Fri).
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

if (-not $Days) {
    $cfg = Get-Content (Join-Path $PSScriptRoot 'config.json') -Raw | ConvertFrom-Json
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
$settings = New-ScheduledTaskSettingsSet -WakeToRun -StartWhenAvailable `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 15) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
# Runs as you, only while you are signed in to Windows (locked is fine); no password stored.
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings `
    -Principal $principal -Description 'Books the newly opened Envoy day (see README.md).' -Force | Out-Null

Write-Host "Registered '$TaskName': $($Days -join ', ') at $At, running $node book.mjs in $PSScriptRoot"
Write-Host "Test it now with: Start-ScheduledTask -TaskName '$TaskName'"
