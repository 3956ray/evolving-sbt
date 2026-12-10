pragma circom 2.1.6;
include "circomlib/circuits/poseidon.circom";
include "circomlib/circuits/bitify.circom";

template Presentation() {
    signal input root;
    signal input challenge;
    signal input response;
    signal input holder;
    signal input secret;
    signal input right;
    signal input sibling;
    signal input otherMask;
    signal input eligible[3];
    signal input choose[3];
    signal selected[3];
    for (var i = 0; i < 3; i++) {
        eligible[i] * (1 - eligible[i]) === 0;
        choose[i] * (1 - choose[i]) === 0;
        selected[i] <== choose[i] * eligible[i];
    }
    choose[0] + choose[1] + choose[2] === 1;
    selected[0] + selected[1] + selected[2] === 1;
    signal commitment <== Poseidon(2)([holder, secret]);
    signal binding <== Poseidon(2)([holder, commitment]);
    right * (1 - right) === 0;
    signal leftChild <== binding + right * (sibling - binding);
    signal rightChild <== binding + sibling - leftChild;
    signal bindingRoot <== Poseidon(2)([leftChild, rightChild]);

    // Both three-bit masks are committed in token order; the private membership
    // position selects the same token for the secret and the eligibility flags.
    component otherBits = Num2Bits(3);
    otherBits.in <== otherMask;
    signal ownMask <== eligible[0] + 2*eligible[1] + 4*eligible[2];
    signal firstMask <== ownMask + right * (otherMask - ownMask);
    signal secondMask <== ownMask + otherMask - firstMask;
    signal computedRoot <== Poseidon(2)([bindingRoot, firstMask + 8*secondMask]);
    root === computedRoot;
    signal answer <== Poseidon(2)([secret, challenge]);
    response === answer;
}
component main {public [root, challenge, response]} = Presentation();
