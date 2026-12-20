pragma circom 2.2.3;

include "Binding.circom";

// All three M1 trees are fixed depth. The low bit chooses the leaf's side.
template MerkleRoot(depth, tag) {
    signal input leaf;
    signal input index;
    signal input siblings[depth];
    signal output root;

    signal bits[depth] <== Num2Bits(depth)(index);
    signal nodes[depth + 1];
    signal left[depth];
    nodes[0] <== leaf;
    for (var k = 0; k < depth; k++) {
        left[k] <== nodes[k] + bits[k] * (siblings[k] - nodes[k]);
        nodes[k + 1] <== Poseidon(3)([tag, left[k], nodes[k] + siblings[k] - left[k]]);
    }
    root <== nodes[depth];
}

// A binary mux uses each already-constrained index bit once per level.
template Select32() {
    signal input values[32];
    signal input bits[5];
    signal output selected;
    signal nodes[63];
    for (var i = 0; i < 32; i++) nodes[31 + i] <== values[i];
    for (var level = 0; level < 5; level++) {
        var width = 1 << (4 - level);
        for (var i = width - 1; i < 2 * width - 1; i++) {
            nodes[i] <== nodes[2*i + 1] + bits[level] * (nodes[2*i + 2] - nodes[2*i + 1]);
        }
    }
    selected <== nodes[0];
}

// Both operands are range checked at the caller. Zero has no expiry.
template CoversDeadline() {
    signal input until;
    signal input deadline;
    signal expired <== LessThan(64)([until, deadline]);
    expired * until === 0;
}

template PrivateAdmission() {
    signal output nullifier;
    signal input holderRoot;
    signal input archiveRoot;
    signal input validityRoot;
    signal input policyTag;
    signal input scope;
    signal input threshold;
    signal input deadline;
    signal input sessionDigestField;

    signal input nk;
    signal input trapdoor;
    signal input holder;
    signal input holderIndex;
    signal input holderSiblings[16];
    signal input tokenId;
    signal input statusWord;
    signal input validitySiblings[16];
    signal input archiveIndex[2];
    signal input archiveSiblings[2][21];
    signal input recordIndex[2];
    signal input expOrdinal[2];
    signal input recordValidUntil[2];
    signal input contentHi[2];
    signal input contentLo[2];

    var HOLDER = 295698173644194845522155184104802098042589164003163033318721720431766131270;
    var RECORD = 104547412977782648499039670542824516533250932241026533318289973153441318899;
    var LIVE = 123572302668420506111493698878565782650915761522280480723160607519495476981;
    var NULLIFIER = 164940115049568024471309361352331877847218034018460711470860673579211006141;
    var NODE_H = 319149225020036191052076594611345601526413693149064264663477589346893027381;
    var NODE_A = 86407611553436168301734501318582333557846877267541556054078542975917483035;
    var NODE_V = 282286613474037482287751680498629965629168341181648043297137028057933929355;

    _ <== Num2Bits(248)(policyTag);
    _ <== Num2Bits(248)(scope);
    _ <== Num2Bits(248)(sessionDigestField);
    _ <== Num2Bits(64)(deadline);
    _ <== Num2Bits(160)(holder);
    signal zeroHolder <== IsZero()(holder);
    zeroHolder === 0;
    (threshold - 1) * (threshold - 2) === 0;

    signal commitment <== Binding()(nk, trapdoor);
    signal holderLeaf <== Poseidon(3)([HOLDER, holder, commitment]);
    signal computedH <== MerkleRoot(16, NODE_H)(holderLeaf, holderIndex, holderSiblings);
    computedH === holderRoot;
    nullifier <== Poseidon(3)([NULLIFIER, nk, scope]);

    // The validity path also constrains tokenId to 1..65536.
    signal liveLeaf <== Poseidon(3)([LIVE, tokenId, statusWord]);
    signal computedV <== MerkleRoot(16, NODE_V)(liveLeaf, tokenId - 1, validitySiblings);
    computedV === validityRoot;
    signal status[161] <== Num2Bits(161)(statusWord);
    status[0] === 1;
    var namespaceUntil = 0;
    for (var bit = 0; bit < 64; bit++) namespaceUntil += (1 << bit) * status[1 + bit];
    component namespaceExpiry = CoversDeadline();
    namespaceExpiry.until <== namespaceUntil;
    namespaceExpiry.deadline <== deadline;

    // A nonnegative sum is zero exactly when both version bits are clear.
    signal versionFlags[32];
    signal experienceFlags[32];
    for (var j = 0; j < 32; j++) {
        versionFlags[j] <== status[65 + j] + status[97 + j];
        experienceFlags[j] <== status[129 + j];
    }

    signal slotBits[2][5];
    signal ordinalBits[2][5];
    signal badVersion[2];
    signal badExperience[2];
    signal zeroContent[2];
    signal archiveLeaf[2];
    signal computedA[2];
    component expiry[2];
    for (var k = 0; k < 2; k++) {
        slotBits[k] <== Num2Bits(5)(recordIndex[k]);
        ordinalBits[k] <== Num2Bits(5)(expOrdinal[k]);
        _ <== Num2Bits(5)(recordIndex[k] - expOrdinal[k]);
        _ <== Num2Bits(64)(recordValidUntil[k]);
        _ <== Num2Bits(128)(contentHi[k]);
        _ <== Num2Bits(128)(contentLo[k]);
        zeroContent[k] <== IsZero()(contentHi[k] + contentLo[k]);
        zeroContent[k] === 0;
        expiry[k] = CoversDeadline();
        expiry[k].until <== recordValidUntil[k];
        expiry[k].deadline <== deadline;
        badVersion[k] <== Select32()(versionFlags, slotBits[k]);
        badExperience[k] <== Select32()(experienceFlags, ordinalBits[k]);
        badVersion[k] === 0;
        badExperience[k] === 0;

        // Both openings share holder, token and policy by construction.
        archiveLeaf[k] <== Poseidon(9)([RECORD, policyTag, tokenId, holder, recordIndex[k],
            expOrdinal[k], recordValidUntil[k], contentHi[k], contentLo[k]]);
        computedA[k] <== MerkleRoot(21, NODE_A)(archiveLeaf[k], archiveIndex[k], archiveSiblings[k]);
        computedA[k] === archiveRoot;
    }

    signal single <== 2 - threshold;
    signal sameSlot <== IsEqual()([recordIndex[0], recordIndex[1]]);
    signal sameExperience <== IsEqual()([expOrdinal[0], expOrdinal[1]]);
    sameSlot === single;
    sameExperience === single;
    single * (recordValidUntil[0] - recordValidUntil[1]) === 0;
    single * (contentHi[0] - contentHi[1]) === 0;
    single * (contentLo[0] - contentLo[1]) === 0;
    single * (archiveIndex[0] - archiveIndex[1]) === 0;
    for (var i = 0; i < 21; i++) {
        single * (archiveSiblings[0][i] - archiveSiblings[1][i]) === 0;
    }
}

component main {public [holderRoot, archiveRoot, validityRoot, policyTag, scope,
    threshold, deadline, sessionDigestField]} = PrivateAdmission();
