# M0-02 · 三树、写入与容量

`poseidon-bn254-1`。事件、可读性与字段次序以 [扩展 ABI](IPrivateAdmission.sol) 为准。H 是一份登记表的追加树，A 和 V 是一份空间树管理器内的两棵树，管理器唯一对应 `(chainId, credential, namespace, policyId)`。不能把 A 或 V 从另一个策略借来。

## 确定性编码

记 `F(d)=uint256(d)>>8`，d 为大端 bytes32。使用以太坊 Keccak-256。`T(name)=F(keccak256(UTF8("ERC8498/v03/"+name)))`，大小写固定，无尾零。`P` 为 [circomlib](https://github.com/iden3/circomlib/blob/master/circuits/poseidon.circom) 2.0.5 的 BN254 Poseidon(n)，初态 0、单输出，三输入用 t=4、8 个全轮和 56 个部分轮，九输入用 t=10、8 个全轮和 60 个部分轮。参数文件的 SHA-256 见[向量清单](../../vectors/v03/manifest.json)。等式中的标签名代表 T 的结果。

```text
C           = P(COMMIT, nullifierKey, trapdoor)
holderLeaf  = P(HOLDER, holder, C)
archiveLeaf = P(RECORD, policyTag, tokenId, holder, i, e, recordValidUntil, hi, lo)
liveLeaf    = P(LIVE, tokenId, statusWord)
node(X)     = P(NODE_X, left, right)       X in { H, A, V }
N           = P(NULLIFIER, nullifierKey, scope)
```

持有人地址按非零 uint160，`contentHash` 为非零 bytes32，大端高低各 128 位，`hi` 在前。`policyTag`、`scope` 和 `bindingContext` 见[会话](session.md)。Poseidon 输出完整传输。叶子初始为 0，空子树从零开始递推 `z[k+1]=node(X,z[k],z[k])`。V 中已初始化的非活动证即使状态字为零仍用 `liveLeaf`。每层从叶向上读取下标第 k 个低位，0 表示本项在左，1 在右。路径长度和下标范围必须精确，禁止截断。归档树的全局下标不同于单证槽。

| 实例 | 深度 | 下标 | 成功序号与根接受条件 |
|---|---:|---|---|
| H | 16 | 登记顺序 0…65535 | uint32，独立最近 64 根 |
| A | 21 | 同策略归档顺序 0…2097151 | uint32，独立最近 64 根 |
| V | 16 | `tokenId−1`，证号 1…65536 | uint64，执行时精确等于唯一当前根 |

三树各从序号 0 和各自空根开始。H/A 每次追加 `index=seq−1`。历史环槽按 `(seq−1)%64`，保留完整序号和根。查询 s 必须满足 `1≤s≤n` 且 `n−s<64`，并且实例、序号和完整值一致。`*RootAt` 失败返回 `(false,0)`。`known*Root` 仅匹配已写且未淘汰项，不以零充当存在标志。形态 A 用完整根。将来传序号也须逐树验证再展开。V 按叶覆盖，每次实际改变独立递增，字未变时不写 V、不发对应树事件，源生命周期事件照发。计数器使用检查算术，不得回绕。

| 后续成功写入 H / A | 63 / 63 | 64 / 63 | 63 / 64 | 64 / 64 |
|---|---|---|---|---|
| 最先判定 | 继续检查 V | UnknownHolderRoot | UnknownArchiveRoot | UnknownHolderRoot |

## 记录和状态

每证每空间维护 `claimId → i+1` 和 `experienceId → e+1`，缺失为 0。`i` 是 0…31 的追加槽，`e` 是第一次认可该经历的槽，`0≤e≤i`。Append 新增经历令 e=i。Correct 只能引用同一经历未被替代的版本，沿用 e，把旧版 i 置为被替代。不能通过改 claimId 重计。撤销表通过 `recordAt` 和 `expectedId` 定位，旧版仍能定位整项。每份新版本均保留在历史中。

| 状态字位号，含首尾 | 字段 | 来源 |
|---|---|---|
| 0 | isActive | 证存续、已初始化且为 Active。时间和策略开关独立检查 |
| 1…64 | namespaceValidUntil | 0 表示无期限，非零必须覆盖会话截止 |
| 65…96 | supersededMask | 对版本 i，Correct 后旧位永久为 1 |
| 97…128 | revokedClaimMask | 对版本 i，单版撤回 |
| 129…160 | revokedExpMask | 对经历 e，整项撤回，涵盖全部替代版本 |

高于第 160 位的所有位必须为 0。每条选中记录均要求 active 为 1，且对应三位为 0，且记录有效期覆盖截止或为 0。到期无需写树。撤回单版本不会复活旧版本，允许的后续更正可产生新的合格版本。整项撤回后即使源合约允许追加合法更正也始终不合格。禁止用更正清除任何撤回位。

## 事务与授权

沿用 [v0.2 凭证](../../src/EvolvingSBT.sol) 的前序校验、授权与 [撤销表](../../src/ContributionRevocationRegistry.sol) 的签发方激活和撤权。新部署须把同步纳入源操作，只能由绑定的写入者更新。依赖接线和激活完成后才允许业务写入。失败回滚源状态、根、序号、索引及所有事件。禁止任意提交根。

| 授权操作 | H | A | V |
|---|---|---|---|
| 账户本人持有效开通证明登记，一账户一次 | HolderBound | — | — |
| 管理者注册空间，签发和控制地址不同 | — | — | — |
| 控制者授权 Initialize 且持有人同意 | — | — | ValidityUpdated |
| 签发方授权 Append | — | RecordArchived | — |
| 签发方授权 Correct | — | RecordArchived | 旧版置位 |
| 签发方或当前单版代理撤一版 | — | — | 单版位置位 |
| 仅签发方撤整项 | — | — | 经任一历史版本定位 e |
| 控制者暂停、恢复、延期或终局撤销 | — | — | 值改变时覆盖 |
| 持有人 burn | — | — | 每个已初始化空间清活动位，保留期限、掩码与登记 |
| 控制者开关 updatesEnabled 或 usesEnabled | — | — | — |

A 由凭证写入，V 只允许凭证改生命周期和替代位，已激活的撤销表只改撤回位。H 由登记表内部写入。Correct 先归档再更新 V。销毁按空间注册顺序处理。树事件由 H 登记表或 A/V 管理器发出，`newRoot` 为该步后根，`seq` 为该步后序号。钱包只认清单内发出者和匹配的 policyTag。[三种事件](IPrivateAdmission.sol) 足以重建三树，不承担复原签发方全部原始证据的职责。

`updatesEnabled=false` 拦住状态转换，独立撤回不受它影响。`usesEnabled=false` 对策略全体停用。停用、恢复不改个人修订号。独立撤回也不改个人历史、revision 或 stateRoot。终局撤销不可恢复。

## 最后一次和下一次

遵循 [ERC-8498 容量要求](https://eips.ethereum.org/EIPS/eip-8498#capacity-exhaustion)。第 4 个空间之后拒绝第 5 个。第 32 条之后拒绝第 33 条 Append 或 Correct。H 第 65536 个账户、证号 65536、A 第 2097152 条均为最后一次，各自再新增原子拒绝。满一种容量不冻结无关路径。按原有权限和开关，独立撤回、暂停、终局撤销、停用及销毁继续可用。先使错误条目失效，满槽后不提供连续补录。禁止覆盖、复用、把换证描述成连续迁移。

[边界向量](../../vectors/v03/trees.json) 以实际深度把一片叶放在首位或末位，其余为空，只验下标和编码。M1 另测小树完整生命周期、实际深度边界和四空间最坏销毁成本。
