pragma circom 2.1.6;
include "circomlib/circuits/poseidon.circom";
include "circomlib/circuits/bitify.circom";
include "circomlib/circuits/multiplexer.circom";

// Lean membership paths omit promoted unary nodes. The wallet right-pads the
// list of actual siblings; directions are relative to this compressed path.
template Membership(depth, lean) {
    signal input leaf;
    signal input siblings[depth];
    signal input right[depth];
    signal input used[depth];
    signal output root;
    signal nodes[depth + 1];
    signal left[depth];
    signal parent[depth];
    nodes[0] <== leaf;
    for (var i = 0; i < depth; i++) {
        right[i] * (right[i] - 1) === 0;
        left[i] <== nodes[i] + right[i] * (siblings[i] - nodes[i]);
        parent[i] <== Poseidon(2)([left[i], nodes[i] + siblings[i] - left[i]]);
        if (lean) {
            used[i] * (used[i] - 1) === 0;
            if (i > 0) {
                used[i] * (1 - used[i - 1]) === 0;
            }
            nodes[i + 1] <== nodes[i] + used[i] * (parent[i] - nodes[i]);
        } else {
            used[i] === 1;
            nodes[i + 1] <== parent[i];
        }
    }
    root <== nodes[depth];
}

// Both operands have been checked as 64-bit values at the call site.
template ValidThrough() {
    signal input until;
    signal input deadline;
    signal expired <== LessThan(64)([until, deadline]);
    until * expired === 0;
}

template PrivateAdmission() {
    signal input holderRoot;
    signal input recordRoot;
    signal input validityRoot;
    signal input policyTag;
    signal input scope;
    signal input nullifier;
    signal input threshold;
    signal input deadline;
    signal input sessionChallenge;

    signal input holder;
    signal input tokenId;
    signal input nk;
    signal input trap;
    signal input holderSiblings[16];
    signal input holderRight[16];
    signal input holderUsed[16];
    signal input statusWord;
    signal input validitySiblings[16];
    signal input recordIndex[2];
    signal input expOrdinal[2];
    signal input recordUntil[2];
    signal input recordSiblings[2][20];
    signal input recordRight[2][20];
    signal input recordUsed[2][20];

    // Bind the public session challenge into a nonlinear constraint just as
    // Semaphore binds its public message. No session-derived identity is output.
    signal challengeSquare <== sessionChallenge * sessionChallenge;
    (threshold - 1) * (threshold - 2) === 0;
    component deadlineBits = Num2Bits(64);
    deadlineBits.in <== deadline;
    component holderBits = Num2Bits(160);
    holderBits.in <== holder;
    signal commitment <== Poseidon(3)([1, nk, trap]);
    signal holderLeaf <== Poseidon(3)([2, holder, commitment]);
    signal computedHolderRoot <== Membership(16, 1)(holderLeaf, holderSiblings, holderRight, holderUsed);
    computedHolderRoot === holderRoot;
    signal expectedNullifier <== Poseidon(3)([5, nk, scope]);
    nullifier === expectedNullifier;

    component status = Num2Bits(161);
    status.in <== statusWord;
    status.out[0] === 1;
    signal namespaceUntil <== Bits2Num(64)(takeNamespaceBits(status.out));
    component namespaceExpiry = ValidThrough();
    namespaceExpiry.until <== namespaceUntil;
    namespaceExpiry.deadline <== deadline;

    component position = Num2Bits(16);
    position.in <== tokenId - 1;
    signal liveLeaf <== Poseidon(3)([4, tokenId, statusWord]);
    component live = Membership(16, 0);
    live.leaf <== liveLeaf;
    for (var i = 0; i < 16; i++) {
        live.siblings[i] <== validitySiblings[i];
        live.right[i] <== position.out[i];
        live.used[i] <== 1;
    }
    live.root === validityRoot;

    component untilBits[2];
    component expiry[2];
    component versions[2];
    component experiences[2];
    signal metadata[2];
    signal recLeaf[2];
    signal computedRecordRoot[2];
    for (var k = 0; k < 2; k++) {
        untilBits[k] = Num2Bits(64);
        untilBits[k].in <== recordUntil[k];
        expiry[k] = ValidThrough();
        expiry[k].until <== recordUntil[k];
        expiry[k].deadline <== deadline;

        // Multiplexer enforces that the private index selects one of 32 entries.
        versions[k] = Multiplexer(2, 32);
        versions[k].sel <== recordIndex[k];
        experiences[k] = Multiplexer(1, 32);
        experiences[k].sel <== expOrdinal[k];
        for (var i = 0; i < 32; i++) {
            versions[k].inp[i][0] <== status.out[65 + i];
            versions[k].inp[i][1] <== status.out[97 + i];
            experiences[k].inp[i][0] <== status.out[129 + i];
        }
        versions[k].out[0] === 0;
        versions[k].out[1] === 0;
        experiences[k].out[0] === 0;

        metadata[k] <== recordIndex[k] + expOrdinal[k] * 32 + recordUntil[k] * 1024;
        recLeaf[k] <== Poseidon(5)([3, policyTag, tokenId, holder, metadata[k]]);
        computedRecordRoot[k] <== Membership(20, 1)(recLeaf[k], recordSiblings[k], recordRight[k], recordUsed[k]);
        computedRecordRoot[k] === recordRoot;
    }
    // For threshold one the wallet may use the same acceptable opening twice.
    signal sameSlot <== IsEqual()([recordIndex[0], recordIndex[1]]);
    signal sameExperience <== IsEqual()([expOrdinal[0], expOrdinal[1]]);
    (threshold - 1) * sameSlot === 0;
    (threshold - 1) * sameExperience === 0;
}

function takeNamespaceBits(bits) {
    var until[64];
    for (var i = 0; i < 64; i++) {
        until[i] = bits[1 + i];
    }
    return until;
}

component main {public [holderRoot,recordRoot,validityRoot,policyTag,scope,nullifier,threshold,deadline,sessionChallenge]} = PrivateAdmission();
