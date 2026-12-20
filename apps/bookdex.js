import fs from 'node:fs/promises'
import fss from 'node:fs'
import path from 'node:path'
import {
    pluginDir,
    pluginFolder,
    cacheRoot,
    sessionCacheFile,
    booksRoot,
    storyRoot,
    relicRoot,
    weaponRoot,
    voiceRoot,
    anecdoteRoot,
    cardRoot,
    TEXT_PAGE_CHARS,
    TEXT_FORWARD_BATCH_SIZE,
    slugify,
    ensureDirs,
    loadIndex,
    clearPluginData,
    loadStoryIndex,
    loadRelicIndex,
    loadWeaponIndex,
    loadVoiceIndex,
    loadPlotIndex,
    loadMapIndex,
    loadAnecdoteIndex,
    loadCardIndex,
    loadBackpackIndex
} from '../lib/bookdex/base.js'
import {
    rebuildBooksFromInbox,
    renderTextAsImages,
    renderRichItemImages,
    renderPlotRichImages,
    pickDefaultVoiceTab,
    renderRoleStoryText,
    renderVoiceListText,
    renderVoiceEntryText,
    renderPlotText,
    renderMapText,
    renderAnecdoteText,
    renderCardText,
    renderBackpackText,
    sendVoiceRecord,
    renderRelicText,
    renderWeaponText,
    normalizeRoleName,
    resolvePlotFile,
    resolveMapFile,
    resolveAnecdoteFile,
    resolveCardFile,
    resolveBackpackFile,
    fetchBooksFromWiki,
    updateOneBookByName,
    fetchRoleStoryAll,
    updateOneRoleStoryByName,
    fetchVoiceAll,
    updateOneVoiceByName,
    fetchPlotAll,
    updateOnePlotByName,
    fetchMapAll,
    fetchAnecdoteAll,
    fetchCardAll,
    fetchBackpackAll,
    updateOneMapByName,
    updateOneAnecdoteByName,
    updateOneCardByName,
    updateOneBackpackByName,
    fetchRelicAll,
    updateOneRelicByName,
    fetchWeaponAll,
    updateOneWeaponByName,
    makeSnippet,
    runBookDexTextSearch,
    chunkLines,
    splitTextPages,
    splitLeadingTitle,
    renderBookTextWithDescription
} from '../lib/bookdex/core.js'
import { formatFetchError } from '../lib/bookdex/core/crypto-api.js'
import { buildInlineNodes, hasInlineImages } from '../lib/bookdex/core/render-media.js'
import {
    EXTRA_CHANNELS,
    channelWikiUrl,
    extraChannelByName,
    fetchExtraChannel,
    fetchAllExtraChannels,
    loadExtraIndex,
    loadExtraItem,
    findExtraItemByName,
    searchExtraIndex,
    searchExtraItems,
    extraChannelStatus
} from '../lib/bookdex/core/extra-channels.js'
import { searchBwiki, formatBwikiError } from '../lib/bookdex/core/bwiki.js'
import { startBookDexWebUi, getBookDexWebUiInfo } from '../lib/bookdex/webui.js'
import { shouldRunBookDexAutoUpdate, loadBookDexWebConfig, consumeCustomAutoRun, FORCE_MODULE_KEYS, AUTO_UPDATE_HOUR_GMT8 } from '../lib/bookdex/webui-config.js'

// 扩展频道（图鉴类）的名字与别名，用于生成指令正则（长的在前，避免短名抢先）
const EXTRA_NAME_PATTERN = [...new Set(EXTRA_CHANNELS.flatMap(ch => [ch.name, ...(ch.aliases || [])]))]
    .sort((a, b) => b.length - a.length)
    .map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')

// 分类表：#<分类>强制更新 与 #<条目名><分类>强制更新 都按它分发。
// aliases 里放用户可能敲的分类写法（长写法放前面，单项指令按最长别名切分条目名）。
// 强制核对 = 逐条读取米游社详情后与本地比对，能发现列表签名不变但正文变化的情况。
const FORCE_UPDATE_TARGETS = [
    {
        key: 'book',
        label: '书籍',
        aliases: ['书籍'],
        help: '#书籍帮助',
        run: reporter => fetchBooksFromWiki({ ...reporter, deepCompare: true }),
        updateOne: updateOneBookByName
    },
    {
        key: 'role',
        label: '角色故事',
        aliases: ['角色故事'],
        help: '#角色故事帮助',
        run: reporter => fetchRoleStoryAll({ ...reporter, deepCompare: true }),
        updateOne: updateOneRoleStoryByName
    },
    {
        key: 'relic',
        label: '圣遗物故事',
        aliases: ['圣遗物故事', '圣遗物'],
        help: '#圣遗物帮助',
        run: reporter => fetchRelicAll({ ...reporter, deepCompare: true }),
        updateOne: updateOneRelicByName
    },
    {
        key: 'weapon',
        label: '武器故事',
        aliases: ['武器故事', '武器'],
        help: '#武器帮助',
        run: reporter => fetchWeaponAll({ ...reporter, deepCompare: true }),
        updateOne: updateOneWeaponByName
    },
    {
        key: 'voice',
        label: '角色语音',
        aliases: ['角色语音', '语音'],
        help: '#语音帮助',
        run: reporter => fetchVoiceAll({ ...reporter, deepCompare: true }),
        updateOne: updateOneVoiceByName
    },
    {
        key: 'plot',
        label: '剧情文本',
        aliases: ['剧情文本', '剧情'],
        help: '#剧情帮助',
        run: reporter => fetchPlotAll({ ...reporter, deepCompare: true }),
        updateOne: updateOnePlotByName
    },
    {
        key: 'map',
        label: '地图文本',
        aliases: ['地图文本'],
        help: '#地图文本帮助',
        run: reporter => fetchMapAll({ ...reporter, deepCompare: true }),
        updateOne: updateOneMapByName
    },
    {
        key: 'anecdote',
        label: '角色逸闻',
        aliases: ['角色逸闻'],
        help: '#角色逸闻帮助',
        run: reporter => fetchAnecdoteAll({ ...reporter, deepCompare: true }),
        updateOne: updateOneAnecdoteByName
    },
    {
        key: 'card',
        label: '月谕圣牌',
        aliases: ['月谕圣牌'],
        help: '#月谕圣牌帮助',
        run: reporter => fetchCardAll({ ...reporter, deepCompare: true }),
        updateOne: updateOneCardByName
    },
    {
        key: 'backpack',
        label: '背包',
        aliases: ['背包'],
        help: '#背包帮助',
        run: reporter => fetchBackpackAll({ ...reporter, deepCompare: true }),
        updateOne: updateOneBackpackByName
    }
]

// 强制更新指令里允许出现的分类写法（正则片段，长写法在前避免被短的抢先）
const FORCE_UPDATE_NAME_PATTERN = [...new Set(FORCE_UPDATE_TARGETS.flatMap(item => item.aliases))].join('|')

const helpSessionCache = new Map()
let helpSessionCacheLoaded = false

function loadHelpSessionCache() {
    if (helpSessionCacheLoaded) return
    helpSessionCacheLoaded = true
    try {
        if (fss.existsSync(sessionCacheFile) === false) return
        const raw = fss.readFileSync(sessionCacheFile, 'utf8')
        const parsed = JSON.parse(raw)
        for (const [key, value] of Object.entries(parsed || {})) {
            const sessions = Array.isArray(value) ? value : value ? [value] : []
            helpSessionCache.set(key, sessions.filter(Boolean))
        }
    } catch { }
}

function persistHelpSessionCache() {
    try {
        fss.mkdirSync(cacheRoot, { recursive: true })
        const data = Object.fromEntries(helpSessionCache)
        fss.writeFileSync(sessionCacheFile, JSON.stringify(data, null, 2), 'utf8')
    } catch { }
}

function isValidTrackedSession(session) {
    return Boolean(session && typeof session === 'object' && session.type)
}

function isReplyError(res) {
    return Boolean(res && typeof res === 'object' && Array.isArray(res.error) && res.error.length)
}

function makeReplyError(res, label = 'reply failed') {
    const msg = res?.error?.[0]?.message || res?.error?.[0]?.wording || label
    return new Error(msg)
}

export class BookDex extends plugin {
    constructor() {
        super({
            name: '书籍角色文本图鉴（bookdex-plugin）',
            dsc: '书籍、角色故事、剧情、地图文本、角色逸闻、月谕圣牌、圣遗物故事与武器文本检索',
            event: 'message',
            priority: 5000,
            rule: [
                {
                    reg: '^#(书角图鉴帮助|书籍图鉴帮助|bookdex帮助)$',
                    fnc: 'totalHelp'
                },
                {
                    reg: '^#书籍帮助\\d*$',
                    fnc: 'bookHelp'
                },
                {
                    reg: '^#书籍导入$',
                    fnc: 'importBooks',
                    permission: 'master'
                },
                {
                    reg: '^#书籍更新$',
                    fnc: 'updateBooksFromWiki',
                    permission: 'master'
                },
                {
                    reg: '^#(统一更新|书籍图鉴更新)$',
                    fnc: 'updateAllTextsCommand',
                    permission: 'master'
                },
                {
                    reg: '^#书籍图鉴网页$',
                    fnc: 'showWebUi',
                    permission: 'master'
                },
                {
                    reg: '^#角色故事更新$',
                    fnc: 'updateRoleStories',
                    permission: 'master'
                },
                {
                    reg: '^#(?:角色语音|语音)更新$',
                    fnc: 'updateVoices',
                    permission: 'master'
                },
                {
                    reg: '^#(?:剧情文本|剧情)更新$',
                    fnc: 'updatePlots',
                    permission: 'master'
                },
                {
                    reg: '^#地图文本更新$',
                    fnc: 'updateMaps',
                    permission: 'master'
                },
                {
                    reg: '^#角色逸闻更新$',
                    fnc: 'updateAnecdotes',
                    permission: 'master'
                },
                {
                    reg: '^#月谕圣牌更新$',
                    fnc: 'updateCards',
                    permission: 'master'
                },
                {
                    reg: '^#背包更新$',
                    fnc: 'updateBackpacks',
                    permission: 'master'
                },
                {
                    // 这两个长写法必须排在下面 `#.+故事更新` 这类单项正则之前，
                    // 否则 #武器故事更新 / #圣遗物故事更新 会被当成「单项角色故事更新」
                    reg: '^#圣遗物故事更新$',
                    fnc: 'updateRelics',
                    permission: 'master'
                },
                {
                    reg: '^#武器故事更新$',
                    fnc: 'updateWeapons',
                    permission: 'master'
                },
                {
                    reg: '^#.+书籍更新$',
                    fnc: 'updateOneBook',
                    permission: 'master'
                },
                {
                    reg: '^#.+(?:角色语音|语音)更新$',
                    fnc: 'updateOneVoice',
                    permission: 'master'
                },
                {
                    reg: '^#.+(?:剧情文本|剧情)更新$',
                    fnc: 'updateOnePlot',
                    permission: 'master'
                },
                {
                    reg: '^#.+地图文本更新$',
                    fnc: 'updateOneMap',
                    permission: 'master'
                },
                {
                    reg: '^#.+角色逸闻更新$',
                    fnc: 'updateOneAnecdote',
                    permission: 'master'
                },
                {
                    reg: '^#.+月谕圣牌更新$',
                    fnc: 'updateOneCard',
                    permission: 'master'
                },
                {
                    reg: '^#.+背包更新$',
                    fnc: 'updateOneBackpack',
                    permission: 'master'
                },
                {
                    reg: '^#.+(?:圣遗物故事|圣遗物)更新$',
                    fnc: 'updateOneRelic',
                    permission: 'master'
                },
                {
                    reg: '^#.+(?:武器故事|武器)更新$',
                    fnc: 'updateOneWeapon',
                    permission: 'master'
                },
                {
                    // 角色故事的单项正则最宽（`#.+故事更新` 会先吃掉「XX武器故事更新」），必须排在武器/圣遗物之后
                    reg: '^#.+故事更新$',
                    fnc: 'updateOneRoleStory',
                    permission: 'master'
                },
                {
                    // 分类级强制核对：#<分类>强制更新（分类名的长短写法都认）
                    reg: `^#(?:${FORCE_UPDATE_NAME_PATTERN})强制更新$`,
                    fnc: 'forceUpdateCategory',
                    permission: 'master'
                },
                {
                    // 单项级强制核对：#<条目名><分类>强制更新；单项更新本身就是重新拉取该条目
                    reg: `^#.+(?:${FORCE_UPDATE_NAME_PATTERN})强制更新$`,
                    fnc: 'forceUpdateOne',
                    permission: 'master'
                },
                {
                    reg: '^#角色故事帮助$',
                    fnc: 'roleStoryHelp'
                },
                {
                    reg: '^#语音帮助$',
                    fnc: 'voiceHelp'
                },
                {
                    reg: '^#剧情帮助$',
                    fnc: 'plotHelp'
                },
                {
                    reg: '^#地图文本帮助$',
                    fnc: 'mapHelp'
                },
                {
                    reg: '^#角色逸闻帮助$',
                    fnc: 'anecdoteHelp'
                },
                {
                    reg: '^#月谕圣牌帮助$',
                    fnc: 'cardHelp'
                },
                {
                    reg: '^#背包帮助$',
                    fnc: 'backpackHelp'
                },
                {
                    reg: '^#.+语音(?:文本|图片)?$',
                    fnc: 'voiceRead'
                },
                {
                    reg: '^#.+剧情(?:文本|图片)?$',
                    fnc: 'plotRead'
                },
                {
                    reg: '^#.+地图文本(?:文本|图片)?$',
                    fnc: 'mapRead'
                },
                {
                    reg: '^#.+角色逸闻(?:文本|图片)?$',
                    fnc: 'anecdoteRead'
                },
                {
                    reg: '^#.+月谕圣牌(?:文本|图片)?$',
                    fnc: 'cardRead'
                },
                {
                    reg: '^#.+背包(?:文本|图片)?$',
                    fnc: 'backpackRead'
                },
                {
                    reg: '^#圣遗物更新$',
                    fnc: 'updateRelics',
                    permission: 'master'
                },
                {
                    reg: '^#(?:圣遗物故事|圣遗物)帮助$',
                    fnc: 'relicHelp'
                },
                {
                    reg: '^#.+(?:圣遗物故事|圣遗物)(?:文本|图片)?$',
                    fnc: 'relicRead'
                },
                {
                    reg: '^#武器更新$',
                    fnc: 'updateWeapons',
                    permission: 'master'
                },
                {
                    reg: '^#武器帮助$',
                    fnc: 'weaponHelp'
                },
                {
                    reg: '^#.+武器故事(?:文本|图片)?$',
                    fnc: 'weaponRead'
                },
                {
                    // 角色故事读取同样最宽，排在武器/圣遗物之后
                    reg: '^#.+故事(详情)?(?:文本|图片)?$',
                    fnc: 'roleStoryRead'
                },
                {
                    reg: '^#(书籍搜索|搜书).*$',
                    fnc: 'searchBooks'
                },
                {
                    reg: '^#角色故事搜索\s*.+$',
                    fnc: 'searchRoleStories'
                },
                {
                    reg: '^#(?:圣遗物故事|圣遗物)搜索\s*.+$',
                    fnc: 'searchRelics'
                },
                {
                    reg: '^#武器搜索\s*.+$',
                    fnc: 'searchWeapons'
                },
                {
                    reg: '^#语音搜索\s*.+$',
                    fnc: 'searchVoices'
                },
                {
                    reg: '^#剧情搜索\s*.+$',
                    fnc: 'searchPlots'
                },
                {
                    reg: '^#地图文本搜索\\s*.+$',
                    fnc: 'searchMaps'
                },
                {
                    reg: '^#角色逸闻搜索\\s*.+$',
                    fnc: 'searchAnecdotes'
                },
                {
                    reg: '^#月谕圣牌搜索\\s*.+$',
                    fnc: 'searchCards'
                },
                {
                    reg: '^#背包搜索\\s*.+$',
                    fnc: 'searchBackpacks'
                },
                {
                    reg: '^#搜索\s*.+$',
                    fnc: 'searchAll'
                },
                {
                    reg: '^[#＃]?[0-9０-９]{1,4}\\s*(文本|图片|语音)?$',
                    fnc: 'pickByIndex'
                },
                {
                    reg: '^#重置更新$',
                    fnc: 'resetAndUpdate',
                    permission: 'master'
                },
                {
                    reg: '^#(文本图鉴帮助|频道帮助|图鉴帮助)$',
                    fnc: 'extraChannelHelp'
                },
                {
                    reg: `^#(${EXTRA_NAME_PATTERN})帮助\\d*$`,
                    fnc: 'extraChannelList'
                },
                {
                    reg: `^#(${EXTRA_NAME_PATTERN})搜索\\s*(.+)$`,
                    fnc: 'extraChannelSearch'
                },
                {
                    reg: `^#(${EXTRA_NAME_PATTERN})强制更新$`,
                    fnc: 'forceUpdateExtraChannel',
                    permission: 'master'
                },
                {
                    reg: `^#(${EXTRA_NAME_PATTERN})更新$`,
                    fnc: 'updateExtraChannel',
                    permission: 'master'
                },
                {
                    reg: '^#(文本图鉴更新|频道更新|图鉴更新)$',
                    fnc: 'updateAllExtraChannels',
                    permission: 'master'
                },
                {
                    reg: '^#([^\\s#].+)$',
                    fnc: 'pickByTitle'
                },
                {
                    reg: `^#(${EXTRA_NAME_PATTERN})\\s*(.+)$`,
                    fnc: 'extraChannelLookup'
                },
            ]
        })
    }

    init() {
        startBookDexWebUi({ logger }).catch(err => logger.error('[bookdex.webui.start]', err))
        this.task = [
            {
                name: '文本库每日自动更新',
                cron: `0 0 ${AUTO_UPDATE_HOUR_GMT8} * * ?`,
                fnc: this.autoUpdateTick.bind(this)
            }
        ]
    }

    getNowGmt8() {
        const now = Date.now()
        return new Date(now + 8 * 3600 * 1000)
    }

    async showWebUi() {
        const info = getBookDexWebUiInfo() || await startBookDexWebUi({ logger })
        if (!info) return this.reply('原神文本助手网页未启用。')
        return this.reply(`原神文本助手网页：${info.url}`)
    }

    makeUpdateReporter(label, silent = false, progressEvery = 0) {
        return {
            onProgress: async ({ done, total }) => {
                if (silent || !done || !total) return
                if (!progressEvery) return
                if (done % progressEvery !== 0 && done !== total) return
                await this.reply(`${label}进度：${done}/${total}`)
            },
            onError: async ({ done, total, name, error }) => {
                if (silent) return
                const at = done && total ? `（${done}/${total}）` : ''
                const who = name ? `：${name}` : ''
                await this.reply(`${label}报错${at}${who}\n${formatFetchError(error)}`)
            }
        }
    }

    async updateAllTextsCommand() {
        return this.updateAllTexts(false)
    }

    async updateAllTexts(silent = false, forceModules = []) {
        if (typeof silent !== 'boolean') silent = false
        try {
            const labelMap = {
                book: '书籍',
                role: '角色故事',
                relic: '圣遗物故事',
                weapon: '武器故事',
                voice: '角色语音',
                plot: '剧情文本',
                map: '地图文本',
                anecdote: '角色逸闻',
                card: '月谕圣牌',
                backpack: '背包',
                ...Object.fromEntries(EXTRA_CHANNELS.map(channel => [channel.key, channel.name]))
            }
            const forcedKeys = new Set(
                (Array.isArray(forceModules) ? forceModules : [])
                    .map(key => String(key || '').trim())
                    .filter(key => FORCE_MODULE_KEYS.includes(key))
            )
            const tasks = [
                { key: 'book', label: '书籍数据', check: () => fetchBooksFromWiki({ dryRun: true }), exec: ({ deepCompare = false } = {}) => fetchBooksFromWiki({ ...this.makeUpdateReporter('书籍更新', silent), deepCompare }) },
                { key: 'role', label: '角色故事数据', check: () => fetchRoleStoryAll({ dryRun: true }), exec: ({ deepCompare = silent } = {}) => fetchRoleStoryAll({ ...this.makeUpdateReporter('角色故事更新', silent), deepCompare }) },
                { key: 'relic', label: '圣遗物故事数据', check: () => fetchRelicAll({ dryRun: true }), exec: ({ deepCompare = false } = {}) => fetchRelicAll({ ...this.makeUpdateReporter('圣遗物故事更新', silent), deepCompare }) },
                { key: 'weapon', label: '武器故事数据', check: () => fetchWeaponAll({ dryRun: true }), exec: ({ deepCompare = false } = {}) => fetchWeaponAll({ ...this.makeUpdateReporter('武器故事更新', silent, 500), deepCompare }) },
                { key: 'voice', label: '角色语音数据', check: () => fetchVoiceAll({ dryRun: true }), exec: ({ deepCompare = silent } = {}) => fetchVoiceAll({ ...this.makeUpdateReporter('角色语音更新', silent), deepCompare }) },
                { key: 'plot', label: '剧情文本数据', check: () => fetchPlotAll({ dryRun: true }), exec: ({ deepCompare = false } = {}) => fetchPlotAll({ ...this.makeUpdateReporter('剧情文本更新', silent, 500), deepCompare }) },
                { key: 'map', label: '地图文本数据', check: () => fetchMapAll({ dryRun: true }), exec: ({ deepCompare = false } = {}) => fetchMapAll({ ...this.makeUpdateReporter('地图文本更新', silent, 500), deepCompare }) },
                { key: 'anecdote', label: '角色逸闻数据', check: () => fetchAnecdoteAll({ dryRun: true }), exec: ({ deepCompare = false } = {}) => fetchAnecdoteAll({ ...this.makeUpdateReporter('角色逸闻更新', silent, 500), deepCompare }) },
                { key: 'card', label: '月谕圣牌数据', check: () => fetchCardAll({ dryRun: true }), exec: ({ deepCompare = false } = {}) => fetchCardAll({ ...this.makeUpdateReporter('月谕圣牌更新', silent, 500), deepCompare }) },
                { key: 'backpack', label: '背包数据', check: () => fetchBackpackAll({ dryRun: true }), exec: ({ deepCompare = false } = {}) => fetchBackpackAll({ ...this.makeUpdateReporter('背包更新', silent, 500), deepCompare }) },
                { key: 'enemy', label: '敌人数据', check: () => fetchExtraChannel('enemy', { dryRun: true }), exec: ({ deepCompare = false } = {}) => fetchExtraChannel('enemy', { ...this.makeUpdateReporter('敌人更新', silent, 500), deepCompare }) },
                { key: 'food', label: '食物数据', check: () => fetchExtraChannel('food', { dryRun: true }), exec: ({ deepCompare = false } = {}) => fetchExtraChannel('food', { ...this.makeUpdateReporter('食物更新', silent, 500), deepCompare }) },
                { key: 'domain', label: '秘境数据', check: () => fetchExtraChannel('domain', { dryRun: true }), exec: ({ deepCompare = false } = {}) => fetchExtraChannel('domain', { ...this.makeUpdateReporter('秘境更新', silent, 500), deepCompare }) },
                { key: 'npc', label: 'NPC与商店数据', check: () => fetchExtraChannel('npc', { dryRun: true }), exec: ({ deepCompare = false } = {}) => fetchExtraChannel('npc', { ...this.makeUpdateReporter('NPC与商店更新', silent, 500), deepCompare }) },
                { key: 'achieve', label: '成就数据', check: () => fetchExtraChannel('achieve', { dryRun: true }), exec: ({ deepCompare = false } = {}) => fetchExtraChannel('achieve', { ...this.makeUpdateReporter('成就更新', silent, 500), deepCompare }) },
                { key: 'vista', label: '观景点数据', check: () => fetchExtraChannel('vista', { dryRun: true }), exec: ({ deepCompare = false } = {}) => fetchExtraChannel('vista', { ...this.makeUpdateReporter('观景点更新', silent, 500), deepCompare }) },
                { key: 'offering', label: '地区供奉与聚所数据', check: () => fetchExtraChannel('offering', { dryRun: true }), exec: ({ deepCompare = false } = {}) => fetchExtraChannel('offering', { ...this.makeUpdateReporter('地区供奉与聚所更新', silent, 500), deepCompare }) },
                { key: 'tutorial', label: '教程数据', check: () => fetchExtraChannel('tutorial', { dryRun: true }), exec: ({ deepCompare = false } = {}) => fetchExtraChannel('tutorial', { ...this.makeUpdateReporter('教程更新', silent, 500), deepCompare }) },
                { key: 'nerven', label: '幽境危战数据', check: () => fetchExtraChannel('nerven', { dryRun: true }), exec: ({ deepCompare = false } = {}) => fetchExtraChannel('nerven', { ...this.makeUpdateReporter('幽境危战更新', silent, 500), deepCompare }) },
                { key: 'gaze', label: '灰眸数据', check: () => fetchExtraChannel('gaze', { dryRun: true }), exec: ({ deepCompare = false } = {}) => fetchExtraChannel('gaze', { ...this.makeUpdateReporter('灰眸更新', silent, 500), deepCompare }) },
                { key: 'dress', label: '装扮数据', check: () => fetchExtraChannel('dress', { dryRun: true }), exec: ({ deepCompare = false } = {}) => fetchExtraChannel('dress', { ...this.makeUpdateReporter('装扮更新', silent, 500), deepCompare }) }
            ]

            const confirmCheck = async (item) => {
                const first = await item.check()
                if (Number(first?.updated || 0) <= 0) return first
                const second = await item.check()
                if (Number(second?.updated || 0) <= 0) return { ...first, updated: 0, unstableUpdated: first.updated }
                return second
            }

            const checks = []
            const failures = []
            const plan = []
            for (const item of tasks) {
                if (forcedKeys.has(item.key)) {
                    try {
                        const ret = await item.exec({ deepCompare: true })
                        plan.push({ ...item, result: ret, forced: true })
                    } catch (error) {
                        failures.push({ ...item, stage: '强制核对', error })
                        logger.error(`[bookdex.updateAllTexts] ${item.label} forced exec failed`, error)
                    }
                    continue
                }
                try {
                    const ret = await confirmCheck(item)
                    checks.push({ ...item, checkResult: ret })
                } catch (error) {
                    failures.push({ ...item, stage: '检测', error })
                    logger.error(`[bookdex.updateAllTexts] ${item.label} check failed`, error)
                }
            }

            const active = checks.filter(item => Number(item.checkResult?.updated || 0) > 0)
            if (!active.length && !plan.length) {
                if (!silent) {
                    const lines = ['统一更新完成：本次检测到 0 个分量有更新，当前没有增量内容']
                    if (failures.length) {
                        lines.push(`但有 ${failures.length} 个分量因网络或接口错误跳过检测，旧缓存已保留：`)
                        for (const item of failures) lines.push(`${labelMap[item.key] || item.label}：${formatFetchError(item.error)}`)
                    }
                    return this.reply(lines.join('\n'))
                }
                logger.mark('[bookdex.autoUpdate] no incremental updates')
                return true
            }

            const summaryLines = ['统一更新开始']
            if (active.length) summaryLines.push(`本次检测到 ${active.length} 个分量有更新`)
            if (plan.length) summaryLines.push(`已强制核对 ${plan.length} 个分量`)
            for (const item of plan) {
                summaryLines.push(`${labelMap[item.key]}：扫描 ${item.result.total ?? 0} 条目，实际覆盖 ${item.result.updated ?? 0}`)
            }
            for (const item of active) {
                summaryLines.push(`${labelMap[item.key]}：预计变更 ${item.checkResult.updated}`)
            }
            if (failures.length) summaryLines.push(`另有 ${failures.length} 个分量检测失败，本轮将跳过并保留旧缓存`)
            if (!silent) await this.reply(summaryLines.join('\n'))
            else logger.mark('[bookdex.autoUpdate] ' + summaryLines.join(' | '))

            for (const item of active) {
                try {
                    const ret = await item.exec()
                    plan.push({ ...item, result: ret })
                } catch (error) {
                    failures.push({ ...item, stage: '执行', error })
                    logger.error(`[bookdex.updateAllTexts] ${item.label} exec failed`, error)
                }
            }

            const lines = ['统一更新执行完成']
            for (const item of plan) {
                const suffix = item.forced ? '，强制核对' : ''
                lines.push(`${labelMap[item.key]}：${item.result.total} 条目（本次变更 ${item.result.updated}${suffix}）`)
            }
            if (failures.length) {
                lines.push(`有 ${failures.length} 个分量失败或跳过，旧缓存已保留，可稍后重试：`)
                for (const item of failures) lines.push(`${labelMap[item.key] || item.label}${item.stage ? `（${item.stage}）` : ''}：${formatFetchError(item.error)}`)
            }
            const msg = lines.join('\n')

            if (!silent) return this.reply(msg)
            logger.mark('[bookdex.autoUpdate] ' + msg.replace(/\n/g, ' | '))
            return true
        } catch (err) {
            logger.error('[bookdex.updateAllTexts] ', err)
            if (!silent) return this.reply(`统一更新失败：${formatFetchError(err)}`)
            throw err
        }
    }

    async resetAndUpdate() {
        await this.reply('开始重置 bookdex 数据（1/2）：正在清空本地缓存与文本库…')
        await clearPluginData()
        await this.reply('重置完成（2/2）：开始重新全量拉取数据…')
        return this.updateAllTexts(false)
    }

    async autoUpdateTick() {
        if (!shouldRunBookDexAutoUpdate()) return false
        try {
            const config = await loadBookDexWebConfig()
            await this.updateAllTexts(true, config.autoUpdate?.forceModules)
            await consumeCustomAutoRun()
        } catch (err) {
            logger.error('[bookdex.autoUpdateTick]', err)
        }
        return true
    }

    async totalHelp() {
        await ensureDirs()
        const helpImg = path.join(pluginDir, 'resources', 'help-main.jpg')
        if (fss.existsSync(helpImg)) {
            await this.reply(segment.image(`file://${helpImg}`))
            return true
        }
        return this.reply('总帮助图缺失，请先更新插件资源后重试。')
    }

    async bookHelp() {
        await ensureDirs()
        const index = await loadIndex()
        const books = index.books || []

        let session = this.saveSession({
            type: 'book',
            books
        })

        if (!books.length) {
            return this.reply(`暂无书籍。请先将 txt/docx 放入 plugins/${pluginFolder}/data/inbox 后，发送 #书籍导入`)
        }

        const lines = books.map((b, i) => `${i + 1}. ${b.title}`)
        session = await this.replyChunkedListWithSession(
            [`📚 书籍图鉴（共 ${books.length} 本）`, '发送：引用本条后输入序号，或 #书名；加“图片”返回图片'],
            lines,
            40,
            session
        )
        return Boolean(session)
    }

    async importBooks() {
        const ret = await rebuildBooksFromInbox()
        return this.reply(`导入完成：新增/重建 ${ret.created} 本，当前书库 ${ret.total} 本。\n命令：#书籍帮助`)
    }

    async updateRoleStories() {
        await this.reply('开始抓取角色故事，请稍等（首次可能1-3分钟）')
        const ret = await fetchRoleStoryAll(this.makeUpdateReporter('角色故事更新'))
        if (!ret.updated) return this.reply('角色故事更新完成：当前没有检测到增量内容')
        return this.reply(`角色故事更新完成：共 ${ret.total} 个角色。\n命令：#角色故事帮助`)
    }

    async roleStoryHelp() {
        const idx = await loadStoryIndex()
        const roles = idx.roles || []
        if (!roles.length) {
            return this.reply('暂无角色故事数据，请先发送 #角色故事更新')
        }

        let session = this.saveSession({
            type: 'role',
            roles
        })

        const lines = roles.map((r, i) => `${i + 1}. ${r.name}`)
        const head = [
            `📚 角色故事列表（共 ${roles.length}）`,
            '命令：#角色名故事 / #角色名故事详情 / 可加“图片”'
        ]
        session = await this.replyChunkedListWithSession(head, lines, 40, session)
        return Boolean(session)
    }

    async roleStoryRead() {
        const msg = this.e.msg.trim()
        const m = msg.match(/^#(.+?)故事(详情)?(?:文本|图片)?$/)
        if (!m) return false

        const roleNameRaw = this.trimOutputSuffix((m[1] || '').trim())
        const wantDetail = Boolean(m[2])
        const { wantImage } = this.outputMode(msg)
        if (!roleNameRaw) return false

        const idx = await loadStoryIndex()
        const roles = idx.roles || []
        if (!roles.length) return this.reply('暂无角色故事数据，请先发送 #角色故事更新')

        const key = normalizeRoleName(roleNameRaw)
        const roleMeta = roles.find(r => normalizeRoleName(r.name) === key || (r.alias || []).includes(key))
            || roles.find(r => normalizeRoleName(r.name).includes(key) || key.includes(normalizeRoleName(r.name)))

        if (!roleMeta) return false

        const file = path.join(storyRoot, `${slugify(roleMeta.name)}.json`)
        if (!fss.existsSync(file)) return this.reply(`未找到角色故事：${roleMeta.name}`)
        const role = JSON.parse(await fs.readFile(file, 'utf8'))

        const text = renderRoleStoryText(role, wantDetail ? 'detail' : 'story')
        return this.replyRichItemContent(role, wantDetail ? `${role.name}故事详情` : `${role.name}故事`, text, wantImage)
    }


    async updateVoices() {
        await this.reply('开始抓取角色语音，请稍等（约1-3分钟）')
        const ret = await fetchVoiceAll(this.makeUpdateReporter('角色语音更新'))
        if (!ret.updated) return this.reply('角色语音更新完成：当前没有检测到增量内容')
        return this.reply(`角色语音更新完成：共 ${ret.total} 个角色。\n命令：#语音帮助`)
    }

    async voiceHelp() {
        const idx = await loadVoiceIndex()
        const roles = idx.roles || []
        if (!roles.length) return this.reply('暂无角色语音数据，请先发送 #语音更新')

        let session = this.saveSession({
            type: 'voice-role',
            roles
        })

        const lines = roles.map((r, i) => `${i + 1}. ${r.name}`)
        session = await this.replyChunkedListWithSession([`🎙️ 角色语音列表（共 ${roles.length}）`, '命令：#角色名语音 / #角色名语音图片 / #语音搜索 关键词'], lines, 40, session)
        return Boolean(session)
    }

    async voiceRead() {
        const msg = this.e.msg.trim()
        const m = msg.match(/^#(.+?)语音(?:文本|图片)?$/)
        if (!m) return false
        const raw = this.trimOutputSuffix((m[1] || '').trim())
        const { wantImage } = this.outputMode(msg)
        if (!raw) return false

        const idx = await loadVoiceIndex()
        const roles = idx.roles || []
        if (!roles.length) return this.reply('暂无角色语音数据，请先发送 #语音更新')

        const key = normalizeRoleName(raw)
        const meta = roles.find(r => normalizeRoleName(r.name) === key || (r.alias || []).includes(key))
            || roles.find(r => normalizeRoleName(r.name).includes(key) || key.includes(normalizeRoleName(r.name)))
        if (!meta) return false

        const file = path.join(voiceRoot, `${slugify(meta.name)}.json`)
        if (!fss.existsSync(file)) return this.reply(`未找到角色语音：${meta.name}`)
        const voice = JSON.parse(await fs.readFile(file, 'utf8'))
        const tab = pickDefaultVoiceTab(voice)

        const session = this.saveSession({
            at: Date.now(),
            type: 'voice-entry',
            role: voice.name,
            lang: tab.lang,
            entries: (tab.items || []).map(item => ({ role: voice.name, lang: tab.lang, ...item }))
        })

        const text = renderVoiceListText(voice, false)
        return this.replyContent(`${voice.name}语音列表`, text, wantImage, session)
    }


    async updatePlots() {
        await this.reply('开始抓取剧情文本，请稍等（首次可能需要几分钟）')
        const ret = await fetchPlotAll(this.makeUpdateReporter('剧情文本更新', false, 100))
        if (!ret.updated) return this.reply('剧情文本更新完成：当前没有检测到增量内容')
        return this.reply(`剧情文本更新完成：共 ${ret.total} 条剧情。\n命令：#剧情帮助`)
    }

    async plotHelp() {
        const idx = await loadPlotIndex()
        const items = idx.items || []
        if (!items.length) return this.reply('暂无剧情文本数据，请先发送 #剧情更新')

        const order = ['魔神任务', '传说任务', '世界任务', '限时任务', '其他任务']
        const grouped = new Map(order.map(k => [k, []]))
        for (const item of items) {
            const key = order.includes(item.category) ? item.category : '其他任务'
            grouped.get(key).push(item)
        }

        const orderedPlots = []
        let session = this.saveSession({
            type: 'plot',
            plots: orderedPlots
        })

        const blocks = []
        let no = 1
        for (const key of order) {
            const arr = grouped.get(key) || []
            if (!arr.length) continue
            const entries = []
            for (const item of arr) {
                orderedPlots.push(item)
                entries.push(`${no}. ${item.name}${item.subtitle ? `｜${item.subtitle}` : ''}`)
                no++
            }
            const parts = chunkLines(entries, 25)
            parts.forEach((part, idx) => {
                const head = idx === 0 ? `【${key}｜${arr.length}】` : `【${key}｜续 ${idx + 1}】`
                blocks.push([head, ...part].join('\n'))
            })
        }
        session = await this.replyWithSession(`📜 剧情文本列表（共 ${items.length}）\n命令：#任务名剧情 / #任务名剧情图片 / #剧情搜索 关键词`, session)
        if (blocks.length) session = await this.replyForwardBatchesWithSession(blocks, session, 10)
        this.saveSession({ ...session, plots: orderedPlots })
        return true
    }

    async plotRead() {
        const msg = this.e.msg.trim()
        const m = msg.match(/^#(.+?)剧情(?:文本|图片)?$/)
        if (!m) return false
        const raw = this.trimOutputSuffix((m[1] || '').trim())
        const { wantImage } = this.outputMode(msg)
        if (!raw) return false

        const idx = await loadPlotIndex()
        const items = idx.items || []
        if (!items.length) return this.reply('暂无剧情文本数据，请先发送 #剧情更新')

        const key = normalizeRoleName(raw)
        const meta = items.find(r => normalizeRoleName(r.name) === key || (r.alias || []).includes(key))
            || items.find(r => normalizeRoleName(r.name).includes(key) || key.includes(normalizeRoleName(r.name)))
        if (!meta) return false

        const file = resolvePlotFile(meta)
        if (!file || !fss.existsSync(file)) return this.reply(`未找到剧情文本：${meta.name}`)
        const item = JSON.parse(await fs.readFile(file, 'utf8'))
        return this.replyPlotContent(item, wantImage)
    }

    async updateMaps() {
        await this.reply('开始抓取地图文本，请稍等（首次可能需要几分钟）')
        const ret = await fetchMapAll(this.makeUpdateReporter('地图文本更新', false, 100))
        if (!ret.updated) return this.reply('地图文本更新完成：当前没有检测到增量内容')
        return this.reply(`地图文本更新完成：共 ${ret.total} 条地图交互文本。\n命令：#地图文本帮助`)
    }

    async mapHelp() {
        const idx = await loadMapIndex()
        const items = idx.items || []
        if (!items.length) return this.reply('暂无地图文本数据，请先发送 #地图文本更新')

        let session = this.saveSession({
            type: 'map',
            maps: items
        })

        const lines = items.map((item, i) => `${i + 1}. ${item.name}`)
        session = await this.replyChunkedListWithSession(
            [`🗺️ 地图文本列表（共 ${items.length}）`, '命令：#地图名地图文本 / #地图名地图文本图片 / #地图文本搜索 关键词'],
            lines,
            30,
            session
        )
        return Boolean(session)
    }

    async mapRead() {
        const msg = this.e.msg.trim()
        const m = msg.match(/^#(.+?)地图文本(?:文本|图片)?$/)
        if (!m) return false
        const raw = this.trimOutputSuffix((m[1] || '').trim())
        const { wantImage } = this.outputMode(msg)
        if (!raw) return false

        const idx = await loadMapIndex()
        const items = idx.items || []
        if (!items.length) return this.reply('暂无地图文本数据，请先发送 #地图文本更新')

        const key = normalizeRoleName(raw)
        const meta = items.find(r => normalizeRoleName(r.name) === key || (r.alias || []).includes(key))
            || items.find(r => normalizeRoleName(r.name).includes(key) || key.includes(normalizeRoleName(r.name)))
        if (!meta) return false

        const file = resolveMapFile(meta)
        if (!file || !fss.existsSync(file)) return this.reply(`未找到地图文本：${meta.name}`)
        const item = JSON.parse(await fs.readFile(file, 'utf8'))
        const text = renderMapText(item, 'full')
        return this.replyRichItemContent(item, item.name, text, wantImage)
    }

    async updateAnecdotes() {
        await this.reply('开始抓取角色逸闻，请稍等（首次可能需要几分钟）')
        const ret = await fetchAnecdoteAll(this.makeUpdateReporter('角色逸闻更新', false, 100))
        if (!ret.updated) return this.reply('角色逸闻更新完成：当前没有检测到增量内容')
        return this.reply(`角色逸闻更新完成：共 ${ret.total} 条。\n命令：#角色逸闻帮助`)
    }

    async anecdoteHelp() {
        const idx = await loadAnecdoteIndex()
        const items = idx.items || []
        if (!items.length) return this.reply('暂无角色逸闻数据，请先发送 #角色逸闻更新')

        let session = this.saveSession({
            type: 'anecdote',
            anecdotes: items
        })

        const lines = items.map((item, i) => `${i + 1}. ${item.name}`)
        session = await this.replyChunkedListWithSession(
            [`📚 角色逸闻列表（共 ${items.length}）`, '命令：#角色名角色逸闻 / #角色名角色逸闻图片 / #角色逸闻搜索 关键词'],
            lines,
            30,
            session
        )
        return Boolean(session)
    }

    async anecdoteRead() {
        const msg = this.e.msg.trim()
        const m = msg.match(/^#(.+?)角色逸闻(?:文本|图片)?$/)
        if (!m) return false
        const raw = this.trimOutputSuffix((m[1] || '').trim())
        const { wantImage } = this.outputMode(msg)
        if (!raw) return false

        const idx = await loadAnecdoteIndex()
        const items = idx.items || []
        if (!items.length) return this.reply('暂无角色逸闻数据，请先发送 #角色逸闻更新')

        const key = normalizeRoleName(raw)
        const meta = items.find(r => normalizeRoleName(r.name) === key || (r.alias || []).includes(key))
            || items.find(r => normalizeRoleName(r.name).includes(key) || key.includes(normalizeRoleName(r.name)))
        if (!meta) return false

        const file = resolveAnecdoteFile(meta)
        if (!file || !fss.existsSync(file)) return this.reply(`未找到角色逸闻：${meta.name}`)
        const item = JSON.parse(await fs.readFile(file, 'utf8'))
        const text = renderAnecdoteText(item, 'full')
        return this.replyRichItemContent(item, item.name, text, wantImage)
    }

    async updateCards() {
        await this.reply('开始抓取月谕圣牌，请稍等（首次可能需要几分钟）')
        const ret = await fetchCardAll(this.makeUpdateReporter('月谕圣牌更新', false, 100))
        if (!ret.updated) return this.reply('月谕圣牌更新完成：当前没有检测到增量内容')
        return this.reply(`月谕圣牌更新完成：共 ${ret.total} 条。\n命令：#月谕圣牌帮助`)
    }

    async cardHelp() {
        const idx = await loadCardIndex()
        const items = idx.items || []
        if (!items.length) return this.reply('暂无月谕圣牌数据，请先发送 #月谕圣牌更新')

        let session = this.saveSession({
            type: 'card',
            cards: items
        })

        const lines = items.map((item, i) => `${i + 1}. ${item.name}`)
        session = await this.replyChunkedListWithSession(
            [`🃏 月谕圣牌列表（共 ${items.length}）`, '命令：#圣牌名月谕圣牌 / #圣牌名月谕圣牌图片 / #月谕圣牌搜索 关键词'],
            lines,
            30,
            session
        )
        return Boolean(session)
    }

    async cardRead() {
        const msg = this.e.msg.trim()
        const m = msg.match(/^#(.+?)月谕圣牌(?:文本|图片)?$/)
        if (!m) return false
        const raw = this.trimOutputSuffix((m[1] || '').trim())
        const { wantImage } = this.outputMode(msg)
        if (!raw) return false

        const idx = await loadCardIndex()
        const items = idx.items || []
        if (!items.length) return this.reply('暂无月谕圣牌数据，请先发送 #月谕圣牌更新')

        const key = normalizeRoleName(raw)
        const meta = items.find(r => normalizeRoleName(r.name) === key || (r.alias || []).includes(key))
            || items.find(r => normalizeRoleName(r.name).includes(key) || key.includes(normalizeRoleName(r.name)))
        if (!meta) return false

        const file = resolveCardFile(meta)
        if (!file || !fss.existsSync(file)) return this.reply(`未找到月谕圣牌：${meta.name}`)
        const item = JSON.parse(await fs.readFile(file, 'utf8'))
        const text = renderCardText(item, 'full')
        return this.replyRichItemContent(item, item.name, text, wantImage)
    }

    async updateBackpacks() {
        await this.reply('开始抓取背包文本，请稍等（首次可能需要几分钟）')
        const ret = await fetchBackpackAll(this.makeUpdateReporter('背包更新', false, 100))
        if (!ret.updated) return this.reply('背包更新完成：当前没有检测到增量内容')
        return this.reply(`背包更新完成：共 ${ret.total} 条。\n命令：#背包帮助`)
    }

    async backpackHelp() {
        const idx = await loadBackpackIndex()
        const items = idx.items || []
        if (!items.length) return this.reply('暂无背包数据，请先发送 #背包更新')

        let session = this.saveSession({
            type: 'backpack',
            backpacks: items
        })

        const lines = items.map((item, i) => `${i + 1}. ${item.name}`)
        session = await this.replyChunkedListWithSession(
            [`🎒 背包列表（共 ${items.length}）`, '命令：#背包名背包 / #背包名背包图片 / #背包搜索 关键词'],
            lines,
            30,
            session
        )
        return Boolean(session)
    }

    async backpackRead() {
        const msg = this.e.msg.trim()
        const m = msg.match(/^#(.+?)背包(?:文本|图片)?$/)
        if (!m) return false
        const raw = this.trimOutputSuffix((m[1] || '').trim())
        const { wantImage } = this.outputMode(msg)
        if (!raw) return false

        const idx = await loadBackpackIndex()
        const items = idx.items || []
        if (!items.length) return this.reply('暂无背包数据，请先发送 #背包更新')

        const key = normalizeRoleName(raw)
        const meta = items.find(r => normalizeRoleName(r.name) === key || (r.alias || []).includes(key))
            || items.find(r => normalizeRoleName(r.name).includes(key) || key.includes(normalizeRoleName(r.name)))
        if (!meta) return false

        const file = resolveBackpackFile(meta)
        if (!file || !fss.existsSync(file)) return this.reply(`未找到背包：${meta.name}`)
        const item = JSON.parse(await fs.readFile(file, 'utf8'))
        return this.replyBackpackContent(item, wantImage)
    }

    async updateRelics() {
        await this.reply('开始抓取圣遗物故事文本，请稍等（约1-2分钟）')
        const ret = await fetchRelicAll(this.makeUpdateReporter('圣遗物故事更新'))
        if (!ret.updated) return this.reply('圣遗物故事更新完成：当前没有检测到增量内容')
        return this.reply(`圣遗物故事更新完成：共 ${ret.total} 套。\n命令：#圣遗物帮助`)
    }

    async relicHelp() {
        const idx = await loadRelicIndex()
        const sets = idx.sets || []
        if (!sets.length) return this.reply('暂无圣遗物故事数据，请先发送 #圣遗物故事更新')
        let session = this.saveSession({
            type: 'relic',
            relics: sets
        })

        const lines = sets.map((s, i) => `${i + 1}. ${s.name}`)
        session = await this.replyChunkedListWithSession([`📗 圣遗物故事列表（共 ${sets.length} 套）`, '命令：#套装名圣遗物故事 / #套装名圣遗物故事图片；也可引用本条发序号'], lines, 40, session)
        return Boolean(session)
    }

    async relicRead() {
        const msg = this.e.msg.trim()
        const m = msg.match(/^#(.+?)(?:圣遗物故事|圣遗物)(?:文本|图片)?$/)
        if (!m) return false
        const raw = this.trimOutputSuffix((m[1] || '').trim())
        const { wantImage } = this.outputMode(msg)
        if (!raw) return false

        const idx = await loadRelicIndex()
        const sets = idx.sets || []
        if (!sets.length) return this.reply('暂无圣遗物故事数据，请先发送 #圣遗物故事更新')

        const key = normalizeRoleName(raw)
        const meta = sets.find(s => normalizeRoleName(s.name) === key || (s.alias || []).includes(key))
            || sets.find(s => normalizeRoleName(s.name).includes(key) || key.includes(normalizeRoleName(s.name)))
        if (!meta) return false

        const file = path.join(relicRoot, `${slugify(meta.name)}.json`)
        if (!fss.existsSync(file)) return this.reply(`未找到圣遗物故事：${meta.name}`)
        const set = JSON.parse(await fs.readFile(file, 'utf8'))
        const text = renderRelicText(set)
        return this.replyRichItemContent(set, `${set.name}圣遗物故事`, text, wantImage)
    }

    async updateWeapons() {
        await this.reply('开始抓取武器故事，请稍等（约1-2分钟）')
        const ret = await fetchWeaponAll(this.makeUpdateReporter('武器故事更新', false, 100))
        if (!ret.updated) return this.reply('武器故事更新完成：当前没有检测到增量内容')
        return this.reply(`武器故事更新完成：共 ${ret.total} 把武器。\n命令：#武器帮助`)
    }

    async weaponHelp() {
        const idx = await loadWeaponIndex()
        const weapons = idx.weapons || []
        if (!weapons.length) return this.reply('暂无武器故事数据，请先发送 #武器更新')

        let session = this.saveSession({
            type: 'weapon',
            weapons
        })

        const lines = weapons.map((w, i) => `${i + 1}. ${w.name}`)
        session = await this.replyChunkedListWithSession([`📘 武器列表（共 ${weapons.length}）`, '命令：#武器名武器故事 / #武器名武器故事图片'], lines, 40, session)
        return Boolean(session)
    }

    async weaponRead() {
        const msg = this.e.msg.trim()
        const m = msg.match(/^#(.+?)武器故事(?:文本|图片)?$/)
        if (!m) return false
        const raw = this.trimOutputSuffix((m[1] || '').trim())
        const { wantImage } = this.outputMode(msg)
        if (!raw) return false

        const idx = await loadWeaponIndex()
        const weapons = idx.weapons || []
        if (!weapons.length) return this.reply('暂无武器故事数据，请先发送 #武器更新')

        const key = normalizeRoleName(raw)
        const meta = weapons.find(w => normalizeRoleName(w.name) === key || (w.alias || []).includes(key))
            || weapons.find(w => normalizeRoleName(w.name).includes(key) || key.includes(normalizeRoleName(w.name)))
        if (!meta) return false

        const file = path.join(weaponRoot, `${slugify(meta.name)}.json`)
        if (!fss.existsSync(file)) return this.reply(`未找到武器：${meta.name}`)
        const weapon = JSON.parse(await fs.readFile(file, 'utf8'))
        const text = renderWeaponText(weapon)
        return this.replyRichItemContent(weapon, `${weapon.name}武器故事`, text, wantImage)
    }

    async updateBooksFromWiki() {
        await this.reply('开始从原神图鉴抓取书籍，请稍等（约1-3分钟）')
        const ret = await fetchBooksFromWiki(this.makeUpdateReporter('书籍更新'))
        if (!ret.updated) return this.reply('书籍更新完成：当前没有检测到增量内容')
        return this.reply(`书籍更新完成：共 ${ret.total} 本。\n命令：#书籍帮助`)
    }

    extractSingleUpdateTarget(suffix) {
        const suffixes = (Array.isArray(suffix) ? suffix : [suffix])
            .slice()
            .sort((a, b) => b.length - a.length)
        const raw = String(this.e.msg || '').trim().replace(/^#/, '').trim()
        const hit = suffixes.find(item => raw.endsWith(item))
        if (!hit) return ''
        return raw.slice(0, -hit.length).trim()
    }

    async replySingleUpdateResult(label, target, updater) {
        if (!target) return this.reply(`请输入要更新的${label}名称`)
        await this.reply(`开始单条更新${label}：${target}`)
        try {
            const ret = await updater(target)
            if (ret?.ok) {
                const detail = typeof ret.changed === 'boolean'
                    ? (ret.changed ? '，检测到正文差异并已强制覆盖' : '，正文无差异，已重新确认覆盖')
                    : ''
                return this.reply(`单条更新成功：${label}「${ret.name || target}」${detail}`)
            }
            if (ret?.reason === 'not_found') return this.reply(`未找到对应条目：${target}`)
            if (ret?.reason === 'entry_missing') return this.reply(`更新失败：未拿到词条详情（${target}）`)
            if (ret?.reason === 'empty') return this.reply(`更新失败：词条缺少可用文本（${target}）`)
            return this.reply(`更新失败：${target}`)
        } catch (err) {
            logger.error(`[bookdex.singleUpdate.${label}]`, err)
            return this.reply(`更新失败：${err?.message || err}`)
        }
    }

    async updateOneBook() {
        const target = this.extractSingleUpdateTarget('书籍更新')
        return this.replySingleUpdateResult('书籍', target, updateOneBookByName)
    }

    async updateOneRoleStory() {
        const target = this.extractSingleUpdateTarget('故事更新')
        return this.replySingleUpdateResult('角色故事', target, updateOneRoleStoryByName)
    }

    async updateOneVoice() {
        const target = this.extractSingleUpdateTarget(['角色语音更新', '语音更新'])
        return this.replySingleUpdateResult('角色语音', target, updateOneVoiceByName)
    }

    async updateOnePlot() {
        const target = this.extractSingleUpdateTarget(['剧情文本更新', '剧情更新'])
        return this.replySingleUpdateResult('剧情文本', target, updateOnePlotByName)
    }

    async updateOneMap() {
        const target = this.extractSingleUpdateTarget('地图文本更新')
        return this.replySingleUpdateResult('地图文本', target, updateOneMapByName)
    }

    async updateOneAnecdote() {
        const target = this.extractSingleUpdateTarget('角色逸闻更新')
        return this.replySingleUpdateResult('角色逸闻', target, updateOneAnecdoteByName)
    }

    async updateOneCard() {
        const target = this.extractSingleUpdateTarget('月谕圣牌更新')
        return this.replySingleUpdateResult('月谕圣牌', target, updateOneCardByName)
    }

    async updateOneBackpack() {
        const target = this.extractSingleUpdateTarget('背包更新')
        return this.replySingleUpdateResult('背包', target, updateOneBackpackByName)
    }

    async updateOneRelic() {
        const target = this.extractSingleUpdateTarget(['圣遗物故事更新', '圣遗物更新'])
        return this.replySingleUpdateResult('圣遗物故事', target, updateOneRelicByName)
    }

    async updateOneWeapon() {
        const target = this.extractSingleUpdateTarget(['武器故事更新', '武器更新'])
        return this.replySingleUpdateResult('武器故事', target, updateOneWeaponByName)
    }

    // #<分类>强制更新：逐条读取米游社详情并与本地比对，能发现列表签名不变但正文变化的情况
    async forceUpdateCategory() {
        const raw = String(this.e.msg || '').trim().replace(/^[#＃]/, '').trim()
        const target = FORCE_UPDATE_TARGETS.find(item => item.aliases.some(alias => raw === `${alias}强制更新`))
        if (!target) return this.reply('没有识别到要强制核对的分类，用法如：#武器故事强制更新')
        await this.reply(`开始强制核对${target.label}：会逐条读取米游社详情并与本地比对，条目多时较慢，请稍等…`)
        const ret = await target.run(this.makeUpdateReporter(`${target.label}强制核对`, false, 100))
        return this.replyForceResult(target, ret)
    }

    // #<条目名><分类>强制更新：单项更新本身就是重新拉取该条目，等价于强制核对
    async forceUpdateOne() {
        const raw = String(this.e.msg || '').trim().replace(/^[#＃]/, '').trim()
        let hit = null
        for (const item of FORCE_UPDATE_TARGETS) {
            for (const alias of item.aliases) {
                const suffix = `${alias}强制更新`
                if (!raw.endsWith(suffix)) continue
                const name = raw.slice(0, -suffix.length).trim()
                if (!name) continue
                if (!hit || alias.length > hit.alias.length) hit = { item, name, alias }
            }
        }
        if (!hit) return this.reply('没有识别到要强制核对的条目，用法如：#阿莫斯之弓武器故事强制更新')
        return this.replySingleUpdateResult(hit.item.label, hit.name, hit.item.updateOne)
    }

    replyForceResult(target, ret = {}) {
        const lines = [`${target.label}强制核对完成：共 ${ret?.total ?? 0} 条目，本次覆盖 ${ret?.updated ?? 0} 条`]
        if (Number(ret?.misses || 0) > 0) lines.push(`有 ${ret.misses} 条未取到可用文本，已记入 _misses.json`)
        if (Number(ret?.failed || 0) > 0) lines.push(`有 ${ret.failed} 条未能处理（米游社侧没有正文或读取失败），已跳过并保留旧缓存`)
        lines.push(`命令：${target.help}`)
        return this.reply(lines.join('\n'))
    }

    async runTextSearch(keyword, types = ['book']) {
        return runBookDexTextSearch(keyword, types)
    }

    async replySearch(keyword, types, { bwiki = false } = {}) {
        await this.reply(`🔎 正在搜索：${keyword}`)
        const rows = await this.runTextSearch(keyword, types)
        const extraRows = types === null
            ? await Promise.all(EXTRA_CHANNELS.map(async channel => {
                const hits = await searchExtraItems(channel.key, keyword)
                return hits.map(({ item, snippet }) => ({
                    type: channel.key,
                    id: String(item.id),
                    name: item.name,
                    snippet
                }))
            }))
            : []
        const allRows = [...rows, ...extraRows.flat()]
        if (!allRows.length) {
            // 全局搜索（#搜索）在米游社文本库没有命中时，退到 bwiki 找词条
            if (bwiki) return this.replyBwikiFallback(keyword)
            return this.reply(`未找到关键词“${keyword}”`)
        }

        let session = this.saveSession({
            type: 'search',
            results: allRows
        })

        const mapLabel = { book: '书籍', role: '角色', relic: '圣遗物故事', weapon: '武器', voice: '语音', plot: '剧情', map: '地图文本', anecdote: '角色逸闻', card: '月谕圣牌', backpack: '背包', ...Object.fromEntries(EXTRA_CHANNELS.map(channel => [channel.key, channel.name])) }
        const lines = allRows.map((r, i) => `${i + 1}. [${mapLabel[r.type] || r.type}] ${r.name}${r.snippet ? `\n  ↳ ${r.snippet}` : ''}`)

        session = await this.replyChunkedListWithSession([`🔎 关键词：${keyword}`, `共找到 ${allRows.length} 条`, '可引用本搜索结果发序号查看详情（可加“图片”；语音条目会连语音一起回）'], lines, 10, session)
        return true
    }

    /**
     * 米游社文本库没有命中时的兜底：去 bwiki（B站 wiki）检索词条。
     * 只给词条链接与摘要——bwiki 的正文是模板拼出来的，抓下来一半是导航，不如让用户点进去看。
     */
    async replyBwikiFallback(keyword) {
        let result = null
        try {
            result = await searchBwiki('ys', keyword)
        } catch (err) {
            logger.warn('[bookdex.search.bwiki] ', err?.message || err)
            return this.reply(`米游社文本库里没有“${keyword}”，bwiki 兜底检索也失败了：${formatBwikiError(err)}，可稍后重试`)
        }
        if (!result.hits.length) return this.reply(`未找到关键词“${keyword}”：米游社文本库和 bwiki 都没有相关条目`)

        const lines = result.hits.map((hit, i) => `${i + 1}. ${hit.title}${hit.snippet ? `\n  ↳ ${hit.snippet}` : ''}\n  🔗 ${hit.url}`)
        return this.replyChunkedListWithSession([
            `🔎 关键词：${keyword}`,
            `米游社文本库没有收录，已在 bwiki（B站 wiki）找到 ${result.total} 条，下面是最相关的 ${result.hits.length} 条`,
            '点开链接查看词条正文'
        ], lines, 10, null)
    }

    async searchRoleStories() {
        const keyword = this.e.msg.replace(/^#角色故事搜索\s*/, '').trim()
        if (!keyword) return this.reply('请输入关键词')
        return this.replySearch(keyword, ['role'])
    }

    async searchRelics() {
        const keyword = this.e.msg.replace(/^#(?:圣遗物故事|圣遗物)搜索\s*/, '').trim()
        if (!keyword) return this.reply('请输入关键词')
        return this.replySearch(keyword, ['relic'])
    }

    async searchWeapons() {
        const keyword = this.e.msg.replace(/^#武器搜索\s*/, '').trim()
        if (!keyword) return this.reply('请输入关键词')
        return this.replySearch(keyword, ['weapon'])
    }


    async searchVoices() {
        const keyword = this.e.msg.replace(/^#语音搜索\s*/, '').trim()
        if (!keyword) return this.reply('请输入关键词')
        return this.replySearch(keyword, ['voice'])
    }

    async searchPlots() {
        const keyword = this.e.msg.replace(/^#剧情搜索\s*/, '').trim()
        if (!keyword) return this.reply('请输入关键词')
        return this.replySearch(keyword, ['plot'])
    }

    async searchMaps() {
        const keyword = this.e.msg.replace(/^#地图文本搜索\s*/, '').trim()
        if (!keyword) return this.reply('请输入关键词')
        return this.replySearch(keyword, ['map'])
    }

    async searchAnecdotes() {
        const keyword = this.e.msg.replace(/^#角色逸闻搜索\s*/, '').trim()
        if (!keyword) return this.reply('请输入关键词')
        return this.replySearch(keyword, ['anecdote'])
    }

    async searchCards() {
        const keyword = this.e.msg.replace(/^#月谕圣牌搜索\s*/, '').trim()
        if (!keyword) return this.reply('请输入关键词')
        return this.replySearch(keyword, ['card'])
    }

    async searchBackpacks() {
        const keyword = this.e.msg.replace(/^#背包搜索\s*/, '').trim()
        if (!keyword) return this.reply('请输入关键词')
        return this.replySearch(keyword, ['backpack'])
    }

    async searchAll() {
        const keyword = this.e.msg.replace(/^#搜索\s*/, '').trim()
        if (!keyword) return this.reply('请输入关键词')
        return this.replySearch(keyword, null, { bwiki: true })
    }

    async searchBooks() {
        try {
            const keyword = this.e.msg.replace(/^#(书籍搜索|搜书)\s*/, '').trim()
            if (!keyword) return this.reply('请输入关键词，例如：#书籍搜索 稻妻')

            await this.reply(`🔎 正在搜索：${keyword}`)

            const index = await loadIndex()
            const books = index.books || []

            const hit = []
            for (let i = 0; i < books.length; i++) {
                const b = books[i]
                const no = i + 1
                const titleHit = b.title.includes(keyword)

                let contentHit = false
                let snippet = ''
                const full = path.join(booksRoot, b.file)
                if (fss.existsSync(full)) {
                    try {
                        const content = renderBookTextWithDescription(b.title, await fs.readFile(full, 'utf8'), b.desc)
                        const idx = content.indexOf(keyword)
                        if (idx >= 0) {
                            contentHit = true
                            const start = Math.max(0, idx - 36)
                            const end = Math.min(content.length, idx + keyword.length + 48)
                            snippet = content.slice(start, end).replace(/\s+/g, ' ').trim()
                        }
                    } catch {
                        contentHit = false
                    }
                }

                if (titleHit || contentHit) {
                    hit.push({ ...b, no, titleHit, contentHit, snippet })
                }
            }

            if (!hit.length) return this.reply(`未找到关键词“${keyword}”相关书籍（已检索书名+正文）`)

            let session = this.saveSession({
                type: 'search',
                results: hit.map(b => ({ type: 'book', name: b.title, snippet: b.snippet || '' }))
            })

            const lines = hit.map(b => {
                const flag = b.titleHit && b.contentHit
                    ? '【书名+正文】'
                    : b.titleHit
                        ? '【书名】'
                        : '【正文】'
                if (b.contentHit && b.snippet) {
                    return `${b.no}. ${b.title} ${flag}\n  ↳ ${b.snippet}`
                }
                return `${b.no}. ${b.title} ${flag}`
            })

            const header = [
                `🔎 关键词：${keyword}`,
                `共找到 ${hit.length} 本`,
                '可直接发送 #书名 阅读；也可引用本搜索结果发送序号（可加“图片”）'
            ]

            // QQ 单条过长可能不下发，按块发送
            session = await this.replyChunkedListWithSession(header, lines, 10, session)
            return true
        } catch (err) {
            logger.error('[bookdex.searchBooks] ', err)
            return this.reply(`搜索失败：${err?.message || err}`)
        }
    }

    userKey() {
        return `${this.e.self_id || 'bot'}:${this.e.group_id || this.e.user_id || 'u'}`
    }

    getUserSessions() {
        loadHelpSessionCache()
        const sessions = (helpSessionCache.get(this.userKey()) || []).filter(isValidTrackedSession)
        if (sessions.length !== (helpSessionCache.get(this.userKey()) || []).length) {
            helpSessionCache.set(this.userKey(), sessions)
            persistHelpSessionCache()
        }
        return sessions
    }

    saveSession(session) {
        loadHelpSessionCache()
        if (!isValidTrackedSession(session)) return null
        const normalized = {
            ...session,
            sid: session.sid || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            at: Date.now(),
            messageIds: [...new Set((session.messageIds || []).map(id => String(id)).filter(Boolean))]
        }

        const maxAge = 1 * 60 * 60 * 1000
        const now = Date.now()
        const sessions = this.getUserSessions().filter(item => item && now - Number(item.at || 0) < maxAge)
        const idx = sessions.findIndex(item => item.sid === normalized.sid)
        if (idx >= 0) sessions[idx] = normalized
        else sessions.push(normalized)

        sessions.sort((a, b) => Number(a.at || 0) - Number(b.at || 0))
        const trimmed = sessions.slice(-60)
        helpSessionCache.set(this.userKey(), trimmed)
        persistHelpSessionCache()
        return normalized
    }

    appendSessionMessageIds(session, replyRes) {
        if (!isValidTrackedSession(session) || !replyRes) return session
        if (isReplyError(replyRes)) return session

        const ids = []
        if (Array.isArray(replyRes.message_id)) ids.push(...replyRes.message_id)
        else if (replyRes.message_id) ids.push(replyRes.message_id)
        if (!ids.length) return session

        return this.saveSession({
            ...session,
            messageIds: [...(session.messageIds || []), ...ids]
        })
    }

    async replyWithSession(msg, session, quote = false, data = {}) {
        const res = await this.reply(msg, quote, data)
        if (isReplyError(res)) throw makeReplyError(res)
        if (!isValidTrackedSession(session)) return res
        return this.appendSessionMessageIds(session, res)
    }

    async replyAdaptiveForwardBatch(messages, session = null) {
        const list = (messages || []).filter(Boolean)
        if (!list.length) return session

        try {
            return await this.replyWithSession(await Bot.makeForwardArray(list), session)
        } catch (err) {
            if (list.length === 1) {
                const only = list[0]
                if (typeof only === 'string') {
                    const smaller = splitTextPages(only, Math.max(300, Math.floor(TEXT_PAGE_CHARS / 2)))
                    if (smaller.length > 1 && smaller.length < list.length + 2) return this.replyAdaptiveForwardBatch(smaller, session)
                }
                throw err
            }
            const mid = Math.ceil(list.length / 2)
            session = await this.replyAdaptiveForwardBatch(list.slice(0, mid), session)
            return this.replyAdaptiveForwardBatch(list.slice(mid), session)
        }
    }

    async replyForwardBatchesWithSession(messages, session = null, batchSize = 8) {
        const list = (messages || []).filter(Boolean)
        if (!list.length) return session
        const tracked = isValidTrackedSession(session)

        for (let i = 0; i < list.length; i += batchSize) {
            const batch = list.slice(i, i + batchSize)
            session = await this.replyAdaptiveForwardBatch(batch, session)
        }
        return tracked ? session : true
    }

    async replyChunkedListWithSession(headerLines, lines, size = 30, session = null) {
        const header = (headerLines || []).filter(Boolean).join('\n')
        const chunks = chunkLines(lines || [], size).map(part => part.join('\n'))

        if (header) session = await this.replyWithSession(header, session)
        if (!chunks.length) return session
        return this.replyForwardBatchesWithSession(chunks, session)
    }

    async sendTxtFallback(text, fallbackTitle = '', session = null) {
        const tracked = isValidTrackedSession(session)
        const { title, body } = splitLeadingTitle(text, fallbackTitle)
        const content = [title, body].filter(Boolean).join('\n\n') || String(text || '')
        const base = slugify(title || fallbackTitle || 'bookdex')
        const file = path.join(tmpRoot, `${base || 'bookdex'}-${Date.now()}.txt`)
        await fs.writeFile(file, content, 'utf8')

        const notice = '合并消息发送失败，已改为 txt 文件发送'
        if (tracked) session = await this.replyWithSession(notice, session)
        else await this.reply(notice)

        if (tracked) session = await this.replyWithSession(segment.file(`file://${file}`, path.basename(file)), session)
        else await this.reply(segment.file(`file://${file}`, path.basename(file)))
        return tracked ? (session || true) : true
    }

    async replyStructuredText(text, fallbackTitle = '', session = null) {
        const tracked = isValidTrackedSession(session)
        const { title, body } = splitLeadingTitle(text, fallbackTitle)
        if (title) session = await this.replyWithSession(title, session)
        else if (!tracked) await this.reply(fallbackTitle || '')
        if (!body) return tracked ? (session || true) : true
        const chunks = splitTextPages(body, TEXT_PAGE_CHARS)
        if (!title && chunks.length <= 1) {
            if (!tracked) {
                await this.reply(body)
                return true
            }
            return this.replyWithSession(body, session)
        }
        try {
            return await this.replyForwardBatchesWithSession(chunks, tracked ? session : null, TEXT_FORWARD_BATCH_SIZE)
        } catch {
            return this.sendTxtFallback(text, fallbackTitle, tracked ? session : null)
        }
    }

    // replyContent
    async replyContent(title, text, wantImage = false, session = null, item = null) {
        const tracked = isValidTrackedSession(session)
        let rawText = String(text || "").trim()
        let url = ""

        // 1. 先把缓存带过来的链接从正文里拔出来，保证后续正则不受影响
        const linkRegex = /(https:\/\/baike\.mihoyo\.com\/ys\/obc\/content\/\d+\/detail\?bbs_presentation_style=no_header&visit_device=pc)/i
        const linkMatch = rawText.match(linkRegex)

        if (linkMatch) {
            url = linkMatch[1]
            rawText = rawText.replace(linkMatch[0], "").trim()
        } else if (item?.id || item?.pageId) {
            const id = item.id || item.pageId
            url = `https://baike.mihoyo.com/ys/obc/content/${id}/detail?bbs_presentation_style=no_header&visit_device=pc`
        }

        // 2. 核心分流：图片版不需要任何正文标题（渲染引擎自带），文字版保留一个正文标题
        let textForText = rawText
        let textForImage = rawText

        // 2.5 处理《林间风》这类模块名等于书名导致的标题双黄蛋，用正则把正文里单独成行的【书名】全部吃掉，因为等下标题会单独在群聊气泡顶端发
        if (title) {
            const safeTitle = String(title).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
            // 匹配独立成行的标题（允许带中括号，兼容可能存在的首尾空格）
            const headingRegex = new RegExp(`^\\s*【?${safeTitle}】?\\s*$`, "gm")
            
            // 文字版：只保留第一次出现的标题，干掉后续重复的
            let matchCount = 0
            textForText = textForText.replace(headingRegex, (match) => {
                matchCount++
                return matchCount === 1 ? match.trim() : ""
            })
            textForText = textForText.replace(/\n{3,}/g, "\n\n").trim()
            
            // 图片版：无条件吃掉所有标题
            textForImage = textForImage.replace(headingRegex, "")
            textForImage = textForImage.replace(/\n{3,}/g, "\n\n").trim()
        }

        const chatTitle = url ? `【${title}】\n${url}` : `【${title}】`

        if (wantImage) {
            try {
                // 发图片时，丢给渲染引擎的是 textForImage（绝对没有书名）
                const imgs = await renderTextAsImages(title, textForImage)

                if (chatTitle) {
                    if (tracked) session = await this.replyWithSession(chatTitle, session)
                    else {
                        const res = await this.reply(chatTitle)
                        if (isReplyError(res)) throw makeReplyError(res, "title reply failed")
                    }
                }

                if (imgs.length <= 1) {
                    for (const img of imgs) {
                        if (tracked) {
                            session = await this.replyWithSession(segment.image(`file://${img}`), session)
                        } else {
                            const res = await this.reply(segment.image(`file://${img}`))
                            if (isReplyError(res)) throw makeReplyError(res, "image reply failed")
                        }
                    }
                    return tracked ? (session || true) : true
                }

                const imageMsgs = imgs.map(img => segment.image(`file://${img}`))
                if (tracked) {
                    session = await this.replyForwardBatchesWithSession(imageMsgs, session, 4)
                    return session || true
                }
                await this.replyForwardBatchesWithSession(imageMsgs, null, 4)
                return true
            } catch {
                await this.reply("图片消息发送失败，已改为 txt 文件发送")
                return this.sendTxtFallback(textForText, chatTitle, tracked ? session : null)
            }
        }
        
        // 发纯文字时，回复的是 textForText（保留了第一个书名）
        // 正文里带图时按原位置内联图片（对齐星铁）
        if (item && hasInlineImages(item)) {
            try {
                const nodes = buildInlineNodes(item)
                if (nodes.some(node => node.type === 'image')) {
                    return await this.replyInlineNodes(chatTitle, nodes, tracked ? session : null)
                }
            } catch (err) {
                logger.warn('[bookdex.inlineNodes]', err?.message || err)
            }
        }
        return this.replyStructuredText(textForText, chatTitle, tracked ? session : null)
    }

    /**
     * 语音条目回复：正文（文本或图片）照常发，语音紧跟一条。
     *
     * 引用语音列表 / 语音搜索结果发「序号」→ 文本 + 语音；发「序号图片」→ 图片 + 语音。
     * 「序号语音」保留但等价于「序号」，见 README「序号规则」。
     *
     * 为什么不是同一条消息：语音在 QQ 里是独立的消息类型，和文本/图片塞进同一条时
     * 客户端只留语音（NapCat 日志显示 [文本,语音] / [图片,语音] 都发出去了，群里只剩语音），
     * 所以只能正文一条、语音紧跟一条。
     */
    async replyVoiceContent(entry, wantImage = false, session = null) {
        const title = `${entry.role}语音`
        const audioUrl = String(entry.audioUrl || "").trim()
        // 有音频时不写「【语音】可播放」（语音马上跟着来）；没有音频时保留「缺失」提示
        const text = renderVoiceEntryText(entry, { audioFlag: !audioUrl })
        const ret = await this.replyContent(title, text, wantImage, session)
        if (!audioUrl) return ret

        try {
            const res = await sendVoiceRecord(this.e, audioUrl)
            if (isReplyError(res)) logger.warn("[bookdex.replyVoiceContent] 语音发送失败：", res?.message || res)
        } catch (err) {
            logger.warn("[bookdex.replyVoiceContent] 语音发送失败：", err?.message || err)
        }
        return ret
    }

    // replyPlotContent
    /* ── 扩展频道（图鉴类，可在网页设置里勾选频道与模块）──────────────── */

    /** 图鉴帮助：列出频道、条数、网页地址与用法 */
    async extraChannelHelp() {
        const status = await extraChannelStatus()
        const lines = ['📖 图鉴类频道（在网页设置里勾选要哪些频道、哪些模块）']
        for (const ch of status) {
            lines.push(`${ch.enabled ? '✅' : '⛔'} ${ch.name}（${ch.itemCount} 条）`)
            lines.push(`    用法：#${ch.name}帮助 / #${ch.name} <名字> / #${ch.name}搜索 <关键词>`)
            lines.push(`    网页：${ch.wikiUrl}`)
        }
        lines.push('更新：#图鉴更新（全部） / #<频道>更新 / #<频道>强制更新（仅主人）')
        return this.reply(lines.join('\n'))
    }

    /** #<频道>帮助[页码]：列条目，再引用本条发序号读正文 */
    async extraChannelList() {
        const match = String(this.e.msg || '').match(/^#(.+?)帮助(\d*)$/)
        const channel = extraChannelByName(match?.[1])
        if (!channel) return false
        const page = Math.max(1, Number(match[2] || 1))
        const index = await loadExtraIndex(channel.key)
        const items = index.items || []
        if (!items.length) return this.reply(`还没有${channel.name}数据，请先执行 #${channel.name}更新`)
        const pageSize = 50
        const totalPages = Math.max(1, Math.ceil(items.length / pageSize))
        const current = Math.min(page, totalPages)
        const slice = items.slice((current - 1) * pageSize, current * pageSize)
        const session = this.saveSession({ type: 'extra', channel: channel.key, items: slice.map(it => ({ id: it.id, name: it.name })) })
        const lines = slice.map((it, i) => `${(current - 1) * pageSize + i + 1}. ${it.name}`)
        return this.replyChunkedListWithSession([
            `${channel.name}（共 ${items.length} 条，第 ${current}/${totalPages} 页）`,
            '引用本条后发序号查看内容（可加“图片”）',
            `翻页用 #${channel.name}帮助${current + 1}｜网页 ${await channelWikiUrl(channel.key)}`
        ], lines, 40, session)
    }

    /** #<频道>搜索 <关键词>：只搜本地已下载的标题 */
    async extraChannelSearch() {
        const match = String(this.e.msg || '').match(/^#(.+?)搜索\s*(.+)$/)
        const channel = extraChannelByName(match?.[1])
        const keyword = String(match?.[2] || '').trim()
        if (!channel || !keyword) return false
        const hits = await searchExtraIndex(channel.key, keyword)
        if (!hits.length) return this.reply(`${channel.name}里没有搜到「${keyword}」`)
        const session = this.saveSession({ type: 'extra', channel: channel.key, items: hits.map(it => ({ id: it.id, name: it.name })) })
        const lines = hits.map((it, i) => `${i + 1}. ${it.name}`)
        return this.replyChunkedListWithSession([`${channel.name}搜索「${keyword}」：找到 ${hits.length} 条`, '引用本条后发序号查看内容'], lines, 40, session)
    }

    /** 读取一个扩展频道条目（正文 + 原位置内联图片） */
    async replyExtraItem(item, session = null, wantImage = false) {
        const chatTitle = item.url ? `${item.name}\n${item.url}` : item.name
        const text = (item.richSections || []).map(sec => `【${sec.title}】\n${sec.text || ''}`).join('\n\n').trim()
        if (wantImage) {
            try {
                return await this.replyRichItemContent(item, chatTitle, text, wantImage, session, item.meta || [])
            } catch (err) {
                logger.warn('[bookdex.extraItem]', err?.message || err)
            }
        }
        if (hasInlineImages(item)) {
            try {
                const nodes = buildInlineNodes(item)
                if (nodes.some(node => node.type === 'image')) return await this.replyInlineNodes(chatTitle, nodes, session)
            } catch (err) {
                logger.warn('[bookdex.extraItem]', err?.message || err)
            }
        }
        if (!text) return this.reply(`${item.name}：当前勾选的模块没有可用内容，可在网页设置里放开对应模块`)
        return this.replyContent(item.name, text, false, session, item)
    }

    /** #<频道> <名字>：按名字读条目 */
    async extraChannelLookup() {
        const match = String(this.e.msg || '').match(/^#(.+?)\s+(.+)$/)
        const channel = extraChannelByName(match?.[1])
        if (!channel) return false
        const keyword = this.trimOutputSuffix(String(match[2] || '').trim())
        if (!keyword) return false
        const { wantImage } = this.outputMode(match[2] || '')
        const found = await findExtraItemByName(channel.key, keyword)
        if (found?.item) {
            const item = await loadExtraItem(channel.key, found.item.id)
            if (!item) return this.reply(`这条${channel.name}内容还没有下载到本地，可以先执行 #${channel.name}更新`)
            return this.replyExtraItem(item, null, wantImage)
        }
        if (found?.ambiguous?.length) {
            const session = this.saveSession({ type: 'extra', channel: channel.key, items: found.ambiguous.map(it => ({ id: it.id, name: it.name })) })
            return this.replyChunkedListWithSession([`${channel.name}里匹配到 ${found.ambiguous.length} 条，引用本条后发序号选择`], found.ambiguous.map((it, i) => `${i + 1}. ${it.name}`), 40, session)
        }
        return this.reply(`${channel.name}里没有「${keyword}」；可先 #${channel.name}更新 拉取，或 #${channel.name}搜索 <关键词>`)
    }

    /** #<频道>更新 / 强制更新：按网页里的模块勾选拉取 */
    async updateExtraChannel() {
        const match = String(this.e.msg || '').match(/^#(.+?)更新$/)
        const channel = extraChannelByName(match?.[1])
        if (!channel) return false
        await this.reply(`开始更新${channel.name}（按网页里勾选的模块），请稍等…`)
        const reporter = this.makeUpdateReporter(`${channel.name}更新`, true)
        try {
            const ret = await fetchExtraChannel(channel.key, reporter)
            if (ret.skipped) return this.reply(`${channel.name}在网页设置里是关闭状态，先打开再更新`)
            return this.replySummary([{ label: channel.name, total: ret.total, updated: ret.updated, failed: ret.failed }], `${channel.name}更新完成`)
        } catch (error) {
            logger.error('[bookdex.extraUpdate]', error)
            return this.reply(`${channel.name}更新失败：${formatFetchError(error)}`)
        }
    }

    async forceUpdateExtraChannel() {
        const match = String(this.e.msg || '').match(/^#(.+?)强制更新$/)
        const channel = extraChannelByName(match?.[1])
        if (!channel) return false
        await this.reply(`开始强制核对${channel.name}：逐条重新解析（按当前勾选），条目多时较慢…`)
        const reporter = this.makeUpdateReporter(`${channel.name}强制核对`, true)
        try {
            const ret = await fetchExtraChannel(channel.key, reporter, { deepCompare: true })
            return this.replySummary([{ label: channel.name, total: ret.total, updated: ret.updated, failed: ret.failed }], `${channel.name}强制核对完成`)
        } catch (error) {
            logger.error('[bookdex.extraForce]', error)
            return this.reply(`${channel.name}强制核对失败：${formatFetchError(error)}`)
        }
    }

    /** 图鉴频道的更新汇总：[{label,total,updated,failed}] → 一条文本 */
    async replySummary(results = [], title = '图鉴更新完成') {
        const list = (results || []).map(r => ({
            label: String(r.label || ''),
            total: Number(r.total || 0),
            updated: Number(r.updated || 0),
            failed: Number(r.failed || 0)
        }))
        const lines = [`${title}：共 ${list.reduce((n, r) => n + r.total, 0)} 条`]
        for (const r of list) {
            lines.push(`${r.label}：扫描 ${r.total}，实际覆盖 ${r.updated}${r.failed ? `，失败 ${r.failed}` : ''}`)
        }
        if (list.length && list.every(r => !r.updated)) lines.push('本轮没有检测到增量内容')
        return this.reply(lines.join('\n'))
    }

    /** #图鉴更新：按配置更新所有已启用的图鉴频道 */
    async updateAllExtraChannels() {
        await this.reply(`开始更新图鉴类频道（共 ${EXTRA_CHANNELS.length} 个，按网页勾选），请稍等…`)
        const reporter = this.makeUpdateReporter('图鉴更新', true)
        const results = await fetchAllExtraChannels(reporter)
        return this.replySummary(results.map(r => ({ label: r.label, total: r.total, updated: r.updated, failed: r.failed })), '图鉴更新完成')
    }

    /** 正文 + 原位置内联图片：文本页与图片按顺序进合并转发（对齐星铁） */
    async replyInlineNodes(chatTitle, nodes, session = null) {
        const tracked = isValidTrackedSession(session)
        if (chatTitle) {
            if (tracked) session = await this.replyWithSession(chatTitle, session)
            else {
                const res = await this.reply(chatTitle)
                if (isReplyError(res)) throw makeReplyError(res, 'title reply failed')
            }
        }
        const messages = (nodes || [])
            .map(node => (node.type === 'image' ? segment.image(node.url) : node.text))
            .filter(Boolean)
        if (!messages.length) return tracked ? (session || true) : true
        if (tracked) {
            session = await this.replyForwardBatchesWithSession(messages, session, TEXT_FORWARD_BATCH_SIZE)
            return session || true
        }
        await this.replyForwardBatchesWithSession(messages, null, TEXT_FORWARD_BATCH_SIZE)
        return true
    }

    async replyPlotContent(item, wantImage = false, session = null) {
        const text = renderPlotText(item, "full")

        if (!wantImage) return this.replyContent(item.name, text, false, session, item)

        const id = item?.id || item?.pageId || ""
        const url = id ? `https://baike.mihoyo.com/ys/obc/content/${id}/detail?bbs_presentation_style=no_header&visit_device=pc` : ""
        const chatTitle = url ? `${item.name}\n${url}` : item.name

        const tracked = isValidTrackedSession(session)
        try {
            if (chatTitle) {
                if (tracked) session = await this.replyWithSession(chatTitle, session)
                else {
                    const res = await this.reply(chatTitle)
                    if (isReplyError(res)) throw makeReplyError(res, "title reply failed")
                }
            }

            const imgs = await renderPlotRichImages(item, text)
            if (imgs.length <= 1) {
                for (const img of imgs) {
                    if (tracked) {
                        session = await this.replyWithSession(segment.image(`file://${img}`), session)
                    } else {
                        const res = await this.reply(segment.image(`file://${img}`))
                        if (isReplyError(res)) throw makeReplyError(res, "plot rich image reply failed")
                    }
                }
                return tracked ? (session || true) : true
            }

            const imageMsgs = imgs.map(img => segment.image(`file://${img}`))
            if (tracked) {
                session = await this.replyForwardBatchesWithSession(imageMsgs, session, 4)
                return session || true
            }
            await this.replyForwardBatchesWithSession(imageMsgs, null, 4)
            return true
        } catch {
            await this.reply("剧情富文本图片发送失败，已改为 txt 文件发送")
            return this.sendTxtFallback(text, chatTitle, tracked ? session : null)
        }
    }

    // replyRichItemContent
    async replyRichItemContent(item, title, text, wantImage = false, session = null, meta = []) {
        if (!wantImage) return this.replyContent(title, text, false, session, item)

        const id = item?.id || item?.pageId || ""
        const url = id ? `https://baike.mihoyo.com/ys/obc/content/${id}/detail?bbs_presentation_style=no_header&visit_device=pc` : ""
        const chatTitle = url ? `${title}\n${url}` : title

        const tracked = isValidTrackedSession(session)
        try {
            if (chatTitle) {
                if (tracked) session = await this.replyWithSession(chatTitle, session)
                else {
                    const res = await this.reply(chatTitle)
                    if (isReplyError(res)) throw makeReplyError(res, "title reply failed")
                }
            }

            const imgs = await renderRichItemImages(item, { title, fallbackText: text, meta })
            if (imgs.length <= 1) {
                for (const img of imgs) {
                    if (tracked) {
                        session = await this.replyWithSession(segment.image(`file://${img}`), session)
                    } else {
                        const res = await this.reply(segment.image(`file://${img}`))
                        if (isReplyError(res)) throw makeReplyError(res, "rich image reply failed")
                    }
                }
                return tracked ? (session || true) : true
            }
            const imageMsgs = imgs.map(img => segment.image(`file://${img}`))
            if (tracked) return this.replyForwardBatchesWithSession(imageMsgs, session, 4)
            await this.replyForwardBatchesWithSession(imageMsgs, null, 4)
            return true
        } catch {
            await this.reply("富文本图片发送失败，已改为 txt 文件发送")
            return this.sendTxtFallback(text, chatTitle, tracked ? session : null)
        }
    }

    getBackpackImageUrls(item = {}) {
        return [...new Set([
            ...(item.imageUrls || []),
            ...(item.sections || []).flatMap(sec => sec.images || [])
        ].map(url => String(url || '').trim()).filter(Boolean))]
    }


    // replyBackpackContent
    async replyBackpackContent(item, wantImage = false, session = null) {
        const text = renderBackpackText(item)
        const imageUrls = this.getBackpackImageUrls(item)

        if (!wantImage && !imageUrls.length) return this.replyContent(item.name, text, false, session, item)

        const id = item?.id || item?.pageId || ""
        const url = id ? `https://baike.mihoyo.com/ys/obc/content/${id}/detail?bbs_presentation_style=no_header&visit_device=pc` : ""
        const chatTitle = url ? `${item.name}\n${url}` : item.name

        const tracked = isValidTrackedSession(session)
        try {
            if (chatTitle) {
                if (tracked) session = await this.replyWithSession(chatTitle, session)
                else {
                    const res = await this.reply(chatTitle)
                    if (isReplyError(res)) throw makeReplyError(res, "title reply failed")
                }
            }

            const messages = []
            if (wantImage) {
                const imgs = await renderRichItemImages(item, { title: item.name, fallbackText: text })
                messages.push(...imgs.map(img => segment.image(`file://${img}`)))
            } else {
                messages.push(...splitTextPages(text, TEXT_PAGE_CHARS))
            }
            messages.push(...imageUrls.map(url => segment.image(url)))
            return this.replyForwardBatchesWithSession(messages, tracked ? session : null, TEXT_FORWARD_BATCH_SIZE)
        } catch {
            if (!tracked) await this.reply("合并消息发送失败，已改为 txt 文件发送")
            return this.sendTxtFallback(text, chatTitle, tracked ? session : null)
        }
    }

    outputMode(raw = '') {
        const text = String(raw || '').trim()
        return {
            wantImage: /图片$/.test(text),
            // 语音条目的音频已并入「序号」的回复（见 replyVoiceContent），这里只作写法识别
            wantVoice: /语音$/.test(text),
            wantText: !/图片$/.test(text)
        }
    }

    trimOutputSuffix(raw = '') {
        return String(raw || '').replace(/(文本|图片|语音)$/, '').trim()
    }

    async getQuotedMessageId() {
        if (this.e.reply_id) return String(this.e.reply_id)
        if (this.e.quote?.id) return String(this.e.quote.id)

        if (this.e.getReply) {
            try {
                const reply = await this.e.getReply()
                if (reply?.message_id) return String(reply.message_id)
            } catch { }
        }

        return ''
    }

    hasReplyContext() {
        if (this.e.reply_id || this.e.quote?.id) return true
        return Array.isArray(this.e.message) && this.e.message.some(i => i?.type === 'reply')
    }

    async getMatchedSessionForIndex() {
        const sessions = this.getUserSessions()
        if (!sessions.length) return null

        const quotedId = await this.getQuotedMessageId()
        if (!quotedId) return null // 强制要求必须引用机器人发送的消息

        // 匹配被引用的消息 ID
        for (let i = sessions.length - 1; i >= 0; i--) {
            const session = sessions[i]
            const ids = (session.messageIds || []).map(String)
            if (ids.includes(quotedId)) return session
        }

        return null
    }

    async pickByIndex() {
        const raw = String(this.e.msg || '').trim()
        const normalized = raw
            .replace(/[＃#]/g, '')
            .replace(/[０-９]/g, ch => String(ch.charCodeAt(0) - 65248))
            .replace(/\s+/g, '')
        const idx = Number(normalized.replace(/(文本|图片|语音)$/, ''))
        if (!idx || idx < 1) return false

        // 「序号语音」与「序号」等价：语音已随文本/图片一起回，不再单独成条
        const { wantImage } = this.outputMode(normalized)
        const session = await this.getMatchedSessionForIndex()

        // 仅在“引用了 bookdex 自己发出的消息”时响应纯数字，否则静默
        if (!session) return false

        // 1) 优先按最近帮助类型分发

        if (session?.type === 'role' && Array.isArray(session.roles)) {
            const meta = session.roles[idx - 1]
            if (!meta) return this.reply('序号超出范围，请先发送 #角色故事帮助')
            const file = path.join(storyRoot, `${slugify(meta.name)}.json`)
            if (!fss.existsSync(file)) return this.reply(`未找到角色故事：${meta.name}`)
            const role = JSON.parse(await fs.readFile(file, 'utf8'))
            const text = renderRoleStoryText(role, 'story')
            return this.replyRichItemContent(role, `${role.name}故事`, text, wantImage)
        }

        if (session?.type === 'relic' && Array.isArray(session.relics)) {
            const meta = session.relics[idx - 1]
            if (!meta) return this.reply('序号超出范围，请先发送 #圣遗物帮助')
            const file = path.join(relicRoot, `${slugify(meta.name)}.json`)
            if (!fss.existsSync(file)) return this.reply(`未找到圣遗物故事：${meta.name}`)
            const set = JSON.parse(await fs.readFile(file, 'utf8'))
            const text = renderRelicText(set)
            return this.replyRichItemContent(set, `${set.name}圣遗物故事`, text, wantImage)
        }

        if (session?.type === 'voice-role' && Array.isArray(session.roles)) {
            const meta = session.roles[idx - 1]
            if (!meta) return this.reply('序号超出范围，请先发送 #语音帮助')
            const file = path.join(voiceRoot, `${slugify(meta.name)}.json`)
            if (!fss.existsSync(file)) return this.reply(`未找到角色语音：${meta.name}`)
            const voice = JSON.parse(await fs.readFile(file, 'utf8'))
            const tab = pickDefaultVoiceTab(voice)
            const entries = (tab.items || []).map(item => ({ role: voice.name, lang: tab.lang, ...item }))
            const nextSession = this.saveSession({ type: 'voice-entry', role: voice.name, lang: tab.lang, entries })
            const text = renderVoiceListText(voice, false)
            return this.replyContent(`${voice.name}语音列表`, text, wantImage, nextSession)
        }

        if (session?.type === 'plot' && Array.isArray(session.plots)) {
            const meta = session.plots[idx - 1]
            if (!meta) return this.reply('序号超出范围，请先发送 #剧情帮助')
            const file = resolvePlotFile(meta)
            if (!file || !fss.existsSync(file)) return this.reply(`未找到剧情文本：${meta.name}`)
            const item = JSON.parse(await fs.readFile(file, 'utf8'))
            const text = renderPlotText(item, 'full')
            return this.replyPlotContent(item, wantImage)
        }

        if (session?.type === 'map' && Array.isArray(session.maps)) {
            const meta = session.maps[idx - 1]
            if (!meta) return this.reply('序号超出范围，请先发送 #地图文本帮助')
            const file = resolveMapFile(meta)
            if (!file || !fss.existsSync(file)) return this.reply(`未找到地图文本：${meta.name}`)
            const item = JSON.parse(await fs.readFile(file, 'utf8'))
            const text = renderMapText(item, 'full')
            return this.replyRichItemContent(item, item.name, text, wantImage)
        }

        if (session?.type === 'anecdote' && Array.isArray(session.anecdotes)) {
            const meta = session.anecdotes[idx - 1]
            if (!meta) return this.reply('序号超出范围，请先发送 #角色逸闻帮助')
            const file = resolveAnecdoteFile(meta)
            if (!file || !fss.existsSync(file)) return this.reply(`未找到角色逸闻：${meta.name}`)
            const item = JSON.parse(await fs.readFile(file, 'utf8'))
            const text = renderAnecdoteText(item, 'full')
            return this.replyRichItemContent(item, item.name, text, wantImage)
        }

        if (session?.type === 'card' && Array.isArray(session.cards)) {
            const meta = session.cards[idx - 1]
            if (!meta) return this.reply('序号超出范围，请先发送 #月谕圣牌帮助')
            const file = resolveCardFile(meta)
            if (!file || !fss.existsSync(file)) return this.reply(`未找到月谕圣牌：${meta.name}`)
            const item = JSON.parse(await fs.readFile(file, 'utf8'))
            const text = renderCardText(item, 'full')
            return this.replyRichItemContent(item, item.name, text, wantImage)
        }

        if (session?.type === 'backpack' && Array.isArray(session.backpacks)) {
            const meta = session.backpacks[idx - 1]
            if (!meta) return this.reply('序号超出范围，请先发送 #背包帮助')
            const file = resolveBackpackFile(meta)
            if (!file || !fss.existsSync(file)) return this.reply(`未找到背包：${meta.name}`)
            const item = JSON.parse(await fs.readFile(file, 'utf8'))
            return this.replyBackpackContent(item, wantImage)
        }

        if (session?.type === 'voice-entry' && Array.isArray(session.entries)) {
            const entry = session.entries[idx - 1]
            if (!entry) return this.reply('序号超出范围，请先重新打开语音列表')
            return this.replyVoiceContent(entry, wantImage)
        }

        if (session?.type === 'weapon' && Array.isArray(session.weapons)) {
            const meta = session.weapons[idx - 1]
            if (!meta) return this.reply('序号超出范围，请先发送 #武器帮助')
            const file = path.join(weaponRoot, `${slugify(meta.name)}.json`)
            if (!fss.existsSync(file)) return this.reply(`未找到武器：${meta.name}`)
            const weapon = JSON.parse(await fs.readFile(file, 'utf8'))
            const text = renderWeaponText(weapon)
            return this.replyRichItemContent(weapon, `${weapon.name}武器故事`, text, wantImage)
        }

        if (session?.type === 'extra' && Array.isArray(session.items)) {
            const meta = session.items[idx - 1]
            if (!meta) return this.reply('序号超出范围，请先重新打开该频道')
            const item = await loadExtraItem(session.channel, meta.id)
            if (!item) return this.reply('这条内容还没有下载到本地，可以先执行对应频道更新')
            return this.replyExtraItem(item, session, wantImage)
        }

        if (session?.type === 'search' && Array.isArray(session.results)) {
            const row = session.results[idx - 1]
            if (!row) return this.reply('序号超出范围，请重新搜索')
            if (row.type === 'book') {
                const bi = await loadIndex()
                const b = (bi.books || []).find(x => x.title === row.name)
                if (!b) return this.reply(`未找到书籍：${row.name}`)
                const full = path.join(booksRoot, b.file)
                const content = await fs.readFile(full, 'utf8')
                return this.replyContent(b.title, renderBookTextWithDescription(b.title, content, b.desc), wantImage)
            }
            if (row.type === 'role') {
                const f = path.join(storyRoot, `${slugify(row.name)}.json`)
                if (!fss.existsSync(f)) return this.reply(`未找到角色故事：${row.name}`)
                const role = JSON.parse(await fs.readFile(f, 'utf8'))
                const text = renderRoleStoryText(role, 'story')
                return this.replyRichItemContent(role, `${role.name}故事`, text, wantImage)
            }
            if (row.type === 'relic') {
                const f = path.join(relicRoot, `${slugify(row.name)}.json`)
                if (!fss.existsSync(f)) return this.reply(`未找到圣遗物故事：${row.name}`)
                const set = JSON.parse(await fs.readFile(f, 'utf8'))
                const text = renderRelicText(set)
                return this.replyRichItemContent(set, `${set.name}圣遗物故事`, text, wantImage)
            }
            if (row.type === 'weapon') {
                const f = path.join(weaponRoot, `${slugify(row.name)}.json`)
                if (!fss.existsSync(f)) return this.reply(`未找到武器：${row.name}`)
                const w = JSON.parse(await fs.readFile(f, 'utf8'))
                const text = renderWeaponText(w)
                return this.replyRichItemContent(w, `${w.name}武器故事`, text, wantImage)
            }
            if (row.type === 'voice') {
                const entry = { role: row.role, lang: row.lang, name: row.voiceName, text: row.text, audioUrl: row.audioUrl }
                return this.replyVoiceContent(entry, wantImage)
            }
            if (row.type === 'plot') {
                const f = resolvePlotFile(row)
                if (!f || !fss.existsSync(f)) return this.reply(`未找到剧情文本：${row.name}`)
                const item = JSON.parse(await fs.readFile(f, 'utf8'))
                return this.replyPlotContent(item, wantImage)
            }
            if (row.type === 'map') {
                const f = resolveMapFile(row)
                if (!f || !fss.existsSync(f)) return this.reply(`未找到地图文本：${row.name}`)
                const item = JSON.parse(await fs.readFile(f, 'utf8'))
                const text = renderMapText(item, 'full')
                return this.replyRichItemContent(item, item.name, text, wantImage)
            }
            if (row.type === 'anecdote') {
                const f = resolveAnecdoteFile(row)
                if (!f || !fss.existsSync(f)) return this.reply(`未找到角色逸闻：${row.name}`)
                const item = JSON.parse(await fs.readFile(f, 'utf8'))
                const text = renderAnecdoteText(item, 'full')
                return this.replyRichItemContent(item, item.name, text, wantImage)
            }
            if (row.type === 'card') {
                const f = resolveCardFile(row)
                if (!f || !fss.existsSync(f)) return this.reply(`未找到月谕圣牌：${row.name}`)
                const item = JSON.parse(await fs.readFile(f, 'utf8'))
                const text = renderCardText(item, 'full')
                return this.replyRichItemContent(item, item.name, text, wantImage)
            }
            if (row.type === 'backpack') {
                const f = resolveBackpackFile(row)
                if (!f || !fss.existsSync(f)) return this.reply(`未找到背包：${row.name}`)
                const item = JSON.parse(await fs.readFile(f, 'utf8'))
                return this.replyBackpackContent(item, wantImage)
            }
            if (EXTRA_CHANNELS.some(channel => channel.key === row.type)) {
                const item = await loadExtraItem(row.type, row.id)
                if (!item) return this.reply(`未找到${row.type}条目：${row.name}`)
                return this.replyExtraItem(item, session, wantImage)
            }
        }

        // 2) 默认按书籍序号（仅限已有书籍帮助/搜索会话）
        if (!session.books?.length) return false

        const book = session.books[idx - 1]
        if (!book) return this.reply('序号超出范围，请先发送 #书籍帮助')

        const full = path.join(booksRoot, book.file)
        if (!fss.existsSync(full)) return this.reply(`书籍文件不存在：${book.title}`)
        const content = await fs.readFile(full, 'utf8')
        return this.replyContent(book.title, renderBookTextWithDescription(book.title, content, book.desc), wantImage)
    }

    async pickByTitle() {
        const raw = this.e.msg.replace(/^#/, '').trim()
        if (!raw || raw.length < 2) return false
        if (/^书籍(帮助\d*|导入)$/.test(raw)) return false

        // 避免拦截喵喵面板变换类命令（如：#五郎面板换莉奈娅101010）
        if (/(面板|面版).*[换变改]|[换变改].*(面板|面版)/.test(raw)) return false

        const { wantImage } = this.outputMode(raw)
        const title = this.trimOutputSuffix(raw)
        const norm = normalizeRoleName(title)

        const index = await loadIndex()
        const books = index.books || []
        const exact = books.find(b => b.title === title)
        const plotsIndex = await loadPlotIndex()
        const plots = plotsIndex.items || []
        const exactPlot = plots.find(item => normalizeRoleName(item.name) === norm || (item.alias || []).includes(norm))
        const mapsIndex = await loadMapIndex()
        const maps = mapsIndex.items || []
        const exactMap = maps.find(item => normalizeRoleName(item.name) === norm || (item.alias || []).includes(norm))
        const anecdotesIndex = await loadAnecdoteIndex()
        const anecdotes = anecdotesIndex.items || []
        const exactAnecdote = anecdotes.find(item => normalizeRoleName(item.name) === norm || (item.alias || []).includes(norm))
        const cardsIndex = await loadCardIndex()
        const cards = cardsIndex.items || []
        const exactCard = cards.find(item => normalizeRoleName(item.name) === norm || (item.alias || []).includes(norm))
        const backpacksIndex = await loadBackpackIndex()
        const backpacks = backpacksIndex.items || []
        const exactBackpack = backpacks.find(item => normalizeRoleName(item.name) === norm || (item.alias || []).includes(norm))
        const storyIndex = await loadStoryIndex()
        const roles = storyIndex.roles || []
        const exactRole = roles.find(item => normalizeRoleName(item.name) === norm || (item.alias || []).includes(norm))
        const voiceIndex = await loadVoiceIndex()
        const voiceRoles = voiceIndex.roles || []
        const exactVoice = voiceRoles.find(item => normalizeRoleName(item.name) === norm || (item.alias || []).includes(norm))
        const relicIndex = await loadRelicIndex()
        const relics = relicIndex.sets || []
        const exactRelic = relics.find(item => normalizeRoleName(item.name) === norm || (item.alias || []).includes(norm))
        const weaponIndex = await loadWeaponIndex()
        const weapons = weaponIndex.weapons || []
        const exactWeapon = weapons.find(item => normalizeRoleName(item.name) === norm || (item.alias || []).includes(norm))

        if (exact) {
            const full = path.join(booksRoot, exact.file)
            if (!fss.existsSync(full)) return this.reply(`书籍文件不存在：${exact.title}`)
            const content = await fs.readFile(full, 'utf8')
            return this.replyContent(exact.title, renderBookTextWithDescription(exact.title, content, exact.desc), wantImage)
        }

        if (exactPlot) {
            const file = resolvePlotFile(exactPlot)
            if (!file || !fss.existsSync(file)) return this.reply(`未找到剧情文本：${exactPlot.name}`)
            const item = JSON.parse(await fs.readFile(file, 'utf8'))
            const text = renderPlotText(item, 'full')
            return this.replyPlotContent(item, wantImage)
        }

        if (exactMap) {
            const file = resolveMapFile(exactMap)
            if (!file || !fss.existsSync(file)) return this.reply(`未找到地图文本：${exactMap.name}`)
            const item = JSON.parse(await fs.readFile(file, 'utf8'))
            const text = renderMapText(item, 'full')
            return this.replyRichItemContent(item, item.name, text, wantImage)
        }

        if (exactAnecdote) {
            const file = resolveAnecdoteFile(exactAnecdote)
            if (!file || !fss.existsSync(file)) return this.reply(`未找到角色逸闻：${exactAnecdote.name}`)
            const item = JSON.parse(await fs.readFile(file, 'utf8'))
            const text = renderAnecdoteText(item, 'full')
            return this.replyRichItemContent(item, item.name, text, wantImage)
        }

        if (exactCard) {
            const file = resolveCardFile(exactCard)
            if (!file || !fss.existsSync(file)) return this.reply(`未找到月谕圣牌：${exactCard.name}`)
            const item = JSON.parse(await fs.readFile(file, 'utf8'))
            const text = renderCardText(item, 'full')
            return this.replyRichItemContent(item, item.name, text, wantImage)
        }

        if (exactBackpack) {
            const file = resolveBackpackFile(exactBackpack)
            if (!file || !fss.existsSync(file)) return this.reply(`未找到背包：${exactBackpack.name}`)
            const item = JSON.parse(await fs.readFile(file, 'utf8'))
            return this.replyBackpackContent(item, wantImage)
        }

        if (exactRole) {
            const file = path.join(storyRoot, `${slugify(exactRole.name)}.json`)
            if (!fss.existsSync(file)) return this.reply(`未找到角色故事：${exactRole.name}`)
            const role = JSON.parse(await fs.readFile(file, 'utf8'))
            const text = renderRoleStoryText(role, 'story')
            return this.replyRichItemContent(role, `${role.name}故事`, text, wantImage)
        }

        if (exactVoice) {
            const file = path.join(voiceRoot, `${slugify(exactVoice.name)}.json`)
            if (!fss.existsSync(file)) return this.reply(`未找到角色语音：${exactVoice.name}`)
            const voice = JSON.parse(await fs.readFile(file, 'utf8'))
            const tab = pickDefaultVoiceTab(voice)
            const session = this.saveSession({
                at: Date.now(),
                type: 'voice-entry',
                role: voice.name,
                lang: tab.lang,
                entries: (tab.items || []).map(item => ({ role: voice.name, lang: tab.lang, ...item }))
            })
            const text = renderVoiceListText(voice, false)
            return this.replyContent(`${voice.name}语音列表`, text, wantImage, session)
        }

        if (exactRelic) {
            const file = path.join(relicRoot, `${slugify(exactRelic.name)}.json`)
            if (!fss.existsSync(file)) return this.reply(`未找到圣遗物故事：${exactRelic.name}`)
            const set = JSON.parse(await fs.readFile(file, 'utf8'))
            const text = renderRelicText(set)
            return this.replyRichItemContent(set, `${set.name}圣遗物故事`, text, wantImage)
        }

        if (exactWeapon) {
            const file = path.join(weaponRoot, `${slugify(exactWeapon.name)}.json`)
            if (!fss.existsSync(file)) return this.reply(`未找到武器：${exactWeapon.name}`)
            const weapon = JSON.parse(await fs.readFile(file, 'utf8'))
            const text = renderWeaponText(weapon)
            return this.replyRichItemContent(weapon, `${weapon.name}武器故事`, text, wantImage)
        }

        const fuzzy = books.find(b => b.title.includes(title) || title.includes(b.title))
        const fuzzyPlot = plots.find(item => {
            const name = normalizeRoleName(item.name)
            return name.includes(norm)
        })
        const fuzzyMap = maps.find(item => {
            const name = normalizeRoleName(item.name)
            return name.includes(norm)
        })
        const fuzzyAnecdote = anecdotes.find(item => {
            const name = normalizeRoleName(item.name)
            return name.includes(norm)
        })
        const fuzzyCard = cards.find(item => {
            const name = normalizeRoleName(item.name)
            return name.includes(norm)
        })
        const fuzzyBackpack = backpacks.find(item => {
            const name = normalizeRoleName(item.name)
            return name.includes(norm)
        })
        const fuzzyRole = roles.find(item => {
            const name = normalizeRoleName(item.name)
            return name.includes(norm)
        })
        const fuzzyVoice = voiceRoles.find(item => {
            const name = normalizeRoleName(item.name)
            return name.includes(norm)
        })
        const fuzzyRelic = relics.find(item => {
            const name = normalizeRoleName(item.name)
            return name.includes(norm)
        })
        const fuzzyWeapon = weapons.find(item => {
            const name = normalizeRoleName(item.name)
            return name.includes(norm)
        })

        if (fuzzy) {
            const full = path.join(booksRoot, fuzzy.file)
            if (!fss.existsSync(full)) return this.reply(`书籍文件不存在：${fuzzy.title}`)
            const content = await fs.readFile(full, 'utf8')
            return this.replyContent(fuzzy.title, renderBookTextWithDescription(fuzzy.title, content, fuzzy.desc), wantImage)
        }

        if (fuzzyPlot) {
            const file = resolvePlotFile(fuzzyPlot)
            if (!file || !fss.existsSync(file)) return this.reply(`未找到剧情文本：${fuzzyPlot.name}`)
            const item = JSON.parse(await fs.readFile(file, 'utf8'))
            const text = renderPlotText(item, 'full')
            return this.replyPlotContent(item, wantImage)
        }

        if (fuzzyMap) {
            const file = resolveMapFile(fuzzyMap)
            if (!file || !fss.existsSync(file)) return this.reply(`未找到地图文本：${fuzzyMap.name}`)
            const item = JSON.parse(await fs.readFile(file, 'utf8'))
            const text = renderMapText(item, 'full')
            return this.replyRichItemContent(item, item.name, text, wantImage)
        }

        if (fuzzyAnecdote) {
            const file = resolveAnecdoteFile(fuzzyAnecdote)
            if (!file || !fss.existsSync(file)) return this.reply(`未找到角色逸闻：${fuzzyAnecdote.name}`)
            const item = JSON.parse(await fs.readFile(file, 'utf8'))
            const text = renderAnecdoteText(item, 'full')
            return this.replyRichItemContent(item, item.name, text, wantImage)
        }

        if (fuzzyCard) {
            const file = resolveCardFile(fuzzyCard)
            if (!file || !fss.existsSync(file)) return this.reply(`未找到月谕圣牌：${fuzzyCard.name}`)
            const item = JSON.parse(await fs.readFile(file, 'utf8'))
            const text = renderCardText(item, 'full')
            return this.replyRichItemContent(item, item.name, text, wantImage)
        }

        if (fuzzyBackpack) {
            const file = resolveBackpackFile(fuzzyBackpack)
            if (!file || !fss.existsSync(file)) return this.reply(`未找到背包：${fuzzyBackpack.name}`)
            const item = JSON.parse(await fs.readFile(file, 'utf8'))
            return this.replyBackpackContent(item, wantImage)
        }

        if (fuzzyRole) {
            const file = path.join(storyRoot, `${slugify(fuzzyRole.name)}.json`)
            if (!fss.existsSync(file)) return this.reply(`未找到角色故事：${fuzzyRole.name}`)
            const role = JSON.parse(await fs.readFile(file, 'utf8'))
            const text = renderRoleStoryText(role, 'story')
            return this.replyRichItemContent(role, `${role.name}故事`, text, wantImage)
        }

        if (fuzzyVoice) {
            const file = path.join(voiceRoot, `${slugify(fuzzyVoice.name)}.json`)
            if (!fss.existsSync(file)) return this.reply(`未找到角色语音：${fuzzyVoice.name}`)
            const voice = JSON.parse(await fs.readFile(file, 'utf8'))
            const tab = pickDefaultVoiceTab(voice)
            const session = this.saveSession({
                at: Date.now(),
                type: 'voice-entry',
                role: voice.name,
                lang: tab.lang,
                entries: (tab.items || []).map(item => ({ role: voice.name, lang: tab.lang, ...item }))
            })
            const text = renderVoiceListText(voice, false)
            return this.replyContent(`${voice.name}语音列表`, text, wantImage, session)
        }

        if (fuzzyRelic) {
            const file = path.join(relicRoot, `${slugify(fuzzyRelic.name)}.json`)
            if (!fss.existsSync(file)) return this.reply(`未找到圣遗物故事：${fuzzyRelic.name}`)
            const set = JSON.parse(await fs.readFile(file, 'utf8'))
            const text = renderRelicText(set)
            return this.replyRichItemContent(set, `${set.name}圣遗物故事`, text, wantImage)
        }

        if (fuzzyWeapon) {
            const file = path.join(weaponRoot, `${slugify(fuzzyWeapon.name)}.json`)
            if (!fss.existsSync(file)) return this.reply(`未找到武器：${fuzzyWeapon.name}`)
            const weapon = JSON.parse(await fs.readFile(file, 'utf8'))
            const text = renderWeaponText(weapon)
            return this.replyRichItemContent(weapon, `${weapon.name}武器故事`, text, wantImage)
        }

        // 图鉴类频道兜底：按名字在扩展频道索引里找（#摩拉肉 / #幕府足轻头 这类裸名字）
        for (const channel of EXTRA_CHANNELS) {
            if (channel.hidden) continue
            const extraHit = await findExtraItemByName(channel.key, title)
            if (extraHit?.item) {
                const extraItem = await loadExtraItem(channel.key, extraHit.item.id)
                if (extraItem) return this.replyExtraItem(extraItem, null, wantImage)
            }
            if (extraHit?.ambiguous?.length) {
                const extraSession = this.saveSession({ type: 'extra', channel: channel.key, items: extraHit.ambiguous.map(it => ({ id: it.id, name: it.name })) })
                return this.replyChunkedListWithSession([`${channel.name}里匹配到 ${extraHit.ambiguous.length} 条，引用本条后发序号选择`], extraHit.ambiguous.map((it, y) => `${y + 1}. ${it.name}`), 40, extraSession)
            }
        }

        return false
    }
}

export default BookDex
