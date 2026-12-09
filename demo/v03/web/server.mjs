import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import QRCode from "qrcode";
import { build } from "esbuild";
import { setupFixture, json } from "../fixture.mjs";

const [rpc, artifacts, params, port, lan] = process.argv.slice(2);
const dir = path.dirname(fileURLToPath(import.meta.url));
if (lan && !Object.values(os.networkInterfaces()).flat().some(i => i?.family === "IPv4" && !i.internal && i.address === lan &&
    /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(lan))) throw Error("Choose a private IPv4 address of this computer");
const publicOrigin = "http://" + (lan || "127.0.0.1") + ":" + port;
const localHosts = ["localhost:" + port, "127.0.0.1:" + port];
const session = randomBytes(12).toString("hex");
const pairingCode = randomBytes(12).toString("hex");
const {gate, provider, wallets, secrets} = await setupFixture(rpc, artifacts, params);
await provider.send("evm_setNextBlockTimestamp", [Math.floor(Date.now()/1000)]);
await provider.send("evm_mine", []);
const requests = new Map();
const walletBundle = (await build({entryPoints:[path.join(dir, "wallet.mjs")], bundle:true, minify:true, write:false, format:"esm"})).outputFiles[0].contents;
const files = new Map([
    ["/style.css", ["text/css", path.join(dir,"style.css")]],
    ["/ui.js", ["application/javascript", path.join(dir,"ui.js")]],
    ["/font.woff2", ["font/woff2", path.join(dir,"node_modules/@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-standard-normal.woff2")]],
    ["/snark.min.js", ["application/javascript", path.join(dir,"../node_modules/snarkjs/build/snarkjs.min.js")]],
    ["/presentation.wasm", ["application/wasm", path.join(params,"Presentation_js/Presentation.wasm")]],
    ["/dev.zkey", ["application/octet-stream", path.join(params,"dev.zkey")]]
]);
const failure = (status, message) => Object.assign(new Error(message), {status});
const now = () => Math.floor(Date.now()/1000);
function view(r) {
    const {busy, ...publicData} = r;
    return {...publicData, status:r.receipt ? "verified" : busy ? "submitting" : now() > r.deadline ? "expired" : "waiting"};
}
async function body(req) {
    if (!req.headers["content-type"]?.startsWith("application/json")) throw failure(415,"需要 JSON 请求。");
    let data = "";
    for await (const part of req) {
        data += part;
        if (data.length > 8192) throw failure(413,"请求太大。");
    }
    try { return JSON.parse(data || "{}"); } catch { throw failure(400,"无法读取请求。"); }
}

const server = http.createServer(async (req,res) => {
    const send = (value, type="application/json", status=200) => {
        res.writeHead(status, {"Content-Type":type,"Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"});
        res.end(type === "application/json" ? json(value) : value);
    };
    try {
        const host = req.headers.host;
        if (![...localHosts, ...(lan ? [lan+":"+port] : [])].includes(host)) throw failure(403,"未知的主机地址。");
        const local = localHosts.includes(host) && ["127.0.0.1","::1","::ffff:127.0.0.1"].includes(req.socket.remoteAddress);
        const pathname = new URL(req.url, "http://"+host).pathname;
        if (req.method === "POST" && req.headers.origin !== "http://"+host) throw failure(403,"请求来源无效。");
        if (req.method === "GET" && (pathname === "/" || /^\/p\/[a-f0-9]{32}$/.test(pathname))) {
            return send(fs.readFileSync(path.join(dir,"index.html")), "text/html; charset=utf-8");
        }
        if (req.method === "GET" && files.has(pathname)) {
            const [type,file] = files.get(pathname);
            res.writeHead(200, {"Content-Type":type, "Cache-Control":"no-cache"});
            fs.createReadStream(file).pipe(res); return;
        }
        if (pathname === "/wallet.js" && req.method === "GET") return send(Buffer.from(walletBundle),"application/javascript");
        if (pathname === "/api/studio" && req.method === "GET" && local) {
            return send({requests:[...requests.values()].reverse().map(view), network:"Anvil", session});
        }
        if (pathname === "/api/new" && req.method === "POST" && local) {
            await body(req);
            const id = randomBytes(16).toString("hex"), nonce = "0x"+randomBytes(32).toString("hex");
            const created = now(), deadline = created + 300;
            const request = {id, created, deadline, nonce, challenge:String(await gate.challengeOf(nonce, deadline)),
                url:publicOrigin+"/p/"+id, busy:false, receipt:null};
            requests.set(id,request); return send(view(request));
        }
        if (pathname === "/api/wallet" && req.method === "POST") {
            const input = await body(req);
            if (!local && input.code !== pairingCode) throw failure(403,"请使用启动终端中的演示钱包配对码。");
            return send({session, holder:wallets[0].address, secret:String(secrets[0]), slot:0});
        }
        const match = /^\/api\/request\/([a-f0-9]{32})(?:\/(qr|snapshot|present))?$/.exec(pathname);
        const r = match && requests.get(match[1]);
        if (!r) throw failure(404,"请求不存在，或本地节点已重启。");
        const op = match[2];
        if (req.method === "GET" && !op) return send({...view(r),local,session});
        if (req.method === "GET" && op === "qr") return send(await QRCode.toBuffer(r.url, {width:320,margin:4}),"image/png");
        if (req.method === "GET" && op === "snapshot") {
            const [masks, leaves, root] = await gate.snapshot(); return send({masks,leaves,root});
        }
        if (req.method !== "POST" || op !== "present") throw failure(405,"请求方式无效。");
        const data = await body(req);
        if (view(r).status !== "waiting") throw failure(409,"此请求已过期、已完成或正在验证。");
        const {a,b,c,signals} = data;
        const word = x => typeof x === "string" && /^(?:0x[0-9a-f]{1,64}|[0-9]{1,77})$/i.test(x);
        const pair = x => Array.isArray(x) && x.length===2 && x.every(word);
        if (!pair(a)||!pair(c)||!Array.isArray(b)||b.length!==2||!b.every(pair)||
            !Array.isArray(signals)||signals.length!==3||!signals.every(word)) throw failure(400,"证明格式无效。");
        r.busy = true;
        try {
            const args = [r.nonce,r.deadline,a,b,c,signals];
            await gate.present.staticCall(...args);
            const receipt = await (await gate.present(...args)).wait();
            const matched = receipt.logs.some(l => l.address.toLowerCase() === gate.target.toLowerCase() &&
                gate.interface.parseLog(l)?.args.challenge === BigInt(r.challenge));
            if (!matched || receipt.status !== 1) throw Error("receipt mismatch");
            r.receipt = {tx:receipt.hash, gas:String(receipt.gasUsed), block:receipt.blockNumber, signals:signals.map(x=>String(BigInt(x))),
                event:"Verified", contract:gate.target, sender:receipt.from};
        } catch (err) {
            const stale = err.data === gate.interface.getError("StaleRoot").selector;
            throw failure(stale ? 409 : 422, stale ? "状态已更新，请重新出示。" : "链上验证未通过。");
        } finally { r.busy = false; }
        send(view(r));
    } catch (e) { send({error:e.status ? e.message : "本地服务暂时无法完成请求。"}, "application/json",e.status||500); }
});
server.listen(Number(port),lan ? "0.0.0.0" : "127.0.0.1",() => {
    console.log("Proof Studio → http://127.0.0.1:"+port);
    if (lan) console.log("手机钱包配对码（请单独输入）:",pairingCode);
});
