// Browser-only primitives are taken from the existing web package.
import { poseidon2 } from "poseidon-lite/poseidon2";
import { poseidon3 } from "poseidon-lite/poseidon3";
import { poseidon5 } from "poseidon-lite/poseidon5";
import { hkdf } from "@noble/hashes/hkdf";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";

export function createKeys(seed = crypto.getRandomValues(new Uint8Array(32))) {
    if (!(seed instanceof Uint8Array) || seed.length !== 32) throw Error("需要 32 字节的钱包种子");
    const derive = purpose => {
        const key = hkdf(sha256, seed, "ERC8498-private-admission-v0.3", purpose, 31);
        return BigInt("0x" + bytesToHex(key)).toString();
    };
    return { nk: derive("nullifier-key"), trap: derive("commitment-trapdoor") };
}
export const hashPair = (a, b) => poseidon2([a, b]);
export const hashTriple = (a, b, c) => poseidon3([a, b, c]);
export const hashRecord = (tag, token, holder, meta) => poseidon5([3n, tag, token, holder, meta]);
