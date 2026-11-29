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
export function canWalkThrough (block) {
  if (!block || block.boundingBox === 'empty') return true
  const n = nameOf(block)
  if (hasAny(n, AVOID_WALK_INTO)) return false
  if (hasAny(n, ['door', 'fence_gate', 'trapdoor', 'shulker_box',
    'end_portal', 'cocoa', 'skull', 'cauldron', 'end_rod'])) return false
  if (isLiquid(block)) return false
  // 地毯、雪层、花、火把等 boundingBox='empty' 的装饰物在上面已放行
  return block.boundingBox !== 'block'
}

/** 是否可以站在方块顶面；参考 Baritone canWalkOn */
export function canWalkOn (block) {
  if (!block) return false
  const n = nameOf(block)
  if (isBlockNormalCube(block)) {
    // 岩浆块会持续受伤，蜂蜜块会黏住——规避
    if (hasAny(n, ['magma_block', 'honey_block', 'bubble_column'])) return false
    return true
  }
  if (isClimbable(block)) return true
  // 台阶/半砖可站；箱子/末影箱顶部可站；耕地/土径/灵魂沙可站
  if (hasAny(n, ['stair', 'slab', 'chest', 'farmland', 'dirt_path', 'soul_sand'])) return true
  if (isLiquid(block)) return 'maybe' // 需要上层根据附魔/设置决定
  return false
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
  push (node) {
    const a = this.a
    a.push(node)
    let i = a.length - 1
    while (i > 0) {
      const p = (i - 1) >> 1
      if (a[p].f <= a[i].f) break
      ;[a[p], a[i]] = [a[i], a[p]]; i = p
    }
  }
  pop () {
    const a = this.a
    if (!a.length) return null
    const top = a[0]; const last = a.pop()
    if (a.length) {
      a[0] = last
      let i = 0
      for (;;) {
        const l = i * 2 + 1; const r = l + 1
        let s = i
        if (l < a.length && a[l].f < a[s].f) s = l
        if (r < a.length && a[r].f < a[s].f) s = r
        if (s === i) break
        ;[a[s], a[i]] = [a[i], a[s]]; i = s
      }
    }
    return top
  }
}

/**
 * 简化 A*：在给定"可通行判定 + 邻格代价"的回调上求路。
 * 没有 mineflayer-pathfinder 时也能做格子级绕障（不走复杂 movement）。
 * @param {object} o {start:{x,y,z}, goal:{x,y,z}|fn(node)->number, neighbors(node)->Array<{pos,cost}>, maxNodes?, timeoutMs?}
 * @returns {{found:boolean, path:Array<{x,y,z}>, nodes:number, truncated:boolean}}
 */
export function findPathAStar ({ start, goal, neighbors, maxNodes = 20000, timeoutMs = 100 }) {
  const t0 = Date.now()
  const sx = Math.floor(start.x); const sy = Math.floor(start.y); const sz = Math.floor(start.z)
  const key = (x, y, z) => `${x},${y},${z}`
  const gx = goal?.x; const gy = goal?.y; const gz = goal?.z
  const heuristic = (x, y, z) => Number.isFinite(gx)
    ? goalHeuristic(x - gx, y - gy, z - gz)
    : Number(goal(x, y, z)) || 0
  const startNode = { x: sx, y: sy, z: sz, g: 0, h: heuristic(sx, sy, sz), parent: null }
  startNode.f = startNode.g + startNode.h
  const open = new MinHeap(); open.push(startNode)
  const best = new Map([[key(sx, sy, sz), startNode]])
  const closed = new Set()
  let nodes = 0
  while (!open.isEmpty() && nodes < maxNodes) {
    if ((nodes & 63) === 0 && Date.now() - t0 > timeoutMs) {
      return { found: false, path: [], nodes, truncated: true }
    }
    const cur = open.pop(); nodes++
    if (cur.h === 0) {
      const path = []
      for (let n = cur; n; n = n.parent) path.push({ x: n.x, y: n.y, z: n.z })
      return { found: true, path: path.reverse(), nodes, truncated: false }
    }
    const ck = key(cur.x, cur.y, cur.z)
    if (closed.has(ck)) continue
    closed.add(ck)
    for (const nb of neighbors(cur) || []) {
      const p = nb.pos || nb
      const x = Math.floor(p.x); const y = Math.floor(p.y); const z = Math.floor(p.z)
      const nk = key(x, y, z)
      if (closed.has(nk)) continue
      const ng = cur.g + (Number(nb.cost) || 1)
      const old = best.get(nk)
      if (old && old.g <= ng + MIN_IMPROVEMENT) continue
      const node = { x, y, z, g: ng, h: heuristic(x, y, z), parent: cur }
      node.f = node.g + node.h
      best.set(nk, node); open.push(node)
    }
  }
  return { found: false, path: [], nodes, truncated: nodes >= maxNodes }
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
  let groundY = null
  let waterDepth = 0
  for (let dy = yRange; dy >= -4; dy--) {
    const blk = get(base + dy)
    if (!blk) continue
    if (isLiquid(blk)) { if (waterDepth === 0) waterDepth = -dy + 1; continue }
    if (blk.boundingBox === 'block') { groundY = base + dy + 1; break }
  }
  const body = get(base + 1)
  return {
    x: ax, z: az, groundY,
    needClimb: groundY !== null && groundY > pos.y + 0.6,
    deepWater: waterDepth > 1,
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
    sprint: Boolean(sprint && Math.hypot(dx, dz) > 3 && Math.abs(diff) < 0.7),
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
