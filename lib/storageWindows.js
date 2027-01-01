"use strict";

// This factory also runs under plain node on an approved SSH peer. The PowerShell
// programs are constant. All filenames cross the boundary as data on stdin.
function windowsStorage() {
    const fs=require("node:fs"),path=require("node:path"),{execFileSync}=require("node:child_process");
    const bin=path.join(process.env.SystemRoot,"System32");
    function run(script,data){
        const code=[
            "$ErrorActionPreference='Stop'",
            "$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd())) | ConvertFrom-Json",
            "$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User",
            script.join("\n")
        ].join("\n");
        const out=execFileSync(path.join(bin,"WindowsPowerShell","v1.0","powershell.exe"),
            ["-NoLogo","-NoProfile","-NonInteractive","-EncodedCommand",Buffer.from(code,"utf16le").toString("base64")],
            {input:Buffer.from(JSON.stringify(data)).toString("base64"),windowsHide:true,timeout:45000,
                encoding:"utf8",stdio:["pipe","pipe","pipe"],maxBuffer:8*1024*1024});
        return JSON.parse(out.trim());
    }
    function volumes(){
        return run([
            "$map=@{}; try { Get-Partition -ErrorAction Stop | Where-Object DriveLetter | ForEach-Object { $map[([string]$_.DriveLetter + ':')]=$_.DiskNumber } } catch {}",
            "$d=@(Get-CimInstance Win32_Volume -Filter 'DriveType=3' | Where-Object { $_.DriveLetter -and $_.Capacity } | ForEach-Object {",
            "  @{ drive=$_.DriveLetter; physical=$map[$_.DriveLetter]; ntfs=($_.FileSystem -eq 'NTFS'); cluster=$_.BlockSize; serial=[string]$_.SerialNumber; total=$_.Capacity; free=$_.FreeSpace }",
            "})",
            "@{sid=$sid.Value; drives=$d} | ConvertTo-Json -Compress -Depth 4"
        ],{});
    }
    function protect(dir,create){
        // Never put a backup in an existing public folder or change anyone's ACL.
        return run([
            "if($p.create -and !(Test-Path -LiteralPath $p.dir)){",
            "  $acl=New-Object System.Security.AccessControl.DirectorySecurity",
            "  $acl.SetOwner($sid); $acl.SetAccessRuleProtection($true,$false)",
            "  foreach($id in @($sid,[Security.Principal.SecurityIdentifier]'S-1-5-18')){",
            "    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($id,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))",
            "  }",
            "  [void][IO.Directory]::CreateDirectory($p.dir,$acl)",
            "}",
            "$item=Get-Item -LiteralPath $p.dir -Force",
            "if(!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Invalid directory'}",
            "$acl=$item.GetAccessControl(); $rules=$acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])",
            "$foreign=@($rules | Where-Object {$_.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')})",
            "$owner=@($rules | Where-Object {$_.IdentityReference.Value -eq $sid.Value -and $_.AccessControlType -eq 'Allow' -and [int]$_.InheritanceFlags -eq 3 -and [int]$_.PropagationFlags -eq 0})",
            "($acl.AreAccessRulesProtected -and $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -eq $sid.Value -and !$foreign.Count -and $owner.Count -gt 0) | ConvertTo-Json"
        ],{dir,create});
    }
    function allocation(files){
        if(!files.length)return [];
        return run([
            "Add-Type -Name Allocation -Namespace Harbor -MemberDefinition '[System.Runtime.InteropServices.DllImport(\"kernel32.dll\", CharSet=System.Runtime.InteropServices.CharSet.Unicode, SetLastError=true)] public static extern uint GetCompressedFileSizeW(string path, out uint high);'",
            "$rows=@(foreach($name in $p.files){",
            "  $item=Get-Item -LiteralPath $name -Force; $bits=[int]$item.Attributes",
            "  $busy=$false; try{$handle=[IO.File]::Open($name,'Open','Read','None'); $handle.Dispose()}catch{$busy=$true}",
            "  [uint32]$hi=0; $lo=[Harbor.Allocation]::GetCompressedFileSizeW($name,[ref]$hi)",
            "  if($lo -eq [uint32]::MaxValue -and [Runtime.InteropServices.Marshal]::GetLastWin32Error()){throw 'Allocation'}",
            "  @{bytes=([uint64]$hi*4294967296+$lo); compressed=[bool]($bits -band 2048); unsafe=($busy -or [bool]($bits -band (1+512+1024+4096+16384)))}",
            "})",
            "ConvertTo-Json -InputObject $rows -Compress"
        ],{files});
    }
    function compress(file,on){
        execFileSync(path.join(bin,"compact.exe"),[on?"/C":"/U","/A","/Q",file],
            {windowsHide:true,timeout:1800000,stdio:"pipe"});
    }
    function writers(){
        // Conservative even for a second Windows session. Never stop a process.
        return run([
            "$apps=@(Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object {",
            "  $_.Name -match '^(Code( - Insiders)?|codex(-.+)?|HarborTray|Codex Desktop|HandoffDesktop)\\.exe$' -or",
            "  ($_.Name -eq 'node.exe' -and ($_.CommandLine -match '(deskHost|app-server|standalone|codex-account-profiles|codex-handoff|codex-harbor)' -or !$_.CommandLine))",
            "})",
            "@{ count=$apps.Count; editor=[bool]($apps.Name -match '^Code( - Insiders)?\\.exe$'); codex=[bool]($apps.Name -match '^codex');",
            "   clients=@($apps | Where-Object Name -eq 'HandoffDesktop.exe').Count; tray=[bool]($apps.Name -match '^HarborTray') } | ConvertTo-Json -Compress"
        ],{});
    }
    function space(root){
        const d=fs.statfsSync(root);
        return {total:d.blocks*d.bsize,free:d.bavail*d.bsize};
    }
    return {volumes,protect,allocation,compress,writers,idle:()=>writers().count===0,space};
}
module.exports={windowsStorage};
