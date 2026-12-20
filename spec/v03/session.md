# M0-03 · 签名会话、核销与回执

## 两种一次性约束

每个 `(chainId,eventId,benefitId)` 在受信目录中有且仅有一个活动门禁。南北门共享它的 `usedSessions(bytes16)` 与 `consumed(uint256)`。前者限制一份入口挑战只成功一次，后者限制同一账户绑定的一项权益只成功一次。不同门禁地址产生不同范围，同一权益禁止拆账。账户换证、重选、刷新、重新出证、换入口、代付或门槛不产生新的权益。独立权益使用不同 benefitId。

下列参数用标准 Solidity `abi.encode`。`chainId` 为 uint256，合约与账户为 address，其他标识为 bytes32。`F(d)=uint256(d)>>8` 只用于下列上下文、会话摘要字段与[树标签](state.md)。

```text
bindingContext     = F(keccak256(abi.encode(chainId, holderRegistry, holder)))
policyTag          = F(keccak256(abi.encode(chainId, credential, namespace, policyId)))
scope              = F(keccak256(abi.encode(chainId, admissionContract, eventId, benefitId)))
N                  = Poseidon(TAG_NULLIFIER, nullifierKey, scope)
sessionDigestField = F(sessionDigest)
```

## 挑战

[EIP-712](https://eips.ethereum.org/EIPS/eip-712) 完整类型串如下，名称、字段顺序和大小写固定。

```text
EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)
Session(bytes32 eventId,bytes32 benefitId,bytes32 entranceId,address relayer,bytes16 nonce,uint64 deadline)
```

域名 `PrivateContributionAdmission`，版本字符串 `1`，使用执行链号和当前门禁地址。域分隔符和结构体哈希采用上述类型哈希，字符串先哈希。nonce 是 bytes16，ABI 右侧补零。`sessionDigest=keccak256(0x1901 || domainSeparator || structHash)`。签名、事件与回执核对完整摘要。参考实现通过 [SignatureChecker](https://docs.openzeppelin.com/contracts/5.x/api/utils/cryptography#SignatureChecker) 核对 gateSigner，EOA 使用标准 65 字节格式，合约签名按 ERC-1271 在执行时复核。

`maxSessionSeconds` 为部署固定的正 uint32。每个入口通过同一签发服务分配非零、随机、16 字节且全门禁唯一的 nonce。签发服务持久查重，按入口分配授权代付地址。新挑战独占，不在人群中轮播同一挑战。样例的独立编码对照可重复固定字段。签发方设置 `deadline=issuedAt+maxSessionSeconds`，检查 uint64 溢出。样例为 120 秒。客户端和门禁要求 `now≤deadline` 且 `deadline−now≤maxSessionSeconds`，截止当秒允许。会话未签入 issuedAt，签发时钟与起始时刻仍依赖签发方。钱包核对配置、签名、剩余时间和权益，绝不传持有人字段。

[签名样例](../../vectors/v03/abi.json)用公开测试密钥为北门、南门和仅替换 nonce 的北门会话各签一次。三份签名分别核对[九组完整摘要](../../vectors/v03/baseline.json)。其中变化的活动、门禁或链只用于独立编码对照。签名样例禁止用于部署，证明点仍为布局占位值。

## 执行顺序

[redeem](IPrivateAdmission.sol) 接收 Session、签名与 Presentation，后者依次为三根、N 和 Proof。会话不含 threshold。对 ABI 可解码的请求严格按下表从上到下返回首个错误。ABI 本身解码失败时无需业务错误码。

| 顺序 | 判据 | 失败 |
|---:|---|---|
| 1 | 当前链与部署链相同，活动、权益和已知入口匹配，nonce 非零，期限合法 | InvalidSession |
| 2 | sender 等于 session.relayer 且为该入口配置的地址 | WrongRelayer |
| 3 | 完整签名有效 | InvalidGateSignature |
| 4 | 根、N 和证明坐标均为[规范域值](proofs.md) | InvalidField |
| 5 | nonce 未用 | SessionAlreadyUsed |
| 6 | N 未用 | AlreadyConsumed |
| 7 | 受信源、验证器及策略接线可用，验证器代码与部署匹配，策略读取成功 | InvalidConfiguration |
| 8 | 当前 `policyOf` 的 `usesEnabled=true` | UsesDisabled |
| 9 | H 指定树的最近 64 根 | UnknownHolderRoot |
| 10 | A 指定树的最近 64 根 | UnknownArchiveRoot |
| 11 | V 唯一当前根 | InvalidValidityRoot |
| 12 | 门禁自行按序构造九信号，用受信验证器静态验证，要求恰好返回 ABI 编码的 true | InvalidProof |
| 13 | 原子写入两个已用标志，各从 0 变 1，恰发一次 PrivateAdmitted | 任一步失败全部回滚 |

不接受客户端传入的额外公开输入代替门禁构造。相同的旧证明在 V 改变后即使原材料仍有效也在第 11 步被拒。若出现恢复、重新启用或重组，使所有条件再次满足，未用会话仍可通过。撤回先执行，核销复核新根。核销先执行，事后撤回不退还权益。

## 从预检到一次开闸

- 预检以实际代付人、完整相同 calldata 调用 [eth_call](https://ethereum.org/developers/docs/apis/json-rpc/#eth_call)。跨门待处理锁是优化，预检不消费、不保留权益、不放行。广播后仍可能因执行顺序变化回滚并发生费用。
- 终端必须核对链号、交易哈希及目标、回执成功、规范块号和哈希、所要求的 latest / safe / finalized 确认及**恰一条**来自该门禁的 `PrivateAdmitted(bytes32 indexed entranceId, bytes32 indexed sessionDigest, uint256 indexed nullifier)`。三项都要与本入口提交的挑战和 N 一致。不得将确认级别静默降级。latest 仍承担重组风险。
- 以 `(chainId,gate,N)` 作为跨入口持久动作键，保存所属入口、完整摘要、交易和区块引用。确认后先原子登记动作再发幂等开闸指令。设备回报完成后持久标记，重启重查。重复、错误入口、无相应回执一律不放行。仅见 consumed 不足以确定入口。
- 已广播但结果未知先追查原交易。确认前孤块作废，回退后核对会话、权益和待处理交易再决定。已经动作后发生重组、设备结果不明或动作存储不同步时保留记录并转人工。协议不能保证实体闸机、设备和规范链在故障下原子提交。
