pragma circom 2.1.6;
include "circomlib/circuits/poseidon.circom";

template HolderBind() {
    signal input commitment;
    signal input bindingContext;
    signal input bindingResponse;
    signal input nk;
    signal input trap;
    signal expectedCommitment <== Poseidon(3)([1, nk, trap]);
    commitment === expectedCommitment;
    // Distinct from the application nullifier tag, even for equal scope values.
    signal expectedResponse <== Poseidon(3)([6, nk, bindingContext]);
    bindingResponse === expectedResponse;
}

component main {public [commitment,bindingContext,bindingResponse]} = HolderBind();
