param([string]$Peers, [string]$Machine=$env:COMPUTERNAME, [switch]$Launch)
$ErrorActionPreference='Stop'
 if(!$Peers){$Peers=(Get-Content -LiteralPath (Join-Path $env:LOCALAPPDATA 'CodexHandoff\WindowDock\peers.txt')) -join ','}
 $names=@($Peers -split ',')
 if($names.Count -ne 2 -or $names[0] -eq $names[1] -or $names -contains 'localhost' -or @($names|Where-Object {$_ -notmatch '^[A-Za-z0-9][A-Za-z0-9_-]{0,23}$'}).Count){throw 'Use two distinct RDP names in -Peers pc-a,pc-b.'}
$d=Join-Path $env:LOCALAPPDATA 'CodexHandoff\WindowDock'
$script=Join-Path $PSScriptRoot 'Start-WindowDock.ps1'
& $script -Peers $Peers -CheckOnly
New-Item $d -ItemType Directory -Force|Out-Null
$exe=Join-Path $d 'WindowDock.exe'
$source=Join-Path $PSScriptRoot '..\assets\WindowDock.exe'
if(!(Get-Process WindowDock -ErrorAction SilentlyContinue|Where-Object Path -eq $exe)){
 Copy-Item -LiteralPath $source -Destination $exe
 if(Test-Path "$d\WindowDock.next"){Remove-Item -LiteralPath "$d\WindowDock.next"}
}elseif((Get-FileHash $source).Hash -ne (Get-FileHash $exe).Hash){
 Copy-Item -LiteralPath $source -Destination "$d\WindowDock.next"
}
Copy-Item -LiteralPath $source -Destination "$d\DeskFit.exe"
Copy-Item -LiteralPath "$PSScriptRoot\Fit-Desk.ps1" -Destination $d
Set-Content "$d\peers.txt" $names -Encoding ASCII
Copy-Item -LiteralPath $script -Destination $d
$title='VS Code + '+($names -join ' + ')
$link=Join-Path ([Environment]::GetFolderPath('Desktop')) ("Handoff — "+$title+".lnk")
$s=(New-Object -ComObject WScript.Shell).CreateShortcut($link)
$s.TargetPath=Join-Path $env:windir 'System32\WindowsPowerShell\v1.0\powershell.exe'
$s.Arguments='-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -File "'+$d+'\Start-WindowDock.ps1" -Peers '+$Peers
$s.WorkingDirectory=$d
$s.IconLocation="$env:windir\system32\mstsc.exe,0"
$s.Description=$title
$s.Save()
if($Launch){& "$d\Start-WindowDock.ps1" -Peers $Peers}
