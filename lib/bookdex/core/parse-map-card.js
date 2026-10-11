import { cleanPlotText, htmlToText, sanitizeRichHtml } from './text-volumes.js'
import { parseInteractiveDialogue, parseInteractiveDialogueRich } from './parse-interactive.js'
import { parseGenericPlotComponent, parseGenericPlotComponentRich } from './parse-plot.js'

function parseMapPage(page = {}) {
  const modules = page.modules || []
  const sections = []
  for (const module of modules) {
    const hasInteractive = (module.components || []).some(c => (c.component_id || '') === 'interactive_dialogue')
    if (!hasInteractive) continue
    for (const comp of (module.components || [])) {
      if ((comp.component_id || '') !== 'interactive_dialogue') continue
      const text = parseInteractiveDialogue(comp)
      const html = parseInteractiveDialogueRich(comp)
      if (!text) continue
      sections.push({
        title: (module.name || '').trim() || '交互文本',
        text,
        html
      })
    }
  }
  return sections
}

function renderMapText(item, mode = 'full') {
  const lines = []
  if (mode === 'detail') {
    lines.push(`🗺️ ${item.name}地图文本详情`)
    lines.push(`交互文本段数：${(item.sections || []).length}`)
    ;(item.sections || []).forEach((sec, i) => lines.push(`${i + 1}. ${sec.title || `交互文本 ${i + 1}`}`))
    return lines.join('\n')
  }

  lines.push(`🗺️ ${item.name}地图文本`)
  ;(item.sections || []).forEach((sec, i) => {
    lines.push(`\n【${sec.title || `交互文本 ${i + 1}`}】\n${sec.text || ''}`)
  })
  return lines.join('\n')
}

function parseModuleDialogueLike(module = {}) {
  const texts = []
  for (const comp of (module.components || [])) {
    const txt = parseGenericPlotComponent(comp)
    if (txt) texts.push(txt)
  }
  return cleanPlotText(texts.join('\n\n'))
}

function parseModuleDialogueLikeRich(module = {}) {
  const texts = []
  for (const comp of (module.components || [])) {
    const txt = parseGenericPlotComponentRich(comp)
    if (txt) texts.push(txt)
  }
  return texts.join('\n')
}

function parseAnecdotePage(page = {}) {
  const modules = page.modules || []
  const sections = []
  for (const m of modules) {
    const name = String(m.name || '').trim() || '文本'
    const cids = (m.components || []).map(c => c.component_id || '')

    if (cids.includes('interactive_dialogue')) {
      for (const comp of (m.components || [])) {
        if ((comp.component_id || '') !== 'interactive_dialogue') continue
        const txt = parseInteractiveDialogue(comp)
        const html = parseInteractiveDialogueRich(comp)
        if (!txt) continue
        sections.push({ title: name, text: txt, html })
      }
      continue
    }

    if (cids.includes('rich_base_info')) {
      const txt = parseModuleDialogueLike(m)
      const html = parseModuleDialogueLikeRich(m)
      if (txt) sections.push({ title: name, text: txt, html })
    }
  }
  return sections
}

function renderAnecdoteText(item, mode = 'full') {
  const lines = []
  if (mode === 'detail') {
    lines.push(`📚 ${item.name}角色逸闻详情`)
    lines.push(`文本段数：${(item.sections || []).length}`)
    ;(item.sections || []).forEach((sec, i) => lines.push(`${i + 1}. ${sec.title || `文本 ${i + 1}`}`))
    return lines.join('\n')
  }

  lines.push(`📚 ${item.name}角色逸闻`)
  ;(item.sections || []).forEach((sec, i) => {
    lines.push(`\n【${sec.title || `文本 ${i + 1}`}】\n${sec.text || ''}`)
  })
  return lines.join('\n')
}

function parseCardPage(page = {}) {
  const modules = page.modules || []
  const sections = []
  for (const m of modules) {
    for (const comp of (m.components || [])) {
      if ((comp.component_id || '') !== 'multi_table') continue
      let data = {}
      try { data = JSON.parse(comp.data || '{}') } catch {}
      for (const table of (data.tables || [])) {
        const title = String(table.tab_name || '').trim() || '文本'
        const lines = []
        for (const row of (table.row || [])) {
          const cells = Array.isArray(row) ? row : [row]
          const txt = cells.map(cell => htmlToText(cell || '').trim()).filter(Boolean).join('\n')
          const html = cells.map(cell => sanitizeRichHtml(cell || '').trim()).filter(Boolean).join('<br>')
          if (txt) lines.push({ text: txt, html })
        }
        const text = cleanPlotText(lines.map(line => line.text).join('\n\n'))
        const html = lines.map(line => line.html).filter(Boolean).join('<br><br>')
        if (text) sections.push({ title, text, html })
      }
    }
  }
  return sections
}

function renderCardText(item, mode = 'full') {
  const lines = []
  if (mode === 'detail') {
    lines.push(`🃏 ${item.name}月谕圣牌详情`)
    lines.push(`文本段数：${(item.sections || []).length}`)
    ;(item.sections || []).forEach((sec, i) => lines.push(`${i + 1}. ${sec.title || `文本 ${i + 1}`}`))
    return lines.join('\n')
  }

  lines.push(`🃏 ${item.name}月谕圣牌`)
  ;(item.sections || []).forEach((sec, i) => {
    lines.push(`\n【${sec.title || `文本 ${i + 1}`}】\n${sec.text || ''}`)
  })
  return lines.join('\n')
}

function parseMaterialNameDesc(page = {}) {
  const modules = page.modules || []
  let name = ''
  let desc = ''
  const descHtmlParts = []
  for (const m of modules) {
    for (const comp of (m.components || [])) {
      if ((comp.component_id || '') !== 'material_base_info') continue
      let data = {}
      try { data = JSON.parse(comp.data || '{}') } catch {}
      if (!name) name = String(data.name || '').trim()
      const attrs = Array.isArray(data.attr) ? data.attr : []
      const lines = []
      for (const attr of attrs) {
        const vals = Array.isArray(attr?.value) ? attr.value : []
        const txt = cleanPlotText(vals.map(v => htmlToText(v)).filter(Boolean).join('\n'))
        if (!txt) continue
        // 逐字段累加：这里原来每次覆盖，图版「描述」只剩最后一个字段（血斛就只剩「用途」那行）
        const html = vals.map(v => sanitizeRichHtml(v)).filter(Boolean).join('<br>')
        if (html) descHtmlParts.push(html)
        lines.push(txt)
      }
      const merged = cleanPlotText(lines.join('\n'))
      if (merged) {
        desc = merged
        return { name, desc, descHtml: descHtmlParts.join('<br>') }
      }
    }
  }
  return { name, desc, descHtml: descHtmlParts.join('<br>') }
}

function extractHtmlImageUrls(html = '') {
  const urls = []
  const seen = new Set()
  const text = String(html || '')
  const re = /<img\b[^>]*?\bsrc=(["']?)([^"'\s>]+)\1/gi
  for (const match of text.matchAll(re)) {
    const url = String(match[2] || '').trim()
    if (!url || seen.has(url)) continue
    seen.add(url)
    urls.push(url)
  }
  return urls
}

/**
 * multi_table：观测枢的「带页签表格」（血斛的「相关信息」＝角色突破／炼金合成两组表）。
 * 背包解析原来只认 rich_text / list 两种形态，这类模块整块被静默丢掉：面板勾不勾都抓不到。
 */
function backpackTableHtml(data = {}) {
  const blocks = []
  const cellHtml = (cell) => sanitizeRichHtml(cell || '')
    // 表格单元格里的词条小图只是装饰（名字就在旁边），正文不引它：
    // 否则文本回复末尾会多挂一排小图、合并消息的分段也跟着变
    .replace(/<img[^>]*>/gi, '')
    // 观测枢给的空格与换行是排版缩进，压掉才不会在正文里留下空行和缩进
    .replace(/\s*\n\s*/g, '')
    .replace(/(?:<p>\s*<\/p>\s*)+/gi, '')
    .replace(/^(?:\s|<br>|<p>|<div>)+/gi, '')
    .replace(/(?:\s|<br>|<\/p>|<\/div>|<\/li>)+$/gi, '')
    .trim()
  for (const table of (data?.tables || [])) {
    const tab = String(table?.tab_name || '').trim()
    const header = (Array.isArray(table?.header) ? table.header : [])
      .map(h => htmlToText(h).trim()).filter(Boolean)
    const rows = []
    for (const row of (table?.row || [])) {
      const cells = Array.isArray(row) ? row : [row]
      const clean = cells.map(cellHtml).filter(Boolean)
      if (clean.length) rows.push(clean.join(' ｜ '))
    }
    if (!rows.length) continue
    const parts = []
    if (tab) parts.push(`<b>${tab}</b>`)
    if (header.length) parts.push(`<b>${header.join(' ｜ ')}</b>`)
    parts.push(...rows)
    blocks.push(parts.join('<br>'))
  }
  return blocks.join('<br><br>')
}

function parseBackpackReadableSections(page = {}, desc = '') {
  const sections = []
  const seen = new Set()
  const add = (title, htmlOrText) => {
    const images = extractHtmlImageUrls(htmlOrText)
    const html = sanitizeRichHtml(htmlOrText)
    const text = htmlToText(htmlOrText)
    const clean = cleanPlotText(text || '')
    if ((!clean || clean.length < 2) && !images.length) return
    if (desc && clean === desc) return
    const key = `${clean}\n${images.join('\n')}`
    if (seen.has(key)) return
    seen.add(key)
    sections.push({ title: title || `正文 ${sections.length + 1}`, text: clean, html, images })
  }

  for (const [index, module] of (page.modules || []).entries()) {
    const moduleTitle = String(module.name || '').trim()
    for (const comp of (module.components || [])) {
      const cid = comp.component_id || ''
      if (cid === 'material_base_info') continue

      let data = {}
      try { data = JSON.parse(comp.data || '{}') } catch {}
      const title = String(data?.title || data?.name || moduleTitle || '').trim()

      if (Array.isArray(data?.tables)) {
        const tableHtml = backpackTableHtml(data)
        // 无名模块（观测枢里没起名的表）按面板的叫法退回「正文N」，别叫「表格」
        if (tableHtml) add(title || moduleTitle || `正文${index + 1}`, tableHtml)
        continue
      }

      if (data?.rich_text) {
        add(title || moduleTitle || '可阅读文本', data.rich_text)
        continue
      }

      if (Array.isArray(data?.list)) {
        for (const item of data.list) {
          const itemTitle = String(item?.title || item?.name || title || moduleTitle || '').trim()
          const text = item?.rich_text || item?.content || item?.desc || item?.text || ''
          if (text) add(itemTitle || '可阅读文本', text)
        }
      }
    }
  }

  return sections
}

function parseBackpackPage(page = {}) {
  const base = parseMaterialNameDesc(page)
  return {
    ...base,
    sections: parseBackpackReadableSections(page, base.desc)
  }
}

function renderBackpackText(item) {
  const lines = [`🎒 ${item.name}背包`]
  if (item.desc) lines.push(`\n${item.desc}`)
  for (const [i, sec] of (item.sections || []).entries()) {
    lines.push(`\n【${sec.title || `正文 ${i + 1}`}】\n${sec.text || ''}`)
    for (const url of (sec.images || [])) lines.push(`\n[图片] ${url}`)
  }
  return lines.join('\n').trim()
}

export {
  parseMapPage,
  renderMapText,
  parseAnecdotePage,
  renderAnecdoteText,
  parseCardPage,
  renderCardText,
  parseBackpackPage,
  renderBackpackText
}
