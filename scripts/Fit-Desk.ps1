param([Parameter(Mandatory)][ValidatePattern('^[a-zA-Z0-9._-]{1,63}$')]$Client,[int]$X,[int]$Y,[int]$Width,[int]$Height,[ValidatePattern('^[0-9a-f]{32}\z')][string]$LaunchId)
$ErrorActionPreference='Stop'
$exe=Join-Path $PSScriptRoot 'DeskFit.exe'
if(!(Test-Path -LiteralPath $exe)){exit 40}
$task='Handoff - Fit Desk '+[guid]::NewGuid().ToString('N')
$principal=New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
$action=New-ScheduledTaskAction -Execute $exe -Argument "--fit $Client $X $Y $Width $Height $LaunchId" -WorkingDirectory $PSScriptRoot
$settings=New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $task -Principal $principal -Action $action -Settings $settings|Out-Null
$code=41
try{
 Start-ScheduledTask -TaskName $task
 for($i=0;$i -lt 100;$i++){
  Start-Sleep -Milliseconds 300
  $info=Get-ScheduledTaskInfo -TaskName $task
  if($info.LastRunTime.Year -gt 2000 -and $info.LastTaskResult -notin 267009,267011 -and (Get-ScheduledTask -TaskName $task).State -ne 'Running'){
   $code=$info.LastTaskResult
   break
  }
 }
}finally{Unregister-ScheduledTask -TaskName $task -Confirm:$false}
exit $code
