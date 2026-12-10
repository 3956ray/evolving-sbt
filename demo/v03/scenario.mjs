import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { hexlify, id, randomBytes } from "ethers";
import { groth16 } from "snarkjs";
import { setupFixture, json, ns } from "./fixture.mjs";

const [url, artifacts, params, evidenceDir] = process.argv.slice(2);

async function run() {
    const { provider, gate, reviewer, sbt, policy, registry, wallets, secrets, hash, setupGas } = await setupFixture(url, artifacts, params);
    const result = { profile: "two holders, first three slots, threshold two", setupGas, checks: [], measurements: [] };
    function pass(label) {
        result.checks.push(label);
        console.log("PASS", label);
    }
    async function request() {
        const nonce = hexlify(randomBytes(32));
        const deadline = (await provider.getBlock("latest")).timestamp + 300;
        return { nonce, deadline, challenge: await gate.challengeOf(nonce, deadline) };
    }
    // Wallet entry point. All wallets fetch the same cohort-wide snapshot; identity and opening stay local.
    async function prove(req, slot, secret, forcePair, snapshot) {
        const [masks, leaves, root] = snapshot ?? await gate.snapshot();
        const flags = [0, 1, 2].map(bit => Number((masks[slot] >> BigInt(bit)) & 1n));
        const pair = forcePair ?? flags.indexOf(1);
        if (pair === -1) return null;
        const response = hash(secret, req.challenge);
        const witness = { root, challenge: req.challenge, response, holder: BigInt(wallets[slot].address), secret,
            right: slot, sibling: leaves[1-slot], otherMask: masks[1-slot], eligible: flags, choose: flags.map((_, i) => Number(i === pair)) };
        const start = performance.now();
        const { proof, publicSignals } = await groth16.fullProve(JSON.parse(json(witness)),
            path.join(params, "Presentation_js/Presentation.wasm"), path.join(params, "dev.zkey"));
        const ms = performance.now() - start;
        const args = JSON.parse("[" + await groth16.exportSolidityCallData(proof, publicSignals) + "]");
        assert.deepEqual(args[3].map(BigInt), [root, req.challenge, response]);
        return { args, ms };
    }
    // Benchmark successful verifier calls at one fixed pre-transaction block. Bypass
    // client batching, gas estimation and mining so the samples measure local RPC + EVM.
    async function sampleVerification(args) {
        const block = await provider.send("eth_blockNumber", []);
        const tx = { from: reviewer.address, to: gate.target, data: gate.interface.encodeFunctionData("present", args) };
        const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [tx, block] });
        const samples = [];
        for (let i = 0; i < 32; i++) {
            const start = performance.now();
            const reply = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body });
            const payload = await reply.json();
            const elapsed = performance.now() - start;
            assert.equal(payload.result, "0x", json(payload.error));
            if (i >= 2) samples.push(elapsed);
        }
        return samples;
    }
    async function approve(label, req, submission) {
        const args = [req.nonce, req.deadline, ...submission.args];
        const samples = process.env.V03_BENCHMARK === "1" ? await sampleVerification(args) : [];
        const started = performance.now();
        const receipt = await (await gate.present(...args)).wait();
        const receiptMs = performance.now() - started;
        const events = receipt.logs.map(log => gate.interface.parseLog(log));
        assert.equal(events.length, 1);
        assert.equal(events[0].name, "Verified");
        assert.equal(events[0].args.challenge, req.challenge);
        assert.equal(await gate.accepted(req.challenge), true);
        assert.equal(receipt.from, reviewer.address);
        const calldata = (await provider.getTransaction(receipt.hash)).data;
        const decoded = gate.interface.parseTransaction({ data: calldata });
        assert.equal(decoded.name, "present");
        const fields = decoded.fragment.inputs.map(input => input.name);
        assert.deepEqual(fields, ["nonce", "deadline", "a", "b", "c", "signals"]);
        assert.equal(receipt.logs[0].address, gate.target);
        assert.deepEqual(Array.from(decoded.args.signals), submission.args[3].map(BigInt));
        const visible = { fields, nonce: req.nonce, deadline: req.deadline, proof: submission.args.slice(0,3),
            publicSignals: submission.args[3], from: receipt.from, to: receipt.to,
            calldata,
            event: { name: "Verified", challenge: req.challenge }, tx: receipt.hash };
        fs.writeFileSync(path.join(evidenceDir, label + ".json"), json(visible));
        result.measurements.push({ label, proveMs: Math.round(submission.ms), transactionGas: receipt.gasUsed, receiptMs: +receiptMs.toFixed(2) });
        if (samples.length) (result.verifyCallMs ??= {})[label] = samples;
        pass(label);
    }
    async function reject(req, submission, expected) {
        await assert.rejects(gate.present.staticCall(req.nonce, req.deadline, ...submission.args),
            error => error.data === gate.interface.getError(expected).selector);
        pass(expected + " for request " + req.nonce.slice(0,10));
    }

    const first = await request();
    const good = await prove(first, 0, secrets[0]);
    const bobRequest = await request();
    await approve("bob-qualified-with-alternate-pair", bobRequest, await prove(bobRequest, 1, secrets[1], 1));
    const other = await request();
    await reject(other, good, "InvalidRequest");
    assert.equal(await gate.accepted(other.challenge), false);
    const corrupt = structuredClone(good);
    corrupt.args[3][2] = (BigInt(corrupt.args[3][2]) + 1n).toString();
    await reject(first, corrupt, "InvalidProof");
    assert.equal(await gate.accepted(first.challenge), false);
    await approve("alice-qualified", first, good);
    await reject(first, good, "InvalidRequest");
    const expired = await request();
    const expiringProof = await prove(expired, 0, secrets[0]);
    await provider.send("evm_setNextBlockTimestamp", [expired.deadline + 1]);
    await provider.send("evm_mine", []);
    await reject(expired, expiringProof, "InvalidRequest");
    assert.equal(await gate.accepted(expired.challenge), false);
    // These calls exercise the circuit on invalid witnesses; only constraint failures count.
    const failsConstraint = error => /assert fail|constraint/i.test(String(error));
    await assert.rejects(prove(other, 0, secrets[1]), failsConstraint);
    pass("another holder's secret cannot open Alice's binding");

    const pending = await request();
    const waiting = await prove(pending, 0, secrets[0]);
    await (await registry.revoke(2, 1, 1, id("2:experience:2"))).wait();
    assert.equal(await policy.eligible(2, [0,1]), false);
    await reject(pending, waiting, "StaleRoot");
    assert.equal(await gate.accepted(pending.challenge), false);
    await approve("alice-after-bob-revocation", pending, await prove(pending, 0, secrets[0]));
    const last = await request();
    const before = await prove(last, 0, secrets[0]);
    await (await registry.revoke(1, 1, 1, id("1:experience:2"))).wait();
    await reject(last, before, "StaleRoot");
    assert.equal(await gate.accepted(last.challenge), false);
    assert.equal(await sbt.recordCount(1, ns), 2n);
    assert.equal(await policy.eligible(1, [0,1]), false);
    assert.equal(await prove(last, 0, secrets[0]), null);
    await assert.rejects(prove(last, 0, secrets[0], 0), failsConstraint);
    const [masks, bindings, root] = await gate.snapshot();
    assert.ok(masks[1] > 0n);
    await assert.rejects(prove(last, 0, secrets[0], undefined, [[masks[1], masks[0]], bindings, root]), failsConstraint);
    pass("Alice's registered secret cannot use Bob's current eligibility mask");
    pass("Alice's withdrawn pair cannot satisfy the circuit; history still contains A and B");
    // Send the stale proof even though estimation would reject it. Verify the mined outcome.
    const revertedTx = await gate.present(last.nonce, last.deadline, ...before.args, { gasLimit: 2000000 });
    await assert.rejects(revertedTx.wait(), error => error.receipt?.status === 0);
    const failed = await provider.getTransactionReceipt(revertedTx.hash);
    assert.equal(failed.logs.length, 0);
    assert.equal(await gate.accepted(last.challenge), false);
    result.rejectedTransaction = { tx: failed.hash, status: failed.status, gasUsed: failed.gasUsed,
        reasonFromSimulation: "StaleRoot", requestConsumed: false };
    pass("stale presentation mined with status 0 and request remains unused");
    result.publicFields = ["request nonce", "deadline", "Groth16 proof", "cohort root", "challenge", "response"];
    result.event = "Verified(challenge)";
    console.table(result.measurements);
    const accepted = JSON.parse(fs.readFileSync(path.join(evidenceDir, "alice-qualified.json"), "utf8"));
    console.table([
        { source: "decoded transaction", fields: accepted.fields.join(", ") },
        { source: "public signals", fields: "cohort root, challenge, response" },
        { source: "transaction sender (reviewer)", fields: accepted.from },
        { source: "confirmed event", fields: accepted.event.name + "(challenge)" },
    ]);
    fs.writeFileSync(path.join(evidenceDir,"result.json"), json(result));
    await provider.destroy();
}
run().then(() => process.exit(0)).catch(error => { console.error(error); process.exit(1); });
