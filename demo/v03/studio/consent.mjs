import { AbiCoder, Interface, ZeroAddress, ZeroHash, id, keccak256 } from "ethers";

export const namespace = id("community.contributions");
const abi = AbiCoder.defaultAbiCoder();
const sbt = new Interface([
    "function mint()",
    "function ownerOf(uint256 token) view returns (address)",
    "function applyTransition((uint256 tokenId,bytes32 namespace,uint64 expectedRevision,bytes32 expectedStateHash,uint64 sourcePolicyEpoch,uint64 targetPolicyEpoch,(bytes32,bytes32,uint8,uint64) nextState,bytes32 operationsCommitment,uint64 deadline) change,bytes evidence,bytes authorization)",
]);
export const mintCall = sbt.encodeFunctionData("mint");
export const ownerCall = (token) => sbt.encodeFunctionData("ownerOf", [token]);
const initialize = abi.encode(
    ["tuple(uint8,tuple(bytes32,bytes32,address,bytes32,uint64,bytes32))"],
    [[0, [ZeroHash, ZeroHash, ZeroAddress, ZeroHash, 0, ZeroHash]]],
);

// Both the wallet and the local RPC limit SBT transactions to the enrollment operations.
export function checkInitialization(data, token) {
    const [change, evidence] = sbt.decodeFunctionData("applyTransition", data);
    if (
        change.tokenId !== BigInt(token) ||
        change.namespace !== namespace ||
        change.expectedRevision !== 0n ||
        change.sourcePolicyEpoch !== 0n ||
        change.targetPolicyEpoch !== 1n ||
        change.nextState[2] !== 1n ||
        change.nextState[3] !== 0n ||
        evidence !== initialize ||
        keccak256(evidence) !== change.operationsCommitment
    ) {
        throw Error("请求的交易与本次凭证初始化不匹配");
    }
}
