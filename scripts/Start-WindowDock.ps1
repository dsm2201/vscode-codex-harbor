param([string]$Peers, [string]$Machine=$env:COMPUTERNAME, [switch]$CheckOnly)
$ErrorActionPreference='Stop'
try{
 if(!$Peers){$Peers=(Get-Content -LiteralPath (Join-Path $env:LOCALAPPDATA 'CodexHandoff\WindowDock\peers.txt')) -join ','}
 $names=@($Peers -split ',')
 if($names.Count -ne 2 -or $names[0] -eq $names[1] -or $names -contains 'localhost' -or @($names|Where-Object {$_ -notmatch '^[A-Za-z0-9][A-Za-z0-9_-]{0,23}$'}).Count){throw 'Use two distinct RDP names in -Peers pc-a,pc-b.'}
 $session=(Get-Process -Id $PID).SessionId
 if(!$CheckOnly -and @(Get-Process HybridDesk,LayoutPreview,DeskWindows -ErrorAction SilentlyContinue|Where-Object SessionId -eq $session).Count){throw 'Закройте предыдущую панель перед запуском связки Codex Harbor.'}
 $running=@(Get-Process WindowDock -ErrorAction SilentlyContinue|Where-Object SessionId -eq $session).Count -gt 0
 if(!$CheckOnly -and !$running -and (Test-Path "$PSScriptRoot\WindowDock.next")){
  Move-Item -LiteralPath "$PSScriptRoot\WindowDock.next" -Destination "$PSScriptRoot\WindowDock.exe" -Force
 }
 $desktop=[Environment]::GetFolderPath('Desktop')
 $windows=@(Get-Process Code -ErrorAction SilentlyContinue|Where-Object {$_.SessionId -eq $session -and ($_.MainWindowTitle -like 'Handoff Desk*' -or $_.MainWindowTitle -like 'Codex Harbor ·*')})
 if(!$CheckOnly -and $windows.Count -gt 1){throw 'Открыто несколько окон Codex Harbor. Оставьте одно.'}
 if(!$CheckOnly){
  $launch=[guid]::NewGuid().ToString('N')
  Set-Content -LiteralPath "$PSScriptRoot\show-chats.id" -Value $launch -Encoding ASCII
  Add-Type -AssemblyName System.Windows.Forms
  $guest=[System.Windows.Forms.SystemInformation]::TerminalServerSession
  if(!$guest){Set-Content -LiteralPath "$PSScriptRoot\launch.id" -Value $launch -Encoding ASCII}
  if($running){return}
 }
 $editor=0
 if(!$CheckOnly -and $windows.Count){$editor=$windows[0].Id}else{
  $app=Join-Path $env:LOCALAPPDATA 'Programs\Microsoft VS Code\Code.exe'
  $workspace=Join-Path $env:APPDATA 'Code\User\globalStorage\dsm2201.codex-handoff\Handoff Desk.code-workspace'
  if(!(Test-Path $workspace)){throw 'Не найдено рабочее пространство Codex Harbor.'}
  if(!(Test-Path $app)){$app=Join-Path $env:ProgramFiles 'Microsoft VS Code\Code.exe'}
  if(!(Test-Path $app)){throw 'Не найден VS Code.'}
  if(!$CheckOnly){
   if((Get-Item -LiteralPath $workspace).Length -eq 599 -and (Test-Path -LiteralPath "$PSScriptRoot\DeskFit.exe")){
    Start-Process -FilePath "$PSScriptRoot\DeskFit.exe" -ArgumentList '--prepare-title' -WindowStyle Hidden -Wait
   }
   Start-Process $app -ArgumentList ('--new-window "'+$workspace+'"')
  }
 }
 if(!$CheckOnly -and $guest){return}
 $ids=@($editor)
 $clients=Get-CimInstance Win32_Process -Filter "name='mstsc.exe'"|Where-Object SessionId -eq $session
 Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public class DockDisplay { [DllImport("user32.dll")] public static extern int GetSystemMetrics(int n); [DllImport("user32.dll")] public static extern System.IntPtr SetThreadDpiAwarenessContext(System.IntPtr v); }'
 $old=[DockDisplay]::SetThreadDpiAwarenessContext([IntPtr](-4))
 try{$width=[DockDisplay]::GetSystemMetrics(0);$height=[DockDisplay]::GetSystemMetrics(1)}finally{[void][DockDisplay]::SetThreadDpiAwarenessContext($old)}
 if(!$CheckOnly -and ($width -lt 800 -or $height -lt 600)){throw 'Проверьте разрешение экрана.'}
 foreach($name in $names){
  $src=Join-Path $desktop "RDP\$name.rdp"
  $local=Join-Path $PSScriptRoot "$name.rdp"
  $lines=Get-Content -LiteralPath $src
  $ip=(@($lines|Where-Object {$_ -match '^full address:s:'}) -join '') -replace '^full address:s:',''
  $mesh=Get-Content "$HOME\.ssh\codex_mesh_config"
  $peer='';$aliases=@()
  foreach($line in $mesh){
   if($line -match '^Host (\S+)'){$peer=$matches[1]}
   if(($peer -match '^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$') -and ($peer -eq $name -or $peer -like "*-$name") -and $line -match '^\s*HostName\s+(\S+)\s*$' -and $matches[1] -eq $ip){$aliases+=$peer}
  }
  if($aliases.Count -ne 1 -or $ip -notmatch '^100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.\d+\.\d+$'){throw "Проверьте адрес $name в файле RDP."}
  if(!$CheckOnly){Set-Content -LiteralPath (Join-Path $PSScriptRoot "ssh-$name.txt") -Encoding ASCII -Value $aliases[0]}
  $existing=@($clients|Where-Object {$_.CommandLine -and ($_.CommandLine.Contains($src) -or $_.CommandLine.Contains($local))})
  if($existing.Count -gt 1){throw "Открыто несколько подключений $name."}
  if(!$CheckOnly -and $existing.Count){$ids+=$existing[0].ProcessId;continue}
  $data=@($lines|Where-Object {$_ -match '^(full address|username|displayconnectionbar|pinconnectionbar|keyboardhook|redirectclipboard|authentication level|enablecredsspsupport|prompt for credentials|gatewayusagemethod|autoreconnection enabled):'})
  if($data -contains 'authentication level:i:0'){throw "Проверьте параметры проверки сервера $name."}
  $data+=@('screen mode id:i:1',"desktopwidth:i:$width","desktopheight:i:$height",'smart sizing:i:0','dynamic resolution:i:0','use multimon:i:0','drivestoredirect:s:','redirectprinters:i:0')
  if($CheckOnly){Write-Output "$Machine -> $name OK";continue}
  Set-Content -LiteralPath $local -Value $data -Encoding Unicode
  $proc=Start-Process "$env:windir\System32\mstsc.exe" -ArgumentList ('"'+$local+'"') -PassThru
  $ids+=$proc.Id
 }
 if($CheckOnly){return}
 Start-Process "$PSScriptRoot\WindowDock.exe" -ArgumentList ($ids -join ' ') -WindowStyle Hidden
}catch{if($CheckOnly){throw};Add-Type -AssemblyName System.Windows.Forms;[void][System.Windows.Forms.MessageBox]::Show($_.Exception.Message,'Codex Harbor');exit 1}
