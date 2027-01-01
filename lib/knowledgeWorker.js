"use strict";
const {workerData,parentPort}=require("node:worker_threads");
const path=require("node:path");
const {KnowledgeVault}=require("./knowledgeVault");
const {load}=require("./model");
if(parentPort){
    const {dir,id}=workerData;
    const vault=new KnowledgeVault(dir,()=>load(path.join(dir,"roles.json"),[]));
    try{
        const c=vault.config();
        const result=c?.enabled&&c.id===id&&vault.refresh(false,55000);
        parentPort.postMessage(!!result&&!result.offline);
    }catch{parentPort.postMessage(false);}
    finally{vault.close();}
}
