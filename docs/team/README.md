# Harness 多会话互通与“工人”角色：方案 + 脚本

面向 DeepSeek Harness（`@deepseek-ai/dsh`）0.2.1-rc.3 及以上。Agent Teams 是实验特性，
接口可能变化；本方案把它当作“同一进程内的多会话协作”，不承诺跨进程聊天。

## 1. 结论

- **能做的**：在一个 DSH 进程里开一个“主管（Lead）”会话，再创建若干具名“工人
  （teammate）”会话。会话之间可以点对点发消息，共享一块持久任务板，Web UI 能看到
  成员和任务。这最接近“多个会话的聊天互相打通，并给一个工人角色”。
- **不能直接做的**：两个独立 DSH 进程（更不用说两台机器）之间没有内建的会话互聊。
  Agent Teams 的边界明确写着“一个进程、一个共享工作目录”。跨进程需要外部中继
  （Web API / SDK / ACP 自己转发），不在本方案脚本范围内。
- **Windows 和 Linux 用同一套插件**；区别只在 shell 工具是 `bash` 还是 `pwsh`，
  以及路径写法。脚本用 Node 实现，两个平台都能跑。

## 2. 三种“会话互通”方式的边界

| 方式 | 互通范围 | 适合 | 主要限制 |
|---|---|---|---|
| 子代理 `subagent` / `send_message` | 父会话 ↔ 直接子会话 | 一次性委托、父会话等结果 | 兄弟会话不能互发；旧版全局工具 |
| **Agent Teams（推荐）** | Lead ↔ 任意 teammate，任意成员之间也可互发 | 长期工人、多角色、任务板、Web 面板 | 单进程、同 cwd、实验特性 |
| 外部中继（Web API / SDK / ACP） | 脚本或另一个进程驱动多个 Session | 跨进程、跨机器、接入 QQ 等聊天渠道 | 要自己实现消息路由；不是内建“互聊” |

本方案选 **Agent Teams**，因为用户要的是“多个会话聊天互相打通 + 一个工人角色的员工”，
它正好提供具名 roster、持久消息和共享任务板。

## 3. 角色模型

```
人类 ──> Lead 会话（唯一对外接口）
           │  spawn_teammate / send_message / wait_agent
           │  team_task_*（持久任务板，CAS 更新）
           ▼
        worker 会话（持久；不活跃时冷启动恢复）
```

- **Lead（主管）**：人类直接对话的会话。负责拆任务、建任务、派活、等待、验收、
  向人类汇报。它也可以自己做事，但方案要求它把实现交给工人。
- **worker（工人）**：`spawn_teammate` 创建的一次具名 teammate。它的“角色”来自两处：
  1. Team 运行时注入的身份（`You are teammate "worker"`）和协作策略；
  2. 创建时给的初始任务（`scripts/team/worker-brief.md` 全文）。
  它和 Lead 在同一进程、同一工作目录，工具也相同；**没有单独的文件系统或权限沙箱**。
- **任务板**：durable、带 revision 的 CAS 更新，支持依赖和 advisory 写作用域。任务板
  是跨轮次的事实来源，比聊天记录可靠。
- **消息**：`send_message` 返回“已投递到 inbox”，不代表对方已处理；`wait_agent`
  只观察调用之后发生的变化，不会唤醒 inactive 成员。Lead 必须等待并重新读取状态。

## 4. 启用 Agent Teams

### 4.1 前提

- DSH 版本带可选 bundle `@deepseek-ai/dsh-experimental-agent-team-profile`
  （0.2.1-rc.3 已带）。
- profile 有持久会话存储（`session-persistence-jsonl`）。`dsh-base` 默认已包含；
  自建精简 profile 要自行确认。
- 同一个 profile 不要同时加载旧的全局 subagent 工具；Team bundle 会自动禁用
  `tool-subagent`、`tool-subagent-control`、`tool-subagent-list-agents`、
  `tool-subagent-fork`，避免同名冲突。**这会改变已有机器人的工具面**：依赖旧
  `subagent` / `subagent_fork` 工具的 prompt 要先在测试 profile 验证，或保留原
  profile 不动、单独开一个 `team` profile。

### 4.2 用脚本启用（推荐）

脚本 `scripts/team/teamctl.mjs` 负责改 profile 的 `package.json` 里的
`dsh.profile.bundles`、用 `dsh --dump-config` 验证组合，并在 `start` 时启动该 profile。
它不碰会话日志，也不改运行中的进程。

```sh
# Linux / macOS / WSL / Git Bash
node scripts/team/teamctl.mjs enable --profile team --create
node scripts/team/teamctl.mjs verify --profile team
node scripts/team/teamctl.mjs start  --profile team -- --no-open --port 8080
```

```powershell
# Windows PowerShell
.\scripts\team\teamctl.ps1 enable --profile team --create
.\scripts\team\teamctl.ps1 verify --profile team
.\scripts\team\teamctl.ps1 start  --profile team -- --no-open --port 8080
```

`--create` 会用 DSH 自带的 `web` 模板新建一个 `team` profile；如果 profile 已存在，
不会覆盖，只把 bundle 加进现有列表。想加到已有的机器人 profile 上：

```sh
node scripts/team/teamctl.mjs enable --profile <现有 profile 名>
```

然后**重启**那个正在运行的 DSH 进程。bundle 只在启动时加载。

`enable` 的细节：

1. profile 不存在时，先执行
   `dsh --profile <name> --from-default-profile web --dump-config` 初始化；
2. 把 `@deepseek-ai/dsh-experimental-agent-team-profile` 追加到
   `dsh.profile.bundles`，首次修改前备份为 `package.json.before-team`；
3. 用 `dsh --profile <name> --dump-config` 检查三个 Team row 和持久存储；
4. 验证失败会**回滚** manifest 并报错。

`disable` 只移除 bundle，不删除 profile、会话日志或 Team 历史。

### 4.3 手动等价操作

不想跑脚本时，编辑 `$DSH_HOME/profiles/<name>/package.json`：

```json
{
  "dsh": {
    "profile": {
      "bundles": [
        "@deepseek-ai/dsh-base",
        "@deepseek-ai/dsh-web-app",
        "@deepseek-ai/dsh-experimental-agent-team-profile"
      ]
    }
  }
}
```

重启后 Web 会话头部会出现 Agent Teams 按钮，能看到 roster 和任务板。若在已打开的会话
里才启用，刷新页面。

## 5. 工人角色的使用流程

1. `start` 之后在 Web UI 新建一个会话，它就是 Lead。运行
   `node scripts/team/teamctl.mjs brief`，把输出（一份合并好的消息，包含 Lead 工作规则和
   完整工人初始任务）粘贴成 Lead 的第一条消息。
2. Lead 调 `spawn_teammate` 创建 `worker`（`name: worker`, `context: fresh`）；
   之后这个工人是持久会话，不活跃时收到消息会冷启动恢复。
3. 每来一个需求，Lead 应先 `team_task_create` 建任务，再 `send_message` 给工人；
   用 `list_agents` 确认工人在跑，再 `wait_agent`；醒来后重新读任务板。
4. 工人认领任务（`team_task_update`，`action: claim`，带 `expected_revision`），
   实现、自检、`complete`，再 `send_message` 向 Lead 回报。
5. 人类只和 Lead 说话。工人在任务板上的状态和 Web roster 里都能看到；需要直接检查
   工人时可以打开它的会话，但正常入口仍是 Lead。

工具一览（Lead 和工人拿到同一组，执行时校验权限）：

| 工具 | 作用 |
|---|---|
| `spawn_teammate` | 仅 Lead：创建具名、持久 teammate |
| `send_message` | 给任意成员发消息；运行中在最近的 step 边界注入，inactive 则唤醒 |
| `list_agents` | 列出 Lead/teammate、`target` 和状态 |
| `wait_agent` | 等下一次 Team 变化；不会唤醒 inactive 成员 |
| `interrupt_agent` | 仅 Lead：停掉工人当前回合，保留 inbox |
| `team_task_create` / `list` / `get` / `update` | 共享任务板；update 用 revision 做 CAS |

## 6. 工人角色不是“另一个模型/另一个沙箱”

需要明确预期：

- worker 由同一个 DSH 进程创建，使用该 profile 的工具和 persona 配置。Team 的
  `spawn_teammate` 没有 per-teammate preset 参数，所以**工人角色由初始 prompt + Team
  身份定义**，不是独立 persona，也不是权限隔离。
- 所有成员共享同一个工作目录和文件系统；`write_scopes` 只是 advisory，Bash、格式化
  工具、代码生成器可以绕过文件版本检查。Lead 必须自己 review 最终 diff 并跑测试。
- 本方案使用的 bundle 默认 `maxMembers: 8`、`maxTasks: 256`、单条消息 64 KiB。
  名字创建后永久保留，不能改名、删除或复用。
- 不支持嵌套 Team、自动释放任务 owner、发送失败重试/去重；并发多进程操作同一个
  Team 不受支持。

## 7. 接到 QQ / 其他聊天渠道

如果机器人本身就是一个 DSH profile（例如 QQ 适配器把消息喂给一个 Lead 会话）：

1. 在**该机器人的 profile** 上 `enable`，重启机器人进程；
2. 把 Lead brief 作为机器人的角色说明（或第一条 system/用户消息）配置进去；
3. QQ 那边只和 Lead 会话对话；工人只和 Lead 通信，不直接接触 QQ。

如果 QQ 桥接跑在另一台机器/另一个进程，那个进程不能直接加入这个 Team；它只是
“人类消息 → Lead 会话”的传输层。要跨机器把两个独立 DSH 连起来，需要自己写外部中继，
不属于本方案。

## 8. Windows 说明

- 同一套 profile bundle；`dsh --profile team --from-default-profile web` 在 Windows
  上会得到 `pwsh` 版本的 shell 工具。
- 用 `.\scripts\team\teamctl.ps1`（内部调用 `node teamctl.mjs`）或直接
  `node scripts\team\teamctl.mjs`；`DSH_HOME` 默认是 `%USERPROFILE%\.dsh`。
- 路径含空格时让脚本/Node 处理，不要手拼；`start` 的参数放在 `--` 之后。
- 本次只在 Linux 上实际执行了 enable/verify/boot；Windows 包装脚本是薄的 Node 调用，
  未在真实 Windows 上跑过。第一次在 Windows 使用时先跑 `verify` 再 `start`。

## 9. 验证与排障

```sh
node scripts/team/teamctl.mjs verify --profile team
```

预期：

```
PASS  profile "team" composes Agent Teams
  team rows: agent-team, tool-agent-team, ui-agent-team
  durable session storage: yes
  legacy subagent tools disabled: tool-subagent, ...
```

常见问题：

| 现象 | 处理 |
|---|---|
| `missing composed row "agent-team"` | bundle 没加进 `dsh.profile.bundles`，或没有重启 |
| `missing "session-persistence-jsonl"` | profile 不是基于 `dsh-base`，要补持久存储 |
| `cannot resolve profile bundle` | 当前 DSH 版本不带该实验 bundle；升级到带它的版本 |
| 会话里没有 Team 工具 | 进程启动时 bundle 未启用，或当前 preset 屏蔽了工具；重启并检查 dump |
| 工人一直 `inactive` | 消息已投递但不会自己跑；用 `send_message` 唤醒，别只 `wait_agent` |
| 任务 `revision` 冲突 | 重新 `team_task_get` 拿最新 revision，再提交 CAS 操作 |

## 10. 本方案的验证范围

在 Linux 上实际验证过：

- 用未改动的 DSH 0.2.1-rc.3 新建 profile，`enable` 后 `dsh --profile demo
  --dump-config` 组合出三个 Team row，并确认旧 subagent 工具被禁用；
- 用 `teamctl` 创建的 `demo` profile 能正常启动 web、监听端口，加载无报错；
- `verify`、`disable`、重复 `enable`、`start -- --help` 和 `brief` 均按预期工作；
- `bash scripts/team/selftest.sh` 用临时 `DSH_HOME` 自动跑完上述 enable/verify/
  disable/re-enable/start/brief 流程并通过；
- 未做模型级端到端（真正 spawn 工人并互发消息）的自动化验证；这一层依赖模型和凭据，
  建议第一次使用时按第 5 节手动走一遍，用 `list_agents` 和任务板确认。
