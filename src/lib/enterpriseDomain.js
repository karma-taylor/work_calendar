export function parseEnterpriseWorkspace(result) {
  if (!Array.isArray(result?.orders) || !Array.isArray(result?.people) || !Array.isArray(result?.teams) || !Array.isArray(result?.trades) || !Array.isArray(result?.staffingRules) || !Array.isArray(result?.members) || !Array.isArray(result?.quarantine) || !Array.isArray(result?.changeRequests) || !result?.capabilities || typeof result.capabilities !== 'object') {
    throw new Error('服务端返回了无效的企业排班数据。')
  }
  return result
}

export function parseRosterTsv(value) {
  const lines = String(value).trim().split(/\r?\n/)
  if (lines.length < 2 || lines[0] !== '员工编号\t化名\t工种ID\t班组ID\t类别') throw new Error('批量名单首行必须为：员工编号、化名、工种ID、班组ID、类别（制表符分隔）。')
  if (lines.length > 201) throw new Error('每批最多导入 200 人。')
  return lines.slice(1).map((line, index) => {
    const cells = line.split('\t').map((cell) => cell.trim())
    if (cells.length !== 5 || !cells[1] || !cells[3] || !['worker', 'manager'].includes(cells[4])) throw new Error(`第 ${index + 2} 行格式不正确。`)
    return { employeeNo: cells[0] || null, alias: cells[1], tradeId: cells[2] || null, teamId: cells[3], category: cells[4] }
  })
}

export function reportRowsToCsv(rows) {
  if (!Array.isArray(rows)) throw new Error('报表明细无效。')
  const cell = (value) => {
    const raw = String(value ?? '')
    const safe = /^[\s]*[=+\-@]/.test(raw) ? `'${raw}` : raw
    return `"${safe.replaceAll('"', '""')}"`
  }
  return '\uFEFF' + [
    ['人员ID', '化名', '工单ID', '工种', '计划占用人天'],
    ...rows.map((row) => [row.personId, row.alias, row.projectId, row.trade, row.days]),
  ].map((row) => row.map(cell).join(',')).join('\r\n')
}
