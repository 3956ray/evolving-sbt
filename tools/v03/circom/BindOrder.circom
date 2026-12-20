pragma circom 2.2.3;
include "circomlib/poseidon.circom";
include "circomlib/bitify.circom";

// Signal layout probe only. Never generate a verifier from this fixture.
template BindOrder() {
    signal output C;
    signal input bindingContext;
    signal input tag;
    signal input nk;
    signal input trapdoor;
    C <== Poseidon(3)([tag, nk, trapdoor]);
    _ <== Num2Bits(248)(bindingContext);
}

component main {public [bindingContext]} = BindOrder();
