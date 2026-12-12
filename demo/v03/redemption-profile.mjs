import assert from "node:assert/strict";

// Transaction-level measurements on the local Cancun Anvil. Nested verifier
// precompiles are also itemized without double-counting them in the receipt.
export async function redemptionProfile(provider, row, contracts) {
    const hash = row.receipt.transactionHash;
    const tx = await provider.send("eth_getTransactionByHash", [hash]);
    assert.ok(!tx.accessList?.length, "access-list charges need a separate breakdown");
    const bytes = Buffer.from(tx.input.slice(2), "hex");
    const zeroBytes = bytes.reduce((n, b) => n + Number(b === 0), 0);
    const intrinsic = 21000 + 4 * zeroBytes + 16 * (bytes.length - zeroBytes);
    const frame = await provider.send("debug_traceTransaction", [hash, { tracer: "callTracer" }]);
    const { structLogs } = await provider.send("debug_traceTransaction", [
        hash, { disableStack: true, disableStorage: true, enableMemory: false, enableReturnData: false },
    ]);
    assert.ok(structLogs.length > 0, "opcode trace unavailable");
    const firstDepth = structLogs[0].depth;
    const localStorage = { SLOAD: 0, SSTORE: 0, LOG4: 0 };
    for (const { depth, op, gasCost } of structLogs) {
        if (depth === firstDepth && Object.hasOwn(localStorage, op)) localStorage[op] += Number(gasCost);
    }
    const addresses = new Map(Object.entries(contracts).map(([role, address]) => [address.toLowerCase(), role]));
    const precompiles = new Map([[1, "ECRECOVER"], [6, "ECADD"], [7, "ECMUL"], [8, "PAIRING"]]);
    function describe(call) {
        const to = call.to.toLowerCase();
        return addresses.get(to) ?? precompiles.get(Number(BigInt(to))) ?? to;
    }
    const direct = (frame.calls ?? []).map((call) => ({
        role: describe(call), selector: call.input.slice(0, 10), gas: Number(call.gasUsed),
    }));
    const verifierFrame = (frame.calls ?? []).find((c) => describe(c) === "verifier");
    assert.ok(verifierFrame, "missing real on-chain verifier");
    const verifierPrecompiles = {};
    for (const call of verifierFrame.calls ?? []) {
        const role = describe(call);
        const totals = verifierPrecompiles[role] ??= { calls: 0, gas: 0 };
        totals.calls += 1;
        totals.gas += Number(call.gasUsed);
    }
    assert.equal(verifierPrecompiles.PAIRING?.calls, 1);
    const topLevel = {
        intrinsic,
        directCallExecution: direct.reduce((n, c) => n + c.gas, 0),
        gateStorageReads: localStorage.SLOAD,
        gateStorageWrites: localStorage.SSTORE,
        admissionEvent: localStorage.LOG4,
    };
    topLevel.remainingGateExecution = row.gasUsed - Object.values(topLevel).reduce((n, v) => n + v, 0);
    assert.ok(topLevel.remainingGateExecution >= 0);
    return {
        label: row.label, tx: hash, receiptGasUsed: row.gasUsed, calldataBytes: bytes.length,
        zeroCalldataBytes: zeroBytes, topLevel, direct, verifierPrecompiles,
    };
}
