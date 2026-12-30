"use strict";
// Text for both the VS Code commands and the diagnostic view. No HTML or server messages.
function copy(lang) {
    const t=(ru,en)=>lang==="ru"?ru:en;
    return {
        auto:t("Проверять каждые 5 минут до закрытия окна VS Code","Check every 5 minutes until this VS Code window closes"),
        localOnly:t("В фоне проверяются только местные аккаунты. Для черновика запусти проверку вручную.","Only local accounts are checked in the background. Check draft connections manually."),
        title:t("Диагностика","Diagnostics"), accounts:t("Аккаунты на этом ПК","Accounts on this PC"),
        devices:t("Другие компьютеры","Other computers"), wizard:t("Настроить окружение","Setup wizard (RU)"),
        here:t("Этот компьютер","This computer"),profile:t("Профиль","Profile"), direct:t("Обычный Codex","Default Codex"),
        details:t("Как исправить","How to fix"),how:t("Подробнее","Details"),active:t("Активен","Active"),
        inbound:t("Входящие SSH","Incoming SSH"),defaultSSH:t("SSH по умолчанию","SSH default"),
        pin:t("Закрепить для SSH","Pin for SSH"),unpin:t("Снять закрепление","Unpin SSH profile"),
        pinPrompt:t("Использовать для новых SSH-подключений профиль","Use this profile for new SSH connections"),
        unpinPrompt:t("Вернуться к выбору переключателя или первому включённому профилю?","Use the switcher preference or first enabled profile again?"),
        pinInfo:t("Выбор относится к новым подключениям Handoff на этом ПК. Открытые чаты сохраняют текущий профиль. Для старых версий обнови запускатель на подключающемся ПК или разрешение по карточке на этом ПК.","This affects new Handoff connections to this PC. Open chats keep their existing profile. For older setups, update the connecting PC’s launcher or renew the card permission on this PC."),
        pinHint:t("Метка SSH показывает профиль для новых подключений к этому ПК. Чтобы закрепить другой профиль, сначала проверь его.","The SSH badge shows the profile for new connections to this PC. Check a profile before pinning it."),
        pinSaved:t("Настройка сохранена. На другом ПК повтори проверку подключения.","Saved. Check the connection again from the other PC."),
        elsewhere:t("Та же почта подтверждена на","Same email verified on"),
        remoteWork:t("Чат с меткой компьютера работает с файлами на нём. Для местных проектов выбери доступный здесь профиль.","A chat labeled with a computer uses files on that computer. For local projects, select a profile available here."),
        signInWhere:t("Где можно войти","Where you can sign in"),
        signInHint:t("Выбери ПК с браузером для подтверждения. Для другого ПК появится вход по коду. Профиль SSH сохранится.","Choose the PC with the browser you use to sign in. Choosing a different PC enables device login. Your SSH choice stays the same."),
        deviceLogin:t("Войти по коду","Sign in with a code"),
        continueDsm:t("Продолжить через резервный профиль","Continue with backup profile"),
        switcherUpdate:t("Обнови Codex Account Profiles до 0.5.8 и перезагрузи окно.","Update Codex Account Profiles to 0.5.8 and reload the window."),
        deviceInfo:t("Codex покажет ссылку и одноразовый код в терминале этого ПК. Открой ссылку на указанном компьютере. Проверь аккаунт, прежде чем подтверждать вход. Подтверждение заменит местный вход выбранного профиля. Вводи код только на странице OpenAI. Никому его не сообщай.","Codex will show a link and a one-time code in the terminal on this PC. Open the link on the indicated computer. Check the account before approving. Approval replaces the local sign-in for this profile. Enter the code only on the OpenAI page. Never share it."),
        verifyFirst:t("Проверь статус профиля. Если идёт задача или смена аккаунта, дождись завершения и повтори проверку.","Check the profile status. If a task or account switch is running, wait until it finishes and check again."),
        deviceFailed:t("Не удалось открыть вход. Проверь установку Codex и локальную папку профиля в переключателе.","Could not start sign-in. Check the Codex installation and the switcher’s local profile folder."),
        verified:t("Вход подтверждён. Профиль доступен на этом ПК.","Sign-in verified. This profile is available on this PC."),
        browser:t("Открыть ссылку в браузере на","Open the link in the browser on"),
        showLogin:t("Открыть терминал входа","Show sign-in terminal"),
        waitLogin:t("Подтверди вход в браузере. После закрытия терминала Handoff проверит профиль.","Approve in your browser. Handoff will check the profile when the terminal closes."),
        signInSaved:t("Место повторного входа сохранено на этом ПК.","Sign-in location saved on this computer."),
        pinFailed:t("Проверь профиль ещё раз и повтори выбор для SSH.","Check the profile again, then select it for SSH."),
        check:t("Проверить","Check"),again:t("Проверить снова","Check again"), cancel:t("Остановить","Stop checks"),
        all:t("Проверить всё","Check all"),checking:t("Проверяю…","Checking…"),copy:t("Скопировать шаги","Copy steps"),
        copied:t("Шаги скопированы.","Steps copied."),closed:t("Команда недоступна. Открой палитру команд и выполни шаги вручную.","Command unavailable. Open the Command Palette and follow the steps manually."),
        applied:t("Путь Handoff настроен","Handoff path configured"),draft:t("Подключения в черновике","Draft connections"),
        busy:t("Codex выполняет задачу","Codex is working"),scope:t("Проверка запрашивает список чатов и лимиты. Она не отправляет сообщения и не переключает аккаунты.","Checks request the chat list and usage limits. They never send prompts or switch accounts."),
        remote:t("Проверяется один аккаунт на ПК при новом подключении по SSH. При совпадении почты показано имя из твоего списка. В уже открытом чате или окне на том ПК профиль может быть другим.","One account per PC is checked over a new SSH connection. Matching email addresses use your local profile names. Existing chats and editor windows can use a different account."),
        empty:t("Добавь компьютер в мастере настройки.","Add another computer in Setup."),
        location:t("Где выполнять","Where to do this"), fresh:t("Проверено","Checked"),saved:t("Данные переключателя","Switcher cache"),
        help:t("В «Где можно войти» выбери ПК с подходящим браузером. Если выберешь другой ПК, при сбое появится «Войти по коду». Подтверждение нужно для каждого нового входа. Профиль SSH выбирается отдельно.","Use “Where you can sign in” to choose a PC with your browser. Choosing another PC enables “Sign in with a code” after a sign-in failure. Confirm each new sign-in separately. Your SSH profile is a separate choice."),
        open:t("Открыть Codex","Open Codex"),auth:t("Войти заново","Sign in again"),profiles:t("Открыть профили","Open profiles"),
        install:t("Открыть расширение Codex","View Codex extension"),limits:t("Показать лимиты","Show limits"),
        reminder:t("После входа вернись сюда и нажми «Проверить снова».","After signing in, come back here and click “Check again”."),
        problems:t("Требуют внимания","Need attention"), ready:t("Проверки пройдены","Checks passed"), checked:t("Успешно","Passed"),
        checkHint:t("Запусти проверку, чтобы подтвердить доступ.","Run a check to verify access."),
        status:t("Проверка аккаунтов и компьютеров","Check accounts and computers"),
        stages:[t("Связь с Codex","Codex reachable"),t("Профиль найден","Profile found"),t("Список чатов","Chat list"),t("Лимиты","Limits")],
        remaining:t("осталось","left"),week:t("Неделя","Weekly"),hours:t("ч","h"),mins:t("мин","min"),window:t("Лимит","Usage"),reset:t("Сброс","Reset"),
        last:t("Последние данные","Last known values"), language:t("Язык диагностики","Diagnostics language"),
        route:t("Проверь на этом компьютере","Check on this computer"),remoteStep:t("Открой VS Code на указанном ПК.","Open VS Code on the indicated PC.")
    };
}
function guide(lang,code,ctx={}) {
    const t=(ru,en)=>lang==="ru"?ru:en;
    const c=copy(lang);
    const retry=t("Вернись в Handoff и повтори проверку этой строки.","Return to Handoff and check this row again.");
    const choose=t("В VS Code нажми Ctrl+Shift+P → Codex: Re-authenticate Profile. Выбери указанный профиль.","In VS Code, press Ctrl+Shift+P → Codex: Re-authenticate Profile. Select the affected profile.");
    const plain=t("Открой панель Codex. Если видишь старый аккаунт, заверши его сеанс и выбери вход через ChatGPT.","Open Codex. If the previous account is still shown, sign out there and choose the ChatGPT sign-in option.");
    const confirm=t("В браузере проверь аккаунт перед подтверждением. Дождись сообщения об успешном входе в VS Code.","Check the account in the browser before confirming. Wait for VS Code to confirm a successful sign-in.");
    const reconnect=t("Если используешь переключатель, выбери профиль после входа и дождись подтверждения смены.","If you use the switcher, select the profile after signing in and wait for confirmation.");
    const account=ctx.local?(ctx.profile?choose:plain):t("Открой Handoff → Диагностика на принимающем ПК. Проверь местный профиль с меткой SSH. Он может отличаться от активного в окне. Для смены проверь нужный профиль и нажми «Закрепить для SSH».","Open Handoff → Diagnostics on the receiving PC. Check the local profile with the SSH badge. The editor may use a different profile. To change it, check the desired profile and click “Pin for SSH”.");
    const sign=[account,...(!ctx.local?[choose,plain].map((s,i)=>i?t("Без переключателя. ","Without a switcher. ")+s:t("С переключателем. ","With a switcher. ")+s):[]),confirm,reconnect,retry];
    const reopen=t("Сохрани файлы и дождись завершения задач. Выполни Ctrl+Shift+P → Developer: Reload Window. Открой историю Codex.","Save files and wait for tasks to finish. Run Ctrl+Shift+P → Developer: Reload Window. Open Codex history.");
    const computer=t("Проверь, что нужный ПК включён и не спит. Если пользуешься Tailscale, оба ПК должны быть в сети.","Make sure the other PC is awake. If you use Tailscale, both computers must be online.");
    const ssh=t("В мастере сверь адрес или SSH-псевдоним, имя пользователя Windows и порт. На втором ПК проверь службу OpenSSH Server.","Check the address or SSH alias, Windows user and port in Setup. Check OpenSSH Server on the other PC.");
    const timeout=t("Проверь интернет и доступ Codex к сети через свой прокси, если он используется. Повтори проверку через минуту.","Check internet access and any proxy Codex uses. Retry in a minute.");
    const remote=ctx.local?[]:[c.remoteStep];
    const entry=(title,steps=[],action=null,onPeer=false)=>({title,steps:onPeer?[...remote,...steps]:steps,action});
    const authTitle={
        login:t("Нужно войти в Codex","Sign in to Codex"),
        expired:t("Срок входа истёк","Sign-in expired"),
        revoked:t("Сеанс отозван","Session revoked"),
        mismatch:t("Выполнен вход в другой аккаунт","Signed in to a different account")
    }[code];
    if(authTitle&&ctx.local&&ctx.signInOn){
        const pc=ctx.signInOn,verified=ctx.available?.includes(pc);
        const title=code==="login"?t("Нет местного входа","No local sign-in"):authTitle;
        if(code==="mismatch")return {...entry(title,[
            t("Проверь привязку аккаунта в переключателе этого ПК. Подтверждена другая почта, поэтому автоматическая замена отключена.","Check the account mapping in this PC’s switcher. Another email is signed in, so replacement is disabled."),retry
        ]),device:pc};
        const steps=[
            t("На этом ПК нажми «Войти по коду». Codex покажет ссылку и одноразовый код в терминале.","Click “Sign in with a code” on this PC. Codex will show a link and a one-time code in the terminal."),
            t("Открой ссылку в браузере на ","Open the link in your browser on ")+pc+t(". Введи код только на странице OpenAI. Перед подтверждением проверь аккаунт. Никому не сообщай код.",". Enter the code only on the OpenAI page. Check the account before confirming. Never share the code."),
            t("Если вход по коду отключён, проверь «Настройки → Безопасность» в ChatGPT. В рабочей области доступом может управлять администратор.","If device login is disabled, check ChatGPT → Settings → Security. A workspace admin may control this option."),
            t("После успешного входа закрой терминал, если он остался открыт. Handoff проверит профиль на этом ПК.","After a successful sign-in, close the terminal if it stays open. Handoff will verify this profile on this PC."),reconnect
        ];
        if(verified)steps.push(t("Для работы с файлами на другом ПК уже доступен чат с меткой · ","For files on the other PC, you can already use the chat labeled · ")+pc+".");
        return {...entry(title,steps,"deviceLogin"),device:pc};
    }
    if(authTitle)return entry(ctx.local?authTitle:t("Профиль SSH","SSH profile")+" · "+authTitle,sign,ctx.local?(ctx.profile?"auth":"open"):null,true);
    switch(code){
        case "desktopSession":return entry(t("Рабочий стол Windows недоступен","Windows desktop unavailable"),[
            t("Войди на удалённый ПК под пользователем SSH. Оставь один доступный сеанс и проверь планировщик задач Windows.","Sign in to the remote PC as the SSH user. Keep one available session and check Windows Task Scheduler."),retry],null,true);
        case "desktopUpdate":return entry(t("Обнови Handoff на втором ПК","Update Handoff on the other PC"),[
            t("Установи Handoff 0.7 или новее в основном VS Code. Если доступ выдан старой карточкой, обнови разрешение в мастере.","Install Handoff 0.7 or later in standard VS Code. Renew old card-based permissions in setup."),retry],null,true);
        case "sshProfile":return entry(t("Профиль для входящих SSH недоступен","Incoming SSH profile unavailable"),[
            t("На принимающем ПК открой диагностику Handoff. Проверь, включён ли нужный профиль в переключателе.","On the receiving PC, open Handoff diagnostics. Check that the profile is enabled in the switcher."),
            t("Проверь нужный профиль и нажми «Закрепить для SSH». Для возврата к выбору по умолчанию нажми «Снять закрепление».","Check the desired profile and select “Pin for SSH”. To return to the default, choose “Unpin SSH profile”."),retry],null,true);
        case "ok":return entry(t("Доступ подтверждён","Access verified"));
        case "unchecked":return entry(t("Ещё не проверено","Not checked yet"),[t("Нажми «Проверить». Убедись, что доступны список чатов и лимиты.","Click Check to verify the chat list and limits.")]);
        case "cached":case "stale":return entry(code==="cached"?t("Из кеша","Cached"):t("Данные устарели","Out of date"),[
            t("Звёздочка у процентов переключателя означает, что данные устарели. По ней нельзя судить о состоянии входа.","An asterisk next to the switcher percentage means the values are old. It does not prove that sign-in failed."),retry]);
        case "queued":return entry(t("Смена в очереди","Switch queued"),[t("Дождись завершения текущего запроса. Пока переключатель не подтвердил смену, работает прежний аккаунт.","Wait for the current request to finish. The previous account stays active until the switch is confirmed."),retry]);
        case "switchFailed":case "switchTimeout":return entry(code==="switchTimeout"?t("Смена профиля заняла слишком долго","Profile switch timed out"):t("Профиль не переключился","Profile switch failed"),[
            t("Сначала проверь нужный профиль отдельно. Тайм-аут может возникнуть при восстановлении чата, даже если вход исправен.","Check the requested profile first. A chat can take too long to restore even when sign-in works."),
            t("Если проверка прошла, дождись окончания задач и выбери профиль в переключателе ещё раз. При повторном сбое попробуй из нового пустого чата.","If checks pass, wait for tasks to finish and select the profile again. If it fails again, retry from a new empty chat."),reopen],ctx.local&&ctx.profile?"profiles":null,true);
        case "codexBlocked":return entry(t("У текущей задачи недоступны инструменты Codex","Codex tools unavailable during a task"),[t("Дождитесь завершения задачи. Если она зависла, проверьте историю команд и остановите только эту задачу кнопкой в чате. Desk заменит Codex при освобождении.","Wait for the task to finish. If it stalls, check command history and stop just this task in chat. Desk will replace Codex when idle.")]);
        case "codexFiles":return entry(t("Не хватает файлов Codex","Missing Codex files"),[t("Дождитесь завершения обновления OpenAI Codex на целевом ПК. Desk снова проверит файлы автоматически.","Let the OpenAI Codex update finish on the target PC. Desk will check the files again automatically.")]);
        case "codexWaiting":return entry(t("Обновление Codex отложено","Codex update deferred"),[t("Завершите текущую задачу и проверьте очередь и запросы подтверждения. Desk обновится автоматически.","Let the current task finish and check the queue and pending approvals. Desk will update automatically.")]);
        case "codexRecovery":return entry(t("Замена Codex отложена","Codex replacement postponed"),[t("Desk сохранил прежнее подключение. Проверьте профиль и установку Codex. Следующая проверка пройдёт автоматически.","Desk kept the previous connection. Check the profile and Codex installation. Desk will retry automatically.")]);
        case "harborWaiting":return entry(t("Обновление Harbor ожидает","Harbor update pending"),[t("Фоновый процесс сменится после завершения задач, подтверждений и очередей.","The background process will switch after tasks, approvals and queues finish.")]);
        case "harborFailed":return entry(t("Проверка обновления Harbor","Harbor update check"),[t("Предыдущий процесс продолжает обслуживать чаты. Проверьте вход и доступность Codex. Harbor повторит проверку позже.","The previous process still serves your chats. Check sign-in and Codex availability. Harbor will check again later.")]);
        case "codexLegacy":return entry(t("Предыдущий процесс Desk","Legacy Desk process"),[t("После завершения задач оставьте Desk без новых запросов на две минуты. Обновите Handoff на всех подключённых ПК.","Once tasks finish, leave Desk idle for two minutes. Update Handoff on all connected PCs.")]);
        case "noCodex":return entry(t("Codex недоступен","Codex unavailable"),[t("Установи или включи расширение Codex от OpenAI в текущем профиле VS Code для Windows x64. Открой его и войди.","Install or enable the OpenAI Codex extension in the current Windows x64 VS Code profile. Open it and sign in."),retry],ctx.local?"install":null,true);
        case "noProfiles":return entry(t("Профиль недоступен","Profile unavailable"),[t("Открой список профилей. Проверь, что профиль добавлен, включён и доступен этому пользователю Windows.","Open the profile list. Make sure a profile exists, is enabled and is accessible to this Windows user."),t("Если ты работаешь без переключателя, укажи обычный Codex в мастере и примени настройки.","If you do not use a switcher, choose direct Codex mode in Setup and apply."),retry],ctx.local?"wizard":null,true);
        case "conflict":case "broken":case "setup":return entry(code==="setup"?t("Общий список ещё не настроен","Shared list not configured"):code==="broken"?t("Файлы Handoff недоступны","Handoff files missing"):t("Изменился путь запуска Codex","Codex launcher path changed"),[
            t("В мастере открой «Компьютеры», сверь список и нажми «Проверить связь».","In Setup, use step 2 to confirm the computer list and start the connection check."),
            t("На шаге «Подключение» проверь текущий путь. Если его можно заменить, выбери «Проверить и применить».","In step 4, review the current path. Choose Verify and apply only if you intend to replace it."),reopen],"wizard");
        case "hostKey":return entry(t("Нужно сверить ключ ПК","Verify the host key"),[t("Приостанови подключение. На самом удалённом ПК сверь отпечаток ключа сервера с сохранённым. Не отключай проверку ключа.","Pause the connection. Compare the saved fingerprint with the server key on the remote PC itself. Keep host key verification enabled."),t("Если ключ заменили намеренно, обнови доверенную запись SSH или обменяйся новыми карточками.","If the key was intentionally replaced, update the trusted SSH entry or exchange new device cards."),retry],"wizard");
        case "wrongHost":return entry(t("Другой ПК или пользователь","Unexpected computer or user"),[ssh,t("Сверь hostname и whoami на удалённом ПК. Исправь запись в мастере, если это твой компьютер.","Compare hostname and whoami on the remote PC. Correct the entry in Setup only if it is your computer."),retry],"wizard");
        case "sshKey":return entry(t("SSH отклонил ключ","SSH key rejected"),[ssh,t("Проверь разрешение на вход с этого ПК. Для защищённого ключа разблокируй его через ssh-agent. Для карточек проверь, что IP не изменился.","Check access from this PC. Unlock a passphrase-protected key in ssh-agent. With device cards, verify the IP has not changed."),retry],"wizard");
        case "noSSH":return entry(t("Нет клиента SSH","SSH client missing"),[t("Открой первый шаг мастера. Установи OpenSSH Client в Windows и дождись окончания установки.","Open the first Setup step and install OpenSSH Client in Windows. Wait for the installation to finish."),retry],"wizard");
        case "dns":case "offline":case "ssh":return entry(code==="dns"?t("Адрес не найден","Address not found"):code==="offline"?t("Компьютер недоступен","Computer unreachable"):t("Нет ответа через SSH","No response over SSH"),[computer,ssh,retry],"wizard");
        case "network":case "denied":case "timeout":return entry(code==="timeout"?t("Нет ответа вовремя","Check timed out"):code==="denied"?t("Сервис отклонил запрос","Request denied"):t("Нет связи с сервисом","Service unreachable"),[
            ...(ctx.local?[]:[computer,ssh]),timeout,t("Эта ошибка сама по себе не требует повторного входа.","This error alone does not require signing in again.")]);
        case "limited":case "exhausted":return entry(code==="limited"?t("Сервис просит подождать","Service asks you to wait"):t("Лимит исчерпан","Usage limit reached"),[t("Открой Codex → Использование и оплата. Проверь оставшийся лимит и время его сброса. Повторный вход не сбрасывает лимиты.","Open Codex → Usage and billing. Review remaining usage and the reset time. Signing in again does not reset usage."),t("Повтори проверку после сброса лимита или позже при временном ограничении.","Retry after the reset, or later if requests are temporarily limited.")],ctx.local?(ctx.profile?"limits":"open"):null,true);
        case "noUsage":return entry(t("Лимиты не предоставлены","Limits unavailable"),[t("Список чатов доступен. Для некоторых способов входа, включая API-ключ, проверка подписки недоступна.","Chat list is accessible. Subscription checks are unavailable with some sign-in methods, including API keys."),t("Проверь способ входа в панели Codex.","Review the sign-in method in Codex.")],ctx.local?"open":null,true);
        case "cancelled":return entry(t("Проверка остановлена","Check stopped"),[retry]);
        default:return entry(({usage:t("Лимиты не подтверждены","Could not verify limits"),catalog:t("Список чатов недоступен","Chat list unavailable"),account:t("Вход не подтверждён","Sign-in unconfirmed")})[code]||t("Проверка не завершена","Check incomplete"),[t("Открой Codex на этом ПК и проверь, доступна ли история. Обнови расширение Codex при необходимости.","Open Codex on this PC and check the history. Update the Codex extension if needed."),timeout,retry],ctx.local?"open":null,true);
    }
}
module.exports={guide,copy};
