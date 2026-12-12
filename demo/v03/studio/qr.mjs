import { encodeBase64, solidityPacked } from "ethers";

// Fixed-width signed request in a URL fragment. The nonce in the query locates the gate display.
export function signedRequest(config, data) {
    const { entranceId, relayer, nonce, deadline } = data.s;
    const packed = solidityPacked(
        ["uint64", "address", "bytes32", "bytes32", "bytes32", "address", "bytes32", "uint64", "bytes"],
        [
            config.chainId,
            config.gate,
            config.eventId,
            config.benefitId,
            entranceId,
            relayer,
            nonce,
            deadline,
            data.sig,
        ],
    );
    return encodeBase64(packed).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}
