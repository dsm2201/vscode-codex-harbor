'use strict';
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {alias,check}=require('./store');

// Some Windows OpenSSH clients block on Node's named pipes, including on EOF.
// Use OS file descriptors for all three streams. Only local scratch files are used.
function runNode(peer, input, timeout=25000) {
  alias(peer);
  const bin=process.platform==='win32' ? path.join(process.env.SystemRoot,'System32','OpenSSH','ssh.exe') : 'ssh';
  const args=['-T','-o','BatchMode=yes','-o','ConnectTimeout=5','-o','ConnectionAttempts=1',
    '-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes','-o','ForwardAgent=no',
    '-o','PermitLocalCommand=no','-o','ForwardX11=no',peer,'node -'];
  return exchange(bin,args,input,peer,timeout);
}
async function exchange(bin,args,input,peer,timeout){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'share-codex-io-'));
  const [send,out,err]=['input','output','errors'].map(f=>path.join(dir,f));
  const fds=[];
  try {
    fs.writeFileSync(send,input,{flag:'wx',mode:0o600});
    fds.push(fs.openSync(send,'r'));
    fds.push(fs.openSync(out,'wx',0o600));
    fds.push(fs.openSync(err,'wx',0o600));
    const code=await new Promise((resolve,reject)=>{
      const child=spawn(bin,args,{stdio:fds,windowsHide:true,shell:false,timeout});
      child.once('error',reject);child.once('close',resolve);
    });
    if(code!==0){
      const error=fs.statSync(err).size<=64000 ? fs.readFileSync(err,'utf8') : '';
      throw Error(code===null||/timed out|unreachable/i.test(error)?'Нет связи по SSH или превышено время ответа':
        /host key/i.test(error)?'Проверьте ключ сервера SSH':/denied/i.test(error)?'Нет доступа по SSH':
        'Ошибка SSH или Node.js на '+peer+' ('+code+')');
    }
    check(fs.statSync(out).size<=16*1024*1024,'Ответ SSH превышает 16 МБ');
    return fs.readFileSync(out,'utf8');
  } finally {
    for(const fd of fds) fs.closeSync(fd);
    for(const file of [send,out,err])if(fs.existsSync(file))fs.unlinkSync(file);
    fs.rmdirSync(dir);
  }
}
module.exports={runNode,exchange};
