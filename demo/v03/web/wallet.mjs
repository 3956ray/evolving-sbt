import {poseidon2} from "poseidon-lite";
let loaded;
function loadProver(){
    if (!loaded) loaded = new Promise((resolve,reject)=>{
        const s=document.createElement("script");
        s.src="/snark.min.js"; s.onload=resolve; s.onerror=()=>{loaded=null;reject(Error("证明组件加载失败。"));};
        document.head.append(s);
    });
    return loaded;
}
export async function produce(req, wallet, snapshot){
    const mask=Number(snapshot.masks[wallet.slot]), flags=[1,2,4].map(bit=>Number(Boolean(mask & bit)));
    const pair=flags.indexOf(1);
    if(pair<0) throw Error("当前有效贡献不足两项。");
    await loadProver();
    const response=poseidon2([BigInt(wallet.secret),BigInt(req.challenge)]);
    const input={root:snapshot.root,challenge:req.challenge,response:String(response),holder:String(BigInt(wallet.holder)),
        secret:wallet.secret,right:wallet.slot,sibling:snapshot.leaves[1-wallet.slot],otherMask:snapshot.masks[1-wallet.slot],eligible:flags,choose:flags.map((_,i)=>Number(i===pair))};
    const {proof,publicSignals}=await window.snarkjs.groth16.fullProve(input,"/presentation.wasm","/dev.zkey",
        undefined,undefined,{singleThread:true});
    const [a,b,c,signals]=JSON.parse("["+await window.snarkjs.groth16.exportSolidityCallData(proof,publicSignals)+"]");
    return {a,b,c,signals};
}
