param(
    [Parameter(Mandatory)][string]$Python,
    [Parameter(Mandatory)][string]$Workbook,
    [Parameter(Mandatory)][string]$OutputDirectory
)
$ErrorActionPreference = 'Stop'
$pythonPath = (Resolve-Path -LiteralPath $Python).Path
$workbookPath = (Resolve-Path -LiteralPath $Workbook).Path
$outputPath = (Resolve-Path -LiteralPath $OutputDirectory).Path
$script = Join-Path $PSScriptRoot 'unsent.py'
$db = Join-Path $env:LOCALAPPDATA 'SearchBlogers\Workspace\queues.sqlite'
$state = Join-Path $env:LOCALAPPDATA 'SearchBlogers\Reports\unsent.sqlite'
$argument = '-X utf8 -B "{0}" --db "{1}" --workbook "{2}" --output "{3}" --state "{4}"' -f $script, $db, $workbookPath, $outputPath, $state
$action = New-ScheduledTaskAction -Execute $pythonPath -Argument $argument -WorkingDirectory $PSScriptRoot
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$name = 'SearchBlogers-UnsentPDF'
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Description 'Сохраняет PDF неотправленных контактов после завершения очереди рабочей CRM.' -ErrorAction Stop | Out-Null
Start-ScheduledTask -TaskName $name
