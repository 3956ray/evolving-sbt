// Local acceptance through the public contract ABIs, using two separate Anvil relayers.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import {
    AbiCoder,
    Contract,
    ContractFactory,
    HDNodeWallet,
    JsonRpcProvider,
    TypedDataEncoder,
    ZeroAddress,
    ZeroHash,
    hexlify,
    id,
    keccak256,
} from "ethers";
import { poseidonContract } from "circomlibjs";
import solc from "solc";
import {
    createAdmissionWitness,
    deriveAdmissionKeys,
    proveAdmission,
    proveBinding,
    syncAdmissionState,
} from "./admission-wallet.mjs";

const [url, artifacts, bindParams, admissionParams, evidence] = process.argv.slice(2);
const ns = id("community.contributions");
const benefitId = id("entrance");
const abi = AbiCoder.defaultAbiCoder();
const json = (value) => JSON.stringify(value, (_, x) => (typeof x === "bigint" ? x.toString() : x), 2);
const save = (name, value) => fs.writeFileSync(path.join(evidence, name + ".json"), json(value) + "\n");
const artifact = (name) => JSON.parse(fs.readFileSync(path.join(artifacts, name + ".sol", name + ".json")));
const checks = [];
const receipts = [];
const measurements = [];
function pass(label) {
    checks.push(label);
    console.log("PASS", label);
}
async function deploy(factory, ...args) {
    const contract = await factory.deploy(...args);
    await contract.waitForDeployment();
    return contract;
}
function contractFactory(name, signer) {
    const art = artifact(name);
    return new ContractFactory(art.abi, art.bytecode.object, signer);
}
async function deployVerifier(folder, signer) {
    const compiled = JSON.parse(
        solc.compile(
            JSON.stringify({
                language: "Solidity",
                sources: {
                    "Verifier.sol": { content: fs.readFileSync(path.join(folder, "Verifier.sol"), "utf8") },
                },
                settings: {
                    evmVersion: "cancun",
                    outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
                },
            }),
        ),
    );
    const code = compiled.contracts?.["Verifier.sol"]?.Groth16Verifier;
    assert.ok(code, json(compiled.errors));
    return deploy(new ContractFactory(code.abi, code.evm.bytecode.object, signer));
}
const sessionTypes = {
    Session: [
        { name: "eventId", type: "bytes32" },
        { name: "benefitId", type: "bytes32" },
        { name: "entranceId", type: "bytes32" },
        { name: "relayer", type: "address" },
        { name: "nonce", type: "bytes32" },
        { name: "deadline", type: "uint64" },
    ],
};
const evidenceType = "tuple(uint8,tuple(bytes32,bytes32,address,bytes32,uint64,bytes32))";
async function run(provider) {
    assert.equal(new URL(url).hostname, "127.0.0.1");
    assert.equal((await provider.getNetwork()).chainId, 31337n);
    assert.match(await provider.send("web3_clientVersion", []), /anvil/i);
    assert.equal(await provider.getBlockNumber(), 0);
    const [issuer, controller, alice, bob, north, south, gateSigner] = await Promise.all(
        [0, 1, 2, 3, 4, 5, 6].map((i) => provider.getSigner(i)),
    );
    for (const relayer of [north, south]) assert.ok(await provider.getBalance(relayer.address));
    const hashers = [];
    for (const arity of [2, 3, 5]) {
        hashers.push(
            await deploy(
                new ContractFactory(
                    poseidonContract.generateABI(arity),
                    poseidonContract.createCode(arity),
                    issuer,
                ),
            ),
        );
    }
    const bindVerifier = await deployVerifier(bindParams, issuer);
    const verifier = await deployVerifier(admissionParams, issuer);
    const holders = await deploy(
        contractFactory("HolderBindingRegistry", issuer),
        hashers[0].target,
        hashers[1].target,
        bindVerifier.target,
    );
    const sbt = await deploy(contractFactory("PrivacyEvolvingSBT", issuer), issuer.address);
    const state = await deploy(
        contractFactory("ZkNamespaceState", issuer),
        sbt.target,
        ns,
        ...hashers.map((h) => h.target),
    );
    await (
        await sbt.registerPrivateNamespace(
            ns,
            issuer.address,
            controller.address,
            "local-private",
            state.target,
        )
    ).wait();
    const registry = new Contract(await state.registry(), artifact("PrivacyRevocationRegistry").abi, issuer);
    await (await registry.activate()).wait();
    const policyTag = await state.policyTag();
    async function ledger(eventName, threshold = 2) {
        const eventId = id(eventName);
        const gate = await deploy(
            contractFactory("PrivateContributionAdmission", issuer),
            holders.target,
            state.target,
            verifier.target,
            eventId,
            benefitId,
            threshold,
            gateSigner.address,
        );
        return { gate, eventId, threshold, scope: await gate.scope() };
    }
    const event = await ledger("conference");
    const nextEvent = await ledger("second conference");
    const oneItem = await ledger("one contribution", 1);
    async function session(app, entrance, relayer) {
        const deadline = BigInt((await provider.getBlock("latest")).timestamp) + 1800n;
        const s = {
            entranceId: id(entrance),
            relayer: relayer.address,
            nonce: hexlify(randomBytes(32)),
            deadline,
        };
        const domain = {
            name: "PrivateContributionAdmission",
            version: "1",
            chainId: 31337n,
            verifyingContract: app.gate.target,
        };
        const signed = { eventId: app.eventId, benefitId, ...s };
        const digest = TypedDataEncoder.hash(domain, sessionTypes, signed);
        assert.equal(await app.gate.sessionDigest(s), digest);
        const sig = await gateSigner.signTypedData(domain, sessionTypes, signed);
        return { s, sig, digest, relayer, challenge: await app.gate.challengeOf(s) };
    }
    async function transition(owner, token, operation, record) {
        const raw = abi.encode([evidenceType], [[operation, record]]);
        const head = Array.from(await sbt.stateOf(token, ns));
        const update = Array.from(await sbt.previewTransition(token, ns, [operation, record], 1, 0));
        const change = [
            token,
            ns,
            head[0],
            await sbt.hashState(head),
            operation === 0 ? 0 : 1,
            1,
            update,
            keccak256(raw),
            2n ** 40n,
        ];
        // The canonical digest is produced by the credential and signed with the disposable Anvil actor.
        const digest = await sbt.transitionDigest(change);
        const signer = operation === 0 ? controller : issuer;
        const key = HDNodeWallet.fromPhrase(
            "test test test test test test test test test test test junk",
            "",
            "m/44'/60'/0'/0/" + (operation === 0 ? 1 : 0),
        );
        assert.equal(key.address, signer.address);
        const signature = key.signingKey.sign(digest).serialized;
        const auth = abi.encode(["tuple(bytes,bytes)"], [[signature, "0x"]]);
        return (await sbt.connect(owner).applyTransition(change, raw, auth)).wait();
    }
    const emptyRecord = [ZeroHash, ZeroHash, ZeroAddress, ZeroHash, 0, ZeroHash];
    function record(owner, token, n) {
        return [
            id(token + ":claim:" + n),
            id(token + ":experience:" + n),
            owner.address,
            id("content:" + n),
            0,
            ZeroHash,
        ];
    }
    async function issue(owner, token, count) {
        await (await sbt.connect(owner).mint()).wait();
        assert.equal(await sbt.ownerOf(token), owner.address);
        await transition(owner, token, 0, emptyRecord);
        const live = await state.currentValidityRoot();
        for (let i = 1; i <= count; i++) await transition(owner, token, 1, record(owner, token, i));
        assert.equal(await state.currentValidityRoot(), live);
    }
    async function enroll(owner) {
        const keys = deriveAdmissionKeys(randomBytes(32));
        const context = await holders.bindingContext(owner.address);
        const { args } = await proveBinding(bindParams, keys.nk, keys.trap, context);
        const [a, b, c, signals] = args;
        assert.equal(BigInt(signals[1]), context);
        await (await holders.connect(owner).register(signals[0], signals[2], a, b, c)).wait();
        return keys;
    }
    const aliceKeys = await enroll(alice);
    const bobKeys = await enroll(bob);
    await issue(alice, 1, 2);
    await issue(bob, 2, 3);
    pass("signed-issuance-and-holder-binding");
    const A = { holder: alice.address, tokenId: 1n, ...aliceKeys, indices: [0, 1] };
    const B = { holder: bob.address, tokenId: 2n, ...bobKeys, indices: [0, 2] };
    const snapshot = () => syncAdmissionState(holders, state);
    function witness(snap, app, req, wallet) {
        return createAdmissionWitness(snap, wallet, {
            policyTag,
            scope: app.scope,
            threshold: app.threshold,
            deadline: req.s.deadline,
            sessionChallenge: req.challenge,
        });
    }
    async function prove(snap, app, req, wallet) {
        const start = performance.now();
        const { args, ms } = await proveAdmission(admissionParams, witness(snap, app, req, wallet));
        assert.deepEqual(args[3].map(BigInt), [
            snap.holderRoot,
            snap.recordRoot,
            snap.validityRoot,
            policyTag,
            app.scope,
            BigInt(args[3][5]),
            BigInt(app.threshold),
            req.s.deadline,
            req.challenge,
        ]);
        assert.equal(await verifier.verifyProof(...args), true);
        measurements.push({
            label: req.s.entranceId,
            proveMs: Math.round(ms),
            proveAndVerifyMs: Math.round(performance.now() - start),
        });
        return args;
    }
    function params(req, p) {
        return [req.s, req.sig, ...p];
    }
    function checkError(contract, name) {
        return (error) => error.data === contract.interface.getError(name).selector;
    }
    async function retryReason(app, req, p, name) {
        await assert.rejects(
            app.gate.connect(req.relayer).redeemPrivate.staticCall(...params(req, p)),
            checkError(app.gate, name),
        );
    }
    async function minedReceipt(tx) {
        const deadline = performance.now() + 30_000;
        do {
            const receipt = await provider.getTransactionReceipt(tx.hash);
            if (receipt) return receipt;
            await new Promise((resolve) => setTimeout(resolve, 50));
        } while (performance.now() < deadline);
        throw Error("Anvil did not mine transaction " + tx.hash);
    }
    async function inspect(app, req, proof, tx, label, status) {
        const receipt = await minedReceipt(tx);
        assert.equal(receipt.status, status);
        assert.equal(receipt.from, req.relayer.address);
        assert.equal(receipt.to, app.gate.target);
        const data = (await provider.getTransaction(tx.hash)).data;
        const decoded = app.gate.interface.parseTransaction({ data });
        assert.equal(decoded.name, "redeemPrivate");
        assert.deepEqual(decoded.args.signals.map(BigInt), proof[3].map(BigInt));
        const fields = decoded.fragment.inputs.map((v) => v.name);
        assert.deepEqual(fields, ["s", "signature", "a", "b", "c", "signals"]);
        const logs = receipt.logs.map((log) => {
            assert.equal(log.address, app.gate.target);
            return app.gate.interface.parseLog(log);
        });
        assert.equal(logs.length, status);
        if (status) {
            assert.equal(logs[0].name, "PrivateAdmitted");
            assert.deepEqual(Array.from(logs[0].args), [req.s.entranceId, req.digest, BigInt(proof[3][5])]);
        }
        const row = {
            label,
            tx: tx.hash,
            block: receipt.blockNumber,
            status,
            gasUsed: String(receipt.gasUsed),
        };
        receipts.push(row);
        save(label, {
            ...row,
            rawReceipt: await provider.send("eth_getTransactionReceipt", [tx.hash]),
            from: receipt.from,
            to: receipt.to,
            calldata: data,
            fields,
            session: req.s,
            sessionDigest: req.digest,
            proof: proof.slice(0, 3),
            publicSignals: proof[3],
            event: status ? "PrivateAdmitted" : null,
        });
        return receipt;
    }
    async function send(app, req, p, label, status) {
        const tx = await app.gate.connect(req.relayer).redeemPrivate(...params(req, p), { gasLimit: 2000000 });
        return inspect(app, req, p, tx, label, status);
    }

    const before = await snapshot();
    const n = await session(event, "north", north);
    const s = await session(event, "south", south);
    const pn = await prove(before, event, n, A);
    const ps = await prove(before, event, s, A);
    assert.equal(pn[3][5], ps[3][5]);
    assert.notEqual(n.challenge, s.challenge);
    const bad = structuredClone(pn);
    bad[0] = [0, 0];
    await retryReason(event, n, bad, "InvalidProof");
    await send(event, n, bad, "wrong-proof", 0);
    assert.equal(await event.gate.usedNonce(n.s.nonce), false);
    assert.equal(await event.gate.nullifierUsed(pn[3][5]), false);
    await retryReason(event, s, pn, "ContextMismatch");
    const rebound = structuredClone(pn);
    rebound[3][8] = String(s.challenge);
    rebound[3][7] = String(s.s.deadline);
    assert.equal(await verifier.verifyProof(...rebound), false);
    await retryReason(event, s, rebound, "InvalidProof");
    pass("invalid-proof-and-wrong-session-rejected");

    const beforeAppend = await state.currentValidityRoot();
    await transition(bob, 2, 1, record(bob, 2, 4));
    assert.equal(await state.currentValidityRoot(), beforeAppend);
    assert.notEqual(await state.currentRecordRoot(), before.recordRoot);
    assert.equal(await state.isRecentRecordRoot(before.recordRoot), true);
    pass("normal-append-keeps-pending-archive-root-acceptable");
    // Both distinct session-bound proofs pass preflight against the same block.
    for (const [req, p] of [
        [n, pn],
        [s, ps],
    ]) {
        await event.gate.connect(req.relayer).redeemPrivate.staticCall(...params(req, p));
    }
    await provider.send("evm_setAutomine", [false]);
    let pending;
    try {
        pending = await Promise.all(
            [
                [n, pn],
                [s, ps],
            ].map(([req, p]) =>
                event.gate.connect(req.relayer).redeemPrivate(...params(req, p), { gasLimit: 2000000 }),
            ),
        );
        await provider.send("evm_mine", []);
    } finally {
        await provider.send("evm_setAutomine", [true]);
    }
    const race = await Promise.all(pending.map(minedReceipt));
    assert.deepEqual(race.map((r) => r.status).sort(), [0, 1]);
    assert.equal(race[0].blockNumber, race[1].blockNumber);
    for (const [i, [req, p]] of [
        [n, pn],
        [s, ps],
    ].entries()) {
        await inspect(event, req, p, pending[i], "race-" + (i === 0 ? "north" : "south"), race[i].status);
        assert.equal(await event.gate.usedNonce(req.s.nonce), Boolean(race[i].status));
        if (!race[i].status) await retryReason(event, req, p, "AlreadyConsumed");
    }
    assert.equal(await event.gate.nullifierUsed(pn[3][5]), true);
    pass("dual-gate-same-block-exactly-one-consumed");

    const firstPairReq = await session(event, "north", north);
    const otherPairReq = await session(event, "south", south);
    const firstPair = await prove(before, event, firstPairReq, { ...B, indices: [0, 1] });
    const otherPair = await prove(before, event, otherPairReq, { ...B, indices: [0, 2] });
    assert.equal(firstPair[3][5], otherPair[3][5]);
    await send(event, firstPairReq, firstPair, "first-record-pair", 1);
    await retryReason(event, otherPairReq, otherPair, "AlreadyConsumed");
    await send(event, otherPairReq, otherPair, "alternate-record-pair", 0);
    assert.equal(await event.gate.usedNonce(otherPairReq.s.nonce), false);
    pass("changing-qualifying-records-cannot-redeem-twice");

    // A different event accepts this holder under a different entitlement identifier.
    const refreshedReq = await session(nextEvent, "south", south);
    const old = await prove(before, nextEvent, refreshedReq, A);
    assert.notEqual(old[3][5], pn[3][5]);
    const archiveRoot = await state.currentRecordRoot();
    const live = await state.currentValidityRoot();
    const bobRevoke = await (await registry.revoke(2, 1, 1, id("2:experience:2"))).wait();
    assert.notEqual(await state.currentValidityRoot(), live);
    assert.equal(await state.currentRecordRoot(), archiveRoot);
    await retryReason(nextEvent, refreshedReq, old, "StaleValidityRoot");
    await send(nextEvent, refreshedReq, old, "stale-after-other-revocation", 0);
    assert.equal(await nextEvent.gate.usedNonce(refreshedReq.s.nonce), false);
    assert.equal(await nextEvent.gate.nullifierUsed(old[3][5]), false);
    const refreshed = await prove(await snapshot(), nextEvent, refreshedReq, A);
    assert.equal(refreshed[3][5], old[3][5]);
    await send(nextEvent, refreshedReq, refreshed, "fresh-same-session", 1);
    pass("other-holder-revocation-refreshes-same-session");
    pass("different-event-different-nullifier");

    const another = await ledger("revocation acceptance");
    const req = await session(another, "north", north);
    const beforeOwn = await snapshot();
    const own = await prove(beforeOwn, another, req, A);
    const sbtHead = Array.from(await sbt.stateOf(1, ns));
    const aliceRevoke = await (await registry.revoke(1, 1, 0, id("1:claim:2"))).wait();
    assert.deepEqual(Array.from(await sbt.stateOf(1, ns)), sbtHead);
    assert.equal(await sbt.recordCount(1, ns), 2n);
    await retryReason(another, req, own, "StaleValidityRoot");
    await send(another, req, own, "stale-own-contribution", 0);
    assert.equal(await another.gate.usedNonce(req.s.nonce), false);
    assert.equal(await another.gate.nullifierUsed(own[3][5]), false);
    const after = await snapshot();
    const constraintFailure = (err) => /assert fail|constraint/i.test(String(err));
    await assert.rejects(proveAdmission(admissionParams, witness(after, another, req, A)), constraintFailure);
    pass("own-revocation-stale-proof-mined-revert-no-spend");
    pass("revoked-pair-cannot-prove-again-history-preserved");
    const dup = { ...B, indices: [0, 0] };
    await assert.rejects(proveAdmission(admissionParams, witness(after, another, req, dup)), constraintFailure);
    const impersonated = { ...B, nk: A.nk, trap: A.trap };
    await assert.rejects(
        async () => proveAdmission(admissionParams, witness(after, another, req, impersonated)),
        (error) => constraintFailure(error) || /binding|holder/i.test(String(error)),
    );
    pass("duplicate-record-and-wrong-holder-rejected");
    const single = await session(oneItem, "north", north);
    const singleProof = await prove(after, oneItem, single, { ...A, indices: [0, 0] });
    await send(oneItem, single, singleProof, "one-surviving-contribution", 1);
    pass("threshold-one-surviving-record-accepted");
    await (await sbt.connect(alice).burn(1)).wait();
    await issue(alice, 3, 2);
    const reissuedReq = await session(event, "south", south);
    const reissued = await prove(await snapshot(), event, reissuedReq, { ...A, tokenId: 3n });
    assert.equal(reissued[3][5], pn[3][5]);
    await retryReason(event, reissuedReq, reissued, "AlreadyConsumed");
    await send(event, reissuedReq, reissued, "reissued-token", 0);
    assert.equal(await event.gate.usedNonce(reissuedReq.s.nonce), false);
    pass("reissued-sbt-same-holder-same-spent-entitlement");
    save("revocations", { bob: bobRevoke.toJSON(), alice: aliceRevoke.toJSON() });
    save("scenario", {
        checks,
        receipts,
        measurements,
        chainId: 31337,
        publicSignals: [
            "holderRoot",
            "recordRoot",
            "validityRoot",
            "policyTag",
            "scope",
            "nullifier",
            "threshold",
            "deadline",
            "sessionChallenge",
        ],
        contracts: {
            sbt: sbt.target,
            registry: registry.target,
            state: state.target,
            holders: holders.target,
            verifier: verifier.target,
            admission: event.gate.target,
        },
    });
}

const provider = new JsonRpcProvider(url, undefined, {
    cacheTimeout: -1,
    pollingInterval: 50,
    batchMaxCount: 1,
});
try {
    await run(provider);
    await provider.destroy();
    process.exit(0); // snarkjs keeps its WASM worker pool alive after fullProve.
} catch (error) {
    console.error(error);
    await provider.destroy();
    process.exit(1);
}
