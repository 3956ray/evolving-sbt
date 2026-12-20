# M0-01 · Private Admission Profile

候选 `v0.3-M0-candidate.2`。实现边界是单链、单凭证合约、单命名空间、单策略、单证、一个账户绑定。门槛为 1 或 2 项不同且有效的经历。一次权益由同一门禁的所有入口共享，计量单位为账户绑定。多账户、主动交出全部秘密或远程转发会话不在唯一性保证内。

## 哪些内容由谁决定

| 层次 | 约束 |
|---|---|
| [ERC-8498 草案](https://eips.ethereum.org/EIPS/eip-8498) | [IEvolvingSBT](../../src/interfaces/IEvolvingSBT.sol) 保持 `0x86ebb4d4`，只有 `stateOf`、`policyOf`、`applyTransition` 和事件 `StateTransitioned`。此目录的 ABI 都属于可选扩展。 |
| 互操作规则 | [三树与写权限](state.md)、[会话与核销](session.md)、[证明](proofs.md)、[隐私边界](privacy.md)、[钱包](wallet.md) 共同定义本版本。向量固定字节级解释，冲突时暂停并修订。 |
| 部署方 | 同一权益全程锁定一份清单、一套登记和核销账。策略开关、授权与根须在使用时读取。不得同时开放绕开该账本的公开或另一套私密兑换路径。 |
| 客户端 | 可选界面、批量索引源、缓存、排序、队列。不可修改门槛、派生和验真规则，或向第三方发送用户选材。 |
| 延后 | 多策略组合、跨链、多证拼接、换绑和匿名迁移、热轮换、隐匿公开签发与撤销、压缩帧。 |

## 清单使用

[JSON Schema 2020-12](deployment.schema.json) 是模板，[双门示例](../../vectors/v03/deployment.example.json) 使用合成数据。清单 UTF-8 JSON，拒绝未知字段和重复键。十六进制小写、带 `0x`，地址 20 字节，标识与哈希 32 字节，均非零。大整数用无前导零的十进制字符串。时间单位为秒。活动方经已核验的渠道发布完整字节与 SHA-256 指纹。钱包和终端须各自核对可信副本。扫码只能选择清单已登记的入口。

| 字段 | 提供方与编码 | 固定内容与拒绝条件 |
|---|---|---|
| `chain` | 部署者，正 uint256 链号、uint64 起始块及哈希 | 起始块不能晚于最早需回放的事件。链不符、哈希不再规范或历史缺失时停止。 |
| `source` | 凭证、签发方、控制者、账户登记表、撤销表和空间树管理器地址，命名空间与策略 ID | 签发方与控制者须不同。登记表承载 H，空间管理器承载 A、V。对照链上策略、授权、激活状态和双向写者接线，不信任调用方自报的树。 |
| `encoding` | 协议版本和常量 | 三树、容量、派生或帧不匹配即拒绝。`full-1` 用完整根和点。 |
| `circuits` | 构建者，两个独立电路标识、验证器和固定顺序信号 | `fixture` 的 artifacts 只能填 `null`。`deployment` 每套必须逐项给出 R1CS、WASM、zkey、验证密钥原文件、Solidity 源文件及部署后的运行时代码原始字节的 SHA-256。重新计算并与可信清单及链上代码对照。 |
| `admission` | 主办方，域、门禁、活动与权益、门槛、签名方、最长时限、入口到代付地址的唯一映射和确认级别 | 门禁自身是唯一核销账，入口无独立账地址。重复入口、重复权益部署、错误域、未授权代付及不支持的确认级别拒绝。 |

## 验收顺序

1. 逐文件做格式检查和本地关系检查。相同链、活动和权益在当前配置集合中只出现一次。每个门禁固定一项权益。样例中的北门和南门共享一个门禁。凭证、登记表、撤销表、空间管理器、门禁和两个验证器的合约地址必须两两不同。
2. 运行前要求 `mode=deployment`，匹配受信指纹和实际产物。对照同一规范块的链、来源、合约代码、验证器、登记表、树、撤销授权、入口参数和终端能力。任何依赖无法读取时暂停。样例和仅通过结构检查的清单不得用来开通、生成真实证明或入场。
3. 执行时再核对会话、权限、开关、根和核销状态。配置集合不能发现集合外的平行兑换渠道，统一运营仍是前提。

[离线校验器](../../tools/v03/deployment.mjs) 把本地检查与对照已获取信息分开。合成观察值只测试一致性，不提供 RPC、发布签名或运行许可。反例见 [测试](../../tools/v03/deployment.test.mjs)。[变更与评审](CHANGELOG.md) 分开记录候选版、编码版本与实际部署版本。

### 线下配置检查

安装依赖后可运行 [check-config.mjs](../../tools/v03/check-config.mjs)。普通模式仅接受部署清单，`--fixture` 仅接受样例。可一次传入多个文件核对重复权益与同一门禁的复用。通过后按输入顺序显示各份清单原始字节的 SHA-256。CLI 对每个目录仅做离线检查，链上对照需要另行提供已核实的快照。

```sh
make v03-deps
node tools/v03/check-config.mjs --fixture vectors/v03/deployment.example.json
```

| 不符合要求的配置 | 最先拒绝的原因 |
|---|---|
| 缺字段、未识别的字段或版本、信号错序、空指纹、门槛 3、零地址 | `Schema` |
| 重复 JSON 键，即便键名用转义书写 | `DuplicateKey` |
| 链号 0、链号或起始块越界 | `ChainRange` |
| 签发方与控制者相同、合约地址混用、重复入口 ID | `AuthorityCollision`、`ContractCollision`、`DuplicateEntrance` |
| 样例用作部署，或部署使用本仓库公开的签名测试地址 | `WrongMode` 或 `FixtureSigner` |
| 双门分账，同一门禁负责两个权益 | `DuplicateEntitlement` 或 `GateReuse` |
| 链或来源不符、撤销表未激活、树写者不符 | `ChainMismatch`、`SourceMismatch`、`RevocationInactive`、`TreeMismatch` |
| 观察到的编码、验证器、门禁参数或确认能力不匹配 | `EncodingMismatch`、`CircuitMismatch`、`AdmissionMismatch`、`ConfirmationUnsupported` |

最后两行属于 `compareSnapshot` 对照检查。`WrongMode` 用于结构完整但用途不符的清单，直接改模式而不补齐产物会更早触发 `Schema`。离线拒绝仓库公开的签名地址只防止直接误用，不能判断其他地址是否由安全的密钥控制。
