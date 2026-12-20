pragma circom 2.2.3;
include "circomlib/poseidon.circom";

// M0 arithmetic oracle for two library arities, no application relation.
template HashSamples() {
    signal input short[3];
    signal input long[9];
    signal output hash3;
    signal output hash9;
    hash3 <== Poseidon(3)(short);
    hash9 <== Poseidon(9)(long);
}

component main = HashSamples();
