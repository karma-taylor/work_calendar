import { createHmac } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import XLSX from 'xlsx'

const SAFE_SHEET = '__WORK_CALENDAR_SAFE__'
const TARGET_SHEETS = new Set(['江都', '省建', '科林'])
const ALIAS_CHARS = [...'青山云川林海星辰松竹兰荷雨雪风月清明安宁远舟长河秋水春华晨曦景和嘉木']

function fail(message) {
  process.stderr.write(`${message}\n`)
  process.exit(1)
}

const [, , inputArg, outputArg] = process.argv
if (!inputArg || !outputArg) fail('用法：node scripts/pseudonymize-roster.mjs <原始.xlsx> <新的安全名单.xlsx>')
const inputPath = resolve(inputArg)
const outputPath = resolve(outputArg)
if (inputPath.toLowerCase() === outputPath.toLowerCase()) fail('输出路径不能与原始文件相同。')
if (!existsSync(inputPath)) fail('找不到输入文件。')
if (existsSync(outputPath)) fail('输出文件已存在；为防止覆盖，操作已停止。')
const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const insideRepo = (path) => {
  const related = relative(repoRoot, path)
  return related === '' || (!isAbsolute(related) && related !== '..' && !related.startsWith(`..${sep}`))
}
if (insideRepo(inputPath)) fail('原始名单必须保存在仓库外。')
if (insideRepo(outputPath)) fail('安全名单输出路径必须在仓库外。')
const secret = process.env.WORK_CALENDAR_ROSTER_KEY || ''
if (Buffer.byteLength(secret, 'utf8') < 32) fail('WORK_CALENDAR_ROSTER_KEY 必须至少 32 字节。')

const source = XLSX.read(readFileSync(inputPath), { type: 'buffer' })
const output = XLSX.utils.book_new()
const sourceIds = new Set()
const anonymousIds = new Set()
const aliases = new Set()
let recordCount = 0

function normalizedSheetName(name) {
  const normalized = String(name).trim().toLowerCase()
  if (normalized === 'csi' || normalized === 'csisheet' || normalized === 'csi sheet') return 'CSI'
  return TARGET_SHEETS.has(name) ? name : null
}

for (const sourceSheetName of source.SheetNames) {
  const safeSheetName = normalizedSheetName(sourceSheetName)
  if (!safeSheetName) continue
  if (output.SheetNames.includes(safeSheetName)) fail('存在多个 CSI 工作表，无法确定唯一来源。')
  const rows = XLSX.utils.sheet_to_json(source.Sheets[sourceSheetName], { header: 1, raw: false, defval: '' })
  const safeRows = [[], [],]
  safeRows[0][2] = '化名'
  safeRows[0][4] = '匿名人员ID'
  safeRows[0][5] = '岗位'
  for (let rowIndex = 2; rowIndex < rows.length; rowIndex += 1) {
    const sourceId = String(rows[rowIndex]?.[4] || '').trim()
    const title = String(rows[rowIndex]?.[5] || '').trim()
    const hasPersonData = Boolean(String(rows[rowIndex]?.[2] || '').trim() || sourceId || title)
    if (!hasPersonData) continue
    if (!sourceId) fail(`工作表 ${sourceSheetName} 第 ${rowIndex + 1} 行缺少稳定 E 列 ID。`)
    if (sourceIds.has(sourceId)) fail(`工作表 ${sourceSheetName} 第 ${rowIndex + 1} 行的稳定 E 列 ID 重复。`)
    sourceIds.add(sourceId)
    const digest = createHmac('sha256', secret).update(`work-calendar-roster-v1:${sourceId}`).digest()
    const anonymousId = `staff-${digest.toString('hex').slice(0, 32)}`
    const alias = Array.from({ length: 4 }, (_, index) => ALIAS_CHARS[digest[index] % ALIAS_CHARS.length]).join('')
    if (anonymousIds.has(anonymousId) || aliases.has(alias)) fail('匿名结果发生碰撞，请更换本地密钥后重新生成。')
    anonymousIds.add(anonymousId)
    aliases.add(alias)
    const safeRow = []
    safeRow[2] = alias
    safeRow[4] = anonymousId
    safeRow[5] = title
    safeRows.push(safeRow)
    recordCount += 1
  }
  XLSX.utils.book_append_sheet(output, XLSX.utils.aoa_to_sheet(safeRows), safeSheetName)
}

if (!recordCount) fail('目标工作表中没有可处理的人员记录。')
const manifest = XLSX.utils.aoa_to_sheet([
  ['WORK_CALENDAR_SAFE_ROSTER'],
  ['version', '1'],
  ['id_scheme', 'hmac-sha256-v1'],
  ['record_count', String(recordCount)],
])
XLSX.utils.book_append_sheet(output, manifest, SAFE_SHEET)
output.Workbook = output.Workbook || {}
output.Workbook.Sheets = output.SheetNames.map((name) => ({ name, Hidden: name === SAFE_SHEET ? 1 : 0 }))
const safeWorkbook = XLSX.write(output, { bookType: 'xlsx', type: 'buffer' })
const file = await open(outputPath, 'wx', 0o600)
try {
  await file.writeFile(safeWorkbook)
} finally {
  await file.close()
}
process.stdout.write(`安全名单已生成，共 ${recordCount} 条匿名记录。\n`)
