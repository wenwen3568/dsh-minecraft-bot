// -*- coding: utf-8 -*-
/**
 * dsh-minecraft-bot / movement-helper.mjs —— 参考 Baritone 的移动/寻路辅助工具
 * ============================================================================
 * Baritone (https://github.com/cabaletta/baritone) 是成熟的 Minecraft 寻路模组：
 *   · A* + 二叉堆 + 多系数"尽力而为"路径（COEFFICIENTS = [1.5,2,2.5,3,4,5,10]）；
 *   · 每 tick 重新验证下一步代价，偏离路径 / 单步超时就取消重算；
 *   · 走路时朝向指向"下一个 waypoint"而不是最终目标，按状态机输出输入；
 *   · 卡住检测按 tick 累积（不是按距离瞬时判断），并有安全取消窗口。
 *
 * 本模块把这些机制改写成**纯 JS / mineflayer 可用**的判定函数：
 *   - 方块可行性（canWalkThrough / canWalkOn / canPlaceAgainst / avoidWalkingInto）
 *   - 真实 tick 代价常量与八方向启发式（ActionCosts / GoalXZ）
 *   - 二叉最小堆 + 简化版 A*（可选，供没有 mineflayer-pathfinder 时兜底）
 *   - pathStart() 起点吸附（站在方块边缘/跳跃中也能正确起路）
 *   - 走路进度/卡住/脱轨检测（PathExecutor 的 ticksAway / 超时思路）
 *
 * 设计约束：纯函数优先，不依赖 DSH；传入的 `bot` 只用 blockAt / entity / game 等
 * mineflayer 公共 API。所有返回值都是普通对象（可直接进工具返回值）。
 * ============================================================================
 */

// 🔴 `vec3` 是 CommonJS 包：Node ESM 只给它一个 default export，没有具名 `Vec3`。
//    写成 `import { Vec3 } from 'vec3'` 在干净安装里会直接 `SyntaxError: does not provide an export
//    named 'Vec3'`，导致整个插件 `failed to import`（UI 按钮与全部 mc_* 工具一起消失）。
//    与 core.mjs 保持同一套写法：default import 后取 `.Vec3`（老版本也可能是函数本体）。
import vec3pkg from 'vec3'
const Vec3 = vec3pkg.Vec3 ?? vec3pkg

/** 不可达代价：与 Baritone ActionCosts.COST_INF 同数量级（1e6），不是 Infinity */
export const COST_INF = 1_000_000

/**
 * Baritone ActionCosts 的 tick 代价（每格 = 20 ticks 走 4.317 格）。
 * 来源：baritone/api/pathing/movement/ActionCosts.java
 */
export const COSTS = Object.freeze({
  WALK_ONE_BLOCK: 20 / 4.317,          // 4.633
  WALK_ONE_IN_WATER: 20 / 2.2,         // 9.091
  WALK_ON_SOUL_SAND: (20 / 4.317) * 2, // 9.266
  LADDER_UP_ONE: 20 / 2.35,            // 8.511
  LADDER_DOWN_ONE: 20 / 3.0,           // 6.667
  SNEAK_ONE_BLOCK: 20 / 1.3,           // 15.385
  SPRINT_ONE_BLOCK: 20 / 5.612,        // 3.564
  SPRINT_MULTIPLIER: (20 / 5.612) / (20 / 4.317), // 0.769
  WALK_OFF_BLOCK: (20 / 4.317) * 0.8,  // 3.706
  CENTER_AFTER_FALL: 0.927,
  JUMP_ONE_BLOCK: 2.79,                // distanceToTicks(1.25) − distanceToTicks(0.25)
  PLACE_ONE_BLOCK: 20,                 // 近似：一次放置约 1 秒
  BREAK_BASE: 30,                      // 近似：按硬度估算，见 getMiningCost
})

/** A* 的"尽力而为"系数：完整路径算不出来时用放宽的启发式再试 */
export const COEFFICIENTS = Object.freeze([1.5, 2, 2.5, 3, 4, 5, 10])
/** 短于此距离的"部分路径"没有意义（Baritone MIN_DIST_PATH = 5） */
export const MIN_DIST_PATH = 5
/** 代价改善小于这个值就不更新（Baritone MIN_IMPROVEMENT = 0.01 tick） */
export const MIN_IMPROVEMENT = 0.01

/** 方块类型判定缓存（只缓存无 bot 参数的纯判定，避免长时间运行的内存增长） */
const nameCache = new Map()
const cached = (key, fn) => {
  if (nameCache.has(key)) return nameCache.get(key)
  const v = fn()
  if (nameCache.size > 4096) nameCache.clear()
  nameCache.set(key, v)
  return v
}

const nameOf = (block) => String(block?.name ?? '')
/** 名字包含任意一个关键词 */
const hasAny = (name, list) => list.some((s) => name.includes(s))

/** 需要主动避开的方块（Baritone MovementHelper.avoidWalkingInto）：碰到就会卡住/受伤 */
const AVOID_WALK_INTO = [
  'fire', 'soul_fire', 'cobweb', 'powder_snow', 'sweet_berry_bush',
  'cactus', 'magma_block', 'honey_block', 'end_portal', 'wither_rose',
  'bubble_column', 'amethyst_cluster', 'pointed_dripstone', 'chorus_plant',
  'big_dripleaf', 'small_dripleaf', 'azalea_leaves', 'lava', 'flowing_lava',
]
export function avoidWalkingInto (block) {
  if (!block) return false
  const n = nameOf(block)
  return cached(`avoid:${n}`, () => hasAny(n, AVOID_WALK_INTO))
}

/** 判定方块是否为"普通实心方块"（可正常站立/行走）；参考 Baritone isBlockNormalCube */
export function isBlockNormalCube (block) {
  if (!block) return false
  const n = nameOf(block)
  if (hasAny(n, ['bamboo', 'scaffolding', 'shulker_box', 'moving_piston',
    'piston_head', 'pointed_dripstone', 'amethyst_cluster'])) return false
  return block.boundingBox === 'block'
}

export function isWater (block) {
  const n = nameOf(block)
  return n === 'water' || n === 'flowing_water'
}
export function isLava (block) {
  const n = nameOf(block)
  return n === 'lava' || n === 'flowing_lava'
}
export function isLiquid (block) { return isWater(block) || isLava(block) }

/** 梯子/藤蔓等可攀爬方块（Baritone isClimbable） */
export function isClimbable (block) {
  const n = nameOf(block)
  return hasAny(n, ['ladder', 'vine', 'weeping_vines', 'twisting_vines'])
}

/** 半砖/台阶：站在上面需要看朝向与高度，这里给出保守判定 */
export function isStairsOrSlab (block) {
  const n = nameOf(block)
  return hasAny(n, ['stair', 'slab']) && Boolean(block?.boundingBox && block.boundingBox !== 'empty')
}

/**
 * 是否可穿过（不阻挡身体）；参考 Baritone MovementHelper.canWalkThrough。
 * 🔴 关闭的门/栅栏门/活板门一律视为阻挡——这是"蹭墙 30 秒"的常见根因。
 */
/* ─────────── 方块属性档案（Baritone `precomputedData` 的等价物）───────────
 * 🔴 为什么要这层：`canWalkThrough` / `canWalkOn` 内部有好几次 `hasAny(name, [..])`，
 *    每次都是"对 20 个关键词做 String.includes"。A* 每扩展一个邻居都要问好几遍，
 *    实测 6 万节点的规划里这就是**主要**开销（比 blockAt 查方块本身还贵得多）。
 *    这里按 `名字|boundingBox` 分类一次，之后只查 Map + 读布尔字段。
 *    门开/关用同一个名字但 boundingBox 不同，所以必须把 boundingBox 放进 key。
 * ─────────────────────────────────────────────────────────────────────── */
const profileCache = new Map()
const PROFILE_MAX = 8192
/* 🔴 档案**直接挂在方块对象上**（Symbol 属性），不用 Map + 坐标 hash。
 *    原因：一次扩展要问 4~8 个格子的档案，若每次都 `coordHash` + Map.get，
 *    实测每次扩展要 10.3μs（其中大头就是 hash/查表），比极简版慢 6 倍。
 *    挂 Symbol 后是纯属性读取；同一个 Block 实例在相邻节点间被反复查询，命中率极高。
 *    方块对象不可扩展时（被冻结/代理）退回按 `名字|boundingBox` 的小 Map。 */
const PROFILE_SYM = Symbol('dshMcBlockProfile')
export function blockProfile (block) {
  if (!block) return NULL_PROFILE
  const attached = block[PROFILE_SYM]
  if (attached !== undefined) return attached
  const n = String(block.name ?? '')
  const bb = block.boundingBox ?? ''
  const key = n + '|' + bb
  let p = profileCache.get(key)
  if (p === undefined) {
    p = {
      name: n,
      walkThrough: computeWalkThrough(block, n),
      walkOn: computeWalkOn(block, n),
      avoid: hasAny(n, AVOID_WALK_INTO),
      water: n === 'water' || n === 'flowing_water',
      lava: n === 'lava' || n === 'flowing_lava',
      climbable: hasAny(n, ['ladder', 'vine', 'weeping_vines', 'twisting_vines']),
      solid: block.boundingBox === 'block',
    }
    if (profileCache.size < PROFILE_MAX) profileCache.set(key, p)
  }
  try {
    Object.defineProperty(block, PROFILE_SYM, { value: p, enumerable: false, configurable: true, writable: true })
  } catch { /* 冻结对象就用名字缓存兜底 */ }
  return p
}

const NULL_PROFILE = Object.freeze({
  name: '', walkThrough: true, walkOn: false, avoid: false,
  water: false, lava: false, climbable: false, solid: false,
})

/** `canWalkThrough` 的实体实现（只在建档案时跑一次） */
function computeWalkThrough (block, n) {
  if (block.boundingBox === 'empty') return true
  if (hasAny(n, AVOID_WALK_INTO)) return false
  const isIronDoor = n === 'iron_door'
  const isDoorLike = hasAny(n, ['door', 'fence_gate']) && !hasAny(n, ['trapdoor', 'iron_door_'])
  if (isDoorLike && !isIronDoor) return true
  if (hasAny(n, ['trapdoor', 'shulker_box', 'end_portal', 'cocoa', 'skull',
    'cauldron', 'end_rod', 'iron_door', 'iron_trapdoor'])) return false
  if (n === 'water' || n === 'flowing_water' || n === 'lava' || n === 'flowing_lava') return false
  return block.boundingBox !== 'block'
}

/** `canWalkOn` 的实体实现（只在建档案时跑一次）；液体返回 'maybe' */
function computeWalkOn (block, n) {
  const normalCube = !hasAny(n, ['bamboo', 'scaffolding', 'shulker_box', 'moving_piston',
    'piston_head', 'pointed_dripstone', 'amethyst_cluster']) && block.boundingBox === 'block'
  if (normalCube) {
    if (hasAny(n, ['magma_block', 'honey_block', 'bubble_column'])) return false
    return true
  }
  if (hasAny(n, ['ladder', 'vine', 'weeping_vines', 'twisting_vines'])) return true
  if (hasAny(n, ['stair', 'slab', 'chest', 'farmland', 'dirt_path', 'soul_sand'])) return true
  if (n === 'water' || n === 'flowing_water' || n === 'lava' || n === 'flowing_lava') return 'maybe'
  return false
}

export function canWalkThrough (block) {
  if (!block) return true
  /* 🟢 Baritone MovementHelper.canWalkThroughBlockState：
   *    木门 / 栅栏门 → **可穿行**（YES，因为可以推开/走过去），只有**铁门**不行。
   *    旧实现把门一律当墙 ⇒ 房子里、村庄里绕大圈，甚至原地"卡住"。
   *    活板门/潜影盒/可可/头颅/炼药锅/末地烛仍然阻挡（同 Baritone）。
   * ⚡ 实体逻辑在 `blockProfile` 里（一次性分类，A* 热路径只读布尔值）。 */
  return blockProfile(block).walkThrough
}

/** 是否可以站在方块顶面；参考 Baritone canWalkOn */
export function canWalkOn (block) {
  if (!block) return false
  // ⚡ 同 canWalkThrough：实体逻辑在 blockProfile 里，这里只读缓存
  return blockProfile(block).walkOn
}

/** 是否可作为放置方块的支撑面（Baritone canPlaceAgainst） */
export function canPlaceAgainst (block) {
  if (!block) return false
  const n = nameOf(block)
  return isBlockNormalCube(block) || n === 'glass' || n.includes('stained_glass')
}

/**
 * 挖掘代价（ticks）：无法挖掘返回 COST_INF。
 * 与 Baritone getMiningDurationTicks 一样考虑硬度（这里不做工具附魔精算）。
 */
export function getMiningCost (block, { allowBreak = true } = {}) {
  if (!allowBreak || !block || isLiquid(block)) return COST_INF
  const hardness = Number(block.harness ?? block.hardness)
  if (!Number.isFinite(hardness)) return COST_INF
  if (hardness < 0) return COST_INF // 基岩
  return COSTS.BREAK_BASE * hardness
}

/**
 * 八方向（含对角）启发式：Baritone GoalXZ.calculate 的"勾股 + 曼哈顿"混合，
 * 比纯曼哈顿更接近真实 diagonally-walkable 的最短距离，A* 展开更少节点。
 * 返回值单位是"格"，乘上 WALK_ONE_BLOCK 可近似成 tick 代价。
 */
export function octileDistance (dx, dz) {
  const x = Math.abs(dx); const z = Math.abs(dz)
  return Math.max(x, z) + (Math.SQRT2 - 1) * Math.min(x, z)
}

/** 抽象成 3D（带 Y）的启发式：Y 只作小幅惩罚，避免高估导致拒绝绕路 */
export function goalHeuristic (dx, dy, dz) {
  return octileDistance(dx, dz) + Math.abs(dy) * 0.5
}

/**
 * 下落 N 格的 tick 代价：Baritone ActionCosts.distanceToTicks 用
 * `velocity(t) = (0.98^t - 1) * -3.92` 递推求时间。这里给出等价的 JS 实现。
 */
export function fallCost (blocks) {
  if (!Number.isFinite(blocks) || blocks <= 0) return 0
  let distance = 0
  for (let ticks = 0; ticks < 1000; ticks++) {
    // Baritone 的 velocity(t) 已经是"每 tick 位移"（不是格/秒）
    const step = (Math.pow(0.98, ticks) - 1) * -3.92
    if (distance + step >= blocks) return ticks + (blocks - distance) / step
    distance += step
  }
  return 1000
}

/**
 * 计算一步移动的 tick 代价（Baritone 风格；不修改 bot 状态）。
 * @param {object} ctx {from:{x,y,z}, to:{x,y,z}, inWater?:boolean, canSprint?:boolean, allowBreak?:boolean, allowPlace?:boolean, blocks?:{target,under}}
 */
export function moveCost ({ from, to, inWater = false, canSprint = true, allowBreak = false, allowPlace = false, targetBlock = null, underBlock = null }) {
  if (!from || !to) return COST_INF
  const dx = Math.abs(to.x - from.x)
  const dz = Math.abs(to.z - from.z)
  const dy = to.y - from.y
  if (dx > 1 || dz > 1 || Math.abs(dy) > 1) return COST_INF // 一步只能走相邻格
  const flat = Math.max(dx, dz) === 1 && Math.min(dx, dz) === 1 ? Math.SQRT2 : Math.max(dx, dz)
  if (flat === 0 && dy === 0) return 0

  let cost = flat * (inWater ? COSTS.WALK_ONE_IN_WATER : COSTS.WALK_ONE_BLOCK)
  if (canSprint && !inWater && dy <= 0) cost *= COSTS.SPRINT_MULTIPLIER
  if (dy > 0) cost += COSTS.JUMP_ONE_BLOCK            // 向上：跳跃
  else if (dy < 0) cost += fallCost(Math.abs(dy))     // 向下：下落

  // 目标格必须能穿过；否则要么挖掉它，要么不可达
  if (targetBlock && !canWalkThrough(targetBlock)) {
    if (allowBreak) cost += getMiningCost(targetBlock)
    else return COST_INF
  }
  // 落脚点必须能站；否则要么垫方块，要么不可达
  if (underBlock && canWalkOn(underBlock) === false) {
    if (allowPlace) cost += COSTS.PLACE_ONE_BLOCK
    else return COST_INF
  }
  if (underBlock && isLava(underBlock)) return COST_INF
  return cost
}

/** 兼容旧调用名（保留原导出形状） */
export function calculateMoveCost (bot, fromPos, toPos, context = {}) {
  const get = (p) => {
    if (!p) return null
    try { return bot?.blockAt?.(new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))) } catch { return null }
  }
  return moveCost({
    from: fromPos, to: toPos,
    inWater: Boolean(bot?.entity?.isInWater || bot?.entity?.isInLava),
    canSprint: context.allowSprint !== false,
    allowBreak: Boolean(context.allowBreak),
    allowPlace: Boolean(context.allowPlace),
    targetBlock: get(toPos),
    underBlock: get({ x: toPos.x, y: toPos.y - 1, z: toPos.z }),
  })
}

/** 二叉最小堆（Baritone BinaryHeapOpenSet 思路；节点用 f = g + h 排序） */
export class MinHeap {
  constructor () { this.a = [] }
  get size () { return this.a.length }
  isEmpty () { return this.a.length === 0 }

  #swap (i, j) {
    const a = this.a
    const t = a[i]; a[i] = a[j]; a[j] = t
    if (a[i] && 'heapIdx' in a[i]) a[i].heapIdx = i
    if (a[j] && 'heapIdx' in a[j]) a[j].heapIdx = j
  }

  #siftUp (i) {
    const a = this.a
    while (i > 0) {
      const p = (i - 1) >> 1
      if (a[p].f <= a[i].f) break
      this.#swap(p, i); i = p
    }
    return i
  }

  #siftDown (i) {
    const a = this.a
    for (;;) {
      const l = i * 2 + 1; const r = l + 1
      let s = i
      if (l < a.length && a[l].f < a[s].f) s = l
      if (r < a.length && a[r].f < a[s].f) s = r
      if (s === i) break
      this.#swap(i, s); i = s
    }
    return i
  }

  push (node) {
    this.a.push(node)
    node.heapIdx = this.a.length - 1
    this.#siftUp(this.a.length - 1)
    return node.heapIdx
  }

  pop () {
    const a = this.a
    if (!a.length) return null
    const top = a[0]
    const last = a.pop()
    if (a.length) {
      a[0] = last
      if ('heapIdx' in last) last.heapIdx = 0
      this.#siftDown(0)
    }
    if (top && 'heapIdx' in top) top.heapIdx = -1
    return top
  }

  /**
   * 🔴 Baritone BinaryHeapOpenSet.update：节点**已经在堆里**时按新 f 重新定位，
   *    而不是再 push 一份。旧实现重复插入同一节点，open 集合会膨胀、
   *    每次 pop 都要靠 closed 集合丢弃重复项 —— 长距离寻路时白算大量节点。
   */
  update (node) {
    const i = node.heapIdx
    if (!Number.isInteger(i) || i < 0 || this.a[i] !== node) { this.push(node); return node.heapIdx }
    const up = this.#siftUp(i)
    if (up === i) this.#siftDown(i)     // 没上浮说明 f 变大，需要下沉
    return node.heapIdx
  }
}

/**
 * 简化 A*：在给定"可通行判定 + 邻格代价"的回调上求路。
 * 没有 mineflayer-pathfinder 时也能做格子级绕障（不走复杂 movement）。
 * @param {object} o {start:{x,y,z}, goal:{x,y,z}|fn(node)->number, neighbors(node)->Array<{pos,cost}>, maxNodes?, timeoutMs?}
 * @returns {{found:boolean, path:Array<{x,y,z}>, nodes:number, truncated:boolean}}
 */
/**
 * 把方块坐标打包成一个**数字**当 Map 的 key（Baritone `BetterBlockPos.longHash` 的 JS 版）。
 * 🔴 为什么不用字符串：`${x},${y},${z}` 每次都要建字符串 + 重新哈希，实测比数字 key **慢约 7 倍**。
 *    A* 内层循环里每扩展一个邻居就要查一次表，这是最热的路径，所以必须抠。
 * 位宽：x/z 各 17 位（±65536，远超寻路半径）、y 18 位（-1024..261119，覆盖 MC 全高度）。
 *    最大 4.51e15 < 2^53(9.01e15)，所以整数运算精确、不会退化成浮点丢精度。
 *    ⚠️ 不能用 `<<`——JS 位运算是 32 位的，得用乘法。
 */
const HASH_OFF = 65536
const HASH_X = 2 ** 35
const HASH_Z = 2 ** 18
const HASH_Y_OFF = 1024
export function coordHash (x, y, z) {
  const cx = x + HASH_OFF, cz = z + HASH_OFF, cy = y + HASH_Y_OFF
  // 超出打包范围就退回字符串（正常寻路永远到不了这里，纯粹是防止张冠李戴）
  if (cx < 0 || cx > 131071 || cz < 0 || cz > 131071 || cy < 0 || cy > 262143) return `${x},${y},${z}`
  return cx * HASH_X + cz * HASH_Z + cy
}

/**
 * 从 `from` 到 `to` 能不能**直着走过去**（近似视线检测）。
 * 用途有二：① 开阔地目标直接走，**根本不跑 A***；② 把 A* 的折线拉直（string pulling）。
 *
 * 沿直线每 `step` 格采样一次，在每一列里找"离当前高度最近的可站立层"（只允许上下 1 格，
 * 因为走路本来就只能迈一格台阶）。任一处没有可站立层，或者高度接不上，就判定走不通。
 *
 * @param {object} bot mineflayer bot（只用 blockAt）
 * @param {{x:number,y:number,z:number}} from 起点（y = 脚所在方块层）
 * @param {{x:number,y:number,z:number}} to 终点
 * @param {{step?:number}} [opts]
 * @returns {boolean}
 */
export function lineOfSightWalk (bot, from, to, opts = {}) {
  if (!from || !to) return false
  const step = opts.step ?? 0.45
  const dx = to.x - from.x, dz = to.z - from.z
  const dist = Math.hypot(dx, dz)
  if (!(dist > 1e-3)) return true
  const at = (x, y, z) => { try { return bot?.blockAt?.(new Vec3(x, y, z)) ?? null } catch { return null } }
  const standable = (x, y, z) => {
    if (blockProfile(at(x, y - 1, z)).walkOn !== true) return false
    const b1 = blockProfile(at(x, y, z))
    const b2 = blockProfile(at(x, y + 1, z))
    if (b1 !== NULL_PROFILE && !b1.walkThrough) return false
    if (b2 !== NULL_PROFILE && !b2.walkThrough) return false
    if (b1.avoid || b2.avoid) return false
    return true
  }
  let y = Math.floor(from.y)
  let prevX = Math.floor(from.x), prevZ = Math.floor(from.z)
  const n = Math.max(1, Math.ceil(dist / step))
  for (let i = 1; i <= n; i++) {
    const t = i / n
    const x = Math.floor(from.x + dx * t)
    const z = Math.floor(from.z + dz * t)
    let next = null
    for (const dy of [0, 1, -1]) {
      if (standable(x, y + dy, z)) { next = y + dy; break }
    }
    if (next === null) return false
    /* 🔴 斜穿墙角保护：采样的两格如果 x/z **同时**变了，说明这一步是对角跳，
     *    必须至少有一侧的"拐角格"也能站——否则直线会从墙的棱角上蹭过去，
     *    表现就是"看着是直路，走过去却卡在墙角"。 */
    if (x !== prevX && z !== prevZ) {
      if (!standable(x, next, prevZ) && !standable(prevX, next, z)) return false
    }
    y = next
    prevX = x; prevZ = z
  }
  // 终点那层得对得上（允许 1 格误差），否则"看得见"不等于"站得到"
  return Math.abs(y - Math.floor(to.y)) <= 1
}

/**
 * 把 A* 出来的折线**拉直**（经典 string pulling）：
 * 从当前点试着跳到最远的、能直着走过去的那个点，中间那些没用的拐点全扔掉。
 * 好处：路点大幅减少 → 走路更接近直线、不会"一格一拐"，也不会因为频繁换段而反复重置卡住计数。
 * @param {object} bot
 * @param {Array<{x:number,y:number,z:number}>} path
 * @param {{maxSkip?:number, step?:number}} [opts]
 * @returns {Array<{x:number,y:number,z:number}>}
 */
export function smoothPath (bot, path, opts = {}) {
  if (!Array.isArray(path) || path.length <= 2) return Array.isArray(path) ? path : []
  const maxSkip = opts.maxSkip ?? 32
  const out = [path[0]]
  let i = 0
  while (i < path.length - 1) {
    let j = Math.min(path.length - 1, i + maxSkip)
    for (; j > i + 1; j--) {
      if (lineOfSightWalk(bot, path[i], path[j], opts)) break
    }
    out.push(path[j])
    i = j
  }
  return out
}

/** 八方向（含四个对角）。Baritone 的 `Moves` 也包含对角移动，只走四方向会走成楼梯。 */
export const DIRS8 = Object.freeze([[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]])

/**
 * 生成"站在 node 这一格，下一步能去哪"的邻居（给 A* 用）。
 * 从 core.mjs 的 `walkTo` 里抽出来：这样能单独测（尤其防切角），也免得大文件里藏逻辑。
 *
 * 规则（对着 Baritone `MovementHelper` + `Moves` 写）：
 *   · 身体/头两层都要 `canWalkThrough`；脚下一层要 `canWalkOn`（或头上有可攀爬物）。
 *   · **对角线防切角**：两侧正交格也必须是"能平走"的，否则会卡墙角 / 从栅栏夹角挤过去。
 *   · 代价：陆地 `WALK_ONE_BLOCK`、水中 `WALK_ONE_IN_WATER`；对角再 ×√2；要跳上去加 `JUMP_ONE_BLOCK`。
 * @param {object} bot mineflayer bot（只用 blockAt）
 * @param {{x:number,y:number,z:number}} node 当前格
 * @param {{dirs?:Array<[number,number]>}} [opts]
 * @returns {Array<{pos:{x:number,y:number,z:number}, cost:number}>}
 */
export function walkNeighbors (bot, node, opts = {}) {
  const dirs = opts.dirs ?? DIRS8
  const out = []
  const px = Math.floor(node.x), py = Math.floor(node.y), pz = Math.floor(node.z)
  /* 方块缓存（可选）：`opts.cache` 传进来就跨整次规划复用。
   * 注意实测结论——**光靠缓存不划算**：一次扩展只问 4~8 个格子，缓存本身的
   * `coordHash` + Map 开销比 `blockAt` 还贵。所以默认不建缓存（`blockAt` 在
   * mineflayer 里走 chunk 查表，本身很便宜），只在调用方明确传入时才用。 */
  const cache = opts.cache ?? null
  const raw = (x, y, z) => {
    if (cache) {
      const k = coordHash(x, y, z)
      const hit = cache.get(k)
      if (hit !== undefined) return hit
      let v = null
      try { v = bot?.blockAt?.(new Vec3(x, y, z)) } catch { v = null }
      cache.set(k, v)
      return v
    }
    try { return bot?.blockAt?.(new Vec3(x, y, z)) ?? null } catch { return null }
  }
  const prof = (x, y, z) => blockProfile(raw(x, y, z))
  const passable = (p) => p === NULL_PROFILE || p.walkThrough
  for (const [dx, dz] of dirs) {
    const x = px + dx, z = pz + dz, y = py
    /* 懒查询 + 短路：先问头部（最常见的阻挡层），被挡就直接跳过，
     * 不再白查 body/foot。墙边/地下的搜索里这一步能省掉大半查询。 */
    const head = prof(x, y + 1, z)
    if (!passable(head)) continue
    const body = prof(x, y + 2, z)
    if (!passable(body)) continue
    if (head.avoid || body.avoid) continue
    if (head.climbable !== true && prof(x, y - 1, z).walkOn !== true) continue
    const self = prof(x, y, z)
    // 防切角：对角移动两侧的正交格身体/头部都得能过，否则会卡墙角/穿栅栏夹角
    if (dx !== 0 && dz !== 0) {
      if (!passable(prof(px + dx, y + 1, pz)) || !passable(prof(px + dx, y + 2, pz))) continue
      if (!passable(prof(px, y + 1, pz + dz)) || !passable(prof(px, y + 2, pz + dz))) continue
    }
    const dy = self.walkOn === true ? 1 : 0
    let cost = (self.water || head.water) ? COSTS.WALK_ONE_IN_WATER : COSTS.WALK_ONE_BLOCK
    if (dx !== 0 && dz !== 0) cost *= Math.SQRT2
    if (dy > 0) cost += COSTS.JUMP_ONE_BLOCK
    out.push({ pos: { x, y: y + dy, z }, cost })
  }
  return out
}

export function findPathAStar ({ start, goal, neighbors, maxNodes = 20000, timeoutMs = 100, partial = true, heurScale = COSTS.WALK_ONE_BLOCK }) {
  const t0 = Date.now()
  const sx = Math.floor(start.x); const sy = Math.floor(start.y); const sz = Math.floor(start.z)
  const key = coordHash   // 数字打包，比字符串 key 快约 7 倍
  const gx = goal?.x; const gy = goal?.y; const gz = goal?.z
  /* 🔴 单位必须统一（beta.14 性能修复）：`goalHeuristic` 返回的是**格数**，
   *    而边代价 `g` 是 **tick**（`WALK_ONE_BLOCK = 20/4.317 ≈ 4.633`）。
   *    之前直接把"格数"当 h 用 ⇒ 启发值比真实代价小 4.6 倍 ⇒ h 弱到几乎不起作用，
   *    A* 退化成 Dijkstra：绕墙 43 格要展开 3000+ 节点。
   *    乘上 `WALK_ONE_BLOCK` 后 h 仍是**可采纳**的（每格真实代价 ≥ 4.633，无论陆地/对角/跳），
   *    只是变紧 ⇒ 展开节点数大减，而**路径仍是最优的**（可采纳性没变）。
   *    ⚠️ 别用 `SPRINT_ONE_BLOCK`（3.564）——那会高估、破坏可采纳性，可能得到更长的路。 */
  const HEUR_SCALE = Number(heurScale) > 0 ? Number(heurScale) : COSTS.WALK_ONE_BLOCK
  const heuristic = (x, y, z) => Number.isFinite(gx)
    ? goalHeuristic(x - gx, y - gy, z - gz) * HEUR_SCALE
    : Number(goal(x, y, z)) || 0

  const mkNode = (x, y, z, g, parent) => {
    const h = heuristic(x, y, z)
    return { x, y, z, g, h, f: g + h, parent, closed: false, open: false, heapIdx: -1 }
  }
  const startNode = mkNode(sx, sy, sz, 0, null)
  const open = new MinHeap(); open.push(startNode)
  startNode.open = true
  const best = new Map([[key(sx, sy, sz), startNode]])

  /* 🟢 Baritone AStarPathFinder 的"多系数择优 + 部分路径"（bestSoFar）：
   *   每个 COEFFICIENTS[i] 各自记一个最优节点（按 h + g/coef 评判），
   *   算不到终点时从这些节点里挑一条**部分路径**返回，而不是整个失败。
   *   这正是"长距离绕障一次算不完就废"的根因——Baritone 允许先走一段再重算。 */
  const bestSoFar = COEFFICIENTS.map(() => startNode)
  const bestHeuristic = COEFFICIENTS.map(() => startNode.h)
  let failing = true                    // 仍是"没走出 MIN_DIST_PATH"状态

  const unwind = (node) => {
    const path = []
    for (let n = node; n; n = n.parent) path.push({ x: n.x, y: n.y, z: n.z })
    return path.reverse()
  }

  let nodes = 0
  while (!open.isEmpty() && nodes < maxNodes) {
    // 每 64 个节点才看一次表（Baritone 同款：Date.now() 在多数平台是相对贵的调用）
    if ((nodes & 63) === 0 && Date.now() - t0 > timeoutMs) {
      const reached = !failing
      return { found: false, path: partial && reached ? unwind(pickBest()) : [], nodes, truncated: true, partial: reached }
    }
    const cur = open.pop()
    cur.open = false
    nodes++
    if (cur.closed) continue
    cur.closed = true
    if (cur.h === 0) {
      return { found: true, path: unwind(cur), nodes, truncated: false, partial: false }
    }
    for (const nb of neighbors(cur) || []) {
      const p = nb.pos || nb
      const x = Math.floor(p.x); const y = Math.floor(p.y); const z = Math.floor(p.z)
      const nk = key(x, y, z)
      const existing = best.get(nk)
      if (existing && existing.closed) continue
      const cost = Number(nb.cost)
      if (!Number.isFinite(cost) || cost >= COST_INF) continue
      const ng = cur.g + cost
      const old = existing
      // Baritone: `neighbor.cost - tentativeCost > minimumImprovement` 才重传播
      if (old && old.g - ng <= MIN_IMPROVEMENT) continue
      const node = old ?? mkNode(x, y, z, ng, cur)
      node.g = ng; node.h = heuristic(x, y, z); node.f = ng + node.h; node.parent = cur
      if (!old) best.set(nk, node)
      // openSet.update（在堆里就上浮/下沉，否则插入）——不做会堆里堆同名节点、白算
      if (node.open) open.update(node)
      else { open.push(node); node.open = true }
      for (let i = 0; i < COEFFICIENTS.length; i++) {
        const heur = node.h + node.g / COEFFICIENTS[i]
        if (bestHeuristic[i] - heur > MIN_IMPROVEMENT) {
          bestHeuristic[i] = heur
          bestSoFar[i] = node
          /* Baritone 用 `> MIN_DIST_PATH²`（5 格）才认为"走出了有意义的长度"。
           * 但这里 A* 只在 ≤48 格里跑、且常被墙挡住，5 格门槛会让"走了 3~4 格就完全放弃"
           * 退化回直线硬撞。所以放宽到 ≥1 格：只要朝目标真推进了，就值得当部分路径走。 */
          if (failing && ((node.x - sx) ** 2 + (node.z - sz) ** 2) >= 1) failing = false
        }
      }
    }
  }

  /** Baritone bestSoFar(true)：优先取"离目标更近的那条"，其次节点更多/更深的 */
  function pickBest () {
    let bestNode = startNode
    let bestScore = Infinity
    for (const cand of bestSoFar) {
      if (!cand || cand === startNode) continue
      const score = cand.h + cand.g / COEFFICIENTS[COEFFICIENTS.length - 1]
      if (score < bestScore) { bestScore = score; bestNode = cand }
    }
    return bestNode
  }

  const reached = !failing
  const path = partial && reached ? unwind(pickBest()).slice(1) : []
  return { found: false, path, nodes, truncated: nodes >= maxNodes, partial: reached && path.length > 0 }
}

/**
 * Baritone pathStart()：脚下不是可站方块（站在边缘/跳跃中）时，
 * 从周围 3×3 里挑一个"能站 + 身体可通过"的相邻格作为起路点。
 * 这解决"站在悬崖边寻路直接失败"的问题（issue #209）。
 * @returns {{x,y,z}|null}
 */
export function snapStartPosition (bot, feet, { onGround = true } = {}) {
  if (!feet) return null
  const f = { x: Math.floor(feet.x), y: Math.floor(feet.y), z: Math.floor(feet.z) }
  const blockAt = (x, y, z) => {
    try { return bot?.blockAt?.(new Vec3(x, y, z)) } catch { return null }
  }
  if (canWalkOn(blockAt(f.x, f.y - 1, f.z))) return f
  if (!onGround) {
    // 跳跃/下落中：把起点降到下一格（等落地后就在那里）
    if (canWalkOn(blockAt(f.x, f.y - 2, f.z))) return { x: f.x, y: f.y - 1, z: f.z }
    return null
  }
  const candidates = []
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
    candidates.push({ x: f.x + dx, y: f.y, z: f.z + dz,
      d: (dx * dx + dz * dz) + Math.abs((f.x + dx + 0.5) - feet.x) + Math.abs((f.z + dz + 0.5) - feet.z) })
  }
  candidates.sort((a, b) => a.d - b.d)
  for (const c of candidates.slice(0, 4)) {
    if (canWalkOn(blockAt(c.x, c.y - 1, c.z)) &&
        canWalkThrough(blockAt(c.x, c.y, c.z)) &&
        canWalkThrough(blockAt(c.x, c.y + 1, c.z))) {
      return { x: c.x, y: c.y, z: c.z }
    }
  }
  return null
}

/**
 * 从当前位置沿目标方向前进 0.9 格，预测前方有无可站地面 / 障碍。
 * 用于决定"下一拍要不要跳/绕"，对应 Baritone 的 step/movement 预检。
 */
export function scanAhead (bot, pos, dir, { distance = 0.9, yRange = 3 } = {}) {
  const norm = Math.hypot(dir.x, dir.z) || 1
  const ax = Math.floor(pos.x + (dir.x / norm) * distance)
  const az = Math.floor(pos.z + (dir.z / norm) * distance)
  const base = Math.floor(pos.y)
  const get = (y) => { try { return bot?.blockAt?.(new Vec3(ax, y, az)) } catch { return null } }
  // 🔴 isLiquid 收的是**方块对象**（内部会 nameOf），传 name 字符串会一律判 false
  const liquidAt = (y) => { const b2 = get(y); return Boolean(b2 && isLiquid(b2)) }
  const solidAt = (y) => { const b2 = get(y); return Boolean(b2 && b2.boundingBox === 'block') }
  let groundY = null
  for (let dy = yRange; dy >= -6; dy--) {
    const blk = get(base + dy)
    if (!blk) continue
    if (blk.boundingBox === 'block') { groundY = base + dy + 1; break }
  }
  /* 🔴 2026-11-29 真机修复：旧版"水深"算的是**第一个液体格的高度**（`waterDepth = -dy + 1`），
   *    不是真的水深。**水面与岸边同高时算出来是 0**，于是深水被判成浅水、
   *    机器人直接走进去 ⇒ 一路沉底溺亡（用户实测"跨水域必溺亡，只能 RCON tp"）。
   *    正确判据不是"深度数字"，而是**有没有落脚点**：脚下 1~2 格内没有实心方块、
   *    且这一格是液体 ⇒ 要游泳 ⇒ 算深水（与 `walkNeighbors` 要求 `foot.walkOn === true` 一致）。 */
  const wetHere = liquidAt(base) || liquidAt(base - 1)
  const footing = solidAt(base - 1) || solidAt(base - 2)
  const waterDepth = wetHere && !footing ? 2 : wetHere ? 1 : 0
  const body = get(base + 1)
  return {
    x: ax, z: az, groundY,
    needClimb: groundY !== null && groundY > pos.y + 0.6,
    deepWater: wetHere && !footing,
    dangerous: Boolean(avoidWalkingInto(body)) || Boolean(avoidWalkingInto(get(base))),
    blocked: Boolean(body && !canWalkThrough(body)),
    ground: Boolean(groundY !== null),
  }
}

/**
 * 找最近的可站立陆地格（深水逃生用）。
 * 🔴 真机事故（beta.8）：走路时走进深水，旧逻辑只会继续朝目标按 forward + 偶尔跳，
 *    结果是**一路沉下去溺亡**。这里在半径内做一圈环扫描，找"脚下有实心方块、身体不在液体里"
 *    且尽量靠近当前位置的格子，让调用者先脱水上岸，再恢复原目标。
 * @returns {{x:number,y:number,z:number,distance:number}|null} 陆地格中心（x+0.5/z+0.5），找不到为 null
 */
export function findEscapeLand (bot, pos, { radius = 6 } = {}) {
  const base = Math.floor(pos.y)
  const bx = Math.floor(pos.x), bz = Math.floor(pos.z)
  let best = null
  for (let r = 1; r <= radius; r++) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue
        const x = bx + dx, z = bz + dz
        const cellY = base
        const foot = bot?.blockAt?.(new Vec3(x, cellY - 1, z))
        const leg = bot?.blockAt?.(new Vec3(x, cellY, z))
        const head = bot?.blockAt?.(new Vec3(x, cellY + 1, z))
        if (!foot || !canWalkOn(foot)) continue
        if (isLiquid(leg) || isLiquid(head)) continue
        if (!canWalkThrough(leg) || !canWalkThrough(head)) continue
        if (avoidWalkingInto(leg) || avoidWalkingInto(head)) continue
        const d = Math.hypot(x + 0.5 - pos.x, z + 0.5 - pos.z)
        if (!best || d < best.distance) best = { x: x + 0.5, y: cellY, z: z + 0.5, distance: d }
      }
    }
    if (best) return best
  }
  return null
}

/**
 * 生成"朝向目标 + 前进"的输入（参考 Baritone MovementState）。
 * 🔴 yaw 只作为**朝向目标**用，实际移动键恒为 forward —— mineflayer 的
 *    physics 在 forward 按住时沿 entity.yaw 前进；左右/后退键会在转角抖动。
 * yawDiff 太大（>140°）时先原地转向，防止绕圈撞墙。
 */
export function generateMoveInputs (bot, currentPos, targetPos, { arrive = 1.6, sprint = true } = {}) {
  const dx = targetPos.x - currentPos.x
  const dz = targetPos.z - currentPos.z
  const dy = targetPos.y - currentPos.y
  const idealYaw = Math.atan2(-dx, -dz)
  const curYaw = Number.isFinite(bot?.entity?.yaw) ? bot.entity.yaw : idealYaw
  const diff = Math.atan2(Math.sin(idealYaw - curYaw), Math.cos(idealYaw - curYaw))
  return {
    yaw: idealYaw,
    pitch: 0,
    turnOnly: Math.abs(diff) > 2.44, // >140°：先转身再走
    forward: Math.abs(diff) <= 2.44,
    jump: dy > 0.9,
    /* 🔴 `sprint` 是**调用方的许可**，不再用"目标点距离 > 3"来判。
     *    旧写法拿 1~2 格外的 lookahead 点算距离，永远算不出 > 3 ⇒ 机器人**从不疾跑**
     *    （疾跑 5.612 m/s vs 走路 4.317 m/s，等于常年慢 23%）。
     *    要不要疾跑由 walkTo 按"前方航向是否笔直"决定，这里只保留转身角度的限制。 */
    sprint: Boolean(sprint && Math.abs(diff) < 0.7),
    sneak: false,
  }
}

/**
 * Baritone 风格的"进度 + 卡住"追踪器（纯逻辑，方便单测）。
 *
 * 要点（来自 PathExecutor）：
 *   · 只有**真实位移**才刷新 progress；原地蹭墙不计；
 *   · 卡住按"连续 tick 数"判定，阈值 1.2s，逐步升级（跳 → 侧移 → 放弃）；
 *   · 偏离路径超过 2 格累计 10 秒（200 ticks）才取消，避免跳跃期间的误判；
 *   · 超过 3 格立刻取消（MAX_MAX_DIST_FROM_PATH）。
 */
export class MovementTracker {
  constructor ({ stuckMs = 1200, awayMs = 10000, maxAway = 3, awayLimit = 2 } = {}) {
    this.stuckMs = stuckMs
    this.awayMs = awayMs
    this.maxAway = maxAway
    this.awayLimit = awayLimit
    this.reset()
  }
  reset () {
    this.last = null
    this.progressAt = null
    this.awaySince = null
    this.stuckLevel = 0
  }
  /**
   * @param {{x,y,z}} pos 当前位置
   * @param {Array<{x,y,z}>} [path] 剩余路径点（用于脱轨检测）
   * @param {number} [now] 时间戳（ms）
   * @returns {{stuck:boolean, stuckLevel:number, offPath:boolean, farOffPath:boolean, progress:boolean}}
   */
  update (pos, path, now = Date.now()) {
    if (!pos) return { stuck: false, stuckLevel: 0, offPath: false, farOffPath: false, progress: false }
    if (!this.last || !this.progressAt) {
      this.last = { ...pos }; this.progressAt = now; this.awaySince = now
      return { stuck: false, stuckLevel: 0, offPath: false, farOffPath: false, progress: true }
    }
    const moved = Math.hypot(pos.x - this.last.x, pos.z - this.last.z)
    if (moved > 0.15) {
      this.last = { ...pos }; this.progressAt = now
      this.stuckLevel = 0
    }
    const stuckMs = now - this.progressAt
    const stuck = stuckMs >= this.stuckMs
    if (stuck) this.stuckLevel = Math.min(3, Math.floor(stuckMs / this.stuckMs))

    let offPath = false; let farOffPath = false
    if (Array.isArray(path) && path.length) {
      let min = Infinity
      for (const p of path) {
        const d = Math.hypot(pos.x - p.x, pos.z - p.z)
        if (d < min) min = d
      }
      farOffPath = min > this.maxAway
      offPath = min > this.awayLimit
      if (offPath) { if (this.awaySince === null) this.awaySince = now }
      else this.awaySince = now
    }
    return { stuck, stuckLevel: this.stuckLevel, offPath: offPath && now - this.awaySince >= this.awayMs, farOffPath, progress: moved > 0.15 }
  }
}

/** 旧的 isStuck 名字保留：给已有调用方一个瞬时版本 */
export function isStuck (bot, lastPos, currentPos, threshold = 0.1) {
  if (!lastPos || !currentPos) return false
  return Math.hypot(currentPos.x - lastPos.x, currentPos.z - lastPos.z) < threshold
}

/** 寻找可放置位置（参考 Baritone attemptToPlaceABlock） */
export function findPlacePosition (bot, targetPos) {
  const dirs = [[0, -1, 0], [0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]]
  for (const [dx, dy, dz] of dirs) {
    const here = new Vec3(targetPos.x, targetPos.y, targetPos.z)
    const against = new Vec3(targetPos.x + dx, targetPos.y + dy, targetPos.z + dz)
    let targetBlock; let faceBlock
    try { targetBlock = bot?.blockAt?.(here); faceBlock = bot?.blockAt?.(against) } catch { continue }
    if (canPlaceAgainst(faceBlock) && (!targetBlock || targetBlock.boundingBox === 'empty')) {
      return { pos: here, face: { x: -dx, y: -dy, z: -dz }, against }
    }
  }
  return null
}

export default {
  COST_INF, COSTS, COEFFICIENTS, MIN_DIST_PATH, MIN_IMPROVEMENT,
  MinHeap, MovementTracker, findPathAStar,
  avoidWalkingInto, isBlockNormalCube, isWater, isLava, isLiquid, isClimbable,
  canWalkThrough, canWalkOn, canPlaceAgainst, getMiningCost, moveCost,
  calculateMoveCost, octileDistance, goalHeuristic, snapStartPosition, scanAhead,
  generateMoveInputs, findPlacePosition, isStuck,
}
