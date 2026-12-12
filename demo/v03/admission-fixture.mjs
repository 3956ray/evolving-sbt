import { withAdmissionContextCache } from "./admission-verifier.mjs";
// Local acceptance through the public contract ABIs, using two separate Anvil relayers.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
    AbiCoder,
    Contract,
    ContractFactory,
    HDNodeWallet,
    TypedDataEncoder,
    ZeroAddress,
    ZeroHash,
    hexlify,
    id,
    keccak256,
} from "ethers";
import { poseidonContract } from "circomlibjs";
import solc from "solc";
const ns = id("community.contributions");
const benefitId = id("entrance");
const abi = AbiCoder.defaultAbiCoder();
const json = (value) => JSON.stringify(value, (_, x) => (typeof x === "bigint" ? x.toString() : x), 2);
async function deploy(factory, ...args) {
    const contract = await factory.deploy(...args);
    await contract.waitForDeployment();
    return contract;
}
function contractFactory(artifact, name, signer) {
    const art = artifact(name);
    return new ContractFactory(art.abi, art.bytecode.object, signer);
}
export async function deployVerifier(folder, signer, prepareContexts = false) {
    const generated = fs.readFileSync(path.join(folder, "Verifier.sol"), "utf8");
    const sources = { "Verifier.sol": { content: prepareContexts ? withAdmissionContextCache(generated) : generated } };
    if (prepareContexts) {
        const file = new URL("../../src/v03/AdmissionContextCache.sol", import.meta.url);
        sources["AdmissionContextCache.sol"] = { content: fs.readFileSync(file, "utf8") };
    }
    const compiled = JSON.parse(
        solc.compile(
            JSON.stringify({
                language: "Solidity",
                sources,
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
export async function setupAdmission(provider, url, artifacts, bindParams, admissionParams) {
    const artifact = (name) => JSON.parse(fs.readFileSync(path.join(artifacts, name + ".sol", name + ".json")));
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
    const verifier = await deployVerifier(admissionParams, issuer, true);
    const holders = await deploy(
        contractFactory(artifact, "HolderBindingRegistry", issuer),
        hashers[0].target,
        hashers[1].target,
        bindVerifier.target,
    );
    const sbt = await deploy(contractFactory(artifact, "PrivacyEvolvingSBT", issuer), issuer.address);
    const state = await deploy(
        contractFactory(artifact, "ZkNamespaceState", issuer),
        sbt.target,
        ns,
        ...hashers.map((h) => h.target),
    );
    await (
        await sbt.registerPrivateNamespace(ns, issuer.address, controller.address, "local-private", state.target)
    ).wait();
    const registry = new Contract(await state.registry(), artifact("PrivacyRevocationRegistry").abi, issuer);
    await (await registry.activate()).wait();
    const policyTag = await state.policyTag();
    async function ledger(eventName, threshold = 2) {
        const eventId = id(eventName);
        const gate = await deploy(
            contractFactory(artifact, "PrivateContributionAdmission", issuer),
            holders.target,
            state.target,
            verifier.target,
            eventId,
            benefitId,
            threshold,
            gateSigner.address,
        );
        const scope = await gate.scope();
        const prepared = await (await verifier.prepareAdmissionContext(policyTag, scope, threshold)).wait();
        return { gate, eventId, threshold, scope, preparation: prepared };
    }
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
    async function transitionArgs(token, operation, record) {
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
        return [change, raw, auth];
    }
    async function transition(owner, token, operation, record) {
        return (
            await sbt.connect(owner).applyTransition(...(await transitionArgs(token, operation, record)))
        ).wait();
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
    return {
        issuer,
        controller,
        alice,
        bob,
        north,
        south,
        gateSigner,
        holders,
        sbt,
        state,
        registry,
        policyTag,
        verifier,
        ledger,
        session,
        transitionArgs,
        transition,
        emptyRecord,
        record,
        ns,
        benefitId,
    };
}
