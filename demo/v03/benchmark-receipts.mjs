import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { AbiCoder, Interface, JsonRpcProvider, id } from "ethers";
import { redemptionProfile } from "./redemption-profile.mjs";

// Read mined public transactions only, after the scenario and before its owned Anvil exits.
const [url, artifacts, evidence] = process.argv.slice(2);
const scenario = JSON.parse(fs.readFileSync(path.join(evidence, "scenario.json")));
const gateTxs = new Map(scenario.receipts.map((entry) => [entry.tx, entry.label]));
const contracts = new Map();
for (const [role, type] of [
    ["sbt", "PrivacyEvolvingSBT"],
    ["registry", "PrivacyRevocationRegistry"],
    ["holders", "HolderBindingRegistry"],
]) {
    const file = path.join(artifacts, type + ".sol", type + ".json");
    contracts.set(scenario.contracts[role].toLowerCase(), { role, iface: new Interface(JSON.parse(fs.readFileSync(file)).abi) });
}

function operation(tx) {
    if (gateTxs.has(tx.hash)) return "gate/" + gateTxs.get(tx.hash);
    const target = contracts.get(tx.to?.toLowerCase());
    if (!target) return null;
    const call = target.iface.parseTransaction({ data: tx.input });
    if (call.name === "applyTransition") {
        const [kind] = AbiCoder.defaultAbiCoder().decode(["uint8"], call.args.evidence);
        assert.ok(kind === 0n || kind === 1n);
        return `${kind === 0n ? "initialize" : "append"}/token-${call.args.change.tokenId}`;
    }
    if (call.name === "revoke") {
        const [token, index, kind] = call.args;
        assert.ok(kind === 0n || kind === 1n);
        return `revoke-${kind === 0n ? "claim" : "experience"}/token-${token}/index-${index}`;
    }
    if (["register", "mint", "burn"].includes(call.name)) return `${target.role}/${call.name}`;
    return null;
}

const roles = new Map(Object.entries(scenario.contracts).map(([role, address]) => [address.toLowerCase(), role]));
const prepare = id("prepareAdmissionContext(uint256,uint256,uint256)").slice(0, 10);
function setupOperation(tx, receipt) {
    if (receipt.contractAddress) {
        const role = roles.get(receipt.contractAddress.toLowerCase());
        return role ? "deploy/" + role : null;
    }
    if (tx.to?.toLowerCase() === scenario.contracts.verifier.toLowerCase() && tx.input.startsWith(prepare)) {
        return "verifier/prepare-context";
    }
    const target = contracts.get(tx.to?.toLowerCase());
    if (!target) return null;
    const call = target.iface.parseTransaction({ data: tx.input });
    if (call.name === "setPolicyControls") return call.args.usesEnabled ? "sbt/enable-uses" : "sbt/disable-uses";
    if (["activate", "registerPrivateNamespace"].includes(call.name)) return target.role + "/" + call.name;
    return null;
}

const provider = new JsonRpcProvider(url, undefined, { cacheTimeout: -1 });
try {
    const head = Number(await provider.send("eth_blockNumber", []));
    const rows = [];
    const setup = [];
    for (let number = 1; number <= head; number++) {
        const block = await provider.send("eth_getBlockByNumber", ["0x" + number.toString(16), true]);
        for (const tx of block.transactions) {
            const label = operation(tx);
            const receipt = await provider.send("eth_getTransactionReceipt", [tx.hash]);
            assert.equal(receipt.blockHash, block.hash);
            assert.equal(receipt.transactionHash, tx.hash);
            assert.equal(receipt.blockNumber, block.number);
            assert.equal(receipt.to?.toLowerCase(), tx.to?.toLowerCase());
            assert.equal(receipt.transactionIndex, tx.transactionIndex);
            const entry = { tx: tx.hash, selector: tx.to ? tx.input.slice(0, 10) : null, blockHash: block.hash, gasUsed: Number(receipt.gasUsed), receipt };
            const setupLabel = setupOperation(tx, receipt);
            if (setupLabel) {
                assert.equal(Number(receipt.status), 1);
                setup.push({ label: setupLabel, ...entry });
            }
            if (label) {
                if (!label.startsWith("gate/")) assert.equal(Number(receipt.status), 1);
                rows.push({ label, ...entry });
            }
        }
    }
    assert.equal(rows.filter((row) => row.label.startsWith("gate/")).length, gateTxs.size);
    assert.ok(rows.some((row) => row.label.startsWith("append/")));
    assert.ok(rows.some((row) => row.label.startsWith("revoke-claim/")));
    assert.ok(rows.some((row) => row.label.startsWith("revoke-experience/")));
    fs.writeFileSync(path.join(evidence, "benchmark-receipts.json"), JSON.stringify({ head, rows }, null, 2) + "\n");
    fs.writeFileSync(path.join(evidence, "deployment-receipts.json"), JSON.stringify({ head, rows: setup }, null, 2) + "\n");
    const success = rows.find((r) => r.label.startsWith("gate/race-") && Number(r.receipt.status) === 1);
    assert.ok(success);
    const profile = await redemptionProfile(provider, success, scenario.contracts);
    fs.writeFileSync(path.join(evidence, "redemption-profile.json"), JSON.stringify(profile, null, 2) + "\n");
} finally {
    await provider.destroy();
}
