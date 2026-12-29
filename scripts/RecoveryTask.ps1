# Personal Windows task for the approved source folders in Recovery\projects.json.
[CmdletBinding()]
param([switch]$Uninstall)
$ErrorActionPreference='Stop'
$name='Codex Handoff - Private snapshots'
$path=Join-Path $env:LOCALAPPDATA 'CodexHandoff\Recovery'
$runner=Join-Path $path 'runner'
$tag='Codex Handoff 0.11 private recovery (user session, no elevation)'
$current=Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
if($current -and $current.Description -ne $tag){throw 'Unexpected task with this name'}
if($Uninstall){
    if($current){Unregister-ScheduledTask -TaskName $name -Confirm:$false}
    return
}
if(!(Test-Path -LiteralPath (Join-Path $path 'projects.json'))){throw 'No approved projects'}
$node=Join-Path $env:ProgramFiles 'nodejs\node.exe'
if(!(Test-Path -LiteralPath $node)){throw 'Node.js required'}
New-Item -ItemType Directory -Force -Path $runner|Out-Null
foreach($file in @('githubPace.js','snapshots.js','replicas.js','model.js')){
    Copy-Item -LiteralPath (Join-Path (Split-Path -Parent $PSScriptRoot) "lib\$file") -Destination (Join-Path $runner $file)
}
$action=New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') -Argument '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -Command "& (Join-Path $env:ProgramFiles ''nodejs\node.exe'') .\snapshots.js; exit $LASTEXITCODE"' -WorkingDirectory $runner
$trigger=New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(5) -RepetitionInterval (New-TimeSpan -Minutes 5)
$user=[System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal=New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings=New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 4) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $name -Description $tag -Principal $principal -Action $action -Trigger $trigger -Settings $settings -Force|Out-Null
Start-ScheduledTask -TaskName $name
Get-ScheduledTask -TaskName $name | Select-Object TaskName,State
