// Disposable fixture. Only the account holder signs the mint and initialization transactions.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { JsonRpcProvider, ZeroAddress, getAddress, parseEther, id } from "ethers";
import { setupAdmission } from "../admission-fixture.mjs";
import { rootsAndNullifier, syncAdmissionState, serializeAdmissionSnapshot } from "../admission-wallet.mjs";

export async function startChain(url, artifacts, binding, admission) {
    const provider = new JsonRpcProvider(url, undefined, {
        cacheTimeout: -1,
        pollingInterval: 100,
        batchMaxCount: 1,
    });
    const f = await setupAdmission(provider, url, artifacts, binding, admission);
    const app = await f.ledger("conference");
    const { sbt, holders, state, issuer, registry } = f;
    const issued = new Map();
    const sessions = new Map();
    const funded = new Set();
    const instance = randomUUID();
    await provider.send("evm_setNextBlockTimestamp", [Math.floor(Date.now() / 1000)]);
    await provider.send("evm_mine", []);
    const config = {
        instance,
        holders: holders.target,
        sbt: sbt.target,
        gate: app.gate.target,
        gateSigner: f.gateSigner.address,
        eventId: app.eventId,
        benefitId: f.benefitId,
        scope: app.scope,
        policyTag: f.policyTag,
        threshold: app.threshold,
        chainId: 31337,
    };
    async function onboard(address) {
        const holder = getAddress(address);
        const commitment = await holders.commitments(holder);
        const transfers = await sbt.queryFilter(sbt.filters.Transfer(ZeroAddress, holder));
        const token = transfers[0]?.args.tokenId;
        const revision = token ? (await sbt.stateOf(token, f.ns)).revision : 0n;
        let next;
        if (commitment && !token) next = sbt.interface.encodeFunctionData("mint");
        if (commitment && token && !revision) {
            next = sbt.interface.encodeFunctionData(
                "applyTransition",
                await f.transitionArgs(token, 0, f.emptyRecord),
            );
        }
        return { commitment, bindingContext: await holders.bindingContext(holder), token, revision, next };
    }
    async function register({ holder, signature, a, b, c, signals }) {
        assert.equal(BigInt(signals[1]), await holders.bindingContext(holder));
        await (await holders.registerFor(holder, signals[0], signature, signals[2], a, b, c)).wait();
    }
    async function fund(holder) {
        assert.ok(await holders.commitments(holder));
        if (!funded.has(getAddress(holder)) && (await provider.getBalance(holder)) < parseEther("0.01")) {
            await (await issuer.sendTransaction({ to: getAddress(holder), value: parseEther("0.03") })).wait();
            funded.add(getAddress(holder));
        }
    }
    async function issue(holder) {
        const { token, revision } = await onboard(holder);
        assert.ok(revision && token, "Initialize the namespace first");
        const count = Number(await sbt.recordCount(token, f.ns));
        for (let i = count + 1; i <= 2; i++)
            await f.transition(issuer, token, 1, f.record({ address: holder }, token, i));
        const key = String(token);
        if (!issued.has(key)) issued.set(key, { holder: getAddress(holder), token: key, revoked: false });
        return issued.get(key);
    }
    async function revoke(token) {
        const entry = issued.get(token);
        assert.ok(entry, "Unknown issued credential");
        if (entry.revoked) return entry;
        const receipt = await (await registry.revoke(token, 1, 0, id(token + ":claim:2"))).wait();
        entry.revoked = true;
        entry.tx = receipt.hash;
        return entry;
    }
    async function openGate(entrance) {
        const req = await f.session(app, entrance, entrance === "north" ? f.north : f.south);
        const data = { s: req.s, sig: req.sig, digest: req.digest, challenge: req.challenge, entrance };
        sessions.set(req.s.nonce, { data, req });
        return data;
    }
    async function redeem(id, proof) {
        const entry = sessions.get(id);
        assert.ok(entry, "Unknown session");
        const { req } = entry;
        const gate = app.gate.connect(req.relayer);
        // The expanded wallet envelope and the four-word contract call must describe the same statement.
        const context = [f.policyTag, app.scope, app.threshold, req.s.deadline, req.challenge];
        assert.deepEqual([3, 4, 6, 7, 8].map(i => BigInt(proof.signals[i])), context.map(BigInt),
            "Presentation fields do not match the signed gate session");
        const args = [req.s, req.sig, proof.a, proof.b, proof.c, rootsAndNullifier(proof.signals)];
        const preflightStart = performance.now();
        let rejection;
        try {
            await gate.redeemCompact.staticCall(...args);
        } catch (e) {
            if (!e.data) throw e;
            rejection = gate.interface.parseError(e.data)?.name;
            if (!rejection) throw e;
        }
        const broadcastStart = performance.now();
        const tx = await gate.redeemCompact(...args, { gasLimit: 2000000 });
        let receipt;
        try {
            receipt = await tx.wait();
        } catch (e) {
            if (!e.receipt) throw e;
            receipt = e.receipt;
        }
        const receiptAt = performance.now();
        assert.equal(receipt.to, app.gate.target);
        assert.equal(receipt.from, req.relayer.address);
        const logs = receipt.logs.filter((l) => l.address === gate.target).map((l) => gate.interface.parseLog(l));
        if (receipt.status === 1) {
            assert.equal(logs.length, 1);
            assert.equal(logs[0].name, "PrivateAdmitted");
            assert.deepEqual([...logs[0].args], [req.s.entranceId, req.digest, BigInt(proof.signals[5])]);
        } else {
            assert.equal(logs.length, 0);
            if (!rejection) {
                try {
                    await gate.redeemCompact.staticCall(...args, { blockTag: receipt.blockNumber });
                } catch (e) {
                    if (e.data) rejection = gate.interface.parseError(e.data)?.name;
                }
            }
        }
        const result = {
            status: receipt.status,
            reason: receipt.status ? "PrivateAdmitted" : rejection || "Reverted",
            tx: tx.hash,
            block: receipt.blockNumber,
            gasUsed: String(receipt.gasUsed),
            preflightMs: broadcastStart - preflightStart,
            broadcastToReceiptMs: receiptAt - broadcastStart,
            from: receipt.from,
            to: receipt.to,
            calldata: tx.data,
            nonceUsed: await gate.usedNonce(req.s.nonce),
            nullifierUsed: await gate.nullifierUsed(proof.signals[5]),
        };
        if (result.status === 1) entry.accepted = result;
        entry.latest = { result, payload: proof };
        return result;
    }
    return {
        provider,
        config,
        sbt,
        issued,
        sessions,
        onboard,
        register,
        fund,
        issue,
        revoke,
        openGate,
        redeem,
        snapshot: async () => serializeAdmissionSnapshot(await syncAdmissionState(holders, state)),
    };
}
