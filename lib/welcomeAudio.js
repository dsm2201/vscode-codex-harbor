"use strict";
const fs=require("node:fs");
const path=require("node:path");

// Fixed Realtime recording. Never synthesize caller input or open an audio device.
let cached;
function welcomeAudio(){
    return cached??=fs.readFileSync(path.join(__dirname,"welcome.wav"),"base64");
}
module.exports={welcomeAudio};
