pragma circom 2.2.3;
include "circomlib/poseidon.circom";
include "circomlib/bitify.circom";

// M0 signal layout probe only. No eligibility check or admission verifier.
template AdmissionOrder() {
    signal output nullifier;
    signal input holderRoot;
    signal input archiveRoot;
    signal input validityRoot;
    signal input policyTag;
    signal input scope;
    signal input threshold;
    signal input deadline;
    signal input sessionDigestField;
    signal input tag;
    signal input nk;
    nullifier <== Poseidon(3)([tag, nk, scope]);
    _ <== Num2Bits(248)(policyTag);
    _ <== Num2Bits(248)(scope);
    _ <== Num2Bits(248)(sessionDigestField);
    _ <== Num2Bits(64)(deadline);
    (threshold - 1) * (threshold - 2) === 0;
}

component main {public [holderRoot, archiveRoot, validityRoot, policyTag, scope,
    threshold, deadline, sessionDigestField]} = AdmissionOrder();
