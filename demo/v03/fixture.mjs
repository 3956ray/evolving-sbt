// Local Anvil reviewer fixture. Only the reviewer sends presentation transactions.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
    AbiCoder, ContractFactory, HDNodeWallet, JsonRpcProvider, ZeroAddress, ZeroHash,
    hexlify, id, keccak256, randomBytes
} from "ethers";
import { buildPoseidon, poseidonContract } from "circomlibjs";
import solc from "solc";

export const json = (data) => JSON.stringify(data, (_, x) => typeof x === "bigint" ? x.toString() : x, 2);
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const abi = AbiCoder.defaultAbiCoder();
const evidenceType = "tuple(uint8,tuple(bytes32,bytes32,address,bytes32,uint64,bytes32))";
const seed = "test test test test test test test test test test test junk"; // Anvil fixture only
export const ns = id("community.contributions");
const privateScalar = () => BigInt(hexlify(randomBytes(31))) + 1n;

export async function setupFixture(url, artifacts, params) {
    const provider = new JsonRpcProvider(url, undefined, { cacheTimeout: -1, pollingInterval: 50, batchMaxCount: 1 });
    assert.equal(new URL(url).hostname, "127.0.0.1");
    assert.equal((await provider.getNetwork()).chainId, 31337n);
    assert.equal(await provider.getBlockNumber(), 0);
    const [issuer, controller, alice, bob, reviewer] = await Promise.all(
        [0, 1, 2, 3, 4].map(i => provider.getSigner(i))
    );
    const signingKeys = [0, 1].map(i => HDNodeWallet.fromPhrase(seed, "", "m/44'/60'/0'/0/" + i).signingKey);
    async function deploy(factory, ...args) {
        const contract = await factory.deploy(...args);
        await contract.waitForDeployment();
        return contract;
    }
    function factory(name, signer = issuer) {
        const art = read(path.join(artifacts, name + ".sol", name + ".json"));
        return new ContractFactory(art.abi, art.bytecode.object, signer);
    }
    const sbt = await deploy(factory("EvolvingSBT"), issuer.address);
    await (await sbt.registerNamespace(ns, issuer.address, controller.address, "local-demo")).wait();
    const registry = await deploy(factory("ContributionRevocationRegistry"), sbt.target, ns, await sbt.policyIdOf(ns),
        issuer.address, controller.address);
    await (await registry.activate()).wait();
    const policy = await deploy(factory("ContributionAdmission"), registry.target, id("review"), id("qualification"), 2,
        reviewer.address);
    const hasher = await deploy(new ContractFactory(poseidonContract.generateABI(2), poseidonContract.createCode(2), issuer));
    const compiled = JSON.parse(solc.compile(JSON.stringify({
        language: "Solidity", sources: { "Verifier.sol": { content: fs.readFileSync(path.join(params,"Verifier.sol"), "utf8") } },
        settings: { evmVersion: "cancun", outputSelection: { "*": { "*": ["abi","evm.bytecode.object"] } } }
    })));
    const verifierCode = compiled.contracts?.["Verifier.sol"]?.Groth16Verifier;
    assert.ok(verifierCode, json(compiled.errors));
    const verifier = await deploy(new ContractFactory(verifierCode.abi, verifierCode.evm.bytecode.object, issuer));
    const gate = await deploy(factory("LocalPresentation", reviewer), policy.target, hasher.target, verifier.target);
    const deploymentGas = async c => (await c.deploymentTransaction().wait()).gasUsed;
    const setupGas = { gate: await deploymentGas(gate), verifier: await deploymentGas(verifier), bindings: [] };
    const poseidon = await buildPoseidon();
    const hash = (x, y) => poseidon.F.toObject(poseidon([x, y]));
    const wallets = [alice, bob];
    const secrets = [privateScalar(), privateScalar()];

    for (const [slot, signer] of wallets.entries()) {
        const token = slot + 1;
        const userSbt = sbt.connect(signer);
        await (await userSbt.mint()).wait();
        const recordCount = token === 1 ? 2 : 3;
        for (let rev = 0; rev <= recordCount; rev++) {
            const op = rev === 0 ? 0 : 1;
            const record = op ? [id(token + ":claim:" + rev), id(token + ":experience:" + rev), signer.address, id(token + ":content:" + rev), 0, ZeroHash]
                              : [ZeroHash, ZeroHash, ZeroAddress, ZeroHash, 0, ZeroHash];
            const input = [op, record];
            const raw = abi.encode([evidenceType], [input]);
            const head = Array.from(await sbt.stateOf(token, ns));
            const update = Array.from(await sbt.previewTransition(token, ns, input, 1, 0));
            const change = [token, ns, rev, await sbt.hashState(head), op, 1, update, keccak256(raw), 2 ** 40];
            const signature = signingKeys[op ? 0 : 1].sign(await sbt.transitionDigest(change)).serialized;
            const auth = abi.encode(["tuple(bytes,bytes)"], [[signature, "0x"]]);
            await (await userSbt.applyTransition(change, raw, auth)).wait();
        }
        const enrollment = await gate.connect(signer).bind(token, hash(BigInt(signer.address), secrets[slot]));
        setupGas.bindings.push((await enrollment.wait()).gasUsed);
        assert.equal(await policy.eligible(token, [0, 1]), true);
    }
    return { provider, gate, reviewer, sbt, policy, registry, wallets, secrets, hash, setupGas };
}
