const STAFF_ID_PATTERN = /^staff-[A-Za-z0-9_-]{1,64}$/
const PSEUDONYM_PATTERN = /^[\u3400-\u9fff]{2,4}$/u
const GENERATED_ID_PATTERN = /^staff-[0-9a-f]{32}$/
const GENERATED_ALIAS_PATTERN = /^[青山云川林海星辰松竹兰荷雨雪风月清明安宁远舟长河秋水春华晨曦景和嘉木]{4}$/u
const KNOWN_SOURCES = new Set(['江都', '省建', '科林', 'CSI'])
export const SAFE_ROSTER_SHEET = '__WORK_CALENDAR_SAFE__'
export const SAFE_ROSTER_MAGIC = 'WORK_CALENDAR_SAFE_ROSTER'
export const SAFE_ROSTER_VERSION = '1'
export const SAFE_ROSTER_ID_SCHEME = 'hmac-sha256-v1'
const TARGET_SHEETS = new Set(['江都', '省建', '科林', 'CSI'])
const START_ROW_INDEX = 2

export function validatePseudonymousRoster({ managers, workers }) {
  const people = [...(managers || []), ...(workers || [])]
  const ids = new Set()
  for (const person of people) {
    if (!STAFF_ID_PATTERN.test(String(person?.id || ''))) {
      throw new Error('人员匿名 ID 必须以 staff- 开头，且只能包含字母、数字、下划线或短横线。')
    }
    if (!PSEUDONYM_PATTERN.test(String(person?.name || ''))) {
      throw new Error('人员姓名必须是 2 至 4 个汉字的化名，不能导入真实姓名。')
    }
    if (!KNOWN_SOURCES.has(String(person?.sourceSheet || ''))) {
      throw new Error('人员来源只能是江都、省建、科林或 CSI。')
    }
    if (ids.has(person.id)) throw new Error(`人员匿名 ID 重复：${person.id}`)
    ids.add(person.id)
  }
  return { managers, workers }
}

export function parseSafeRosterWorkbook(workbook, XLSX) {
  const manifest = workbook.Sheets[SAFE_ROSTER_SHEET]
  const manifestRows = manifest ? XLSX.utils.sheet_to_json(manifest, { header: 1, raw: false, defval: '' }) : []
  const manifestMetadata = workbook.Workbook?.Sheets?.find((sheet) => sheet.name === SAFE_ROSTER_SHEET)
  if (
    manifestMetadata?.Hidden !== 1 ||
    manifestRows[0]?.[0] !== SAFE_ROSTER_MAGIC ||
    manifestRows[1]?.[0] !== 'version' || manifestRows[1]?.[1] !== SAFE_ROSTER_VERSION ||
    manifestRows[2]?.[0] !== 'id_scheme' || manifestRows[2]?.[1] !== SAFE_ROSTER_ID_SCHEME
  ) {
    throw new Error('只能导入由安全预处理脚本生成的人员名单，原始 Excel 已拒绝。')
  }
  const extraSheets = workbook.SheetNames.filter((name) => name !== SAFE_ROSTER_SHEET && !TARGET_SHEETS.has(name))
  if (extraSheets.length) throw new Error('安全名单包含未授权工作表。')

  const managers = []
  const workers = []
  for (const sheetName of workbook.SheetNames) {
    if (!TARGET_SHEETS.has(sheetName)) continue
    const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, raw: false, defval: '' })
    if (rows[0]?.[2] !== '化名' || rows[0]?.[4] !== '匿名人员ID' || rows[0]?.[5] !== '岗位') {
      throw new Error(`安全名单工作表 ${sheetName} 的列结构无效。`)
    }
    if (rows.some((row) => row.some((value, columnIndex) => value && ![2, 4, 5].includes(columnIndex)))) {
      throw new Error(`安全名单工作表 ${sheetName} 含有 C、E、F 列之外的数据。`)
    }
    for (let rowIndex = START_ROW_INDEX; rowIndex < rows.length; rowIndex += 1) {
      const row = rows[rowIndex] || []
      const name = String(row[2] || '').trim()
      const id = String(row[4] || '').trim()
      const title = String(row[5] || '').trim()
      if (!name && !id && !title) continue
      if (!name || !id) throw new Error(`安全名单工作表 ${sheetName} 第 ${rowIndex + 1} 行缺少化名或匿名 ID。`)
      if (!GENERATED_ID_PATTERN.test(id) || !GENERATED_ALIAS_PATTERN.test(name)) {
        throw new Error(`安全名单工作表 ${sheetName} 第 ${rowIndex + 1} 行不符合预处理脚本生成规则。`)
      }
      const item = { id, name, title, tradeTag: title || '未分类', sourceSheet: sheetName }
      if (sheetName === 'CSI' || !title.includes('工')) managers.push(item)
      else workers.push(item)
    }
  }
  const recordCount = managers.length + workers.length
  if (recordCount === 0) throw new Error('安全名单中没有人员记录。')
  if (manifestRows[3]?.[0] !== 'record_count' || manifestRows[3]?.[1] !== String(recordCount)) {
    throw new Error('安全名单记录数与格式标记不一致。')
  }
  return validatePseudonymousRoster({ managers, workers })
}
