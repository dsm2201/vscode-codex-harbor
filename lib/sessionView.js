"use strict";

const colors={good:"testing.iconPassed",warn:"list.warningForeground",bad:"errorForeground",muted:"descriptionForeground"};
const states=new Map([
    ["ready",["good","device-desktop","Доступен","Windows разблокирована, рабочий стол открыт."]],
    ["locked",["warn","lock","Заблокирован","Команды могут продолжаться. Для кликов и снимков экрана разблокируй Windows."]],
    ["disconnectedLocked",["warn","lock","Сеанс отключён и заблокирован","Вернись в тот же сеанс Windows и разблокируй его перед графическими тестами."]],
    ["disconnected",["warn","debug-disconnect","Сеанс отключён","Для графических тестов подключись к прежнему сеансу. Выполнять выход не нужно."]],
    ["signedOut",["bad","sign-out","Нет входа","Войди в Windows под своим обычным пользователем."]],
    ["offline",["bad","plug","Нет связи","Проверь питание ПК, сеть и SSH. Handoff повторит проверку автоматически."]],
    ["access",["bad","shield","Ошибка доступа","Проверь имя компьютера и доступ SSH в мастере Handoff."]],
    ["noShell",["warn","watch","Рабочий стол не готов","Дождись запуска Проводника Windows перед графическими тестами."]],
    ["ambiguous",["warn","organization","Несколько сеансов","Проверь, в каком сеансе Windows открыт нужный рабочий стол."]],
    ["mismatch",["warn","warning","У Codex другой сеанс","Перед графическими тестами вернись в сеанс, в котором запущен Codex."]],
    ["update",["warn","extensions","Нужно обновление","Проверь установку Handoff 0.8.0 или новее на этом ПК."]],
    ["unsupported",["warn","question","Проверка недоступна","Проверь версию Handoff и обнови подключение на удалённом ПК."]],
    ["changed",["warn","refresh","Подключения изменились","Открой «Чаты» и обнови список компьютеров."]],
    ["unknown",["warn","question","Состояние неизвестно","Windows не подтвердила доступность рабочего стола. Проверь сеанс перед графическими тестами."]],
    ["checking",["muted","sync","Проверяю…","Ожидаю подтверждения от Windows."]]
]);
const time=ts=>new Date(ts).toLocaleTimeString("ru-RU");
function aligned(sample,live){
    if(sample.code==="ready"&&Number.isSafeInteger(live)&&live>0&&sample.session!==live)
        return {...sample,code:"mismatch",expected:live};
    return sample;
}
function present(value){
    const code=!value?"checking":states.has(value.code)?value.code:"unknown";
    const [tone,icon,label,hint]=states.get(code);
    const detail=code==="mismatch"?"Codex запущен в сеансе № "+value.expected+". "+hint:hint;
    const via=value?.protocol==="rdp"?"RDP":value?.protocol==="console"?"Консоль":"";
    const session=Number.isSafeInteger(value?.session)&&value.session>0?"Сеанс № "+value.session:"";
    const at=value?.at?"Проверка в "+time(value.at):"";
    const previous=value?.last&&value.at!==value.last?"Последний ответ в "+time(value.last):"";
    const meta=[via,session,at,previous].filter(Boolean).join(" · ");
    return {tone,icon,label,detail,via,meta,summary:[label,meta].filter(Boolean).join(" · ")};
}

// Wait out short reconnects, and report a condition only once, even when
// several columns use the same host. Checking is never evidence of recovery.
class SessionAlerts {
    constructor(){this.reset();}
    reset(){this.alert="";this.candidate="";this.since=0;}
    observe(value,enabled,now){
        if(!enabled){this.reset();return;}
        const {code}=value;
        const key=code==="disconnectedLocked"?"locked":code;
        if(!["locked","disconnected","signedOut","access","offline","mismatch","ready"].includes(key)){
            this.candidate="";
            return;
        }
        if(key==="ready"){
            const recovery=!!this.alert;
            this.reset();
            if(recovery)return "restored";
            return;
        }
        if(this.candidate!==key||now<this.since){this.candidate=key;this.since=now;}
        if(this.alert===key||now-this.since<3500)return;
        this.alert=key;
        return "warn";
    }
}
module.exports={present,colors,SessionAlerts,aligned};
