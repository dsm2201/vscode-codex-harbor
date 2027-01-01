"use strict";
const {ps,ps64,exec}=require("./transport");

// Fixed local speech only. No user text, temp files, network or audio device.
const script=`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Speech
$s=[System.Speech.Synthesis.SpeechSynthesizer]::new()
$stream=[IO.MemoryStream]::new()
try {
    $voice=$s.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -eq 'ru-RU' } | Select-Object -First 1
    if (!$voice) { throw 'Russian voice unavailable' }
    $s.SelectVoice($voice.VoiceInfo.Name)
    $s.Rate=1
    $s.SetOutputToWaveStream($stream)
    $s.Speak('Привет! Я Харбор, твой помощник и координатор специалистов. Чем могу помочь?')
    $s.SetOutputToNull()
    [Console]::Write([Convert]::ToBase64String($stream.ToArray()))
} finally {
    $s.Dispose()
    $stream.Dispose()
}`;

let cached,retryAt=0;
function welcomeAudio(){
    if(process.platform!=="win32"||Date.now()<retryAt)return Promise.resolve(null);
    if(!cached)cached=exec(ps,["-NoProfile","-NonInteractive","-EncodedCommand",ps64(script)],8000)
        .then(wav=>{
            if(!wav.startsWith("UklGR")||wav.length<100000||wav.length>900000)throw Error("Invalid greeting");
            return wav;
        }).catch(()=>{cached=null;retryAt=Date.now()+60000;return null;});
    return cached;
}
module.exports={welcomeAudio};
