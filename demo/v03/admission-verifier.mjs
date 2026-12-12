// Apply the event-constant optimization to the pinned snarkjs 0.7.6 Solidity output.
// Refuse an unfamiliar layout. The field checks, six dynamic IC terms and full
// four-pair equation remain those of the canonical generated verifier.
export function withAdmissionContextCache(source) {
    function replaceOnce(original, replacement) {
        if (source.split(original).length !== 2) throw Error("Unexpected snarkjs verifier layout: " + original);
        source = source.replace(original, () => replacement);
    }
    replaceOnce(
        "contract Groth16Verifier {",
        `import {AdmissionContextCache} from "./AdmissionContextCache.sol";
contract Groth16Verifier is AdmissionContextCache {
    function _contextBases() internal pure override returns (uint256[2][4] memory) {
        return [[IC0x, IC0y], [IC4x, IC4y], [IC5x, IC5y], [IC7x, IC7y]];
    }`,
    );
    const fixed = [3, 4, 6].map(
        (i) => `g1_mulAccC(_pVk, IC${i + 1}x, IC${i + 1}y, calldataload(add(pubSignals, ${i * 32})))`,
    );
    for (const term of fixed) replaceOnce(term, "");
    const start = "mstore(_pVk, IC0x)\n                mstore(add(_pVk, 32), IC0y)";
    replaceOnce(
        start,
        `switch preparedX
                case 0 {
                    ${start}
                    ${fixed.join("\n                    ")}
                }
                default {
                    mstore(_pVk, sub(preparedX, 1))
                    mstore(add(_pVk, 32), preparedY)
                }`,
    );
    replaceOnce(
        "uint[9] calldata _pubSignals) public view returns (bool) {",
        `uint[9] calldata _pubSignals) public view returns (bool) {
        (uint256 cacheX, uint256 cacheY) = _preparedContext(_pubSignals[3], _pubSignals[4], _pubSignals[6]);`,
    );
    replaceOnce(
        "function checkPairing(pA, pB, pC, pubSignals, pMem)",
        "function checkPairing(pA, pB, pC, pubSignals, pMem, preparedX, preparedY)",
    );
    replaceOnce(
        "checkPairing(_pA, _pB, _pC, _pubSignals, pMem)",
        "checkPairing(_pA, _pB, _pC, _pubSignals, pMem, cacheX, cacheY)",
    );
    return source;
}
