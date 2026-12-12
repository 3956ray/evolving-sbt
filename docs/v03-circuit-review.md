# v0.3 私密入场电路复核与成本

基线为 `27b7101` 的三树入场电路。对照版本沿用 BN254、circomlib Poseidon、Groth16 和同一套公开信号。登记电路有 516 个非线性约束。入场电路的深度上限为持有人树 16、记录树 20、实时树 16，门槛为一项或两项。测试使用本地开发参数。

## 约束修改

| 计算 | 修改与等价条件 |
|---|---|
| LeanIMT 私密路径的尾部填充 | 第一个 `used` 只取零或一，后续每步要求 `x * (x - previous) == 0`。在该标量域中，每步只能取零或前值，首次变零后会一直保持为零。它和原来的布尔检查加单调检查接受相同的标志序列。实际路径的左右方向仍检查为布尔值。 |
| 记录与经历的状态位选择 | 每个私密索引都经过 `Num2Bits(5)`，再通过五层 circomlib `Mux1` 选择 32 项中的一项。对同一版本，将“已被更正”和“该声明已撤销”两个布尔位相加，所选和必须为零。布尔和只可能取 0、1、2，两个非零位不能相消。整项经历撤销依旧按 `expOrdinal` 单独校验，链上保留原 161 位布局。 |

持有证明和两个记录叶子使用同一个 `holder`，两个记录叶子和唯一的实时叶子使用同一个 `tokenId`。实时路径位置由 `tokenId - 1` 的 16 位分解决定。合约独立指定可接受的根、策略、门槛、截止时间、会话和作用域。登记证明绑定注册上下文，使用不同哈希标签派生登记响应和权益核销标记。截止时刻包含边界值，有限的命名空间或记录有效期都须覆盖该时刻。

## 实测

Apple M2 Pro，Node v24.21.0，Circom 2.2.3（npm circom2 0.2.23），snarkjs 0.7.6。使用同一个两项贡献见证，选中非相邻归档叶子。每对测量使用新的会话挑战，两版的输入完全一致。预热一对后运行 12 对，每轮交换前后次序。每份真实证明均校验九个公开信号并通过对应验证密钥的本地验证。出证计时包含 snarkjs fullProve，验真计时包含本地信号核对和 groth16.verify。

| 指标 | 基线 | 修改后 |
|---|---:|---:|
| 完整入场电路非线性约束 | 20,311 | 20,082 |
| 公开输入 | 9 | 9 |
| 出证中位数 | 1,234.03 ms | 1,085.82 ms |
| 出证 P95 | 1,756.38 ms | 1,770.99 ms |
| 本地验真中位数 | 11.55 ms | 11.45 ms |
| 本地验真 P95 | 16.32 ms | 21.37 ms |

编译结果确定减少 229 个约束（1.13%）。这次桌面出证中位数减少约 12%，出证和验真的 P95 均上升。12 个样本的最近秩 P95 是最大观测值。机器负载、调度和预热会影响时间；应以表中采样范围评估结果。手机端时延和 EVM 核销 gas 需各自测量。修改后的 R1CS 需要配套 WASM、zkey、验证密钥与 Solidity 验证器，旧参数不可混用。

## 验收与复现

1. 在基线检出和待测检出上分别运行 `python3 script/demo-private-admission.py`，保留两个包含 `PrivateAdmission.r1cs`、`PrivateAdmission_js/PrivateAdmission.wasm` 和 `dev.zkey` 的参数目录。
2. 在待测检出上运行下列命令。每份热身证明再分别更改九个公开信号，18 次验真都必须被各自的验证密钥拒绝。两份 WASM 都须通过全部 19 个见证向量，覆盖失效位、索引边界、路径填充、贡献去重、同证绑定和截止时间。
3. 对照保存的 `pairs.json`、`before-vectors.log` 和 `after-vectors.log`。JSON 包含每次耗时、CPU、Node 版本及两套 WASM、zkey 指纹。默认输出不包含见证或钱包秘密。

```sh
node demo/v03/circuit-vectors.mjs "$BEFORE_BUNDLE"
node demo/v03/circuit-vectors.mjs "$AFTER_BUNDLE"
node demo/v03/compare-admission-circuits.mjs "$BEFORE_BUNDLE" "$AFTER_BUNDLE" > pairs.json
```

本轮本地证据目录为仓库上一级的 `verification-evidence/v03-circuit-review.FtzkcAQ1/`。属于项目内的功能复核和局部逻辑等价分析；整套电路没有经过独立密码学审计。选择根、交易发送方、公开资格集合和网络观察都会影响实际匿名性。钥匙备份、真实手机性能和生产可信设置需要另外验收。

## 浏览器钱包出证

以 `17fb89d` 的浏览器钱包为基线。本次使用同一套入场电路、WASM、zkey 和九个公开输入。钱包并发读取公共 WASM、zkey 与证明库，在本页内复用两份参数。入场证明在资源合适、允许 Blob Worker 执行 WASM 的浏览器中使用 snarkjs 的工作线程池。见证仍在当前钱包内生成，证明使用新的 Groth16 随机数。每次请求重新核对当前快照并选择有效贡献。登记的小电路沿用单线程。计时数据供钱包本地显示，提交到闸机的字段仍为 `a,b,c,signals`。[snarkjs 0.7.6 的出证实现](https://github.com/iden3/snarkjs/blob/v0.7.6/src/groth16_fullprove.js)

在 Apple M2 Pro、Chromium 145.0.7632.6、12 个逻辑核心、普通 localhost、`crossOriginIsolated=false` 下，为两个不相邻的贡献生成真实证明。每个版本启动四个全新的浏览器上下文。每个上下文依次生成一次首次证明和两次新会话的热证明。两版各 12 份证明都核对九个公开输入，并用对应验证密钥独立验真。

| 钱包 SDK 出证墙钟时间 | 17fb89d 中位数 / P95 | 优化后中位数 / P95 | 中位数降幅 |
|---|---:|---:|---:|
| 新页面首次出证（4 次） | 6,464.7 / 6,515.4 ms | 1,076.5 / 1,110.0 ms | 83.3% |
| 同页后续出证（8 次） | 6,328.1 / 6,523.6 ms | 939.8 / 955.9 ms | 85.1% |

首次出证的中位数分项为快照重建 6.7 ms、选择记录与组装见证 0.35 ms、加载证明库 22.3 ms、加载 WASM 13.7 ms、加载 zkey 19.5 ms、计算 WTNS 57.6 ms、Groth16 出证 989.0 ms、序列化与公开输入比对 0.1 ms。三个加载操作并发。后续出证时 Groth16 中位数为 875.5 ms，WTNS 为 57.8 ms。热证明的参数 HTTP 实体传输从 15,734,911 字节降为零。基线在保持 snarkjs 原调用和参数不变的条件下，在其两处 await 前后加入时间戳，首次 Groth16 阶段含 zkey 读取的中位数为 6,376.4 ms。基准仅衡量已取得公共快照之后的钱包 SDK 调用。扫码、拉取快照、提交交易与等待回执由独立 F09 浏览器验收计时。P95 取最近秩，小样本下等于最大值。真机手机和主网未纳入这组测量。

另做两组单变量检查。在历史钱包中只开启工作线程，首次和后续出证为 1,314.7 ms 和 1,042.2 ms，两次都重新读取参数。在新钱包上用 CSP 禁止 Worker，钱包自动选择单线程，首次和后续耗时为 6,241.3 ms 和 6,292.7 ms。四份证明全部验证通过。这四个样本说明本机主要的提速来自并行出证，参数缓存在后续请求中节省下载。

在根目录完成 F09 的 Chromium 与开发参数准备后运行下列命令。`ADMISSION_BUNDLE` 指向 `script/demo-private-admission.py` 生成的入场电路参数目录。每次测量使用新的输出路径。合成见证仅用于本地基准，输出 JSON 保存计时、参数资源大小和验证通过数。

```sh
node demo/v03/browser-prover-bench.mjs "$ADMISSION_BUNDLE" baseline.json baseline 4 2
node demo/v03/browser-prover-bench.mjs "$ADMISSION_BUNDLE" candidate.json candidate 4 2
node demo/v03/browser-prover-bench.mjs "$ADMISSION_BUNDLE" blocked.json candidate-blocked 1 1
node demo/v03/browser-prover-bench.mjs "$ADMISSION_BUNDLE" workers-only.json baseline-workers 1 1
```

本轮独立浏览器测量记录在仓库上一级的 `verification-evidence/browser-prover-17fb89d/`。该结果针对钱包出证耗时，链上验证及 gas 使用 F08 的交易回执衡量。
