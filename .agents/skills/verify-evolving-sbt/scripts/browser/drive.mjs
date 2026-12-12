import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";
import jsQR from "jsqr";

const [origin, evidence] = process.argv.slice(2);
const project = createRequire(path.resolve("demo/v03/package.json"));
const { id, zeroPadValue, toBeHex, verifyTypedData } = project("ethers");
const config = await (await fetch(origin + "/api/config")).json();
assert.equal(config.chainId, 31337);
const browser = await chromium.launch(process.env.PSTACK_CHROME ? { executablePath: process.env.PSTACK_CHROME } : {});
const report = { mode: "headless Chromium, local browser wallets, rendered QR pixel decoding", browser: browser.version(),
    instance: config.instance, gate: config.gate, steps: [], decodedQR: [], proving: [], submissions: [] };
const save = () => fs.writeFileSync(path.join(evidence, "browser-actions.json"), JSON.stringify(report, null, 2) + "\n");
function step(label) { report.steps.push(label); save(); console.log(label); }
async function rpc(method, params) {
    const response = await fetch(origin + "/rpc", { method:"POST", headers:{"content-type":"application/json", origin},
        body: JSON.stringify({jsonrpc:"2.0",id:1,method,params}) });
    const data = await response.json();
    assert.ok(data.result, JSON.stringify(data.error));
    return data.result;
}

async function session(context, entrance) {
    const gate = await context.newPage();
    await gate.goto(origin + "/" + entrance);
    await gate.waitForFunction(() => document.getElementById("qr").naturalWidth > 0 && document.getElementById("wallet-link").search);
    const pixels = await gate.locator("#qr").evaluate((img) => {
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
        const ctx = canvas.getContext("2d"); ctx.drawImage(img, 0, 0);
        return {width: canvas.width, height: canvas.height, rgba: Array.from(ctx.getImageData(0, 0, canvas.width, canvas.height).data)};
    });
    const qr = jsQR(Uint8ClampedArray.from(pixels.rgba), pixels.width, pixels.height);
    const href = await gate.locator("#wallet-link").getAttribute("href");
    assert.equal(qr?.data, new URL(href, origin).href);
    const nonce = new URL(qr.data).searchParams.get("session");
    assert.match(nonce, /^0x[0-9a-f]{64}$/i);
    const bytes = Buffer.from(new URL(qr.data).hash.slice(1), "base64url");
    assert.equal(bytes.length, 249);
    const hex = (start, len) => "0x" + bytes.subarray(start, start + len).toString("hex");
    const challenge = { eventId: hex(28, 32), benefitId: hex(60, 32), entranceId: hex(92, 32),
        relayer: hex(124, 20), nonce: hex(144, 32), deadline: bytes.readBigUInt64BE(176).toString() };
    assert.equal(Number(bytes.readBigUInt64BE(0)), config.chainId);
    assert.equal(hex(8, 20), config.gate.toLowerCase());
    assert.equal(challenge.eventId, config.eventId);
    assert.equal(challenge.benefitId, config.benefitId);
    assert.equal(challenge.entranceId, id(entrance));
    assert.equal(challenge.nonce, nonce);
    const types = {Session: Object.keys(challenge).map((name, i) => ({name, type: ["bytes32", "bytes32", "bytes32", "address", "bytes32", "uint64"][i]}))};
    const domain = {name:"PrivateContributionAdmission", version:"1", chainId:config.chainId, verifyingContract:config.gate};
    assert.equal(verifyTypedData(domain, types, challenge, hex(184,65)), config.gateSigner);
    report.decodedQR.push({entrance, payloadBytes:bytes.length, signer:config.gateSigner, challenge});
    step("Decoded rendered " + entrance + " QR and matched the displayed wallet link");
    return { gate, nonce, link: qr.data, entrance };
}

async function openAndProve(context, request, enroll) {
    const wallet = await context.newPage();
    await wallet.goto(request.link);
    await wallet.waitForFunction(() => typeof document.querySelector("#local-wallet").onclick === "function");
    await wallet.locator("#local-wallet").click();
    await wallet.getByText(/本机测试钱包已连接/).waitFor();
    if (enroll) {
        const issued = wallet.waitForResponse((r) => r.url() === origin + "/api/issue" && r.request().method() === "POST");
        await wallet.locator("#enroll").click();
        const response = await issued;
        assert.ok(response.ok());
        request.token = (await response.json()).token;
        assert.ok(request.token);
        await wallet.getByText(/登记完成/).waitFor();
        step("Holder enrolled and received two signed contributions");
    }
    const provingRequests = [];
    const observe = (req) => {
        const url = new URL(req.url());
        if (url.origin === origin) provingRequests.push({ path: url.pathname, method: req.method(), query: Boolean(url.search) });
    };
    wallet.on("request", observe);
    await wallet.locator("#prove").click();
    await wallet.getByText(/证明已生成/).waitFor({ timeout: 120000 });
    wallet.off("request", observe);
    const envelope = JSON.parse(await wallet.locator("#wallet-proof").innerText());
    assert.equal(envelope.signals.length, 9);
    const assets = await wallet.evaluate(() => performance.getEntriesByType("resource")
        .filter((r) => new URL(r.name).pathname.startsWith("/params/"))
        .map((r) => ({ path: new URL(r.name).pathname, encodedBytes: r.encodedBodySize })));
    for (const suffix of [".wasm", ".zkey"]) assert.ok(assets.some((r) => r.path === "/params/PrivateAdmission" + suffix));
    assert.ok(provingRequests.some((r) => r.method === "GET" && r.path === "/api/snapshot" && !r.query));
    assert.ok(provingRequests.filter((r) => r.path.startsWith("/api/")).every((r) =>
        r.method === "GET" && !r.query && ["/api/snapshot", "/api/session/" + request.nonce].includes(r.path)));
    const status = await wallet.locator("#wallet-status").innerText();
    const millis = status.match(/(\d+)\s*ms/);
    assert.ok(millis);
    report.proving.push({ entrance: request.entrance, viewport: wallet.viewportSize(), reportedMs: Number(millis[1]), assets, provingRequests });
    step("Wallet generated a presentation before submitting to " + request.entrance);
    return wallet;
}

async function redeem(wallet, request, reason) {
    const endpoint = `${origin}/api/session/${request.nonce}/redeem`;
    const pending = wallet.waitForResponse((r) => r.url() === endpoint && r.request().method() === "POST");
    await wallet.locator("#redeem").click();
    const response = await pending;
    const result = await response.json();
    const publicProof = response.request().postDataJSON();
    assert.deepEqual(Object.keys(publicProof).sort(), ["a", "b", "c", "signals"]);
    assert.equal(publicProof.signals.length, 9);
    assert.equal(result.reason, reason, JSON.stringify(result));
    const raw = await rpc("eth_getTransactionReceipt", [result.tx]);
    const block = await rpc("eth_getBlockByNumber", [raw.blockNumber, false]);
    const status = Number(reason === "PrivateAdmitted");
    assert.equal(raw.blockHash, block.hash);
    assert.equal(raw.transactionHash, result.tx);
    assert.equal(Number(raw.status), status);
    assert.equal(result.nonceUsed, Boolean(status) || reason === "NonceUsed");
    assert.equal(raw.to.toLowerCase(), config.gate.toLowerCase());
    assert.equal(raw.logs.length, status);
    const current = await (await fetch(origin + "/api/session/" + request.nonce)).json();
    if (status) assert.deepEqual(raw.logs[0].topics, [id("PrivateAdmitted(bytes32,bytes32,uint256)"),
        current.s.entranceId, current.digest, zeroPadValue(toBeHex(publicProof.signals[5]), 32)]);
    await request.gate.waitForFunction((tx) => document.getElementById("gate-payload").textContent.includes(tx), result.tx);
    await request.gate.screenshot({path:path.join(evidence, reason + ".png")});
    const display = await request.gate.locator("#gate-status").innerText();
    assert.equal(display, reason === "NonceUsed" ? "PrivateAdmitted" : reason);
    if (reason === "NonceUsed") {
        assert.notEqual(current.accepted.tx, result.tx);
        assert.equal(current.accepted.tx, report.submissions[0].receipt.transactionHash);
    }
    await wallet.getByText(new RegExp(reason)).waitFor();
    report.submissions.push({reason, status, entrance:request.entrance, nonce:request.nonce, display, publicProof, receipt:raw});
    step("Gate displayed " + display + "; " + reason + " receipt " + result.tx);
    return publicProof.signals;
}

try {
    assert.equal(await rpc("eth_chainId", []), "0x7a69");
    assert.notEqual(await rpc("eth_getCode", [config.gate, "latest"]), "0x");
    step("Identified live chain and deployed gate bytecode");
    const operator = await browser.newContext();
    const alice = await browser.newContext();
    const bob = await browser.newContext({ viewport:{width:393,height:852}, isMobile:true, hasTouch:true });
    for (const context of [operator, alice, bob]) context.setDefaultTimeout(90000);
    const north = await session(operator, "north");
    const northWallet = await openAndProve(alice, north, true);
    const admitted = await redeem(northWallet, north, "PrivateAdmitted");
    await redeem(northWallet, north, "NonceUsed");
    step("A rejected retry preserved the first successful receipt and admission display");
    const south = await session(operator, "south");
    assert.notEqual(north.nonce, south.nonce);
    const southWallet = await openAndProve(alice, south, false);
    const duplicate = await redeem(southWallet, south, "AlreadyConsumed");
    assert.equal(admitted[5], duplicate[5]);
    step("Same holder and event yielded the same spent nullifier at both entrances");
    const fresh = await session(operator, "north");
    const pending = await openAndProve(bob, fresh, true);
    assert.ok(await pending.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    const issuer = await operator.newPage();
    await issuer.goto(origin + "/issuer");
    await issuer.locator("#issued").selectOption(String(fresh.token));
    const revokeResponse = issuer.waitForResponse((r) => r.url() === origin + "/api/revoke" && r.request().method() === "POST");
    await issuer.locator("#revoke").click();
    const revoked = await (await revokeResponse).json();
    assert.equal(revoked.revoked,true);
    const withdrawal = await rpc("eth_getTransactionReceipt",[revoked.tx]);
    assert.equal(Number(withdrawal.status),1);
    report.withdrawal = withdrawal;
    step("Issuer withdrew this wallet’s second contribution after proof generation");
    const stale = await redeem(pending, fresh, "StaleValidityRoot");
    assert.notEqual(stale[5], admitted[5]);
    assert.ok(BigInt(withdrawal.blockNumber) < BigInt(report.submissions.at(-1).receipt.blockNumber));
    let newSubmissions = 0;
    pending.on("request", (r) => { if (r.method() === "POST" && r.url().endsWith("/redeem")) newSubmissions++; });
    await pending.locator("#prove").click();
    await pending.getByText(/当前有效且互异的贡献不足/).waitFor();
    assert.equal((await pending.locator("#wallet-proof").innerText()).trim(), "");
    await pending.locator("#redeem").click();
    await pending.getByText(/请先在本机生成资格证明/).waitFor();
    assert.equal(newSubmissions, 0);
    step("Revoked wallet cleared the old proof, rejected a fresh request, and sent no second submission");
    report.passed = true;
} finally { save(); await browser.close(); }
