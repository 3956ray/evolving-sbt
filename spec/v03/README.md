# ERC-8498 v0.3 · 匿名门禁 M0

**候选版本 `v0.3-M0-candidate.2`**。本目录给合约、钱包和电路开发者提供同一份可复算的交接材料。当前可以验证部署清单、会话签名、状态字、三树路径、公开信号与 ABI 是否一致。v0.2 合约和 [IEvolvingSBT](../../src/interfaces/IEvolvingSBT.sol) 保持原样。

**使用限制**　所有账户、种子、签名密钥、派生值、路径与记录均为公开测试材料。请勿导入真实钱包、转入资产或部署为门禁。三个 Circom 程序只用于散列和信号布局检查，缺少实际业务约束。不得据此生成可用验证器。M0 没有发送交易，也不产生可入场的证明。

## 一次复验

在有已固定子模块的仓库根目录运行。环境使用 Node.js 22.12 以上、npm、make、Foundry 1.7.1 与 solc 0.8.30。首次检出如缺依赖先运行 `git submodule update --init --recursive`。首次 npm 安装和本机缺少编译器时需要联网。无需钱包、RPC 或测试币。

```sh
make v03-vectors
```

1. 按 [npm 锁文件](../../tools/v03/package-lock.json) 安装工具依赖并禁用安装脚本。Circom 由锁定的 WASM 编译器提供。
2. 保留 [candidate.1 基线](../../vectors/v03/baseline.json)原始字节。读取[双入口配置](../../vectors/v03/deployment.example.json)，在内存中重算[向量及清单](../../vectors/v03/manifest.json)，逐文件比对。临时的 R1CS、符号表和 WASM 在结束时清理。
3. 运行配置、编码和场景断言。检查 Solidity 声明和测试格式，再运行 [Foundry 对照](../../test/v03/M0Vectors.t.sol)。任一步不符则返回非零。普通检查不会重写向量。
4. 只有评审后需要变更样例时才运行 `make v03-regenerate`，核对差异并在[复核记录](CHANGELOG.md)中更新本次清单的 SHA-256，再跑普通检查。新指纹必须经过人工确认，工具不会自动改写评审记录。重生成只写 `keys.json`、`trees.json`、`admission.json`、`abi.json` 和 `manifest.json`。基线和部署样例是显式输入。

仅检查自备配置时按[清单说明](profile.md)运行 `node tools/v03/check-config.mjs`。普通模式拒绝样例，已核实的数据来源和链上观测仍由调用方负责。

## 交付索引

| 任务 | 交付 | 复核入口 |
|---|---|---|
| M0-01 | [扩展边界](profile.md)与[清单模板](deployment.schema.json) | [正反配置样例](../../tools/v03/deployment.test.mjs) |
| M0-02 | [叶、事件、历史窗口、权限及容量](state.md) | [三树首末叶](../../vectors/v03/trees.json)与[事件 ABI](IPrivateAdmission.sol) |
| M0-03 | [签名、权益、拒绝顺序、双消费及回执](session.md) | [签名、选择器和事件编码](../../vectors/v03/abi.json) |
| M0-04 | [两套证明接口、约束和信号顺序](proofs.md) | [Circom 检查程序](../../tools/v03/circom)与[逐项替换](../../tools/v03/codec.test.mjs) |
| M0-05 | [可观察信息与私密重选](privacy.md) | [D6 三条路径的公开字段](../../vectors/v03/admission.json) |
| M0-06 | [快照、重选、重试和恢复](wallet.md) | [派生与原绑定恢复向量](../../vectors/v03/keys.json) |
| M0-07 | [六幕与十三组边界](acceptance.md) | [118 个验收子项](acceptance.json)与[一致性断言](../../tools/v03/scenarios.test.mjs) |
| M0-08 | [可复算清单](../../vectors/v03/manifest.json) | [生成器](../../tools/v03/vectors.mjs)、[独立复算](../../tools/v03/cross-check.mjs)与 [Solidity 对照](../../test/v03/M0Vectors.t.sol) |
| M0-09 | [候选版本、决议、来源映射和复核结果](CHANGELOG.md) | [清单指纹与验收表一致性检查](../../tools/v03/review.test.mjs) |

## 读懂样例

| 对照 | 本次可核对的结果 | 仍需的证据 |
|---|---|---|
| 北门、南门 | 三根、同一权益的 N、门槛和截止相同。第 9 个信号会话摘要不同。 | M3 同块两种次序的成功回执和开闸计数 |
| D3 已满 32 槽 | 撤 B 只改变实时状态字的第 130 位。历史里有 A 和 B 的 31 个版本，B 失效后只剩 A 有效。 | M1 授权更新与事务回滚，M3 同一旧证明拒绝及独立工作坊核销 |
| D6 重选 | 撤 B 前的 A+B 和 A+C 有相同公开信号。撤 B 后两个重选分支与首次选 A+C 的九项信号仍逐项相同。 | M2 真实证明与 M3 请求、重试、日志、回执对照 |
| 恢复原账户 | 原种子、原上下文恢复相同 C 和 N。替换账户、链或登记表均不能通过原备份校验。 | M4 真实设备、安全存储与已消费保护 |

D3 与 D6 各从独立快照构造，重复使用的标识不代表活动连续运行。样例中的 slots、路径和记录用于本地复算，禁止作为门禁出示包。固定 nk 的跨链对照用于隔离 scope 变化，实际派生时 chainId 同时参与 KDF。

## 到哪一步为止

X01 的六项是 M0 可验的离线要求。其余 112 项仍按[验收表](acceptance.md)分配给 M1 至 M4。局部数据断言不能替代真实授权状态、Groth16 证明、并发核销或现场隐私测试。联合审阅以[版本记录](CHANGELOG.md)和清单指纹为准。
