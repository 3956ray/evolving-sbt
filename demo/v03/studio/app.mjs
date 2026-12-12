import { signedRequest } from "./qr.mjs";
import { checkInitialization, mintCall, ownerCall } from "./consent.mjs";
import {
    AbiCoder,
    BrowserProvider,
    JsonRpcProvider,
    TypedDataEncoder,
    Wallet,
    getAddress,
    id,
    keccak256,
    verifyTypedData,
} from "ethers";
import { admissionProof, bindingProof, commitmentForKeys, createKeys } from "./wallet-crypto.mjs";

const el = (id) => document.getElementById(id);
async function api(path, body) {
    const response = await fetch(
        path,
        body === undefined
            ? { cache: "no-store" }
            : {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify(body),
              },
    );
    const data = await response.json();
    if (!response.ok) throw Error(data.error || String(response.status));
    return data;
}
function action(button, status, fn) {
    el(button).onclick = async () => {
        el(button).disabled = true;
        try {
            await fn();
        } catch (e) {
            el(status).textContent = e.shortMessage || e.message;
        } finally {
            el(button).disabled = false;
        }
    };
}
const rpc = new JsonRpcProvider(location.origin + "/rpc", 31337, {
    batchMaxCount: 1,
    pollingInterval: 100,
    cacheTimeout: -1,
});
const sessionId = new URLSearchParams(location.search).get("session");
const abi = AbiCoder.defaultAbiCoder();
const fields = ["eventId", "benefitId", "entranceId", "relayer", "nonce", "deadline"].map((name, i) => ({
    name,
    type: ["bytes32", "bytes32", "bytes32", "address", "bytes32", "uint64"][i],
}));
function readSession(r, c) {
    const domain = {
        name: "PrivateContributionAdmission",
        version: "1",
        chainId: c.chainId,
        verifyingContract: c.gate,
    };
    const message = { eventId: c.eventId, benefitId: c.benefitId, ...r.s };
    const digest = TypedDataEncoder.hash(domain, { Session: fields }, message);
    const challenge = BigInt(keccak256(abi.encode(["bytes32", "address"], [digest, r.s.relayer]))) >> 8n;
    const scope =
        BigInt(
            keccak256(
                abi.encode(
                    ["uint256", "address", "bytes32", "bytes32"],
                    [c.chainId, c.gate, c.eventId, c.benefitId],
                ),
            ),
        ) >> 8n;
    if (
        location.hash.slice(1) !== signedRequest(c, r) ||
        !["north", "south"].includes(r.entrance) ||
        id(r.entrance) !== r.s.entranceId ||
        r.s.nonce !== sessionId ||
        verifyTypedData(domain, { Session: fields }, message, r.sig) !== c.gateSigner ||
        digest !== r.digest ||
        challenge !== BigInt(r.challenge) ||
        scope !== BigInt(c.scope)
    )
        throw Error("闸机签名或活动信息不匹配");
    return {
        scope: c.scope,
        threshold: c.threshold,
        policyTag: c.policyTag,
        deadline: r.s.deadline,
        sessionChallenge: r.challenge,
    };
}
async function gate(entrance) {
    const title = entrance === "north" ? "北门" : "南门";
    el("gate-title").textContent = title;
    let nonce;
    let timer;
    async function refresh() {
        const r = await api("/api/session/" + nonce);
        const link = el("wallet-link");
        link.href = r.url;
        link.textContent = "用钱包打开" + title + "会话";
        el("qr").src = "/api/session/" + nonce + "/qr";
        el("qr").alt = title + "钱包扫码入口";
        const remaining = Math.max(0, Number(r.s.deadline) - Math.floor(Date.now() / 1000));
        el("gate-status").textContent = r.accepted
            ? r.accepted.reason
            : r.latest
              ? r.latest.result.reason
              : remaining
                ? "等待扫码 · " + remaining + " 秒"
                : "请刷新二维码";
        el("gate-status").dataset.state = r.accepted ? "accepted" : r.latest ? "rejected" : "waiting";
        el("gate-payload").textContent = JSON.stringify(
            r.latest || { session: r.s, signature: r.sig, sessionDigest: r.digest },
            null,
            2,
        );
    }
    async function open() {
        clearInterval(timer);
        ({ nonce } = await api("/api/gate", { entrance }));
        await refresh();
        timer = setInterval(() => refresh().catch((e) => (el("gate-status").textContent = e.message)), 2000);
    }
    action("gate-refresh", "gate-status", open);
    await open();
}
async function wallet(c) {
    const status = (message) => (el("wallet-status").textContent = message);
    const prefix = "erc8498-demo:" + c.instance + ":";
    let signer,
        address,
        profile,
        held,
        detach,
        epoch = 0;
    const accountButtons = ["local-wallet", "metamask", "enroll", "prove", "redeem"];
    // Account changes invalidate any proof retained by the page.
    function reset() {
        detach?.();
        detach = undefined;
        epoch++;
        signer = address = profile = held = undefined;
        el("wallet-proof").textContent = "";
        delete el("wallet-status").dataset.timings;
    }
    async function choose(isMetaMask) {
        reset();
        if (isMetaMask) {
            const wallet = window.ethereum?.providers?.find((x) => x.isMetaMask) || window.ethereum;
            if (!wallet?.isMetaMask) throw Error("请在 MetaMask 浏览器中打开此链接");
            try {
                await wallet.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x7a69" }] });
            } catch (e) {
                if (e.code !== 4902) throw e;
                await wallet.request({
                    method: "wallet_addEthereumChain",
                    params: [
                        {
                            chainId: "0x7a69",
                            chainName: "ERC-8498 Local Anvil",
                            nativeCurrency: { name: "Test Ether", symbol: "ETH", decimals: 18 },
                            rpcUrls: [location.origin + "/rpc"],
                        },
                    ],
                });
            }
            await wallet.request({ method: "eth_requestAccounts" });
            if (BigInt(await wallet.request({ method: "eth_chainId" })) !== 31337n)
                throw Error("请选择本地 Anvil 测试网络");
            const block = await rpc.getBlock("latest");
            const tip = await wallet.request({
                method: "eth_getBlockByNumber",
                params: ["0x" + block.number.toString(16), false],
            });
            if (tip?.hash !== block.hash)
                throw Error("钱包连接了另一条本地链，请将测试网络 RPC 设置为 " + location.origin + "/rpc");
            signer = await new BrowserProvider(wallet).getSigner();
            const changed = () => {
                reset();
                status("账户或网络已切换，请重新连接");
            };
            wallet.on?.("accountsChanged", changed);
            wallet.on?.("chainChanged", changed);
            detach = () => {
                wallet.removeListener?.("accountsChanged", changed);
                wallet.removeListener?.("chainChanged", changed);
            };
        } else {
            const store = prefix + "local-account";
            if (!localStorage.getItem(store)) localStorage.setItem(store, Wallet.createRandom().privateKey);
            signer = new Wallet(localStorage.getItem(store), rpc);
        }
        address = await signer.getAddress();
        const store = prefix + address;
        profile = JSON.parse(localStorage.getItem(store) || "null") || { keys: createKeys() };
        localStorage.setItem(store, JSON.stringify(profile));
        status((isMetaMask ? "MetaMask 测试账户" : "本机测试钱包") + "已连接 · " + address);
    }
    function identity() {
        if (!signer || !address || !profile) throw Error("请先连接测试钱包");
    }
    async function enroll() {
        identity();
        const holder = address,
            keys = profile.keys,
            selected = signer,
            version = epoch;
        const query = () => api("/api/onboard", { holder });
        const check = () => {
            if (epoch !== version) throw Error("账户已更改，请重新登记");
        };
        let info = await query();
        if (BigInt(info.commitment) && BigInt(info.commitment) !== BigInt(commitmentForKeys(keys))) {
            throw Error("此地址已绑定另一组隐私密钥，请使用原浏览器资料或更换测试地址");
        }
        if (!BigInt(info.commitment)) {
            status("在钱包内生成持有人绑定证明…");
            const { a, b, c: pc, signals } = await bindingProof(keys, info.bindingContext);
            check();
            const signature = await selected.signTypedData(
                { name: "ERC8498 Holder Binding", version: "1", chainId: c.chainId, verifyingContract: c.holders },
                {
                    Bind: [
                        { name: "holder", type: "address" },
                        { name: "commitment", type: "uint256" },
                    ],
                },
                { holder, commitment: signals[0] },
            );
            check();
            await api("/api/register", { holder, signature, a, b, c: pc, signals });
        }
        await api("/api/fund", { holder });
        // The holder submits mint and Initialize. A retry after either confirmed step resumes from on-chain state.
        for (let i = 0; i < 2; i++) {
            info = await query();
            if (!info.next) break;
            check();
            status(info.token ? "确认初始化贡献记录…" : "确认铸造测试 SBT…");
            let data = mintCall;
            if (info.token) {
                const owner = await rpc.call({ to: c.sbt, data: ownerCall(info.token) });
                if (getAddress(abi.decode(["address"], owner)[0]) !== holder)
                    throw Error("凭证持有人与当前账户不匹配");
                checkInitialization(info.next, info.token);
                data = info.next;
            }
            check();
            const tx = await selected.sendTransaction({ to: c.sbt, data });
            check();
            // A quiet Anvil may mine no further blocks. Query this receipt directly.
            const until = Date.now() + 60000;
            let receipt;
            while (Date.now() < until && !(receipt = await rpc.getTransactionReceipt(tx.hash))) {
                await new Promise((resolve) => setTimeout(resolve, 250));
            }
            if (receipt?.status !== 1) throw Error("钱包交易未确认");
        }
        const issued = await api("/api/issue", { holder });
        check();
        profile.token = issued.token;
        localStorage.setItem(prefix + holder, JSON.stringify(profile));
        status("登记完成 · 两项贡献已签发 · SBT #" + issued.token);
    }
    async function prove() {
        identity();
        held = undefined;
        el("wallet-proof").textContent = "";
        delete el("wallet-status").dataset.timings;
        if (!profile.token) throw Error("请先登记两项测试贡献");
        if (!sessionId) throw Error("请通过北门或南门二维码打开会话");
        const version = epoch;
        const requestStart = performance.now();
        const [r, snapshot] = await Promise.all([api("/api/session/" + sessionId), api("/api/snapshot")]);
        const session = readSession(r, c);
        const publicSyncMs = performance.now() - requestStart;
        status("正在本机生成 Groth16 资格证明…");
        const {
            a,
            b,
            c: pc,
            signals,
            ms,
            timings,
        } = await admissionProof(profile.keys, { address, tokenId: profile.token }, snapshot, session);
        if (epoch !== version) throw Error("账户已更改，请重新生成证明");
        held = { a, b, c: pc, signals };
        el("wallet-status").dataset.timings = JSON.stringify({ ...timings, publicSyncMs });
        el("wallet-proof").textContent = JSON.stringify(held, null, 2);
        status("证明已生成 · " + Math.round(ms) + " ms · 等待提交");
    }
    async function redeem() {
        if (!held) throw Error("请先在本机生成资格证明");
        status("等待链上核销回执…");
        const result = await api("/api/session/" + sessionId + "/redeem", held);
        status((result.status ? "核销成功" : "拒绝核销") + " · " + result.reason + " · " + result.tx);
    }
    for (const [i, fn] of [() => choose(false), () => choose(true), enroll, prove, redeem].entries())
        action(accountButtons[i], "wallet-status", fn);
}
async function issuer() {
    const select = el("issued");
    async function list() {
        const rows = await api("/api/issued");
        const previous = select.value;
        select.replaceChildren(
            ...rows.map(
                (row) =>
                    new Option(
                        "#" + row.token + " · " + row.holder + (row.revoked ? " · 已撤销 B" : ""),
                        row.token,
                    ),
            ),
        );
        if (rows.some((r) => r.token === previous)) select.value = previous;
    }
    await list();
    setInterval(() => list().catch((e) => (el("issuer-status").textContent = e.message)), 2000);
    action("revoke", "issuer-status", async () => {
        if (!select.value) throw Error("请先登记测试贡献");
        const r = await api("/api/revoke", { token: select.value });
        el("issuer-status").textContent = "贡献 B 已撤销 · " + r.tx;
        await list();
    });
}
async function main() {
    const route = location.pathname.slice(1) || "home";
    const view = ["north", "south"].includes(route) ? "gate" : route;
    document.querySelectorAll("[data-view]").forEach((s) => (s.hidden = s.dataset.view !== view));
    if (view === "gate") await gate(route);
    if (view === "issuer") await issuer();
    if (view === "wallet") await wallet(await api("/api/config"));
}
main().catch((e) => {
    const visible = document.querySelector("[data-view]:not([hidden]) output");
    if (visible) visible.textContent = e.message;
});
