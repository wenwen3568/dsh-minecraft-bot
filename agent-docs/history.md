# 版本史、事故档案与设计决策

> 快照：**0.2.0**（开发中，未发布；main 已宣告 0.2.0，距上次发布 0.1.7 多一批未发版改动），2026-10-04。
> 目的：遇到"这代码为什么写得这么绕/这么谨慎"时来这里找答案。每条都有出处（git log / CHANGELOG / 提交历史）。

## 1. 版本史（released）

| 版本 | 日期 | 主题 |
| --- | --- | --- |
| 0.1.0 | 2026-09-16 | 初版：原生 `mc_*` 工具 + 每会话独立实例 + `mc_watch` 唯一事件通道 + MC 模式权限隔离 |
| 0.1.1 | 2026-09-17 | 工具面扩充/修复（含一次不兼容变更） |
| 0.1.2 | 2026-09-17 | 修"0.1.1 里有一条会把整个 DSH 带崩的路径" |
| 0.1.3 | 2026-09-17 | 行事准则更新；修"部分 DSH 版本切不进 MC 模式"；修切出模式后白名单不撤销 / 提示词仍灌普通会话 |
| 0.1.4 | 2026-09-18 | 行事准则第二版（建筑须知）；**P0：pre-step 不交棒**；提示词注入挂点搬家（pre-step）；修"提示词一条都没注入"（dsh-llm 漏依赖）；投递失败不再静默 |
| 0.1.5 | 2026-09-18 | **P0：连不存在的服务器崩整个 DSH**；行事准则第五版（较长思考）；`mc_lan` 只留广播；新增 `mc_ping`；uncaughtException 通道收口 |
| 0.1.6 | 2026-09-19 | 皮肤站登录 400（authenticate 补 Yggdrasil 必填 `agent` 字段） |
| 0.1.7 | 2026-09-20 | 三修：断线状态不同步（三处撒谎）／`mc_events{waitSec}` 堵唤醒／1.21·1.21.1 进服秒踢（协议护栏）+ 幽灵在线 |
| main 未发版 | 2026-09 末 / 10-03 | GitHub issue #1 五处修复（工具组探针静默失效等，版本无关）；`tools/dev.mjs` 调试工具链（`chore: 调试工具`）；26.2 按键上报兼容层整体移除（上游尚无 26.2 数据；详见 F10）；DSH 版本范围声明（engines.dsh + dsh peer）；**0.1 时代死配置/死代码清理**（Config 的 7+2 个无人读字段、`jsonSafe`、`connect` 旧字符串签名、`BUILTIN_AUTH_SERVERS` 别名、patch.yml 的 autoConnect 块）；**插件页中英本地化**（Minecraft Bot / Minecraft Bot + 描述；`locale/*.json` 逐文件 exports——模式写法踩过 `en.json.json` 静默坑）；**按工作区 settings→`config.json`**（提示词三开关从全局下放 + `.rules-version` 迁入删除 + 受保护文件统一"可读不可写"）；**「MC+模式」+ MC模式转声明式 preset**；**issue #5「failed to import」**（见 F11）；**v4 会话 `source.kind` / 看门狗 job owner 修复**（见 F12） |
| 0.2.0-beta.1 | 2026-10-06 | 上表这批未发版大改的首度对外**预览**（MC+/声明式 preset、连接类工具收口、issue #5 修复…）。⚠️ **已知缺陷**：从 npm 安装后 `failed to import`（宿主 resolver bug，见 F14），link 安装不受影响 |

## 2. 事故档案（按主题）

### A. "把整个 DSH 带崩"系（P0）

| # | 现象 | 根因 | 修法 |
| --- | --- | --- | --- |
| A1 | 连一个**不存在的服务器** → 整个 DSH 进程崩溃（0.1.5 前） | 未处理的 Promise rejection —— 宿主 fail-loud 对任何 `unhandledRejection` 直接 `exit(1)` | `statusPing` 改为**永不抛异常**（收敛成 `{ok:false,error,hint}`）；`unhandledRejection` 记录器（最多 5 条）；账户索引刷新 / `persistAuth` / `ensureMcPreset` 等全部显式 catch |
| A2 | 装了某版本后**所有模式所有会话每一轮都失败**（0.1.4 前） | `agent/pre-step` 是 cordis **waterfall**，监听器没调 `next()` | 必须交棒；自检加断言；这段注释就留在代码里（"P0 事故"标记） |
| A3 | 某些错误把 DSH 带走 | `EventEmitter` 无监听者时 `emit('error')` **会 throw** | `#reportError` 只在 `listenerCount('error') > 0` 时 emit |
| A4 | 定时器回调里的异常杀进程 | 宿主只对 unhandledRejection fail-loud；`uncaughtException` 直接杀进程 | `setInterval` 回调自兜异常（看门狗 tick 等）；0.1.5 加"审计探针"再收一道 |
| A5 | 0.1.2 修的一条"把整个 DSH 带崩"的路径（0.1.1 引入） | 见 CHANGELOG 0.1.2 节 | 同上家族 |

### A3. CI / 发版工作流红叉（2026-11-29）

| # | 现象 | 根因 | 修法 |
| --- | --- | --- | --- |
| C-I1 | 历史 CI 在 `npm ci` 红，lock 同步指引看不到 | `check-lock-sync` 被排在 `npm ci` 后面，ci 先红就不执行后面的指引 | 两步对调；package job 同样先查 lock |
| C-I2 | `v0.2.0-beta.7` tag 的 Release workflow 红叉 | tag 提交了，但 `package.json` 还是 beta.6、CHANGELOG 也没有该版本节 | tag 推送仍严格校验；手动触发按 `package.json` 版本；CHANGELOG 缺节提前报错 |
| C-I3 | `workflow_dispatch` 手动触发 Release 必红 | `GITHUB_REF_NAME=main` 被当成版本号 | 非 tag 触发时用 `package.json` 版本当 tag |
| C-I4 | 补发 Release 时 `gh release create` 撞已存在 | 没有清理旧 Release | 建之前先 `gh release delete --yes` |

### A4. 插件显示名与包名统一（2026-11-29）

| # | 现象 | 根因 | 修法 |
| --- | --- | --- | --- |
| N1 | DSH 插件页显示 `dsh_minecraft_bot`（下划线），用户要求 `dsh-minecraft-bot` | `locale/*.json` 的 `meta.title` 是显示名来源，原来是 "Minecraft Bot"；而包名 / bundle id / v4 `source.kind` / 状态目录名还用着下划线写法 | 全仓库改为连字符 `dsh-minecraft-bot`：package.json + lock + `cordis.patch.yml` + locale 标题 + bundle id + v4 `source.kind:'plugin:dsh-minecraft-bot'` + CI tarball glob；显示名由 `readPluginMeta` 实测确认 |
| N2 | 改状态目录名会让老用户"账户没了/设置全丢" | 老数据在 `$DSH_HOME/dsh_minecraft_bot/`（更早还有 `whale_craft/`） | `migrateLegacyStateDir` 改成按 `['whale_craft','dsh_minecraft_bot']` 顺序迁移，自检覆盖两条；受保护路径正则同时认新老写法 |
| N3 | 包名 `_`→`-` 后，`npm ci` 因 lock 不同步会先红 | `package-lock.json` 的 `name` 与 `packages[""].name` 还留旧名（连版本号也是 beta.4 的陈旧值） | 同步 lock 的 name 与 version；`check-lock-sync` 在 `npm ci` 之前跑；干净目录 `npm pack → install → import('dsh-minecraft-bot')` 实测通过 |

### A5. 生存功能实测三处（2026-11-29，127.0.0.1:25565 生存服实测报告）

| # | 现象 | 根因 | 修法 |
| --- | --- | --- | --- |
| S1 | `mc_collect {stone/iron_ore}` 报告"已挖，掉落没进包"，但背包里其实有 8 cobblestone / raw_iron | `collect()` 用**方块名**（stone）去数背包，而实际掉落物是**另一个物品名**（cobblestone / raw_iron）；`dig()` 的 autoPickup 也用 `drop.name === 方块名` 匹配，永远匹配不上 | 新增 `BLOCK_TO_DROP` / `dropNamesFor` / `countGain`（src/craft.mjs）；采集/挖掘完成一律按"实际掉落物增量"判定；挖完等几 tick 掉落物出现后主动走过去捡（sweepDrops），超时也不再误报"没进包" |
| S2 | 矿道里 `mc_act{place}` 多次失败："block is still air" / "已被 stone 占住" | `#placeRef` 只返回**第一个**相邻实体方块（常在机器人背后），`lookAt` 又看向它的方块中心 ⇒ 准星对着墙，服务端拒绝放置；旧版只试一面，无重试 | `#placeRefs` 返回所有候选面按距离排序；`placeBlock` 逐个尝试，lookAt 对准"朝向目标格的那一面"的表面中心，首面失败换面重试（≤4）；全失败才明确报错，不再报假成功 |
| S3 | selfcheck 既有失败"生存模式不自动取物" | `giveItem` 只看用户策略 `can('give')`，没看服务器实际 gameMode；理论上生存服也会发 `set_creative_slot`（协议上无效），且 selfcheck 断言的报错文案对不上 | `giveItem` 增加按服务器实际 gameMode 的硬拦（非创造/旁观模式直接报"需要创造模式"），并放宽 selfcheck 断言匹配两种文案；该既有 ❌ 转为 ✅ |

### A6. 建造工具"忽略坐标"（2026-11-29 真机，`mc_act{place}` / `mc_build` 两套都失效）

| # | 现象 | 根因 | 修法 |
| --- | --- | --- | --- |
| S4 | 给了坐标却在**玩家脚下**放方块，并报 `block is still air` | 模型把坐标传成**字符串**（`"-283"`）；`placeBlock` 用 `Number.isFinite(x)` 判"有没有给坐标"，字符串恒为 `false` ⇒ 走 `#autoPlacePos()` 自动定位（挑脚边格子），用户坐标被**静默丢弃** | 新增 `coordNumber` / `hasCoords`（`src/core.mjs`）：数字字符串按数字处理；`placeBlock` / `breakBlock` / `lookAt` / `build` 全部统一走它们；只给一部分坐标时**明确报错**而不是猜 |
| S5 | `mc_build` 传字符串坐标时范围计算异常 | `Math.min("1","3")` 会隐式转数字，但循环变量仍是字符串，再传给 `placeBlock` 又触发 S4 | `build()` 先对 6 个坐标统一 `coordNumber` + `Math.floor`，非法直接报错 |

### A7. beta.7 发版：版本硬提示词定性更新（2026-11-29）

S4/S5 修好后，`src/version-prompt.mjs` 里"`mc_move/mc_act/mc_build` 还不成熟、优先用 `mc_command`"的定性已经过时，
而且这条提示词正是用户反馈里"按版本提示，这是已知不成熟问题"的来源。

| # | 改动 | 说明 |
| --- | --- | --- |
| P1 | 第 1 条改为"**优先用** `mc_move`/`mc_act`/`mc_build`，只在它们明确报错时才退回 `mc_command`" | 自己动手不需要 OP、不受白名单限制；旧文案会让模型有权限也不敢用 |
| P2 | 第 2 条从"生存/冒险极弱、先告知用户"改为"可用但有边界（需先挖/合成、放置要够得着且有依附面）" | 与 beta.7 的实际能力对齐 |
| P3 | `dev-docs/prompt/version.md` 同步 | 该文件是正文镜像，两边必须逐字一致 |
| P4 | selfcheck 三条断言改为校验**新语义**（`优先用它们`/`明确报错`/`能力有边界`），不再钉旧文字 | 断言应防回归，而不是钉住某一版文案 |

### A14. beta.14 寻路启发式单位错误 / 批量合成 / 省 token（2026-11-29）

#### A14.1 🔴 绕障慢的真因：h 用"格"、g 用 tick

`goalHeuristic` 返回**格数**（`max(|dx|,|dz|) + (√2−1)·min`），而边代价是 **tick**
（`WALK_ONE_BLOCK = 20/4.317 ≈ 4.633`）。`findPathAStar` 直接把格数当 h 用 ⇒
h 比真实代价小 4.6 倍 ⇒ 启发几乎不起作用，A* 退化成 Dijkstra。

证据（开阔地中间一栋 20×20 楼，目标 55,63,55）：

| | 展开节点 | 规划耗时 | 路径代价 |
| --- | --- | --- | --- |
| 旧（h=格数） | 12724 | 89ms | 407.0 |
| 新（h×4.633） | **1207** | **11ms** | 407.0 |

**关键：路径代价完全一致**——h 乘 4.633 仍**可采纳**（每格真实代价 ≥ 4.633，
对角 ×√2、跳跃再加，所以永不高估），只是变紧。别乘 `SPRINT_ONE_BLOCK`(3.564)：那会高估、
破坏可采纳性，可能得到更长的路。

`findPathAStar` 新增 `heurScale` 参数（默认 `COSTS.WALK_ONE_BLOCK`），自检里用 1 vs 4.633 做 A/B 断言。

#### A14.2 批量合成：一次开窗做多个

旧版 `for (t < times) await craftOnce(...)`，而 mineflayer 每次 `craft(recipe, 1, table)`
都要 activateBlock + 开窗口 ⇒ 合成 16 块木板开 16 次窗。新增 `api.craftMany`（`bot.craft(recipe, n, table)`），
一次窗口做完。⚠️ 它的 `count` 参数**不校验产出**，所以合成后照旧数背包；不够就走回逐个那条路
（那条路带完整的"关窗重试 / 拆台子换新的"诊断，批量失败不丢能力）。

#### A14.3 省 token：工具返回瘦身

- `mc_collect` 不再回吐整包（20~36 项），改回 `gained` + `gainedItems`（前 12 项）；
  逐条 `done` 封顶 8 行。
- 合成返回的 `log` 用 `capLog()` 封顶 12 行 + `logTotal`。
> 原则：**工具返回只给"这次变了什么"**，全量状态另有专门工具（`mc_inventory`）按需查。

### A13. beta.13 真机反馈修复：深水溺亡根因 / 掉落误报 / 自动进食 / 卡住重算（2026-11-29）

用户在真实服务器上跑了一整条生存链路（收木头→合成→挖矿→冶炼→搭平台），
反馈了 5 个坑。**其中"跨水域溺亡"我上一版以为是"掉进去游不出来"，其实是判据算错了——根本没掉进去就该判深水。**

#### A13.1 🔴 深水溺亡的真根因：`scanAhead` 的"水深"算错了

旧代码：

```js
if (isLiquid(blk)) { if (waterDepth === 0) waterDepth = -dy + 1; continue }
```

它记的是**第一格液体所在的高度**，不是水深。**水面与岸边同高**（最常见）时 `dy = -1 ⇒ 0`，
于是 `deepWater = waterDepth > 1` 判 false ⇒ 深水当浅水 ⇒ 径直走进去、沉底溺亡。

新判据不看"深度数字"，看**有没有落脚点**：

```js
const wetHere = liquidAt(base) || liquidAt(base - 1)
const footing = solidAt(base - 1) || solidAt(base - 2)
deepWater: wetHere && !footing
```

与 `walkNeighbors` 要求 `foot.walkOn === true` 完全一致（两处判据不能再打架）。

> ⚠️ 踩坑：`isLiquid(block)` 收的是**方块对象**（内部 `nameOf`），传 `.name` 字符串会永远 false，
> 第一次改完自检就红在这。写这类 helper 要看清签名。

#### A13.2 新增"岸上拒绝下水"护栏

比"掉进去再游出来"更好的是**根本不下去**：`ahead.deepWater && !inLiquid && !destInLiquid`
⇒ 停住并返回 `reason: 'deepWaterAhead'` + `hint`（告诉模型绕到同侧或用 tp）。

#### A13.3 逃生逻辑本身也有洞

- 搜岸半径只有 6 格 ⇒ 河/湖中央必然 `null` ⇒ 旧版直接 `release()` 返回。
  **人在水里、手一松就沉**。现在渐进 6 → 14 → 24。
- `release()` 增加 `{keepFloating}`：水里放弃时**保留 jump**，别沉底。

#### A13.4 🔴 "掉落没进包"是误报：判定用错了东西

`countGain` 靠 `BLOCK_TO_DROP` 手工表猜掉落物名，而这张表**不可能穷举**
（草方块→泥土、黏土→黏土球、树叶→树苗+木棍、西瓜→西瓜片、书架→书…）。
表里没有的方块 ⇒ 显示 0 ⇒ 报"已挖，但掉落没进包"，**东西其实已经在包里**。

改为 `inventoryDiff(before, after)`：只看"真的多了什么"。真没拿到时区分**背包满**
（可操作）与"地上没找到掉落物"。`mc_dig` 的 autoPickup 也放宽成"附近掉落物全捡"。

> 教训：**不要用"预期值"去验证副作用，要直接观测真实状态**。手工映射表是负债。

#### A13.5 顺手揪出的静默错：`isLiquid(x.name)` 永远 false

排 A13.1 时发现三处 `isLiquid(blk.name)`。`isLiquid` 内部走 `nameOf(block) = String(block?.name ?? '')`，
传字符串 ⇒ `''` ⇒ **永远 false**。而本地的 `isAir` 恰恰收名字字符串 —— 两个 helper 参数类型不一致，
写的时候很容易混。影响：`surfaceY(..., ignoreLiquid)` 把水面当固体、`canPlaceInto` 的液体兜底失效。
已全改为传对象，并加自检正则断言（`isLiquid\([^)]*\.name`）挡住复犯。

#### A13.6 自动进食默认开 / 卡住自动重算 / sequence 剩余步骤

- 自动进食：`enableAutoEatDefaults()`，`minHunger: 18`，排除金苹果/附魔金苹果/金胡萝卜。
  在 `attachPlugins` 结尾触发；因为 `loadPlugin` 是**排队**到 `inject_allowed` 才生效，
  此时 `bot.autoEat` 可能还不存在 ⇒ 重试 20 次 × 500ms。
- 卡住：用户的规避办法是"再发一次 mc_move"= 重新规划。现在二级处理就是**就地 `planFrom` 重算**
  （直线捷径卡住时会切成绕障路），三级才侧移，四级放弃。
- `runSequence`：`stopOnError` 仍默认 true，但返回 `notRun` + `hint`，说明第几步失败、还剩几步。

### A12. beta.12 第四轮寻路：直线捷径 + 路径拉直（2026-11-29）

承接 A11（八方向 + 属性档案），这轮针对"**到达时间**"再抠两处。

#### A12.1 直线捷径（`lineOfSightWalk`）

问题：即使目标就在 30 格开阔地对面，也照样跑 A*（实测 31~157ms）。而这种情况占日常走路的绝大多数。

改法：`walkTo` 规划前先做一次直线视线检测，通就直接以终点为唯一路点，**根本不跑 A***。

| 场景 | 规划（beta.11 → beta.12） | 路点 |
| --- | --- | --- |
| 开阔地 30 格外 | 35ms → **2ms** | 19 → **1** |
| 开阔地 60 格对角 | 157ms → **0ms** | 61 → **1** |

实现要点：
- 沿直线每 0.45 格采样，每列找"离当前高度最近的可站立层"（**只允许上下 1 格**，走路本来就只能迈一格台阶）。
- 任一列没有可站立层 / 高度接不上 / 终点层对不上 → 判不通，退回 A*。
- 🔴 **对角墙角保护**：采样两格的 x/z **同时**变化时，要求一侧的拐角格也能站。
  否则直线会从墙的棱角蹭过去，现象是"看着是直路，走过去卡墙角"。
- `standable` 要求脚下是实心方块（`walkOn === true`），所以**深水天然被判不通**（没有落脚点），
  而 1 格浅水会淌过去 —— 这是刻意的：浅水涉水比绕一圈快。**行为变化已写进 README/CHANGELOG。**

#### A12.2 路径拉直（`smoothPath`，string pulling）

问题：逐格跟 A* 的结果 ⇒ "一格一拐"；而且路点密集 ⇒ 频繁换段 ⇒ 每次都 `tracker.reset()` 重置卡住计数。

改法：从当前点贪心跳到"能直着走到的最远格"（`maxSkip = 32`），中间拐点全扔。

| 场景 | A* 路点 → 拉直后 | 路程 |
| --- | --- | --- |
| 绕 L 形长墙 | 31 → **3**（少 90%） | 43.6 → 42.5 |
| 12×12 浅水塘 | 41 → **3**（少 93%） | 64.8 → 56.6 |

代价 0~1ms。首次规划和 repath **两处都**要拉直（只加一处会导致"重算后又变回一格一拐"）。

#### A12.3 顺带修掉的一个隐患

`planFrom` 原本只在"走 A*"分支里定义。走直线时不定义 ⇒ 直线走到一半被卡住就**没有重算能力**。
现在 `planFrom` 在分支外统一构造（只是个闭包，不耗时），直线路径也能随时退回 A*。

### A11. beta.11 第三轮寻路：八方向 + 属性档案 + 疾跑修复（2026-11-29）

用户要求"同时优化寻路，我要**最快速、好用**"。这轮先**量**再改，实测数据如下。

#### A11.1 八方向移动（`DIRS8`）

原实现只有四方向（`[[1,0],[-1,0],[0,1],[0,-1]]`），斜向目标走成"楼梯"。
另外 `octileDistance` 启发式在**不能斜走**时是高估、不再满足可采纳性 ⇒ A* 反而兜圈子。

| 场景（开阔地，同预算） | 四方向 | 八方向 | 变化 |
| --- | --- | --- | --- |
| 40 格对角：实际路程 | 80.0 格 | 56.6 格 | **短 29.3%** |
| 40 格对角：探索节点 | 8406 | 5274 | **少 37.3%** |
| 60 格对角：路点数 | 121 | 61 | 少 50% |

对角线必须**防切角**：除目标格可走外，两侧正交格的**身体/头部两层**都得能过，
否则会卡在墙角，或从栅栏/台阶夹角"挤"过去（Baritone `MovementHelper` 同款约束）。

#### A11.2 瓶颈定位（这轮最重要的教训）

一开始的假设全错，是靠测量纠正的：

1. 以为瓶颈是 `bot.blockAt` → **错**。写了个"极简邻居"（每节点 16 次 `blockAt`，无任何判定），
   它比正式实现**多查 4 倍**却快 4 倍 ⇒ `blockAt` 不是瓶颈。
2. 于是加了"跨整个搜索共享的方块缓存" → **反而更慢**。逐环节测下来，
   一次扩展只问 4~8 格，`coordHash` + `Map.get/set` 的开销**比 `blockAt` 本身还贵**。
   去掉缓存后 `walkNeighbors` 从 10.4μs → 3.2μs，同场景规划 231ms → 78ms。
   **结论已写进代码注释：不要为"求快"盲目加缓存。**
3. 真正的瓶颈是**每次判定都重新做字符串匹配**：`canWalkThrough` / `canWalkOn` /
   `avoidWalkingInto` / `isClimbable` 各自都要 `nameOf()`（`String(...)`）+ `hasAny()`
   （对十几到二十个关键词逐个 `String.includes`）。一个邻居要跑五六遍。

#### A11.3 方块属性档案（Baritone `precomputedData` 的等价物）

按 `名字|boundingBox` 分类一次，之后只读布尔字段：
`walkThrough / walkOn / avoid / water / lava / climbable / solid`。

档案**直接挂在方块对象上**（`Symbol` 非枚举属性），不用 Map + 坐标 hash —— 因为同一个
`Block` 实例在相邻节点间被反复查询，挂属性是纯读取。方块对象被冻结时退回按
`名字|boundingBox` 的小 Map（`profileCache`，上限 8192）。

`canWalkThrough` / `canWalkOn` 现在只是 `blockProfile(block).xxx` 的转调，
**语义逐条保留**（木门/栅栏门可穿、铁门阻挡、活板门阻挡、液体 `walkOn='maybe'` 等），
自检里有专门的语义对照。

#### A11.4 修复"从不疾跑"

`generateMoveInputs` 的疾跑条件是 `Math.hypot(dx,dz) > 3`，而 `dx/dz` 是到 **lookahead 点**
（只有 1~2 格）的距离 ⇒ **永远不成立**，机器人全程走路。
走路 4.317 m/s vs 疾跑 5.612 m/s，等于常年慢约 **23%**。

改法：`sprint` 改成**调用方给的许可**（`generateMoveInputs` 只保留转身角度限制），
由 `walkTo` 按**前方航向是否笔直**决定 —— 对比 `aim` 与 `aim→下一个路点` 的方位角差，
`> 0.6 rad`（约 35°）就提前收速，避免冲过头。

#### A11.5 最终数据（对 `HEAD~` 的真实旧实现，非简化版重写）

| 场景 | 规划（前 → 后） | 实际路程（前 → 后） |
| --- | --- | --- |
| 开阔地斜向 60 格 | 145ms → **90ms**（1.6×） | 120.0 → **84.9 格**（少走 29.3%） |
| 绕 L 形长墙 | 56ms → **34ms**（1.6×） | 60.0 → **43.6 格**（少走 27.3%） |
| 12×12 水塘 | 107ms → **60ms**（1.8×） | 80.0 → **64.2 格**（少走 19.8%） |

同时去掉了 48 格规划门槛，预算按距离自适应（≤24 格 60ms / ≤64 格 120ms / 更远 200ms）。

### A10. beta.10 第二轮对照 Baritone 的寻路重做（2026-11-29）

对照源码（`master` 分支实测可下载）：
`src/main/java/baritone/pathing/calc/AStarPathFinder.java`、`pathing/movement/MovementHelper.java`、
`behavior/PathingBehavior.java`。

| # | Baritone 机制 | 我们原来的缺陷 | 改法 |
| --- | --- | --- | --- |
| B1 | `bestSoFar[i]` 多系数择优 + `failing` 状态 + primary/failure 双超时（AStarPathFinder:57-160） | A* 只认"找到终点"，超时/节点上限一到就 `return {found:false, path:[]}` ⇒ `walkTo` 退回直线硬撞 | `findPathAStar` 返回**部分路径**（`partial:true`，取 h + g/最大系数 最优的节点展开）；门槛从 Baritone 的 `> MIN_DIST_PATH²`(25) 放宽到 `≥1` 格（我们的 A* 只在 ≤48 格里跑，5 格门槛会让"走了 3~4 格"也白算）。新增 `partial` 选项可关掉 |
| B2 | `openSet.update()`（BinaryHeapOpenSet） | MinHeap 无 update，节点代价改进后**再 push 一份**，open 里堆同名节点、靠 closed 事后丢弃 | MinHeap 加 `heapIdx` + `#siftUp/#siftDown` + `update()`；push/pop 同步回写下标 |
| B3 | `canWalkThroughBlockState`：木门/栅栏门 = YES（可推过去），铁门 = NO（MovementHelper:134-140） | 门/栅栏门一律 `return false`（当墙）⇒ 房子里、村庄里绕大圈、门口卡住 | 木门与栅栏门放行；铁门、铁活板门、活板门仍阻挡 |
| B4 | `ActionCosts.WALK_ONE_IN_WATER`(9.091) ≫ `WALK_ONE_BLOCK`(4.633) | A* 邻居代价恒定 `WALK_ONE_BLOCK`，等于告诉寻路"涉水和走路一样便宜" | 邻居检测脚/身是否水体，是则按水中代价计价 ⇒ A* 主动绕开水塘 |
| B5 | `PathingBehavior` 的 repath（路径被破坏/走完就重算） | 部分路径**走完就没了**，`aim` 落回 `dest` ⇒ 又变回直线硬撞 | `walkTo` 记录 `waypointsPartial`，走完且未到达时用 `planFrom(当前格)` 重算，最多 6 次后放弃并退回直线 |

验证：自检 1092 ✅ / 7 ❌（7 条为既有基线）。另加离线回归：60×60 对角 121 格/3721 节点/25ms；
20×20 带墙地图能绕到 x=9 的门口再抵达；`timeoutMs:5` 的 200×200 场景旧实现返回空路径，新实现返回 31 格部分路径。

### A9. beta.9 生存三修（2026-11-29，`full-function-test-2026-11-29.md`）

| # | 现象（报告条目） | 根因 | 修法 |
| --- | --- | --- | --- |
| T1 | §3/§17.1 `mc_move walk` 深水判定 `inDeepWater` 后仍继续下沉溺亡 | `walkTo` 循环只在**结束时**判 `isInWater` 并返回原因，过程中一直朝目标按 forward + 跳，从不回头找岸 | `movement-helper.mjs` 新增 `findEscapeLand()` 环扫最近可站立陆地；`walkTo` 检测"自身在液体里且目标不在"→ 切逃生模式（持续 jump 上浮 + 朝陆地游），上岸恢复原目标；找不到岸或 >120 tick 尽快返回 `inDeepWater` |
| T2 | §4/§5/§17.2 `mc_act{place}` / `mc_build` 约 30% 报 "the block is still air" | ① `#placeRefs` 只按"ref 离玩家距离"排序，可能选到**背对玩家**的面（点击射线打不中）；② 我们 `lookAt(facePoint)` 后，`_genericPlace`（generic_place.js:37）又 lookAt 一次，两次转头之间视角抖动 | 排序先按"面法线是否朝向玩家"分组再按距离；改用 `_placeBlockWithOptions + forceLook:'ignore'` 跳过二次 lookAt |
| T3 | §7/§17.5 `mc_collect` 偶发 "掉落没进包" 误报（实际已入包） | 挖矿掉落被爆开效果弹开几格 >4 格，`sweepDrops` 扫不到；且只在最后查一次背包，漏掉"走动中已被自动吸走"的增量 | 捡取半径 4→6；等待期间与每走近一个掉落物后都复查 `countGain`，已进包就立即返回 |

自检新增 6 条断言：`findEscapeLand` 能找岸 / 全水返回 null / `walkTo` 接入上浮逃生 / 面朝向排序 / 跳过二次 lookAt / 掉落半径与边走边查。

### A8. 🔴 beta.7 整插件加载失败（2026-11-29，github: 安装）

| # | 现象 | 根因 | 修法 |
| --- | --- | --- | --- |
| L1 | 选 MC/MC+ 模式后「连接到MC」「MC设置」按钮都不显示，所有 `mc_*` 工具（连 `mc_ping`）都用不了；重装 + 重启无效 | `src/movement-helper.mjs` 写了 `import { Vec3 } from 'vec3'`——`vec3` 是 **CommonJS** 包，pnpm 严格布局（github: 安装走的这套）下 Node ESM **没有** `Vec3` 具名导出 ⇒ `SyntaxError: does not provide an export named 'Vec3'` ⇒ `core.mjs` → `index.js` 整条 import 链断 ⇒ 宿主只报一句 `failed to import`，bundle 静默跳过 | 改成与 `core.mjs` 一致的写法：`import vec3pkg from 'vec3'` + `const Vec3 = vec3pkg.Vec3 ?? vec3pkg` |
| L2 | CI 的 `check-standalone-import.mjs` 是绿的，没抓到 | 它走 **npm pack → npm install**，npm 的 `cjs-module-lexer` 能从 CJS 里推断出 `Vec3` 具名导出；用户真实环境是 **pnpm**（github: 安装），没有这个推断 | 自检新增静态断言：剥掉注释后 `movement-helper.mjs` 里禁止出现 `import { … Vec3 … } from 'vec3'`，必须是 default import + `vec3pkg.Vec3 ?? vec3pkg`（防回归）；后续把 standalone-import 的 reinstall 也补一条 pnpm 路径 |

**排查路径（可复用）**：`DSH_HOME=<隔离目录> dsh plugin --profile web add github:…` → `dsh --profile web --dump-config`（确认 bundle/preset 都在）→ `dsh --profile web --port <port> --no-open` 看到 `dsh-minecraft-bot: failed to import` → 直接 `node -e "import('./index.js')"` 拿到真实的 `SyntaxError` 栈。**关键是别停在没有 stack 的宿主日志上**——直接 import 才能看到根因。

> 本次只修工作流的**触发/顺序/校验**，没有移动或强推历史 tag，也没有覆盖已有的 Release 产物。

### A2. 走路/寻路系（2026-11-29，参考 Baritone 优化）

| # | 现象 | 根因 | 修法 |
| --- | --- | --- | --- |
| W1 | 原地蹭墙 30 秒（真机） | 旧 `walkTo` 一直按 forward 朝**终点**，遇转角/障碍不会绕；瞬时距离卡住检测 + 固定 1.2s 才跳一次 | 改为瞄向 ~2 格外路点、朝向门控（>140° 先转）；`MovementTracker` 按真实位移 + 连续时长分级处理（跳→侧移→早退） |
| W2 | 无 pathfinder 时遇到任何障碍就废 | 没有本地 A* 兜底 | `movement-helper.mjs` 的 `findPathAStar` 做 ≤48 格 / 8000 节点 / 100ms 的轻量绕障；抽稀成路点逐个走 |
| W3 | 站在边缘/跳跃中起步就失败 | 脚下不是可站方块，起点坐标落在空中 | `snapStartPosition` 复刻 Baritone `pathStart()`（issue #209）：3×3 邻格挑选 / 空中取 `feet.down()` |
| W4 | pathfinder 报"到达"但实际不在目标附近 | `goal_reached` 不等于真实位置；且默认 Movements 允许跳深水 | 液体代价拉高 100、禁 >1 格落差、开冲刺；返回前用 `Math.hypot` 复核真实坐标（含 Y） |
| W5 | 前方深水/仙人掌/门直接撞上去 | 没有前方危险预检 | `scanAhead` 检查深水与危险方块；提前返回 `reason`（dangerAhead/inDeepWater）让上层换路 |

技术来源（均为 Baritone master 源码，https://github.com/cabaletta/baritone）：
`behavior/PathingBehavior.java`（异步寻路 / 双超时 / 路径预规划拼接）、`pathing/path/PathExecutor.java`
（脱轨 2/3 格 + 200 tick、单段估计+100 tick 超时、成本漂移取消）、`pathing/calc/AStarPathFinder.java` +
`AbstractNodeCostSearch.java`（二叉堆 / 多系数 COEFFICIENTS）、`api/.../ActionCosts.java`（tick 代价）、
`api/.../GoalXZ.java`（启发式）、`behavior/LookBehavior.java`（视角平滑/量化）。

### B. 提示词注入系

| # | 现象 | 根因 | 修法 |
| --- | --- | --- | --- |
| B1 | 别人 npm 装出来"工具都在、提示词全无"（0.1.4 前） | `@deepseek-ai/dsh-llm` 没进依赖声明，`createUserMessage` 解析不到 | 依赖声明补上 + `src/user-message.mjs` 自带**等价兜底实现**（永不退回"冒充用户"通道） |
| B2 | 提示词**晚一步**/注入时机不对（0.1.4 前） | 宿主 `preStep()` 先 `inbox.claim()`（把消息领走）**再**跑 `agent/pre-step` 瀑布——塞 `inbox.nextStep` 会晚一步 | 改为在 `agent/pre-step` 里**改写 `decision.messages`**，置于本步最前 |
| B3 | 切出 MC 模式后**提示词再也不投**（0.1.4 前） | 切模式漏清投递台账 | `withdrawAgentsMdNotices` 清队列 + 清台账 + 划 `since` 线 |
| B4 | MC 模式下 `.minecraft-bot/AGENTS.md` 会在**任何**模式被宿主额外注入 | 宿主把 `AGENTS.md`/`CLAUDE.md` 当工作区指令文件候选，不受插件开关控制 | 行事准则改名 **`RULES.md`**（不在候选名单）；老文件自动迁移 + `.bak` 改名 |
| B5 | 用户投诉："为什么这台服务器上叫 'auth' 的记忆它有？"（2026-09-16） | 默认 `mentionPatterns` 写死了私人账号名/昵称，随开源副本公开 | 默认只放通用叫法；账号名由 `learnName()` 从登录档案**现学**（不进源码） |

### C. 权限隔离系

| # | 现象 | 根因 | 修法 |
| --- | --- | --- | --- |
| C1 | 用户真机投诉："不是只暴露我们指定的工具吗！"——MC 模式里 `pwsh` 照样能用（2026-09-16） | `allowOtherTools` 为空时退化成"只 deny 自家管理工具"的黑名单 | 改成**无条件白名单**（`tools.restrict`）；删掉无意义的 `denyOtherTools` |
| C2 | 切出 MC 模式后白名单不撤销 / 提示词与游戏事件仍灌进普通会话（0.1.3） | 缺少撤销侧 | `liftMcModePolicy`（release restrict + 撤回提示行）；三个钩子（created/session-start/preset-selected）双向对账 |
| C3 | "标准模式没 pwsh"事故 | 撤销时**没撤回提示行**（用户看到的通知残留） | lift 里显式 `withdrawAgentsMdNotices` |

### D. 协议 / MC 版本兼容系

| # | 现象 | 根因 | 修法 |
| --- | --- | --- | --- |
| D1 | 连 1.21/1.21.1 进服成功、**1 秒后被踢**：`Failed to decode packet 'accept_teleportation'`（0.1.7） | `player_input` 包（26.2 加的按键上报）是**无条件**发的，但 1.21/1.21.1 没有这个包；protodef **未知包名不报错**，写出 `02 00 00`（id=0x00 空 body），被服务端当 `accept_teleportation` 解 → DecoderException | `#supportsPacket` 护栏（查 `minecraft-data` 协议表，带缓存；每 tick 复查防重连换版本）；查不到就记日志不发 |
| D2 | "幽灵在线"：被踢后 `bot.entity` 残留 → 死连接被报成"在线"（0.1.7 一并修） | `online` 只看 `entity` | `online` 加"连接没结束"条件（`_client.ended !== true`）；`status()` 标 `ghost:true` + 提示重新 connect；`requireBot()` 明确报错 |
| D3 | 某皮肤站登录一直 400（0.1.6） | `authenticate` 少了 Yggdrasil 必填的 `agent` 字段 | 补 `agent: {name:'minecraft', version:1}` |
| D4 | 离线账户用假 token 做 session join → `ForbiddenOperationException`（2026-09-17 真炸） | 离线模式不该走 session join | `sessionFlags(mode)`：offline 的 `haveCredentials/useAccessToken=false` |
| D5 | 顶号（同账号另开）连接失败 | `already connected|already logged` | 建连 <9s 时最多重试 4 次 × 3.5s |
| D6 | yggdrasil 库新旧回调不兼容 → 悬空 rejection | 老式回调调用方 vs 新 async 库 | `wrapYggdrasilServer` 兼容层 + `takeAuthJoinError` 捞错 |

### E. 状态同步系（0.1.7 集中修）

| # | 现象 | 根因 | 修法 |
| --- | --- | --- | --- |
| E1 | "连接断开了状态没有同步"——`mc_status`/状态条/AI 都以为还连着 | **三处一起撒谎**：core 不 emit 断线、会话不转发、看门狗没这条唤醒项还照旧挂着 | core emit `offline {reason, willReconnect}` → 会话转进事件队列 → 看门狗 `wakeOn.disconnect`（会重连=唤醒说"正在自动重连"；不重连=自动关闭+通知）；前端 `active` 认 `reconnecting`、状态条显示**"重连中…"**、`reconnectPending` 覆盖"正在尝试连接"窗口 |
| E2 | "等到消息也不唤醒，空等特别久"——`mc_events {waitSec:120}` 把唤醒堵住 | 宿主 `agent.steer` 在**下一步 step 边界**消费，而 step 边界要等当前工具返回；等待把正在等的事堵住了 | `src/wait.mjs` 多一条收工条件"被唤醒打断"；看门狗**所有注入前**先 `sess.interruptWait(kind)`；实测打断后 126ms 返回 |

### F. 工程 / 环境系

| # | 事件 | 要点 |
| --- | --- | --- |
| F1 | e2e 清场步骤**把用户刚加的认证服务器删了** | 立隔离规矩：`tools/isolate.mjs`（独立 state/memory + `MCBOT_NO_PRESET_WRITE`） |
| F2 | 2026-09-30 `runDsh` 漏传 `DSH_HOME` → 一条 `dsh plugin add link:` **把生产 web profile 的 dsh-minecraft-bot 从 npm 版换成本地 link** | 规矩升级：env 显式传给**每一个**子进程，不依赖继承（见 dev-workflow.md §1） |
| F3 | 2026-09-30 仓库 `.git/` 的**松散文件（HEAD/config/index/hooks/info）全部消失**，只剩 `objects/pack` 与 refs | 已按"`git init` + `symbolic-ref HEAD refs/heads/main` + `remote add origin` + `git reset` 重建 index"恢复，历史一条不丢、`git fsck` 干净；**再犯=坐实是运行时某环节干的**——先抓现场（当时哪个 DSH/IDE 在动这个目录），别急着重克隆（pack 和 refs 通常都在） |
| F4 | 自检在中文用户名路径下 `EPERM: mkdir` 崩（2026-09-24，issue #1 附带） | `new URL(...).pathname` 会把非 ASCII 百分号编码（`%E4%B8%80…`）——自检里一律 `fileURLToPath` |
| F5 | 自建 preset 的工具组补丁**静默失效**（issue #1） | `agentPresets.list()` 是 async、探测时机/来源不对；必须用**同步 `svc.roots` 扫目录**判断"这个部署里有没有那个包" |
| F6 | "假绿"教训 | 集成断言测不到真实现时绿得毫无意义（preset 复制完要改 persona/关 shell 那两条）；有一条断言专门**打真路由**（真机 404 的教训） |
| F7 | `mc_lan` 扫网段被砍（0.1.5） | 用户定性"Windows 很鸡肋"同款逻辑：只保留"听局域网公告"这一件原版的事，恒定按时返回 |
| F8 | 提示词页两条多余提示被删（0.1.5） | "还没到投递时机 / 开关是关的"——UI 别替用户做多余解释 |
| F9 | `mc_kit_share` 被删（2026-09-16） | 它只是在调宿主**另装**的 `dsh-file-host`，不是插件自己的实现；"让用户看到文件"改走宿主 `present` + 本插件 `mc_kit_express`。自检留了"已移除 / 无文件服务器残留"断言防回归 |
| F10 | 26.2 按键上报兼容层（`player_input`）整体移除（2026-10-02） | 上游还连不了 26.2——mineflayer 4.39.0 的 testedVersions 只到 26.1；minecraft-data 3.117.0 只收了 26.2 的**元数据**、没有数据目录（`minecraft-data('26.2')` 为 null）。插件里的该层属于不完整支持 → 代码 + 自检断言整体撤掉，留"已移除"护栏防残代码；将来上游就绪，按 CHANGELOG 0.1.7 的方案（先查后发）重建 |
| F11 | 官方 dsh-desktop / 干净安装上插件 **`failed to import`**（issue #5，2026-10-04） | `index.js` 顶层**静态** import 两个 optional peer（`@deepseek-ai/dsh-tools`/`schemastery`）——包管理器永不装、desktop 上宿主包在 `app.asar` 里喂不进来 ⇒ 模块**链接期**失败（与 B1 的 dsh-llm 漏依赖同族，这次是"包在宿主里但插件解析不到"）。修法：两个包全部**可缺省**（`src/tool-def.mjs` 宿主优先/内置兜底；Config 拿不到 schemastery 就**不导出**、apply 自己兜默认值）。**本机 link 安装测不出来** ⇒ 新增"无宿主模拟"子进程自检 + CI 干净安装回归（已反证：改回静态 import 必红） |
| F12 | v4 会话格式下**提示词注入/看门狗唤醒整轮失败** + 看门狗 job 挂不上（PR #2 @swan3146 的真机实验；2026-10-04 核实并修） | ① `source.kind` 写死 V3 包装值 `'plugin'`，**v4 准入点名拒绝**（规范值 `plugin:dsh-minecraft-bot`，宿主 `createUserMessage` 对 source 原样透传不修正）；② jobs 的 `owner`/`caller` 只认**会话 id 字符串**（`resolveOwner()` 拿它查 agents 注册表 `agents.get(session)`、`assertAccess()` 按 `job.owner.id === caller` 比对）——传 agent 对象 ⇒ job 挂不上（静默降级"无 job 模式"）、kill 被判"别人的 job"。两条都拿 desktop 0.2.0-rc.2 的 `app.asar` 逐字核对过（本机会话文件即 `session.v4.jsonl.zstd`）。修法：两处 source 改 v4 规范值；start/kill/list 全改传 `agent.id`，拿不到 id 不挂无主 job |
| F13 | 部分 DSH 版本上**切不进 MC 模式**：`persona … invalid config: - $text missing required value`（0.1.3） | persona 的"人设正文"字段名**跨 DSH 版本变过**（老版 `text`、新版 `prefix`），而 `ensureMcPreset` 此前写死 `prefix`。修法：键名**跟着该部署自带的源 preset 走**（源用 `text` 就用 `text`），只替换正文值、绝不新增对方 schema 里没有的键；认不出结构就一行都不动并记日志。启动自检对**插件自建的** preset 做键名核对与自动修复（`MC_PRESET_SPEC` 升版会重建），手写/改过的那份一律不碰 |
| F14 | **从 npm/registry 安装（非 link）的插件一律 `failed to import`**、整个不激活；**本机 link 调试却正常**（2026-10-06；issue #5 里 @Pub-Polaris 已顺带点出） | 宿主 `dsh-app-boot` 用 `ResolutionRouter` 补丁了 CJS `Module._resolveFilename`；其 `routeScoped()`（`lib/index.js` 约 1422 行）**对 link 层提前 `routeLinked` 返回、只有非 link 层**才走 `for (const p of createRequire(parent).resolve.paths(name))`。而 `readable-stream@4` 里是 `require('process/')`（**尾部带斜杠**，它留给打包器的写法）——普通 Node 把 `process/` 当内置 `process`，但 `resolve.paths('process/')` 返回 **null** ⇒ `for...of null` 抛 `TypeError: createRequire.resolve.paths is not a function or its return value is not iterable`。插件加载 mineflayer（依赖链含 readable-stream）时即炸 ⇒ bundle 拿不到 fiber、宿主只报一句 `failed to import`（本机 link 安装测不出）。**宿主 bug、与本插件无关**（issue #5 里已单独报给 DSH）。修法：`src/resolver-shim.mjs`（`index.js` 首条 import，必须早于 core.mjs）包一层 `_resolveFilename`，只在该 TypeError 时兜底 |
| F15 | `mc_kit_memory` 被删（2026-10-07） | 与宿主受限文件工具（read/write/edit/glob/grep/read_image，guard 已限在 `.minecraft-bot/` 内）功能重叠 —— **删工具不删模型**：固定目录、README 索引、`MemoryStore`（`src/memory.mjs`）与自检单元测试保留（索引注入见 F16）。自检改留 "mc_kit_memory 已移除" 断言防回归。已知缺口（等宿主补）：宿主暂无删文件工具、无二进制 `put` |
| F16 | README 记忆索引的**自动注入**被删（2026-10-07，紧随 F15） | 用户："把 readme.md 自动注入也移除掉吧。"——工具删掉后，那条每会话注入的索引（`memoryIndexText` → `.minecraft-bot/README.md` 插件提示行）也随之去掉。保留的只有**目录约定**：固定 `.minecraft-bot/`、`README.md` 由 agent 按 RULES.md 自行阅读/维护。注入条数 3→2（行事准则 + 版本提示）。连带清掉：`memoryIndexText`、`reconcileNotices` 的第 ④ 项、`noticeRelCandidates` 的 README 行、diag 的 `memoryIndex`/`memory-index` 键、能力探针的 `memory-index`。自检改留 "记忆索引不再自动注入（memoryIndexText 已删）" 断言。`MemoryStore.indexText/renderTree/list` 自此无生产消费方（保留为库） |
| F17 | 新增 `mc_kit_fs`（文件系统：copy/move/delete/make_dir，2026-10-08） | 补 F15/F16 之后缺的"删文件/目录、复制二进制、建目录"（宿主受限文件工具没有这些）。**用户拍板三条**：① 沙箱按模式——MC 限 `.minecraft-bot/`、MC+ 放工作区（相对路径基准=工作区根）；② **符号链接保留为链接、不跟随**；③ 末尾 `/*` 通配只选**直接**子项、`to` 不存在自动建；受保护文件/凭据**一律拒删**（通配命中则跳过报告）。实现：新 `src/fsops.mjs`（纯函数：包含式校验 + 父链 realpath 复查防越界链接；`cpSync{dereference:false,verbatimSymlinks:true}`；delete 走 `lstat`）为**权威防线**，guard 新增 `mc_kit_fs` 分支（沙箱 + 受保护/凭据）为**第二道锁**；`protected.mjs` 提出 `CREDENTIAL_PATH_RE`/`SECRETS_DIR_RE` 供 guard 与 fsops 共用。自检留：fsops 单测（通配/符号链接保留/越界拒/受保护拒）+ guard 越界/凭据/受保护断言 |
| F18 | MC 模式工具面按 `dsh-tools.md` 扩（2026-10-08） | 用户把 DSH 官方工具逐条标了 +/−/?（`dev-docs/tools/dsh-tools.md`），要"践行"。**本版把标 + 的宿主工具放进 MC 模式**：文件检索 `glob`/`grep`、后台任务 `job_list`/`job_output`/`job_kill`、目标 `get_goal`/`create_goal`/`update_goal`、待办 `todo_write`；**同时把 `present` 移出**（用户："免得误导 agent"，交付走 `mc_kit_express`）。子代理 / 联网 / 技能本轮**按用户要求视作 −**，不开放。两处一起改：① 组成 `presets/minecraft.patch.yml` 补挂 `tool-fs-search`/`tool-goal`/`tool-todo`、去掉 `present`（`tool-todo` 的 `allowParallelInProgress`、`tool-fs-search` 的 `sampleOverCapGlobResults` 是无默认的必填 config，照 standard 给值）；② 运行时白名单 `index.js` 新增 `MC_EXTRA_HOST_TOOLS` 纳入 `wanted`、去掉 `MC_PRESENT_TOOL`（判定保留供 guard 兜底 + allowOtherTools）。`MC_PRESET_TOOL_GROUPS` 同步加三组去 present、`MC_PRESET_SPEC` 7→8（重建插件自建的 preset）。文件工具仍 jailed `.minecraft-bot/`（glob/grep 也被 ③ 限在记忆夹内）。 |
| F19 | 记忆根的两级重定向被删（2026-10-08） | 用户看到 mc_kit_fs 报错里的 `E:\…\.dev\home\memory`，质问"哪来的记忆文件夹？不是一直说的工作区下的 `.minecraft-bot` 吗"。根因：`memoryRootFor` 有两级覆盖 —— env `MCBOT_MEMORY_DIR`（`tools/dev.mjs` 起调试实例**默认**注入 `.dev/home/memory`）+ 全局配置 `config.memoryDir`。用户定调："**完全移除**，就是工作区下的 `.minecraft-bot`，调不调试都一致；调试就用一个专门的调试工作区；从来都需要工作区。" 改法：`memoryRootFor(cwd) = cwd ? join(cwd,'.minecraft-bot') : null`（**无兜底目录**，无工作区的路径自行退化/报错）；删全局兜底记忆库 `const memory = memoryFor(null)`（扩展 api 改拿 `memoryFor`，capabilities 的 memoryDir/agentsMd 无 cwd → null、不崩）；`wsCfgValues(null) = {}`、`wsCfgPatch` 无 cwd no-op；`mc_kit_image`/`mc_kit_express` 无工作区直接抛；guard 的文件 jail（③）与 `mc_kit_fs`（③′）无 cwd → **fail-closed 拒绝**（protectedHit 无根返回 false）。`tools/dev.mjs` 去掉 env 注入与 `--shared-memory`、`tools/isolate.mjs` 去掉 env（改用"独立临时工作区"）；`selfcheck` 改用 `mkdtemp` **临时工作区**当 cwd、删掉所有"临时删 env 让记忆跟工作区"的 save/restore 块、guard 测试 agent 补 cwd。删 `config.memoryDir`（DEFAULT_CONFIG / getter / validate / mc_admin_config 描述 / 文档）。 |
| F20 | `mc_kit_fs` 按修订规格重做（2026-10-08） | 用户修订了 fs 工具的文档/描述，并转来 AI 的实测问题：① move 不自动建目录；② `to` 含 `*` 报错难懂；③ `copy x.md → dir/` 造出名为 `dir` 的文件；④ 守卫大小写敏感；⑤ `make_dir` 含 `*` 按字面量建；⑥ delete 不存在 → 原始 `ENOENT`；⑦ 失败有副作用；⑧ "完成 N 项"口径不清；⑨ 错误透出 Node/Windows 本地化（乱码）。改法（`src/fsops.mjs` 重写 + `index.js` 的 `execute` 改成"**先做全部预检成 plan、全过才执行**"）：`to` 以分隔符结尾=放进该目录、否则作为目标名（已是目录则合并）、`from` 通配时 `to` 必须带分隔符；新增 `overwrite`（默认 false，已存在即报错）；copy/move 都 `ensureParentDir`；`resolveTarget` 拒末尾 `/.`；错误统一译成中文（`CODE_ZH` 映射系统错误码，不吐原文）；路径比较 Windows 大小写不敏感（`samePath` + guard 里的 `pk()`）；`make_dir`/`to` 含 `*` 明确报错；返回 `overwrite`/`skipped` 计数并写清口径。自检加了一整组对应用例（含"预检失败零副作用"）。 |
| F21 | 新增 `mc_kit_rules`（规则策略只读查询，2026-10-12） | 用户先在 `dev-docs/prompt/tool_descriptions.md` 里给 `mc_command` / `mc_kit_web_fetch` 各加一行"用 `mc_kit_rules{type:…}` 获取放行列表"，再要工具本体。缺口：MC 模式**看不见 `mc_admin_config`**（管理工具被白名单摘掉 + guard 硬拒），但助手要正确用 `mc_command` / `mc_kit_web_fetch` 就得知道"当前放行了什么"——只能猜。做法：新增 `mc_kit_rules{type}`（`type` 必填，**只读**），按 `type` 回**同一份** config（`pluginConfig.get`）的当前生效值，改完立即反映：`command` → `commandWhitelist` + `allowAllCommands`；`web_fetch` → `webFetchEnabled` + `webFetchDomains`/`allowAllFetchDomains` + 内容类型三开关（含内置图片格式 `WEB_IMAGE_FORMATS`）。**不给改**（改仍走普通会话的 `mc_admin_config`）。`mc_kit_*` 前缀 ⇒ 自动进 MC 白名单、非 MC 模式被 deny + guard 拒，无需额外接线。自检：注册/参数形状断言 + 两个 type 的功能断言 + 未知 type 报错。 |

## 3. 设计决策记录（"为什么这么设计"）

| 决策 | 理由 |
| --- | --- |
| 事件唤醒只走 `mc_watch` **一条通道**、注入是"插件提示行" | 用户明确要求：**提示词注入，不模拟用户发言**。`source:{kind:'plugin:dsh-minecraft-bot',form:'notice'}`（v4 规范值）被宿主渲染成折叠一行；`agent.followup`/queue 类通道写死 `{kind:'user'}`，禁用 |
| 看门狗挂宿主 **job**（`kind:'mc-watch'`，整局存活） | 宿主任务条可见、可被"强制停止"；宿主 kill job → `cancel` → disarm 兜底 teardown，不会留孤儿 |
| 行事准则叫 `RULES.md` 而不是 `AGENTS.md` | 避开宿主对 `AGENTS.md`/`CLAUDE.md` 的自动注入（不受插件开关控制）；改名后注入只剩插件一条、且只对 MC 模式生效 |
| **连接参数全在 `mc_connect` 工具里**，Config 只留行为配置 | AI 按用户指令/记忆决定连哪；Config 无凭据可泄露；旧字段保留为 deprecated fallback |
| 发布区地址用**工作区 uuid** 指代 | 不同父目录下的同名工作区不会撞；目录改名链接不失效；查不到就 404（**不退回目录名**，防猜测） |
| `.out/` 与 `.express/` 分离 | "目录即白名单"：草稿永不对外；要分享必须显式放进发布区 |
| 分享模式砍到只剩 `off`/`online`（砍 `local`） | 前端只认绝对 http(s) 地址，本地路径既点不开也内联不了——留着只会误导 |
| 记忆目录 `create:false`，只在两个时机建 | 不在用户没玩 MC 的普通会话里乱建 `.minecraft-bot/` |
| `mc_give` 走协议级 `set_creative_slot` | 创造模式即可用，**不需要 OP**；也绕过指令白名单 |
| `mc_sequence` 上限 64 步 | 让模型做"连串动作"比让它写脚本稳；步数上限防失控 |
| 事件队列与看门狗留档**分家** | `sess.events`（AI 拉）/`watchdog.log`（唤醒留档）语义不同；双写曾是 bug，"唯一写入方"写进注释与断言 |
| 按工作区设置统一收进 `<工作区>/.minecraft-bot/config.json`（2026-10-03） | 提示词三开关原来存**全局**，而「MC设置」弹窗本身按工作区门控、RULES.md 也按工作区 —— 语义错位；版本标记原来是独立 `.rules-version` 文件。合并成一个文件后：保护语义统一为**可读不可写**（与 RULES.md 一致；散落的 `isAgentsMdPath`/PLUGIN_FILES 判定收编进 `src/protected.mjs`）、写入原子（tmp+rename）、坏文件只读不写、未知键保留；旧数据（`.rules-version`、全局旧值）在建档时一次性迁移，**写后回读校验通过才删**旧标记 |
| 「MC模式」「MC+模式」改为包内**声明式 preset**（`presets/*.patch.yml`，经 `dsh.bundle.patch` **数组**挂载） | DSH 0.2.0-rc.2+ 有 preset 注册表：装好即出现在模式列表、用户可用 Web 编辑器按行 id 覆盖组成。工具暴露按 `mcModePresets`/`mcPlusPresets` 判**三档**（其他模式用 `restrict({deny})` 摘掉 `mc_*`/`mc_kit_*` + guard 硬拒双保险，`mc_admin_*` 保留）。旧宿主的目录式自举 `ensureMcPreset` 原样保留（新宿主上 `svc.copy` 不存在 → no-op） |
| `mc_ping` **不用**上游 `mc.ping()`，自己走一遍包序 | 上游 `ping()` ① **不暴露 client**：想在超时时真掐掉连接就得覆盖 `options.connect`，而 `ping.js` 结尾正是 `options.connect(client)` —— 覆盖掉它 = 谁都不建 socket（四种场景全只能干等硬超时）；② 它的超时是 `closeTimeout`，默认 **120 秒**，对一次工具调用太长。改法：用同一套底层（`Client` + `states` + `tcpDns`）自己发握手 + `ping_start`，**超时与清理自控**（默认 5 秒、上限 30；无论成功/失败/超时都 `end()` + `destroy()`） |
| 心跳默认**关**（300s） | 防睡死是可选需求；默认关省 token。开启才走心跳文案 |
| 唤醒矩阵多数"被动"事件默认关（pushed/捡物/上下线） | 太频繁，只留档不唤醒（`mc_watch log` 可看） |
| 超时守卫定时器**故意 unref/不 unref** | `withTimeout` 守卫**不 unref**（否则只剩它跑时进程提前退出）；observer timer 可 unref；`disconnect` 宽限计时器**不 unref**（要等完） |
| 宿主包（`dsh-tools`/`schemastery`）**可缺省**，不塞进 `dependencies` | 塞 dependencies 会在 profile 里装出**第二份** Tool/schema，破坏"全进程单实例"语义（这正是它们当初被改成 optional peer 的原因）；宿主拿不到时用自带等价实现兜底，编译形状与报错文案**逐字对齐宿主**、由"无宿主模拟"自检钉死 |
| `check-core` 抓"私有字段一致性" | 大文件少换行 → V8 提前结束 class → 报误导性错误；`config.mjs` 两行粘连只有动态 import 才炸 |
| selfcheck 末尾恒 `exit(0)`、几乎不用 assert 库 | 设计成"人可读的 ✅ 清单"；只有 apply() 抛错才红——它定位是**回归护栏 + 文档**，不是严苛测试框架 |
| 用 monkey-patch 宿主 `Module._resolveFilename`（`src/resolver-shim.mjs`）绕过 DSH rc.2 的 resolver bug | 宿主 `routeScoped` 对**非 link** 插件的 `require('process/')` 会崩，导致 registry 装出的插件整个不加载；bug 在宿主、我们改不了，而 registry 安装是主要分发方式。shim **只在原函数抛该特定 TypeError 时**兜底、其余请求逐字透传；属临时手段，宿主修好后删除（见 F14 与 §4 待办） |

## 4. 待办 / 已知边界

- 微软正版登录未实现（只有离线 / Yggdrasil）。
- 归档保护依赖宿主内部方法（`workspaceRegistry.archiveSession`）——DSH 升级需跟进。
- online 分享模式的 `base` 不做连通性自检（填错只有用户能发现）。
- `mc_move/mc_act/mc_build` 在 beta.7 起已可用（版本硬提示词改为"优先用这些工具，明确报错才退回 `mc_command`"）。
- 工具描述与文档目前中文。
- 能连的 MC 版本取决于依赖里的 mineflayer（想连新版本可自行替换）。
- **🔴 待办（等 DSH 修好 F14 的 resolver bug 后）**：删掉 `src/resolver-shim.mjs` + `index.js` 首条 `import './src/resolver-shim.mjs'`（连同 `src-modules.md` §16b 与本节这条），并记一条 CHANGELOG。判据：**registry（非 link）安装的插件加载 mineflayer 不再 `failed to import`**。
