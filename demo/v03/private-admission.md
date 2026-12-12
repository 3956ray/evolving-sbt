# v0.3 三树与双门核销

在仓库根目录运行。需要 Python 3.9 或更高版本、Node.js 22 或更高版本、npm、Foundry、Solidity 0.8.30 以及已初始化的 Git 子模块。

~~~sh
python3 script/demo-private-admission.py
~~~

若要按 Pstack 验收并在节点关闭后独立核对原始回执、事件和文件哈希，运行项目验证技能。两种入口都会新建仅监听 127.0.0.1 的 Anvil。参与者使用临时链上的测试账户，无需登录、外部 RPC 或真实资产。

~~~sh
.agents/skills/verify-evolving-sbt/scripts/verify.py --feature private-admission
~~~

首次运行会按锁文件安装依赖，在本机生成两套开发用 Groth16 密钥。一次性准备耗时取决于 CPU。后续运行复用与电路、依赖和开发仪式匹配的参数。参数缓存在 `demo/v03/.local/`，只适用于本地复现。浏览器工作台目前使用旧版有界资格电路。

## 协议与可观察结果

持有人登记前在本地从随机种子派生两个秘密，用登记电路证明其知道绑定的开口。钱包按公共区块范围读取持有人、历史记录和实时状态更新事件，在本地选择贡献、生成见证，并核对同一区块的链上根。合约在核销交易执行时验证历史根窗口、唯一当前有效性根、政策开关、签名会话、代付者、门槛和证明。

| 操作 | 应观察到的结果 |
|---|---|
| 北门与南门各签一个独立会话，持有人分别出证 | 两份证明各自通过真实 verifier，两个代付账户同时提交，在同一区块恰好一笔成功 |
| 改选贡献，或者销毁旧证并另领一张证，同一持有人再次出示 | 同一活动权益得出相同核销标记，交易回滚 |
| 出证后别人普通追加贡献 | 历史根在窗口内仍被接受，实时有效性根保持不变 |
| 出证后别人的经历被撤销 | 旧证明被拒。仍合格的人可以为原会话重新出证并核销 |
| 出证后本人的必要贡献被撤回 | 旧证明交易回滚，两条历史仍在，新根下用该组合生成见证失败 |
| 损坏证明，或将证明改绑到另一入口的有效会话 | 核销失败，权益和会话保持未消费 |
| 独立活动或单项贡献门槛 | 活动的核销标记随 scope 改变。单项门槛可凭剩余有效贡献核销 |

每次运行在仓库同级的 `verification-evidence/` 下创建独立目录。打开 `result.json` 查看交易、出证时间、gas、源文件和证明参数指纹。查看 `race-north.json` 和 `race-south.json` 可比对区块、发送者、会话、公开输入、交易参数和原始回执。Pstack 额外生成 `pstack-checks.json`。电路边界向量输出在 `circuit-vectors.log`。负例会打印预期的约束失败信息，最终退出码和报告给出整体验收结果。

## 库与隐私边界

- Circom 电路采用 circomlib 的 Poseidon、位分解、比较器与多路选择器。snarkjs 执行 Groth16 出证并导出配套的 Solidity verifier。[circomlib](https://github.com/iden3/circomlib) · [snarkjs](https://github.com/iden3/snarkjs)
- 钱包用 zk-kit LeanIMT 重建两个追加树，并逐事件核对 Solidity 追加树实现计算的根。实时有效性使用 16 层固定位置树。三种输入宽度的链上 Poseidon 实现由 circomlibjs 生成。[zk-kit](https://github.com/zk-kit/zk-kit/tree/main/packages/lean-imt) · [circomlibjs](https://github.com/iden3/circomlibjs)
- 会话签名使用仓库固定子模块版本的 OpenZeppelin EIP-712 与 SignatureChecker。合约核销后公开入口、会话摘要、活动权益标记，提交交易还暴露代付地址、公开状态根和时间。验证输入中没有直接传入持有人地址、tokenId 或选择的贡献。既有链上签发历史公开，合格人群很小时仍可从公开资料推断。[OpenZeppelin Contracts](https://github.com/OpenZeppelin/openzeppelin-contracts)
- 同一条链使用同一个登记表时，换证保留同一持有人的核销语义。草案中的链级单例属于部署约定。本地流程使用一个登记表与独立的活动合约。实时树支持 tokenId 1 至 65,535，单证单命名空间保留 32 个历史槽。手机性能、生产仪式和密码学审计需要单独验证。
