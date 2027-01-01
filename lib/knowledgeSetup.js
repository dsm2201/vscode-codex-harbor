"use strict";
const path=require("node:path"),fs=require("node:fs");
const {OfficeError}=require("./office");
const {safeFile}=require("./skillRoutes");
const {rel}=require("./knowledgeVault");
const map=require("./knowledgeMap");

async function configure(vscode,office,p,valid){
    const vault=office.vault;
    const ask=async(title,detail,action)=>await vscode.window.showWarningMessage(title,{modal:true,detail},action)===action;
    const status=()=>{
        const s=vault.status(true);
        if(s.path&&s.enabled)s.animated=map.pluginEnabled(s.path);
        return s;
    };
    try{
        office.guard(valid);
        if(p.op==="clearDialog"){
            const ok=await ask("Очистить диалог с Harbor?","Записи диалога оркестратора этого профиля будут удалены с этого компьютера. Поручения и чаты специалистов сохранятся.","Очистить");
            office.guard(valid);
            return ok?office.advisor.clear(p.revision):{};
        }
        if(p.op==="vaultCreate"){
            const folders=await vscode.window.showOpenDialog({canSelectFiles:false,canSelectFolders:true,canSelectMany:false,
                title:"Где создать отдельное хранилище Harbor?",openLabel:"Выбрать родительскую папку"});
            office.guard(valid);
            if(!folders?.length)return status();
            if(folders[0].scheme!=="file")throw Error("path");
            const dest=path.join(folders[0].fsPath,"Harbor Knowledge");
            const ok=await ask("Создать базу знаний Harbor?",dest+"\n\nТолько отмеченные проверенные решения и связи будут записаны в Markdown. Файлы доступны пользователю Windows и доверенным устройствам Harbor. Выберите локальную папку вне облачных дисков, проектов и других хранилищ.","Создать");
            office.guard(valid);
            if(ok)vault.enable(dest,p.topics);
        }else if(p.op==="vaultSettings"){
            const c=vault.config();
            if(!c)throw Error("missing");
            if(p.visual===true&&!c.visual){
                const show=await ask("Показывать поиск в Obsidian на этом компьютере?",
                    "Поиск с доверенного телефона тоже сможет вывести карту на экран. Названия заметок будут видны тем, кто находится у компьютера. Текст запроса на карту не записывается.","Показывать");
                office.guard(valid);
                if(!show)return status();
            }
            vault.change(p);
        }else if(p.op==="vaultRefresh")vault.refresh(true);
        else if(p.op==="vaultMap"){
            const ok=await ask("Установить анимированную карту в это хранилище?",
                "Harbor добавит локальный модуль в папку плагинов этого хранилища. Включить его нужно вручную в Obsidian. Без модуля доступна обычная доска Canvas.","Добавить модуль");
            office.guard(valid);
            if(ok)map.install(vault);
            return {...status(),installed:ok};
        }else{
            const c=vault.config();
            vault.verify(c);
            if(p.op==="vaultReveal")await vscode.commands.executeCommand("revealFileInOS",vscode.Uri.file(path.join(c.path,"harbor.md")));
            if(p.op==="vaultOpen"){
                const note=vault.refresh()?.rows.find(row=>row.id===(p.id||"harbor"));
                if(!note)throw Error("note");
                const file=path.join(c.path,rel(note));
                if(!safeFile(file,1024*1024))throw Error("unsafe");
                office.guard(valid);
                const opened=await vscode.env.openExternal(vscode.Uri.parse("obsidian://open?path="+encodeURIComponent(file)));
                if(!opened)throw new OfficeError("Сначала откройте созданную папку как хранилище в Obsidian.");
            }
        }
        return status();
    }catch(e){
        if(e instanceof OfficeError)throw e;
        throw new OfficeError(p.op==="vaultCreate"?"Нужна новая пустая папка Harbor Knowledge вне проекта и других хранилищ. Проверьте права на запись.":
            "Проверьте доступность хранилища, локальные изменения и список доверенных источников. Чужие файлы не заменены.");
    }
}
module.exports={configure};
