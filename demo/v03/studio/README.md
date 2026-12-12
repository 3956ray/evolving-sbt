# v0.3 双门扫码验收

在仓库根目录运行以下命令。它启动一条独立的 Anvil 测试链、本地签发方、两个代付账户和一个共享核销合约。关闭终端中的进程会停止网页和测试链。初次生成开发参数需要额外时间。

```sh
python3 script/admission-studio.py
```

打开 [北门](http://127.0.0.1:4183/north)、[南门](http://127.0.0.1:4183/south) 和[签发台](http://127.0.0.1:4183/issuer)。二维码与下方链接打开同一个已签名会话。北门和南门有不同的入口、nonce 和代付账户。

| 验收 | 操作 | 可核对的结果 |
|---|---|---|
| 首次入场 | 打开北门钱包链接，选「本地钱包」，登记两项贡献，生成证明，再提交核销 | 钱包本地执行 Groth16。北门收到匹配的 `PrivateAdmitted`，显示交易哈希、gas 和发件代付账户 |
| 跨门防重复 | 在同一浏览器资料中打开南门的钱包链接，选同一个钱包，重新生成并提交证明 | 同活动权益产生同一个 nullifier。南门回执状态为 0，原因为 `AlreadyConsumed`，该南门 nonce 保持可用 |
| 撤销后提交旧证明 | 用另一份浏览器资料创建第二个本地账户，打开新会话，登记并生成证明。先保留证明，在签发台选中该账户的 SBT 撤销贡献 B，再提交刚才的证明 | 回执状态为 0，原因为 `StaleValidityRoot`。此次 nonce 和这份权益均未核销。再次尝试出证时，有效且互异的贡献只剩一项 |
| 更换钱包软件 | 在 MetaMask 的测试账户中打开同一个钱包链接并连接。允许连接指向本实例的 Anvil，签名绑定承诺，确认铸造和初始化交易，然后出证 | SBT 属于选中的测试地址。入场由闸机代付，钱包无需签名核销交易。若同为链 ID 31337 的网络指向另一节点，界面会提示核对 RPC |

**端侧边界。** 登记会公开地址及其绑定承诺。钱包在浏览器中生成并保存隐私密钥，所有持有人下载同一批公开树数据并在本地选择贡献。核销 POST 仅含 `a,b,c,signals`。签名会话含代付地址，链上会公开当前根、活动权益的 nullifier、入口和时间信息。网络连接、时序及过小的候选人集合仍可能关联持有人。签发台只在本机回环接口开放。

**测试账户。** 此工作台用浏览器本地存储保存一次性账户及隐私材料，仅用于开发链。不同浏览器资料有不同密钥。清除资料后，原地址已登记的承诺仍在此测试链上，需要原资料才能继续使用。MetaMask 的私钥始终由钱包管理。演示发行的测试 ETH 仅属于这条临时链。

**手机连接。** 电脑端从回环地址打开闸机和签发台。要让手机扫码，在同一局域网用启动参数指定电脑的私有 IPv4 和设备信任、包含该 IP 的 HTTPS 证书。原始 Anvil RPC 始终只监听回环，钱包通过同源受限的 `/rpc` 接口签发交易。使用无持仓的 MetaMask 测试地址，RPC 设置为启动输出的 HTTPS 地址加 `/rpc`。手机浏览器与 MetaMask 内置浏览器使用各自的本地存储，登记和入场应在同一浏览器资料里完成。

```sh
python3 script/admission-studio.py --port 4183 --lan <电脑的私有IPv4> --cert <证书.pem> --key <密钥.pem>
```

**复核与清理。** 机器验收使用项目 Pstack 技能。形态 A 检查同区块竞争与合约级拒绝。形态 B 自动化用两个独立浏览器资料，解码渲染出的二维码，通过实际界面出证并核对已上链的回执。证据保存在仓库旁的 `verification-evidence/`。

```sh
python3 .agents/skills/verify-evolving-sbt/scripts/verify.py --feature private-admission
python3 .agents/skills/verify-evolving-sbt/scripts/verify.py --feature admission-studio
```

## 分开复测出证、验真和核销

| 指标 | 基线 `17fb89d` | 优化后 |
|---|---:|---:|
| Chromium 新页面，点击出证到证明就绪，中位数 | 6,286 ms | 1,154 ms |
| 同一页面重新出证，中位数 | 6,259 ms | 996 ms |
| 成功核销，Anvil 实际回执 gas 中位数 | 364,529 | 333,796 |

每版在同一台 M2 Pro 上启动三次独立的工作台，记录 9 次新页面出证、12 次同页重新出证和 3 笔成功核销。钱包仅在本地浏览器保留公开参数。更换会话或链上状态后都会重新计算见证。F09 的 `browser-actions.json` 保存各阶段耗时，F08 的 `redemption-profile.json` 把成功交易分解到验证器、状态检查、写入和 calldata。[浏览器实验](../../../docs/v03-circuit-review.md) · [交易和部署成本](../../../docs/v03-contract-review.md)

F08 默认对同一组真实证明分别运行 snarkjs 和本地合约只读验真。需要单独部署低延迟本地复核服务的评审者，也可使用仓库中的 gnark 命令行工具。它在一个进程中载入可信验证密钥、预计算固定配对项，从标准输入验证公开证明。链上合约仍在交易执行时检查最新撤销状态和两门共享的核销记录。

从仓库根目录运行以下命令。Go 1.26.8 或更新版本仅用于这个可选工具。编译使用仓库锁定的模块。

```sh
go -C demo/v03/native-verifier build -mod=readonly -trimpath -o /tmp/erc8498-admission-verifier .
python3 .agents/skills/verify-evolving-sbt/scripts/verify.py --feature private-admission \
  --native-verifier /tmp/erc8498-admission-verifier
```

结果中的 `verifier-profile.json` 给出四个方法的逐次耗时、中位数和 P95。原生复核包含向本地子进程发送公开证明和读取判断的耗时，冷启动含首次验真单列。一次本地复测中，36 次热态 snarkjs / gnark 验真中位数分别为 8.77 / 0.97 ms。两者只回答给定证明和公开输入在指定验证密钥下是否一致。独立复核使用与部署匹配的可信验证密钥，切勿从出示方接受自选密钥。[gnark BN254 验真接口](https://pkg.go.dev/github.com/consensys/gnark/backend/groth16/bn254)
