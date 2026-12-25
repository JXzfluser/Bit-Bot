#!/usr/bin/env node
/**
 * audit_style.js — BotArk (Sand) 样式合规扫描
 *
 * 用法：
 *   node harness/skills/botark-design/scripts/audit_style.js [css 文件或目录 ...]
 *
 * 规则：
 *   raw-color     声明里直接写了 #hex / rgb() / rgba() / hsl() / hsla()
 *   transition-all transition: all ...
 *
 * 豁免：该行带 `botark-ignore` 注释；整行注释；@import / @media 等 at-rule。
 * 退出码：0 = 无违规；1 = 有违规。
 */
'use strict'

const fs = require('node:fs')
const path = require('node:path')

const RAW_COLOR_RE = /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/
const TRANSITION_ALL_RE = /transition(?:-property)?\s*:\s*all\b/

function collectCss(targets) {
  const files = []
  for (const t of targets) {
    if (!fs.existsSync(t)) continue
    const stat = fs.statSync(t)
    if (stat.isFile()) {
      if (t.endsWith('.css')) files.push(t)
    } else if (stat.isDirectory()) {
      for (const name of fs.readdirSync(t).sort()) {
        if (name.endsWith('.css')) files.push(path.join(t, name))
      }
    }
  }
  return files
}

/** Strip block comments but keep line count stable. */
function stripComments(line) {
  return line.replace(/\/\*.*?\*\//g, '')
}

function auditFile(file) {
  const src = fs.readFileSync(file, 'utf8')
  const lines = src.split(/\r?\n/)
  const violations = []
  let inBlockComment = false

  lines.forEach((raw, idx) => {
    let line = raw
    if (inBlockComment) {
      const end = line.indexOf('*/')
      if (end === -1) return
      line = line.slice(end + 2)
      inBlockComment = false
    }
    const start = line.indexOf('/*')
    if (start !== -1) {
      const end = line.indexOf('*/', start + 2)
      if (end === -1) {
        inBlockComment = true
        line = line.slice(0, start)
      }
    }
    const text = stripComments(line).trim()
    if (!text || text.startsWith('@') || text === '}' || text.endsWith('{')) return
    if (raw.includes('botark-ignore')) return

    // 自定义属性定义（--token: value）是 token 真源，允许写裸色值。
    const isTokenDefinition = /^--[a-z0-9-]+\s*:/i.test(text)
    if (!isTokenDefinition && RAW_COLOR_RE.test(text)) {
      violations.push({ line: idx + 1, rule: 'raw-color', text: text.slice(0, 140) })
    }
    if (TRANSITION_ALL_RE.test(text)) {
      violations.push({ line: idx + 1, rule: 'transition-all', text: text.slice(0, 140) })
    }
  })

  return violations
}

function main() {
  const args = process.argv.slice(2)
  const targets = args.length ? args : [path.resolve('hosts/desktop/features')]
  const files = collectCss(targets)

  if (!files.length) {
    console.error('audit_style: 没有找到 CSS 文件（检查参数或 cwd）')
    process.exit(2)
  }

  let total = 0
  for (const file of files) {
    const violations = auditFile(file)
    total += violations.length
    const rel = path.relative(process.cwd(), file) || file
    if (violations.length === 0) {
      console.log(`PASS  ${rel}`)
      continue
    }
    console.log(`FAIL  ${rel}  (${violations.length})`)
    for (const v of violations) {
      console.log(`  L${v.line} [${v.rule}] ${v.text}`)
    }
  }
  console.log(`\naudit_style: ${files.length} file(s), ${total} violation(s)`)
  process.exit(total === 0 ? 0 : 1)
}

main()