/**
 * 扩展频道（图鉴类）：配置驱动的「频道 → 模块 → 子项」采集
 *
 * 观测枢的详情页是模块化的（modules → components(data) → 字段/子项），
 * 这里把「要哪些频道、每个频道要哪些模块、模块里要哪些子项」做成可配置项：
 *   - 配置存 data/cache/channels.json（webui 里勾选）
 *   - 模块清单从源页面自动发现并存 data/cache/modules.json（webui 可刷新）
 *   - 未勾选的模块/子项：图文都不进正文，也不落盘
 *   - 每个条目记下「配置指纹」，配置一变就判为过期，更新/强更时自动重拉
 */
import fs from 'node:fs/promises'
import fss from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import {
  dataRoot,
  cacheRoot,
  slugify,
  booksRoot,
  storyRoot,
  voiceRoot,
  plotRoot,
  mapRoot,
  anecdoteRoot,
  cardRoot,
  relicRoot,
  weaponRoot,
  backpackRoot
} from '../base.js'
import {
  fetchSelectorPage,
  fetchEntryPageById,
  selectorSignature,
  selectorSigMatches,
  hasUsableMeta,
  emitProgress
} from './crypto-api.js'
import { htmlToText, sanitizeRichHtml, escapeHtml, makeSnippet } from './text-volumes.js'

/** 单条目数据版本：解析规则变化时 +1，更新时会重拉这些频道 */
export const EXTRA_SCHEMA_VERSION = 2

/** 观测枢频道页：/ys/obc/channel/map/<mapId>/<channelId>（实测 mapId 用 1 也能打开） */
function channelPageUrl(channel) {
  return `https://baike.mihoyo.com/ys/obc/channel/map/${channel.mapId || 1}/${channel.id}?bbs_presentation_style=no_header&visit_device=pc`
}

/** 频道页 URL 的 map 段：就是该频道在 menus 里的 parent_id（图鉴类通常是 189） */
function mapIdFromPage(page, channelId) {
  const hit = (page?.menus || []).find(menu => String(menu?.id || '') === String(channelId))
  const parent = String(hit?.parent_id || '').trim()
  return parent || ''
}

function contentPageUrl(id) {
  return `https://baike.mihoyo.com/ys/obc/content/${id}/detail?bbs_presentation_style=no_header&visit_device=pc`
}

/** 扩展频道表（channel_id 见原神观测枢） */
export const EXTRA_CHANNELS = [
  { key: 'enemy', id: 6, name: '敌人', aliases: ['敌对物种', '怪物', '魔物'], mapId: 189 },
  { key: 'food', id: 21, name: '食物', aliases: ['料理', '食谱'], mapId: 1 },
  { key: 'domain', id: 54, name: '秘境', aliases: [], mapId: 1 },
  { key: 'npc', id: 20, name: 'NPC与商店', aliases: ['NPC', 'npc', '商店'], mapId: 1 },
  { key: 'achieve', id: 252, name: '成就', aliases: ['成就图鉴', '成绩'], mapId: 1 },
  { key: 'vista', id: 253, name: '观景点', aliases: ['观景'], mapId: 1 },
  { key: 'offering', id: 276, name: '地区供奉与聚所', aliases: ['供奉', '聚所'], mapId: 1 },
  { key: 'tutorial', id: 227, name: '教程', aliases: [], mapId: 1 },
  { key: 'nerven', id: 275, name: '幽境危战', aliases: ['危战'], mapId: 1, excludeModules: ['挑战说明', '战场信息'] },
  { key: 'gaze', id: 278, name: '「灰眸」', aliases: ['灰眸'], mapId: 189 },
  { key: 'dress', id: 211, name: '装扮', aliases: ['风之翼', '衣装'], mapId: 189 }
]

/**
 * 老分类（已有专用解析器）：这里只做「模块级过滤」——
 * 页面按勾选裁掉未选模块，各类型自己的解析器照旧跑。
 * 默认全部勾选（保持现状），例外是剧情：任务概述/奖励/过程/地图说明等本来就不进正文，默认关。
 */
export const LEGACY_CHANNELS = [
  { key: 'book', id: 68, name: '书籍', legacy: true, root: booksRoot },
  { key: 'role', id: 25, name: '角色故事', legacy: true, root: storyRoot },
  { key: 'voice', id: 25, name: '角色语音', legacy: true, root: voiceRoot, hidden: true },
  { key: 'plot', id: 43, name: '剧情文本', legacy: true, root: plotRoot, defaultOffModules: ['任务概述', '任务奖励', '任务过程', '地图说明', '攻略方法', '攻略推荐'] },
  { key: 'map', id: 251, name: '地图文本', legacy: true, root: mapRoot },
  { key: 'anecdote', id: 261, name: '角色逸闻', legacy: true, root: anecdoteRoot },
  { key: 'card', id: 249, name: '月谕圣牌', legacy: true, root: cardRoot },
  { key: 'relic', id: 218, name: '圣遗物', legacy: true, root: relicRoot },
  { key: 'weapon', id: 5, name: '武器', legacy: true, root: weaponRoot },
  { key: 'backpack', id: 13, name: '背包', legacy: true, root: backpackRoot }
]

/** 配置与面板用的频道全集（老分类在前，id 冲突时老分类优先） */
export const ALL_CHANNELS = [...LEGACY_CHANNELS, ...EXTRA_CHANNELS]

const CHANNEL_CONFIG_FILE = path.join(cacheRoot, 'channels.json')
const MODULE_MANIFEST_FILE = path.join(cacheRoot, 'modules.json')
/** 详情抓取时顺带记录的结构（NDJSON，一行一条，按 id 取最后一条） */
const STRUCTURE_LOG_FILE = path.join(cacheRoot, 'structures.ndjson')

/** 记一条条目的结构（模块键+字段），供清单按全量数据归纳 */
export async function recordStructure(key, page, items) {
  const channel = channelByKey(key)
  const id = String(page?.id || '').trim()
  if (!channel || !id) return
  const modules = items || (page.modules || []).map((mod, index) => {
    const parts = new Set()
    for (const comp of mod.components || []) {
      // 与 fetchExtraChannel 的 moduleParts 同款：敌人组件先走专用摊平
      const monsterHtml = flattenMonsterBaseInfo(parseComponentData(comp?.data), null)
      if (monsterHtml) {
        if (monsterHasFeedback(parseComponentData(comp?.data))) parts.add(DROP_SUBPART)
        for (const label of strongLabelsOf(monsterHtml)) {
          if (label !== DROP_SUBPART) parts.add(label)
        }
        continue
      }
      collectParts(parseComponentData(comp?.data), parts)
    }
    return { key: moduleKeyOf(mod, index), name: moduleLabelOf(mod, index), parts: [...parts] }
  })
  const line = JSON.stringify({ key, id, name: page?.name || '', sig: structureSignature(page), modules })
  await fs.mkdir(cacheRoot, { recursive: true })
  await fs.appendFile(STRUCTURE_LOG_FILE, line + '\n', 'utf8')
}

/** 兜底：直接从已存的条目文件里推结构（老分类的正文段落标题就是模块名） */
async function structuresFromStoredFiles(key) {
  const channel = channelByKey(key)
  if (!channel) return []
  const dir = channel.legacy ? channel.root : extraRoot(channel.key)
  let files = []
  try {
    files = (await fs.readdir(dir)).filter(f => f.endsWith('.json') && f !== 'index.json' && !f.startsWith('_'))
  } catch {
    return []
  }
  const out = []
  for (const file of files) {
    try {
      const data = JSON.parse(await fs.readFile(path.join(dir, file), 'utf8'))
      const titles = [...new Set((data.richSections || data.sections || [])
        .map(sec => String(sec.title || '').trim().replace(/\s*[0-9]+$/, ''))
        .filter(Boolean))]
      if (!titles.length) continue
      out.push({ key, id: String(data.id || ''), name: data.name || '', sig: titles.slice().sort().join('|'), modules: titles.map(t => ({ key: t, name: t, parts: [] })) })
    } catch { /* 忽略坏文件 */ }
  }
  return out
}

/** 读回某频道已记录的结构（id 去重） */
export async function loadRecordedStructures(key) {
  let raw = ''
  try {
    raw = await fs.readFile(STRUCTURE_LOG_FILE, 'utf8')
  } catch {
    return []
  }
  const map = new Map()
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try {
      const item = JSON.parse(line)
      if (item.key !== key || !item.id) continue
      map.set(item.id, item)
    } catch { /* 忽略坏行 */ }
  }
  return [...map.values()]
}

function extraRoot(key) {
  return path.join(dataRoot, 'extra', key)
}
function extraIndexFile(key) {
  return path.join(extraRoot(key), 'index.json')
}

export function extraChannelByKey(key) {
  return EXTRA_CHANNELS.find(item => item.key === String(key || '').trim()) || null
}

export function channelByKey(key) {
  return ALL_CHANNELS.find(item => item.key === String(key || '').trim()) || null
}

export function extraChannelByName(name) {
  const raw = String(name || '').trim()
  if (!raw) return null
  const matches = []
  for (const channel of EXTRA_CHANNELS) {
    for (const candidate of [channel.name, ...(channel.aliases || [])]) {
      if (candidate === raw) matches.push({ channel, len: candidate.length })
    }
  }
  return matches.sort((a, b) => b.len - a.len)[0]?.channel || null
}

/* ── 配置与清单 ───────────────────────────────────────────── */

function normalizePartMap(parts, manifestParts, current) {
  const out = {}
  for (const part of manifestParts || []) {
    out[part] = current?.[part] === undefined ? defaultForPart(part) : Boolean(current[part])
  }
  return out
}

/** 面板从未配置过的子项的默认勾选：掉落物品默认关（噪音子项，wiki 数据缺失时整段隐藏；boss 属性类保留），其余默认开 */
const DEFAULT_OFF_PARTS = new Set(['掉落物品'])

function defaultForPart(part) {
  return !DEFAULT_OFF_PARTS.has(part)
}

/** 某个频道的默认勾选：新频道「只勾第一个模块」；excludeModules 的频道按排除表 */
function defaultModuleMap(channel, manifestModules, groups = []) {
  const modules = {}
  const off = new Set([...(channel.excludeModules || []), ...(channel.defaultOffModules || [])])
  const firstOfGroup = new Set()
  for (const group of groups || []) {
    const first = (group.modules || [])[0]
    if (first) firstOfGroup.add(first.key || first.name)
  }
  for (const mod of manifestModules || []) {
    const key = mod.key || mod.name
    const isOff = off.has(mod.name) || off.has(key)
    const enabled = channel.legacy
      ? !isOff
      : (channel.excludeModules ? !isOff : (firstOfGroup.size ? firstOfGroup.has(key) : true))
    modules[key] = { enabled, name: mod.name || key, parts: normalizePartMap(null, mod.parts || []) }
  }
  return modules
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'))
  } catch {
    return fallback
  }
}

export async function loadModuleManifest() {
  return readJson(MODULE_MANIFEST_FILE, { channels: {} })
}

export async function loadChannelConfig() {
  const raw = await readJson(CHANNEL_CONFIG_FILE, { version: 1, channels: {} })
  return { version: 1, channels: raw?.channels || {} }
}

async function saveChannelConfig(config) {
  await fs.mkdir(cacheRoot, { recursive: true })
  await fs.writeFile(CHANNEL_CONFIG_FILE, JSON.stringify({ version: 1, channels: config.channels }, null, 2), 'utf8')
  return config
}

/** 合并「配置 + 清单」：补齐清单里新出现的模块/子项，保留用户已有勾选 */
export async function getChannelConfig() {
  const [config, manifest] = await Promise.all([loadChannelConfig(), loadModuleManifest()])
  const channels = {}
  for (const channel of ALL_CHANNELS) {
    const mods = manifest?.channels?.[channel.key]?.modules || []
    const current = config.channels[channel.key] || {}
    const modules = {}
    const defaults = defaultModuleMap(channel, mods)
    for (const mod of mods) {
      const key = mod.key || mod.name
      const cur = current.modules?.[key]
      const enabled = cur ? Boolean(cur.enabled) : Boolean(defaults[key]?.enabled)
      modules[key] = {
        enabled,
        name: cur?.name || mod.name || key,
        parts: normalizePartMap(null, mod.parts || [], cur?.parts)
      }
    }
    channels[channel.key] = {
      enabled: current.enabled === undefined ? true : Boolean(current.enabled),
      modules
    }
  }
  return { channels }
}

/** 保存 webui 传来的勾选（只接受已注册频道/模块/子项） */
export async function saveChannelConfigFromWeb(body) {
  const config = await loadChannelConfig()
  const next = { ...config, channels: { ...config.channels } }
  const incoming = body?.channels || {}
  for (const channel of ALL_CHANNELS) {
    const src = incoming[channel.key]
    if (!src) continue
    const modules = {}
    for (const [name, value] of Object.entries(src.modules || {})) {
      modules[String(name)] = {
        enabled: Boolean(value?.enabled),
        name: value?.name ? String(value.name) : undefined,
        parts: Object.fromEntries(Object.entries(value?.parts || {}).map(([k, v]) => [String(k), Boolean(v)]))
      }
    }
    next.channels[channel.key] = { enabled: Boolean(src.enabled), modules }
  }
  await saveChannelConfig(next)
  return getChannelConfig()
}

function configHash(entry) {
  const modules = Object.entries(entry?.modules || {})
    .map(([name, value]) => [name, Boolean(value.enabled), Object.entries(value.parts || {}).filter(([, v]) => v).map(([k]) => k).sort()])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
  return createHash('md5').update(JSON.stringify({ enabled: Boolean(entry?.enabled), modules })).digest('hex').slice(0, 12)
}

/* ── 模块 → 富文本段 ──────────────────────────────────────── */

function parseComponentData(data) {
  if (typeof data !== 'string') return data
  const raw = data.trim()
  if (!raw) return ''
  if (raw.startsWith('{') || raw.startsWith('[')) {
    try {
      return JSON.parse(raw)
    } catch {
      return raw
    }
  }
  return raw
}

/**
 * 模块键：按「模块名」定（不同条目里同名模块语义一致，勾选才有意义）；
 * 名字为空时才退化成「正文N·组件id」。
 * 注意：有些模块名就是条目名本身（敌人第一模块叫「千岩军士兵」），这类只在对应条目上匹配，
 * 未在清单里出现的模块名不会被过滤（未配置 = 保留）。
 */
/** 结构签名：只看组件构成（不看模块名），用于把「结构相同」的条目归成一份代表清单 */
function structureSignature(page) {
  const ids = new Set()
  for (const mod of page?.modules || []) {
    for (const c of mod.components || []) ids.add(String(c?.component_id || c?.component_key || '?'))
  }
  return [...ids].sort().join('|')
}

/** 一个条目的模块列表（有 moduleParts 用它，老索引回退 moduleKeys） */
function modulesOfItem(it) {
  const list = (it.moduleParts && it.moduleParts.length) ? it.moduleParts : (it.moduleKeys || []).map(k => ({ key: k, name: k }))
  return list.map(m => ({ key: m.key, name: m.name || m.key, parts: m.parts || [] }))
}

const groupKeys = (g) => (g.modules || []).map(m => m.key || m.name)
/** a 是否包含 b（b ⊆ a） */
function containsGroup(a, b) {
  const set = new Set(groupKeys(a))
  return groupKeys(b).every(k => set.has(k))
}

/**
 * 去掉是别人真子集的结构（子集并入超集）；模块集合完全相同的只留一个。
 *
 * 图鉴频道的模块名常常就是条目自己的名字（敌人第一模块叫「千岩军士兵」），
 * 这类结构互相不包含、也没共用键，只能在算签名时就剔掉，见 representativeGroups()。
 */
function absorbSubsets(groups = []) {
  const list = (groups || []).filter(g => g && Array.isArray(g.modules) && g.modules.length)
  return list.filter((g, i) => {
    const same = list.find((o, j) => j !== i && groupKeys(o).length === groupKeys(g).length && containsGroup(o, g) && containsGroup(g, o))
    if (same) return list.indexOf(same) > i
    return !list.some((o, j) => j !== i && groupKeys(o).length > groupKeys(g).length && containsGroup(o, g))
  })
}

/**
 * 归纳结构代表组。
 *
 * 1) nameBased（图鉴频道按正文段标题归纳）时，先把「只在一个条目里出现」的模块名当条目专名剔除，
 *    否则敌人 414 条会归纳出 414 组、NPC2291 条会归纳出 2282 组；
 * 2) 再去掉是别人真子集的结构。
 *
 * 没被列到的模块名按「未配置 = 保留」的约定照常出内容，只是面板不再单独给勾选框。
 */
function representativeGroups(items = [], { nameBased = false } = {}) {
  const list = items.map(it => ({ it, mods: modulesOfItem(it) })).filter(x => x.mods.length)
  const freq = new Map()
  for (const { mods } of list) for (const k of new Set(mods.map(m => m.key))) freq.set(k, (freq.get(k) || 0) + 1)

  const groups = new Map()
  for (const { it, mods } of list) {
    const all = [...new Set(mods.map(m => m.key))]
    const keys = nameBased ? all.filter(k => (freq.get(k) || 0) > 1) : all
    const sig = nameBased ? (keys.slice().sort().join("|") || "(无共用模块)") : String(it.structureSig || "")
    if (!sig) continue
    if (groups.has(sig)) continue
    const used = keys.length ? keys : all
    groups.set(sig, {
      sampleId: it.id,
      sampleName: it.name,
      sig,
      modules: used.map(k => mods.find(m => m.key === k))
    })
  }
  return absorbSubsets([...groups.values()])
}

function moduleKeyOf(mod, index) {
  const name = String(mod?.name || '').trim()
  if (name) return name
  const comps = (mod?.components || []).map(c => String(c?.component_id || c?.component_key || '?')).join('+') || 'unknown'
  return `正文${index + 1}·${comps}`
}

/** 模块显示名：没名字时用「正文N」 */
function moduleLabelOf(mod, index) {
  return String(mod?.name || '').trim() || `正文${index + 1}`
}

const IGNORE_KEYS = new Set(['layout_', 'repeated', 'switch', 'is_show_switch', 'moduleName', 'baseInfoSwitchDisabled', 'more_link'])
/** 这些键是标识/链接，不是内容；值形如长 token 的也跳过（灰眸讯息曾把一串 token 当正文） */
const IGNORE_KEY_RE = /(^id$|_id$|^ids$|_ids$|url|link|href|src$|^type$|token|uuid)/i
const TOKEN_LIKE_RE = /^[A-Za-z0-9_-]{10,}$/
/** 只把「字段名」当子项标签；name/title 是内容（书名、卷名、技能名），不能当配置项 */
const LABEL_KEYS = ['key', 'tab_name', 'slot']
const VALUE_KEYS = ['value', 'text', 'rich_text', 'content', 'desc', 'story', 'html', 'dialogue', 'option', 'img', 'icon_url', 'icon']

function labelOf(node) {
  for (const key of LABEL_KEYS) {
    const value = node?.[key]
    if (typeof value === 'string' && value.trim() && !IGNORE_KEYS.has(value.trim())) return value.trim()
  }
  return ''
}

/** 敌人「掉落物品」子项标签（monster_base_info.feedback 的统一标题） */
const DROP_SUBPART = '掉落物品'

/**
 * 把敌人 monster_base_info 组件的 feedback（掉落物）/attr（元素、攻击方式等）
 * 摊平成「<strong>标签</strong> + 值」的 HTML 数组，让「掉落物品」成为面板里
 * 一个子项开关。parts 语义与 collectHtml 一致：显式 false 的子项（含
 * 「掉落物品」）不出 pieces；未配置＝保留。不是该形态的节点返回 null。
 */
function flattenMonsterBaseInfo(node, parts) {
  if (node == null || typeof node !== 'object') return null
  const hasFeedback = Array.isArray(node.feedback) && node.feedback.some(fb => fb && String(fb?.nickname || '').trim())
  const attrList = Array.isArray(node.attr) ? node.attr : null
  if (!hasFeedback && !attrList) {
    // 兼容嵌套一层的数据形态：往里找一层 feedback/attr
    for (const value of Object.values(node)) {
      if (!value || typeof value !== 'object') continue
      const inner = flattenMonsterBaseInfo(value, parts)
      if (inner) return inner
    }
    return null
  }

  /** 每段真实内容一行；小标题（子项开关名）用 {label:xxx} 标记，最后统一转 <strong> */
  const lines = []
  if (hasFeedback && parts?.[DROP_SUBPART] === true) {
    lines.push(`{label:${DROP_SUBPART}}`)
    for (const fb of node.feedback) {
      const name = String(fb?.nickname || '').trim()
      if (!name) continue
      const amount = Number(fb?.amount || 0)
      lines.push(escapeHtml(name) + (amount > 0 ? ` ×${amount}` : ''))
      const img = String(fb?.img || '').trim()
      if (img) lines.push(`<img src="${img}">`)
    }
  }
  if (attrList) {
    for (const item of attrList) {
      if (item && typeof item === 'object' && item.key != null && item.value != null) {
        const keyText = htmlToText(String(item.key)).trim()
        if (!keyText) continue
        // 与其它子项一致：这里被显式关掉就整段跳过（未配置＝保留）
        if (parts && parts[keyText] === false) continue
        const valueText = htmlToText(String(item.value)).replace(/\s*\n\s*/g, '、').trim()
        lines.push(`{label:${escapeHtml(keyText)}}`)
        if (valueText) lines.push(escapeHtml(valueText))
      } else if (typeof item === 'string' && item.trim()) {
        const text = htmlToText(item).trim()
        if (text) lines.push(escapeHtml(text))
      }
    }
  }
  // {label:…} → <p><strong>…</strong></p>，其余行 → <p>…</p>；空图片行原样保留
  return lines.length
    ? lines.map(line => line.startsWith('{label:') ? `<p><strong>${line.slice(7, -1)}</strong></p>` : `<p>${line}</p>`).join('\n')
    : null
}

/** 从摊平的敌人组件 HTML 里提取子项标签（<strong> 内文本） */
function strongLabelsOf(monsterHtml) {
  const labels = []
  for (const m of String(monsterHtml || '').matchAll(/<strong>([^<]+)<\/strong>/g)) {
    const label = htmlToText(m[1]).trim()
    if (label) labels.push(label)
  }
  return labels
}

/** 该节点（含一层嵌套）是否真有 monster feedback 掉落数据——采集子项清单时避免把仅有 attr 的组件误标上「掉落物品」 */
function monsterHasFeedback(node) {
  if (node == null || typeof node !== 'object') return false
  if (Array.isArray(node.feedback) && node.feedback.some(fb => fb && String(fb?.nickname || '').trim())) return true
  for (const value of Object.values(node)) {
    if (value && typeof value === 'object' && monsterHasFeedback(value)) return true
  }
  return false
}

function isImageUrl(text) {
  return /^https?:\/\/.+\.(?:png|jpe?g|gif|webp)(?:[?#]\S*)?$/i.test(String(text || '').trim())
}

/** 把一段 data 展开成富文本 html；parts 里显式为 false 的子项整段丢掉 */
function collectHtml(node, parts, out, seenImages) {
  if (node == null) return
  if (typeof node === 'string') {
    const raw = node.trim()
    if (!raw) return
    if (isImageUrl(raw)) {
      if (!seenImages.has(raw)) {
        seenImages.add(raw)
        out.push(`<img src="${raw}">`)
      }
      return
    }
    if (raw.startsWith('{') || raw.startsWith('[')) {
      try {
        collectHtml(JSON.parse(raw), parts, out, seenImages)
        return
      } catch { /* 当普通文本 */ }
    }
    // token 形态的短串（无空格无中文）不当正文
    if (TOKEN_LIKE_RE.test(raw) && !/[一-龥]/.test(raw)) return
    const cleaned = sanitizeRichHtml(raw)
    if (cleaned.trim()) out.push(cleaned)
    return
  }
  if (Array.isArray(node)) {
    for (const item of node) collectHtml(item, parts, out, seenImages)
    return
  }
  if (typeof node !== 'object') return

  // 敌人 monster_base_info（feedback=掉落物品、attr=元素/攻击方式）：
  // 先尝试专用摊平，摊出内容就直接采用（含「掉落物品」子项的勾选过滤）。
  const monsterHtml = flattenMonsterBaseInfo(node, parts)
  if (monsterHtml) {
    out.push(monsterHtml)
    return
  }

  const label = labelOf(node)
  if (label && parts && parts[label] === false) return // 该子项没勾选：整段过滤

  if (label) out.push(`<p><strong>${label}</strong></p>`)
  let emitted = false
  for (const key of VALUE_KEYS) {
    if (node[key] === undefined) continue
    collectHtml(node[key], parts, out, seenImages)
    emitted = true
  }
  if (!emitted) {
    for (const [key, value] of Object.entries(node)) {
      if (IGNORE_KEYS.has(key) || LABEL_KEYS.includes(key) || IGNORE_KEY_RE.test(key)) continue
      collectHtml(value, parts, out, seenImages)
    }
  }
}

/**
 * 把显式没勾的子项整段删掉（与 collectHtml 的 parts 语义一致：只有 false 才过滤，未配置＝保留）。
 * 返回 undefined 表示这个节点整个被摘掉。
 */
function pruneNodeByParts(node, parts, depth = 0) {
  if (node == null || depth > 6) return node
  if (Array.isArray(node)) {
    const out = []
    for (const item of node) {
      const pruned = pruneNodeByParts(item, parts, depth + 1)
      if (pruned !== undefined) out.push(pruned)
    }
    return out
  }
  if (typeof node === 'string') {
    const raw = node.trim()
    if (raw.startsWith('{') || raw.startsWith('[')) {
      try {
        const pruned = pruneNodeByParts(JSON.parse(raw), parts, depth)
        return pruned === undefined ? undefined : JSON.stringify(pruned)
      } catch { /* 不是 JSON：当普通文本 */ }
    }
    return node
  }
  if (typeof node !== 'object') return node

  const label = labelOf(node)
  if (label && parts[label] === false) return undefined

  const out = {}
  for (const [key, value] of Object.entries(node)) {
    const pruned = pruneNodeByParts(value, parts, depth + 1)
    if (pruned !== undefined) out[key] = pruned
  }
  return out
}

/** 按子项配置裁掉一个组件的数据（只在该模块真被关掉子项时才动数据） */
function pruneComponentByParts(comp, offParts) {
  const parts = Object.fromEntries(offParts.map(name => [name, false]))
  const data = parseComponentData(comp?.data)
  if (data == null || typeof data !== 'object') return comp
  const pruned = pruneNodeByParts(data, parts)
  return { ...comp, data: pruned === undefined ? '' : JSON.stringify(pruned) }
}

/**
 * 按频道配置裁掉未勾选的模块与子项（老分类用；默认全开时等价于原样返回）。
 *
 * 老分类的解析器各自为政，没有 collectHtml 那层「parts 里 false 就整段丢掉」的过滤，
 * 所以子项勾选以前只影响面板显示；这里先把没勾的子项从组件数据里摘掉，再交给各类型解析器。
 */
function filterPageModules(page, entry) {
  const modules = []
  for (const [index, mod] of (page?.modules || []).entries()) {
    const key = moduleKeyOf(mod, index)
    const rule = entry?.modules?.[key]
    if (rule?.enabled === false) continue
    const offParts = Object.entries(rule?.parts || {}).filter(([, on]) => on === false).map(([name]) => name)
    modules.push(offParts.length
      ? { ...mod, components: (mod?.components || []).map(comp => pruneComponentByParts(comp, offParts)) }
      : mod)
  }
  return { ...page, modules }
}

let configCache = { at: 0, value: null }
async function cachedChannelConfig() {
  if (configCache.value && Date.now() - configCache.at < 3000) return configCache.value
  const value = await getChannelConfig()
  configCache = { at: Date.now(), value }
  return value
}

/** 按页面自带 menus 里的频道 id 找到对应频道的勾选并过滤模块 */
export async function filterEntryPageByConfig(page) {
  const ids = new Set((page?.menus || []).map(menu => String(menu?.id || '')))
  if (!ids.size) return page
  try {
    const config = await cachedChannelConfig()
    for (const channel of ALL_CHANNELS) {
      if (!ids.has(String(channel.id))) continue
      const entry = config.channels[channel.key]
      if (!entry) continue
      recordStructure(channel.key, page).catch(() => {})
      return filterPageModules(page, entry)
    }
  } catch {
    /* 配置读不到就原样返回 */
  }
  return page
}

/** 抓详情并按勾选过滤模块（老分类的解析器统一改用它） */
export async function fetchEntryPageFilteredById(id) {
  const page = await fetchEntryPageById(id)
  return filterEntryPageByConfig(page)
}

/** 按配置把一页词条解析成 {richSections, sections} */
export function parseEntryPageByConfig(page, channelKey, entry) {
  const richSections = []
  const seenImages = new Set()
  for (const [index, mod] of (page?.modules || []).entries()) {
    const name = moduleKeyOf(mod, index)
    const label = moduleLabelOf(mod, index)
    const rule = entry?.modules?.[name]
    // 未出现在清单里的模块 = 未配置 = 保留（只有被显式关掉的才过滤）
    if (rule && rule.enabled === false) continue
    const chunks = []
    for (const comp of mod.components || []) {
      collectHtml(parseComponentData(comp?.data), rule?.parts || null, chunks, seenImages)
    }
    const html = chunks.join('\n').trim()
    if (!html) continue
    const text = htmlToText(html).replace(/\n{3,}/g, '\n\n').trim()
    if (!text && !/<img/i.test(html)) continue
    richSections.push({ title: label, html, text })
  }
  const sections = richSections.map(sec => ({ title: sec.title, text: sec.text }))
  const searchText = richSections.map(sec => `【${sec.title}】\n${sec.text || ''}`).join('\n\n').trim()
  return { richSections, sections, searchText }
}

/* ── 模块清单发现 ─────────────────────────────────────────── */

function collectParts(node, parts, depth = 0) {
  if (node == null || depth > 4) return
  if (Array.isArray(node)) {
    for (const item of node) collectParts(item, parts, depth)
    return
  }
  if (typeof node === 'string') {
    const raw = node.trim()
    if (raw.startsWith('{') || raw.startsWith('[')) {
      try {
        collectParts(JSON.parse(raw), parts, depth)
      } catch { /* 忽略 */ }
    }
    return
  }
  if (typeof node !== 'object') return
  const label = labelOf(node)
  if (label) parts.add(label)
  for (const [key, value] of Object.entries(node)) {
    if (key === 'parts' || IGNORE_KEYS.has(key)) continue
    collectParts(value, parts, depth + (LABEL_KEYS.includes(key) ? 0 : 1))
  }
}

/** 抽样若干条目，发现频道下所有模块名与子项名，写回清单并按默认策略补齐配置 */
export async function refreshChannelManifest(key, { samples = 3 } = {}) {
  const channel = channelByKey(key)
  if (!channel) throw new Error(`未注册的频道：${key}`)

  // 图鉴频道：直接用已抓到的全量数据归纳结构（不联网、不抽样）
  {
    const recorded = await loadRecordedStructures(channel.key)
    const stored = recorded.length ? [] : await structuresFromStoredFiles(channel.key)
    const index = await loadExtraIndex(channel.key)
    const items = recorded.length
      ? recorded.map(r => ({ id: r.id, name: r.name, structureSig: r.sig, moduleParts: r.modules }))
      : (stored.length
        ? stored.map(r => ({ id: r.id, name: r.name, structureSig: r.sig, moduleParts: r.modules }))
        : (index.items || []).filter(it => it.structureSig))
    if (items.length) {
      const groups = representativeGroups(items, { nameBased: !recorded.length && stored.length > 0 })
        .map(g => ({ ...g, modules: (g.modules || []).map(m => ({ ...m, images: 0 })) }))
      const manifest = await loadModuleManifest()
      const prev = manifest.channels?.[key] || {}
      const prevModules = new Map((prev.modules || []).map(m => [m.key || m.name, m]))
      for (const group of groups) {
        for (const mod of group.modules) {
          const old = prevModules.get(mod.key)
          if (!old) prevModules.set(mod.key, { key: mod.key, name: mod.name, parts: mod.parts, images: 0 })
          else if ((mod.parts || []).length > (old.parts || []).length) old.parts = mod.parts
        }
      }
      // 子项按「全量记录」归纳，而不是只看结构代表组的代表条目：代表条目只有它自己那几个字段，
      // 别人身上存在的子项（例：背包「相关信息」的 角色突破／炼金合成）就会在面板里长期缺席。
      for (const row of recorded) {
        for (const mod of row.modules || []) {
          const modKey = mod.key || mod.name
          if (!modKey) continue
          const old = prevModules.get(modKey)
          if (!old) {
            prevModules.set(modKey, { key: modKey, name: mod.name || modKey, parts: mod.parts || [], images: 0 })
            continue
          }
          const merged = new Set([...(old.parts || []), ...(mod.parts || [])])
          if (merged.size > (old.parts || []).length) old.parts = [...merged]
        }
      }
      const modules = [...prevModules.values()]
      manifest.channels = { ...(manifest.channels || {}), [key]: { ...prev, sampledAt: Date.now(), legacy: false, mapId: prev.mapId || '', modules, groups, structureBased: true } }
      await fs.mkdir(cacheRoot, { recursive: true })
      await fs.writeFile(MODULE_MANIFEST_FILE, JSON.stringify(manifest, null, 2), 'utf8')

      // 新出现的模块按默认策略补勾选
      const config = await loadChannelConfig()
      const current = config.channels[key] || {}
      const defaults = defaultModuleMap(channel, modules, groups)
      const merged = { enabled: current.enabled === undefined ? true : Boolean(current.enabled), modules: { ...defaults } }
      for (const [name, value] of Object.entries(current.modules || {})) {
        if (!merged.modules[name]) continue
        merged.modules[name] = { enabled: Boolean(value.enabled), name: value.name || merged.modules[name].name, parts: normalizePartMap(null, Object.keys(merged.modules[name].parts || {}), value.parts) }
      }
      config.channels[key] = merged
      await saveChannelConfig(config)
      return { channel, modules, groups: groups.length, fromIndex: true }
    }
  }
  const list = (await fetchSelectorPage({ channelId: channel.id, page: 1, pageSize: samples, label: `${channel.name}模块清单` }))?.data?.list || []
  const groups = []
  const index = new Map()
  for (const item of list.slice(0, samples)) {
    const id = String(item.id || '').trim()
    if (!id) continue
    let page = null
    try {
      page = await fetchEntryPageById(id)
    } catch {
      continue
    }
    const group = { sampleId: id, sampleName: String(item.title || item.name || ''), sig: structureSignature(page), modules: [] }
    for (const [mIndex, mod] of (page?.modules || []).entries()) {
      const name = moduleKeyOf(mod, mIndex)
      const label = moduleLabelOf(mod, mIndex)
      let entry = index.get(name)
      if (!entry) {
        entry = { key: name, name: label, parts: [], images: 0 }
        index.set(name, entry)
      }
      // 每个清单列自己的结构（同名模块只共用配置键，不再共用条目对象）
      if (!group.modules.some(m => m.key === entry.key)) group.modules.push({ key: entry.key, name: entry.name })
      const parts = new Set(entry.parts)
      let images = entry.images
      for (const comp of mod.components || []) {
        const data = parseComponentData(comp?.data)
        // 与 fetchExtraChannel 的 moduleParts 同款：敌人组件先走专用摊平
        const monsterHtml = flattenMonsterBaseInfo(data, null)
        if (monsterHtml) {
          if (monsterHasFeedback(parseComponentData(comp?.data))) parts.add(DROP_SUBPART)
          for (const label of strongLabelsOf(monsterHtml)) {
            if (label !== DROP_SUBPART) parts.add(label)
          }
        } else {
          collectParts(data, parts)
        }
        const html = []
        collectHtml(data, null, html, new Set())
        images += (html.join('').match(/<img/gi) || []).length
      }
      entry.parts = [...parts]
      entry.images = images
    }
    if (group.modules.length && !groups.some(g => g.sig === group.sig)) groups.push(group)
  }
  const keptGroups = absorbSubsets(groups)
  const modules = keptGroups.flatMap(g => g.modules).filter((entry, i, arr) => arr.indexOf(entry) === i)

  let mapId = ''
  try {
    const first = list[0] ? await fetchEntryPageById(String(list[0].id)) : null
    mapId = mapIdFromPage(first, channel.id)
  } catch {
    mapId = ''
  }

  const manifest = await loadModuleManifest()
  manifest.channels = { ...(manifest.channels || {}), [key]: { sampledAt: Date.now(), legacy: Boolean(channel.legacy), mapId, sampleIds: list.slice(0, samples).map(i => String(i.id)), sampleNames: list.slice(0, samples).map(i => String(i.title || i.name || '')), modules, groups: keptGroups } }
  await fs.mkdir(cacheRoot, { recursive: true })
  await fs.writeFile(MODULE_MANIFEST_FILE, JSON.stringify(manifest, null, 2), 'utf8')

  // 按默认策略补齐已有配置（新模块：默认频道「只勾第一个」/ 排除表频道按排除表）
  const config = await loadChannelConfig()
  const current = config.channels[key] || {}
  const defaults = defaultModuleMap(channel, modules, groups)
  const merged = { enabled: current.enabled === undefined ? true : Boolean(current.enabled), modules: { ...defaults } }
  for (const [name, value] of Object.entries(current.modules || {})) {
    if (!merged.modules[name]) continue
    merged.modules[name] = {
      enabled: Boolean(value.enabled),
      name: value.name || merged.modules[name].name,
      parts: normalizePartMap(null, Object.keys(merged.modules[name].parts || {}), value.parts)
    }
  }
  config.channels[key] = merged
  await saveChannelConfig(config)
  return { channel, modules }
}

/* ── 拉取与存储 ───────────────────────────────────────────── */

function buildExtraFileName(name, id) {
  return `${slugify(name)}__${id}.json`
}

function normalizeKeyword(value) {
  return String(value || '').replace(/[「」『』“”"'’‘《》()（）\s]/g, '').toLowerCase()
}

async function cleanupOrphans(key, keepFiles) {
  const root = extraRoot(key)
  let files = []
  try {
    files = await fs.readdir(root)
  } catch {
    return 0
  }
  let removed = 0
  for (const file of files) {
    if (!file.endsWith('.json')) continue
    if (file === 'index.json' || keepFiles.has(file)) continue
    try {
      await fs.unlink(path.join(root, file))
      removed += 1
    } catch { /* 忽略 */ }
  }
  return removed
}

/**
 * 抓取/更新一个扩展频道（按配置：未启用的频道直接跳过；配置指纹变化则重拉）
 */
export async function fetchExtraChannel(key, { onProgress, onError, deepCompare = false, dryRun = false } = {}) {
  const channel = extraChannelByKey(key)
  if (!channel) throw new Error(`未注册的扩展频道：${key}`)
  const config = await getChannelConfig()
  const entry = config.channels[key]
  if (!entry?.enabled) return { key, label: channel.name, total: 0, updated: 0, skipped: true }
  const cfgHash = configHash(entry)

  const root = extraRoot(key)
  await fs.mkdir(root, { recursive: true })
  const oldIndex = await readJson(extraIndexFile(key), { items: [] })
  const oldMap = new Map((oldIndex.items || []).map(item => [String(item.id || ''), item]))

  const list = []
  for (let page = 1; page <= 100; page++) {
    const j = await fetchSelectorPage({ channelId: channel.id, page, pageSize: 100, label: `${channel.name}列表第 ${page} 页` })
    const items = j?.data?.list || []
    if (!items.length) break
    list.push(...items)
  }

  const total = list.length
  let done = 0
  let updated = 0
  let failed = 0
  let skipped = 0
  const items = []
  const keepFiles = new Set(['index.json'])

  for (const it of list) {
    const id = String(it.id || '').trim()
    if (!id) continue
    const name = String(it.title || it.name || '').trim() || `未命名-${id}`
    const fileName = buildExtraFileName(name, id)
    const file = path.join(root, fileName)
    const prev = oldMap.get(id)
    const prevFile = prev?.file ? path.join(root, prev.file) : ''
    const reusable = !deepCompare &&
      hasUsableMeta(prev, prevFile) &&
      Number(prev.extraSchemaVersion || 0) === EXTRA_SCHEMA_VERSION &&
      prev.cfgHash === cfgHash &&
      selectorSigMatches(prev.selectorSig, it)
    if (reusable) {
      if (prev.file !== fileName && prevFile && fss.existsSync(prevFile)) await fs.rename(prevFile, file)
      keepFiles.add(fileName)
      items.push({ ...prev, id, name, file: fileName, alias: [normalizeKeyword(name)], cfgHash, extraSchemaVersion: EXTRA_SCHEMA_VERSION })
      done += 1
      continue
    }
    try {
      const page = await fetchEntryPageById(id)
      if (!page) throw new Error(`未拿到词条详情（${id}）`)
      const moduleParts = (page.modules || []).map((mod, index) => {
        const parts = new Set()
        for (const comp of mod.components || []) {
          // 先走敌人组件的专用摊平：feedback→「掉落物品」、attr key→子项名
          const monsterHtml = flattenMonsterBaseInfo(parseComponentData(comp?.data), null)
          if (monsterHtml) {
            if (monsterHasFeedback(parseComponentData(comp?.data))) parts.add(DROP_SUBPART)
            for (const label of strongLabelsOf(monsterHtml)) {
              if (label !== DROP_SUBPART) parts.add(label)
            }
            continue
          }
          collectParts(parseComponentData(comp?.data), parts)
        }
        return { key: moduleKeyOf(mod, index), name: moduleLabelOf(mod, index), parts: [...parts] }
      })
      const parsed = parseEntryPageByConfig(page, key, entry)
      if (!parsed.richSections.length) {
        // 按当前勾选确实没内容：算跳过，不算失败；但**必须留在索引里**——
        // 否则这类条目会被孤儿清理删掉、条目数也不对，等用户勾上对应模块就再也回不来了。
        skipped += 1
        if (!dryRun) {
          keepFiles.add(fileName)
          items.push({
            id,
            name,
            file: fileName,
            alias: [normalizeKeyword(name)],
            skipped: true,
            structureSig: structureSignature(page),
            moduleKeys: (page.modules || []).map((mod, index) => moduleKeyOf(mod, index)),
            selectorSig: selectorSignature(it),
            cfgHash,
            extraSchemaVersion: EXTRA_SCHEMA_VERSION
          })
        }
        done += 1
        continue
      }
      if (!dryRun) {
        const data = {
          id,
          name,
          channel: key,
          channelName: channel.name,
          url: contentPageUrl(id),
          cfgHash,
          extraSchemaVersion: EXTRA_SCHEMA_VERSION,
          updatedAt: Date.now(),
          structureSig: structureSignature(page),
          richSections: parsed.richSections,
          sections: parsed.sections,
          searchText: parsed.searchText
        }
        await fs.writeFile(file, JSON.stringify(data, null, 2), 'utf8')
      }
      keepFiles.add(fileName)
      items.push({
        id,
        name,
        file: fileName,
        alias: [normalizeKeyword(name)],
        sectionCount: parsed.sections.length,
        selectorSig: selectorSignature(it),
        cfgHash,
        extraSchemaVersion: EXTRA_SCHEMA_VERSION,
        structureSig: structureSignature(page),
        moduleKeys: (page.modules || []).map((mod, index) => moduleKeyOf(mod, index)),
        moduleParts
      })
      updated += 1
    } catch (error) {
      failed += 1
      await emitProgress(onError, { type: key, done: done + 1, total, name, error })
      // 抓取失败也不能把条目从索引里踢掉：有旧的就留旧的，没有就占位，下次更新重试
      if (!dryRun) {
        keepFiles.add(fileName)
        items.push(prev
          ? { ...prev, id, name, file: fileName, alias: [normalizeKeyword(name)], cfgHash, extraSchemaVersion: EXTRA_SCHEMA_VERSION }
          : { id, name, file: fileName, alias: [normalizeKeyword(name)], failed: true, selectorSig: selectorSignature(it), cfgHash, extraSchemaVersion: EXTRA_SCHEMA_VERSION })
      }
    }
    done += 1
    if (total && (done % 25 === 0 || done === total)) await emitProgress(onProgress, { type: key, done, total })
  }

  items.sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh-Hans-CN'))
  const removed = dryRun ? 0 : await cleanupOrphans(key, keepFiles)
  if (!dryRun) await fs.writeFile(extraIndexFile(key), JSON.stringify({ items, updatedAt: Date.now(), cfgHash }, null, 2), 'utf8')

  // 全量抓完后按「结构不同」归纳代表清单（抽样可能恰好没碰到某种结构）
  let groups = 0
  if (!dryRun) {
    const seen = new Map()
    for (const it of items) {
      const sig = it.structureSig || ''
      if (!sig || seen.has(sig)) continue
      seen.set(sig, { sampleId: it.id, sampleName: it.name, modules: (it.moduleKeys || []).map(k => ({ key: k, name: k })) })
    }
    if (seen.size) {
      const manifest = await loadModuleManifest()
      const prev = manifest.channels?.[key] || {}
      const prevModules = new Map((prev.modules || []).map(m => [m.key || m.name, m]))
      for (const group of seen.values()) for (const mod of group.modules) if (!prevModules.has(mod.key)) prevModules.set(mod.key, { key: mod.key, name: mod.name, parts: [], images: 0 })
      const structureGroups = absorbSubsets([...seen.values()])
      manifest.channels = { ...(manifest.channels || {}), [key]: { ...prev, sampledAt: Date.now(), legacy: Boolean(channel.legacy), mapId: prev.mapId || '', modules: [...prevModules.values()], groups: structureGroups, structureBased: true } }
      await fs.mkdir(cacheRoot, { recursive: true })
      await fs.writeFile(MODULE_MANIFEST_FILE, JSON.stringify(manifest, null, 2), 'utf8')
      groups = structureGroups.length
    }
  }
  return { key, label: channel.name, total, updated, failed, skipped, removed, groups }
}

/** 一次更新所有已启用的扩展频道 */
export async function fetchAllExtraChannels(reporter = {}) {
  const results = []
  for (const channel of EXTRA_CHANNELS) {
    try {
      results.push(await fetchExtraChannel(channel.key, reporter))
    } catch (error) {
      await emitProgress(reporter.onError, { type: channel.key, done: 1, total: 1, name: channel.name, error })
      results.push({ key: channel.key, label: channel.name, total: 0, updated: 0, failed: 1 })
    }
  }
  return results
}

/* ── 读取与检索 ───────────────────────────────────────────── */

export async function loadExtraIndex(key) {
  return readJson(extraIndexFile(key), { items: [] })
}

export async function loadExtraItem(key, id) {
  const index = await loadExtraIndex(key)
  const meta = (index.items || []).find(item => String(item.id) === String(id))
  if (!meta?.file) return null
  return readJson(path.join(extraRoot(key), meta.file), null)
}

export async function findExtraItemByName(key, keyword) {
  const index = await loadExtraIndex(key)
  const target = normalizeKeyword(keyword)
  if (!target) return null
  const exact = []
  const partial = []
  for (const item of index.items || []) {
    const name = normalizeKeyword(item.name)
    if (name === target) exact.push(item)
    else if (name.includes(target)) partial.push(item)
  }
  if (exact.length) return exact.length === 1 ? { item: exact[0] } : { ambiguous: exact.slice(0, 15) }
  partial.sort((a, b) => String(a.name).length - String(b.name).length)
  if (!partial.length) return null
  const shortest = String(partial[0].name).length
  const best = partial.filter(item => String(item.name).length === shortest)
  return best.length === 1 ? { item: best[0] } : { ambiguous: partial.slice(0, 15) }
}

export async function searchExtraIndex(key, keyword, limit = 30) {
  const index = await loadExtraIndex(key)
  const target = normalizeKeyword(keyword)
  if (!target) return []
  const hits = []
  for (const item of index.items || []) {
    if (normalizeKeyword(item.name).includes(target)) hits.push(item)
    if (hits.length >= limit) break
  }
  return hits
}

/** 在某个扩展频道里全文检索：标题命中优先，其次读条目的 searchText */
export async function searchExtraItems(key, keyword, limit = 200) {
  const index = await loadExtraIndex(key)
  const target = normalizeKeyword(keyword)
  if (!target) return []
  const items = index.items || []
  const hits = []
  const batch = 20
  for (let start = 0; start < items.length && hits.length < limit; start += batch) {
    const chunk = items.slice(start, start + batch)
    const rows = await Promise.all(chunk.map(async item => {
      if (normalizeKeyword(item.name).includes(target)) return { item, snippet: '' }
      const data = await readJson(path.join(extraRoot(key), item.file || ''), null)
      const text = String(data?.searchText || '')
      if (!normalizeKeyword(text).includes(target)) return null
      return { item, snippet: makeSnippet(text, keyword) }
    }))
    for (const row of rows) {
      if (!row) continue
      hits.push(row)
      if (hits.length >= limit) break
    }
  }
  return hits
}

/** 频道页链接（map 段优先用清单里探测到的 parent_id，其次注册表里的 mapId） */
export async function channelWikiUrl(key) {
  const channel = channelByKey(key)
  if (!channel) return ''
  const manifest = await loadModuleManifest()
  const mapId = manifest?.channels?.[key]?.mapId || channel.mapId || ''
  return `https://baike.mihoyo.com/ys/obc/channel/map/${mapId || 1}/${channel.id}?bbs_presentation_style=no_header&visit_device=pc`
}

/** 只读的频道总览（给 webui 与帮助用） */
export async function extraChannelStatus() {
  const [config, manifest] = await Promise.all([getChannelConfig(), loadModuleManifest()])
  const out = []
  for (const channel of ALL_CHANNELS) {
    let itemCount = 0
    if (channel.legacy) {
      try {
        itemCount = (await fs.readdir(channel.root)).filter(file => file.endsWith('.json') && file !== 'index.json' && !file.startsWith('_')).length
        if (channel.key === 'book') {
          itemCount = (await fs.readdir(channel.root)).filter(file => file.endsWith('.txt')).length
        }
      } catch {
        itemCount = 0
      }
    } else {
      itemCount = ((await loadExtraIndex(channel.key)).items || []).length
    }
    out.push({
      key: channel.key,
      id: channel.id,
      name: channel.name,
      legacy: Boolean(channel.legacy),
      hidden: Boolean(channel.hidden),
      aliases: channel.aliases || [],
      wikiUrl: await channelWikiUrl(channel.key),
      enabled: Boolean(config.channels[channel.key]?.enabled),
      itemCount,
      modules: manifest?.channels?.[channel.key]?.modules || [],
      sampleNames: manifest?.channels?.[channel.key]?.sampleNames || [],
      sampleIds: manifest?.channels?.[channel.key]?.sampleIds || [],
      groups: manifest?.channels?.[channel.key]?.groups || [],
      config: config.channels[channel.key] || null
    })
  }
  return out
}
