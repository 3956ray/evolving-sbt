const $ = (id) => document.getElementById(id);
const walletId = location.pathname.match(/^\/p\/([a-f0-9]{32})$/)?.[1];
const motion = matchMedia("(prefers-reduced-motion: reduce)");
const statusName = { waiting: "等待出示", submitting: "链上核验中", verified: "已通过", expired: "已过期" };
const clock = (value) =>
    new Date(value * 1000).toLocaleTimeString("zh-CN", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
    });
const endpoint = (r, action) => "/api/request/" + r.id + "/" + action;
const esc = (s) =>
    String(s).replace(
        /[&<>"']/g,
        (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
    );
let current = null,
    rendered = "",
    historyKey,
    busy = false,
    polling = false,
    revision = 0;
let online = false;
function note(message, silent = false) {
    $("notice").classList.toggle("sr", silent);
    $("notice").textContent = message;
}
async function api(url, data) {
    const r = await fetch(
        url,
        data === undefined
            ? {}
            : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) },
    );
    const result = await r.json();
    if (!r.ok) throw Object.assign(new Error(result.error || "本地服务暂时不可用。"), { status: r.status });
    return result;
}
function stored(session) {
    try {
        return JSON.parse(sessionStorage.getItem("wallet-" + session));
    } catch {
        return null;
    }
}
function primary(id, text, submit = false) {
    return (
        '<button type="' +
        (submit ? "submit" : "button") +
        '" class="primary" id="' +
        id +
        '">' +
        text +
        "</button>"
    );
}
function openReceipt(r) {
    $("receipt-block").textContent = "#" + r.receipt.block;
    $("receipt-gas").textContent = Number(r.receipt.gas).toLocaleString();
    $("receipt-tx").textContent = r.receipt.tx;
    $("receipt-data").textContent = JSON.stringify(r.receipt, null, 2);
    $("raw-receipt").open = false;
    $("evidence").showModal();
}

function reveal(element) {
    if (!motion.matches)
        element.animate(
            [
                { transform: "translateY(3px)" },
                { transform: "translateY(0)" },
            ],
            { duration: 210, easing: "cubic-bezier(.2,.8,.2,1)" },
        );
}
function showView(focus = false) {
    const historyView = !walletId && new URLSearchParams(location.search).get("view") === "history";
    $("history").hidden = !historyView;
    $("proof").hidden = historyView;
    $("navigation").dataset.view = historyView ? "history" : "verify";
    for (const [id, active] of [
        ["history-nav", historyView],
        ["verify-nav", !historyView],
    ]) {
        if (active) $(id).setAttribute("aria-current", "page");
        else $(id).removeAttribute("aria-current");
    }
    document.title = (historyView ? "请求记录" : walletId ? "持有人出示" : "入场验证") + " · Proof Studio";
    if (focus) {
        const heading = $(historyView ? "history-title" : "panel-title");
        heading.focus({ preventScroll: true });
        reveal($(historyView ? "history" : "workspace"));
    }
}
function navigate(historyView, focus = true) {
    const url = historyView ? "/?view=history" : "/";
    if (location.pathname + location.search !== url) window.history.pushState(null, "", url);
    showView(focus);
}
for (const [id, historyView] of [
    ["history-nav", true],
    ["verify-nav", false],
]) {
    $(id).onclick = (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        if ($(id).getAttribute("aria-current") !== "page") navigate(historyView);
    };
}
window.addEventListener("popstate", () => showView(true));
$("scope-toggle").onclick = () => {
    const expanded = $("scope-toggle").getAttribute("aria-expanded") !== "true";
    $("scope-toggle").setAttribute("aria-expanded", String(expanded));
    $("scope-details").inert = !expanded;
    $("scope-details").setAttribute("aria-hidden", String(!expanded));
};
function content(title, lead, controls) {
    $("panel-title").textContent = title;
    $("lead").textContent = lead;
    $("controls").innerHTML = controls;
}
function render(r, { force = false } = {}) {
    const phase = r?.status || "ready",
        key = r ? r.id + "/" + phase : "ready";
    current = r;
    if (rendered === key && !force) return;
    const changed = Boolean(rendered) && rendered !== key;
    rendered = key;
    $("proof").dataset.phase = phase;
    const scanner = $("scan-position"),
        properties = document.querySelector(".properties");
    scanner.replaceChildren();
    scanner.hidden = true;
    properties.hidden = ["expired", "submitting"].includes(phase);
    $("rule-row").hidden = phase === "verified";
    $("time-row").hidden = phase === "verified";
    $("time-label").textContent = r ? "有效至" : "请求有效期";
    $("time-value").textContent = r ? clock(r.deadline) : "5 分钟";
    $("receipt-summary").hidden = phase !== "verified";
    const fields = ["请求随机数与有效期", "Groth16 证明"];
    if (r?.receipt)
        for (const [i, name] of ["共同状态根", "本次挑战", "证明响应"].entries())
            fields.push(name + " · " + String(r.receipt.signals[i]).slice(0, 8) + "…");
    else fields.push("共同状态根、挑战与响应");
    $("public-fields").replaceChildren(
        ...fields.map((text) => {
            const item = document.createElement("li");
            item.textContent = text;
            return item;
        }),
    );
    note("");
    if (!r) {
        content(
            "入场验证",
            "请持有人用自己的钱包出示资格。",
            primary("create", "发起入场请求"),
        );
    } else if (phase === "verified") {
        content(
            "资格验证通过",
            "合约已确认，双方可核对同一份回执。",
            '<div class="actions">' +
                primary("open-receipt", "查看公开回执") +
                (walletId ? "" : '<button type="button" class="minor" id="create">新建请求</button>') +
                "</div>",
        );
        $("receipt-summary").innerHTML =
            '<div class="receipt-pair"><span>区块 #' +
            esc(r.receipt.block) +
            "</span><span>" +
            Number(r.receipt.gas).toLocaleString() +
            " gas</span></div>";
        $("open-receipt").onclick = () => openReceipt(r);
        if (changed) note("本次资格已确认。", true);
    } else if (phase === "expired") {
        content(
            "请求已过期",
            walletId ? "请向验证方获取新的请求。" : "这次请求的有效期已结束。可以重新发起验证。",
            walletId ? "" : primary("create", "重新发起"),
        );
    } else if (phase === "submitting") {
        content("正在核验", "证明已提交，正在等待本地合约确认。", "");
    } else if (walletId) {
        const pair =
            !r.local && !stored(r.session)
                ? '<label class="pairlabel" for="paircode">演示钱包配对码<input id="paircode" name="paircode" required autocomplete="off" autocapitalize="none" spellcheck="false"></label>'
                : "";
        content(
            "出示入场资格",
            "确认后，这台设备将生成证明并提交给验证方。",
            '<form id="consent">' + pair + primary("present", "使用演示钱包出示", true) + "</form>",
        );
        $("consent").onsubmit = (e) => {
            e.preventDefault();
            present();
        };
    } else {
        const localOnly = new URL(r.url).hostname === "127.0.0.1";
        content(
            "等待持有人出示",
            localOnly
                ? "本次链接限本机使用。打开演示钱包即可出示。"
                : "请持有人扫码，或在钱包中打开请求链接。",
            '<div class="actions"><a class="primary" href="/p/' +
                r.id +
                '" target="_blank" rel="noopener">本机打开钱包</a><button type="button" class="minor" id="copy">复制请求链接</button></div><input class="fallback" hidden id="link" readonly aria-label="验证请求链接" value="' +
                esc(r.url) +
                '">',
        );
        const qr = document.createElement("img");
        qr.className = "qrbox";
        qr.alt = "打开本次出示请求的二维码";
        qr.src = endpoint(r, "qr");
        qr.width = 320;
        qr.height = 320;
        scanner.append(qr);
        scanner.hidden = false;
        $("copy").onclick = async () => {
            try {
                await navigator.clipboard.writeText(r.url);
                note("请求链接已复制。");
            } catch {
                const input = $("link");
                input.hidden = false;
                input.select();
                note("链接已选中，可以手动复制。");
            }
        };
    }
    if ($("create")) $("create").onclick = create;
    if (changed && !$("proof").hidden) reveal($("workspace"));
}
async function create() {
    if (busy) return;
    const fromHistory = !$("history").hidden;
    const trigger = fromHistory ? $("another") : $("create");
    $("history-notice").textContent = "";
    busy = true;
    revision++;
    trigger.disabled = true;
    try {
        const r = await api("/api/new", {});
        if (fromHistory) navigate(false, false);
        render(r);
        $("panel-title").focus({ preventScroll: true });
        note("入场请求已创建。", true);
    } catch (e) {
        if (!$("history").hidden) $("history-notice").textContent = e.message;
        else note(e.message);
    } finally {
        busy = false;
        trigger.disabled = false;
        await refresh();
    }
}
async function present() {
    if (busy) return;
    busy = true;
    revision++;
    const req = current,
        button = $("present");
    const enteredCode = $("paircode")?.value || "";
    button.disabled = true;
    $("controls").setAttribute("aria-busy", "true");
    const loading = (label) => {
        button.textContent = label + "…";
    };
    try {
        loading("准备本地钱包");
        let wallet = stored(req.session);
        if (!wallet) {
            wallet = await api("/api/wallet", { code: enteredCode.trim() });
            try {
                sessionStorage.setItem("wallet-" + req.session, JSON.stringify(wallet));
            } catch {}
        }
        const { produce } = await import("/wallet.js");
        for (let attempt = 0; attempt < 2; attempt++) {
            loading("正在生成证明");
            note(attempt ? "状态已更新，正在同步后重新出证。" : "正在浏览器生成零知识证明。", !attempt);
            const submission = await produce(req, wallet, await api(endpoint(req, "snapshot")));
            loading("等待链上回执");
            note("证明已提交，正在等待回执。", true);
            try {
                const done = await api(endpoint(req, "present"), submission);
                render(done);
                $("panel-title").focus({ preventScroll: true });
                break;
            } catch (e) {
                if (attempt || !e.message.includes("状态已更新")) throw e;
            }
        }
    } catch (e) {
        render(current, { force: true });
        note(e.message);
        const field = $("paircode");
        if (field) {
            field.value = enteredCode;
            if (e.status === 403) {
                field.setAttribute("aria-invalid", "true");
                field.setAttribute("aria-describedby", "notice");
                field.addEventListener(
                    "input",
                    () => {
                        field.removeAttribute("aria-invalid");
                        field.removeAttribute("aria-describedby");
                        note("");
                    },
                    { once: true },
                );
            }
            field.focus();
            field.select();
        } else $("present")?.focus();
    } finally {
        $("controls").removeAttribute("aria-busy");
        busy = false;
        await refresh();
    }
}
function historyRows(rows) {
    const key = rows.map((x) => x.id + x.status).join();
    if (historyKey === key) return;
    historyKey = key;
    if (!rows.length) {
        $("records").innerHTML = '<p class="empty">还没有入场请求。</p>';
        return;
    }
    $("records").replaceChildren(
        ...rows.map((r) => {
            const el = document.createElement("button");
            el.className = "row";
            el.type = "button";
            el.innerHTML =
                '<span class="mono">#' +
                esc(r.id.slice(0, 8)) +
                "</span><time>" +
                clock(r.created) +
                '</time><span class="state">' +
                statusName[r.status] +
                "</span>";
            el.onclick = () => {
                revision++;
                navigate(false, false);
                render(r);
                $("panel-title").focus({ preventScroll: true });
            };
            return el;
        }),
    );
}
async function refresh() {
    if (busy || polling) return;
    const stamp = revision;
    polling = true;
    try {
        const result = await api(walletId ? "/api/request/" + walletId : "/api/studio");
        if (busy || stamp !== revision) return;
        if (!online) {
            note("");
            $("history-notice").textContent = "";
        }
        online = true;
        if (walletId) render(result);
        else {
            historyRows(result.requests);
            render(result.requests.find((r) => r.id === current?.id) || result.requests[0] || null);
        }
        $("connection").dataset.online = "true";
        $("connection").lastElementChild.textContent = "演示服务在线";
    } catch (e) {
        if (busy || stamp !== revision) return;
        online = false;
        $("connection").dataset.online = "false";
        $("connection").lastElementChild.textContent = "连接中断";
        if (!rendered) {
            document.querySelector(".properties").hidden = true;
            content("无法读取请求", "请确认本地服务已启动，或向验证方获取新链接。", "");
        }
        if (!$("history").hidden) $("history-notice").textContent = e.message;
        note(e.message);
    } finally {
        polling = false;
    }
}

$("another").onclick = create;
function setMenu(open, restoreFocus = false) {
    $("tools-pop").hidden = !open;
    $("tools-toggle").setAttribute("aria-expanded", String(open));
    if (restoreFocus) $("tools-toggle").focus();
}
$("tools-toggle").onclick = () => setMenu($("tools-pop").hidden);
document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("tools-pop").hidden) {
        e.preventDefault();
        setMenu(false, true);
    }
});
document.addEventListener("pointerdown", (e) => {
    if (!$("tools-pop").hidden && !e.target.closest(".tools")) setMenu(false);
});
document.querySelector(".tools").addEventListener("focusout", (e) => {
    if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setMenu(false);
});
$("help").onclick = () => {
    setMenu(false, true);
    $("guide").showModal();
};
for (const button of document.querySelectorAll("[data-dismiss]"))
    button.onclick = () => button.closest("dialog").close();
for (const dialog of document.querySelectorAll("dialog")) {
    dialog.addEventListener("click", (event) => {
        if (event.target !== dialog) return;
        const rect = dialog.getBoundingClientRect();
        if (
            event.clientX < rect.left ||
            event.clientX > rect.right ||
            event.clientY < rect.top ||
            event.clientY > rect.bottom
        )
            dialog.close();
    });
}
if (document.fullscreenEnabled) {
    $("full").hidden = false;
    $("full").onclick = async () => {
        setMenu(false, true);
        try {
            if (document.fullscreenElement) await document.exitFullscreen();
            else await document.documentElement.requestFullscreen();
        } catch {
            note("当前浏览器无法全屏展示。");
        }
    };
    document.addEventListener("fullscreenchange", () => {
        const active = Boolean(document.fullscreenElement);
        $("full").setAttribute("aria-pressed", String(active));
        $("full").setAttribute("aria-label", active ? "退出全屏" : "全屏展示");
        $("full").textContent = active ? "退出全屏" : "全屏展示";
    });
}
if (walletId) $("navigation").hidden = true;
showView();
refresh();
setInterval(() => {
    if (!document.hidden) refresh();
}, 1400);
document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refresh();
});
