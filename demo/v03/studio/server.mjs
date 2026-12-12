import { signedRequest } from "./qr.mjs";
import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { Transaction } from "ethers";
import { checkInitialization, mintCall } from "./consent.mjs";
import { startChain } from "./chain.mjs";

const [rpc, artifacts, bind, admission, port, lan, cert, key] = process.argv.slice(2);
const dir = path.dirname(fileURLToPath(import.meta.url));
const web = createRequire(new URL("../web/package.json", import.meta.url));
const QR = web("qrcode");
const bundle = await web("esbuild").build({
    entryPoints: [path.join(dir, "app.mjs")],
    bundle: true,
    format: "iife",
    minify: true,
    write: false,
});
if (
    lan &&
    !Object.values(os.networkInterfaces())
        .flat()
        .some((i) => i?.address === lan && !i.internal)
)
    throw Error("Unknown LAN address");
const scheme = cert ? "https" : "http";
const origin = scheme + "://" + (lan || "127.0.0.1") + ":" + port;
const hosts = new Set(["localhost:" + port, "127.0.0.1:" + port, ...(lan ? [lan + ":" + port] : [])]);
const chain = await startChain(rpc, artifacts, bind, admission);
const files = new Map([
    ["/studio.css", ["text/css", path.join(dir, "studio.css")]],
    ["/snark.min.js", ["text/javascript", path.join(dir, "../node_modules/snarkjs/build/snarkjs.min.js")]],
]);
for (const [name, folder] of [
    ["HolderBind", bind],
    ["PrivateAdmission", admission],
]) {
    files.set("/params/" + name + ".wasm", ["application/wasm", path.join(folder, name + "_js", name + ".wasm")]);
    files.set("/params/" + name + ".zkey", ["application/octet-stream", path.join(folder, "dev.zkey")]);
}
const stringify = (x) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v));
const fail = (status, message) => Object.assign(Error(message), { status });
const readMethods = new Set([
    "eth_chainId",
    "net_version",
    "web3_clientVersion",
    "eth_blockNumber",
    "eth_getBalance",
    "eth_getTransactionCount",
    "eth_getCode",
    "eth_gasPrice",
    "eth_maxPriorityFeePerGas",
    "eth_feeHistory",
    "eth_getBlockByNumber",
    "eth_getBlockByHash",
    "eth_estimateGas",
    "eth_call",
    "eth_getTransactionByHash",
    "eth_getTransactionReceipt",
]);
async function rpcRequest({ id, method, params = [] }) {
    try {
        if (method === "eth_sendRawTransaction") {
            const tx = Transaction.from(params[0]);
            if (tx.chainId !== 31337n || tx.to !== chain.sbt.target || tx.value !== 0n || !tx.from)
                throw Error("Only signed demo mint and initialization transactions are accepted");
            if (tx.data !== mintCall) {
                const { token } = await chain.onboard(tx.from);
                if (!token) throw Error("Missing holder credential");
                checkInitialization(tx.data, token);
            }
        } else if (!readMethods.has(method)) throw Error("RPC method unavailable");
        return { jsonrpc: "2.0", id, result: await chain.provider.send(method, params) };
    } catch (err) {
        return { jsonrpc: "2.0", id, error: { code: -32000, message: err.shortMessage || err.message } };
    }
}
const word = (x) => typeof x === "string" && /^(0x[0-9a-f]{1,64}|[0-9]{1,77})$/i.test(x);
const pair = (x) => Array.isArray(x) && x.length === 2 && x.every(word);
function validProof(p, size) {
    return (
        p &&
        pair(p.a) &&
        pair(p.c) &&
        Array.isArray(p.b) &&
        p.b.length === 2 &&
        p.b.every(pair) &&
        Array.isArray(p.signals) &&
        p.signals.length === size &&
        p.signals.every(word)
    );
}
let queue = Promise.resolve();
function mutate(work) {
    const job = queue.then(work);
    queue = job.catch(() => {});
    return job;
}
async function payload(req) {
    if (!req.headers["content-type"]?.includes("application/json")) throw fail(415, "JSON required");
    const parts = [];
    let length = 0;
    for await (const chunk of req) {
        length += chunk.length;
        if (length > 65536) throw fail(413, "Request too large");
        parts.push(chunk);
    }
    try {
        return JSON.parse(Buffer.concat(parts).toString());
    } catch {
        throw fail(400, "Invalid JSON");
    }
}
const listener = async (req, res) => {
    const send = (value, type = "application/json", status = 200) => {
        res.writeHead(status, {
            "Content-Type": type,
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer",
        });
        res.end(type === "application/json" ? stringify(value) : value);
    };
    try {
        const host = req.headers.host;
        if (!hosts.has(host)) throw fail(403, "Unrecognized host");
        const local =
            (host === "127.0.0.1:" + port || host === "localhost:" + port) &&
            req.socket.remoteAddress === "127.0.0.1";
        const u = new URL(req.url, scheme + "://" + host);
        const p = u.pathname;
        if (req.method === "POST" && p !== "/rpc" && req.headers.origin !== u.origin)
            throw fail(403, "Invalid origin");
        if (req.method === "POST" && p === "/rpc") {
            // Wallet extensions may send RPC without a page Origin. This interface has no unlocked send/sign or node controls.
            const v = await payload(req);
            if (Array.isArray(v) && v.length > 32) throw fail(413, "Too many requests");
            return send(Array.isArray(v) ? await Promise.all(v.map(rpcRequest)) : await rpcRequest(v));
        }
        if (req.method === "GET") {
            if (["/", "/wallet", "/north", "/south", "/issuer"].includes(p)) {
                if (!local && p === "/issuer") throw fail(403, "Operator access requires loopback");
                return send(fs.readFileSync(path.join(dir, "index.html")), "text/html; charset=utf-8");
            }
            if (p === "/app.js") return send(Buffer.from(bundle.outputFiles[0].contents), "text/javascript");
            if (files.has(p)) {
                const [type, file] = files.get(p);
                res.writeHead(200, {
                    "Content-Type": type,
                    "Content-Length": fs.statSync(file).size,
                    "X-Content-Type-Options": "nosniff",
                });
                fs.createReadStream(file)
                    .on("error", () => res.destroy())
                    .pipe(res);
                return;
            }
            if (p === "/api/config") return send(chain.config);
            if (p === "/api/snapshot") return send(await chain.snapshot());
            if (p === "/api/issued" && local) return send([...chain.issued.values()]);
            const m = p.match(/^\/api\/session\/(0x[0-9a-f]{64})(\/qr)?$/);
            if (m && chain.sessions.has(m[1])) {
                const { data, latest, accepted } = chain.sessions.get(m[1]);
                const url = origin + "/wallet?session=" + m[1] + "#" + signedRequest(chain.config, data);
                if (m[2]) return send(await QR.toBuffer(url, { width: 360, margin: 4 }), "image/png");
                return send({ ...data, url, latest, accepted });
            }
        }
        if (req.method === "POST") {
            const b = await payload(req);
            if (p === "/api/gate" && local && ["north", "south"].includes(b.entrance)) {
                const data = await chain.openGate(b.entrance);
                return send({ nonce: data.s.nonce });
            }
            if (p === "/api/onboard") return send(await chain.onboard(b.holder));
            if (p === "/api/register" && validProof(b, 3)) {
                await mutate(() => chain.register(b));
                return send({ registered: true });
            }
            if (p === "/api/fund") {
                await mutate(() => chain.fund(b.holder));
                return send({ funded: true });
            }
            if (p === "/api/issue") return send(await mutate(() => chain.issue(b.holder)));
            if (p === "/api/revoke" && local) return send(await mutate(() => chain.revoke(String(b.token))));
            const m = p.match(/^\/api\/session\/(0x[0-9a-f]{64})\/redeem$/);
            if (m && chain.sessions.has(m[1])) {
                if (Object.keys(b).sort().join() !== "a,b,c,signals" || !validProof(b, 9))
                    throw fail(400, "Expected a, b, c and nine public signals");
                return send(await chain.redeem(m[1], b));
            }
        }
        throw fail(404, "Not found");
    } catch (e) {
        send({ error: e.shortMessage || e.message }, "application/json", e.status || 400);
    }
};
for (const ip of ["127.0.0.1", ...(lan ? [lan] : [])]) {
    const server = cert
        ? https.createServer({ cert: fs.readFileSync(cert), key: fs.readFileSync(key) }, listener)
        : http.createServer(listener);
    await new Promise((resolve, reject) => server.once("error", reject).listen(Number(port), ip, resolve));
    console.log("Admission studio ready:", scheme + "://" + ip + ":" + port);
}
