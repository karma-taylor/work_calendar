import { useCallback, useEffect, useState } from 'react'
import { enterpriseRequest, parseEnterpriseWorkspace, parseRosterTsv, reportRowsToCsv } from './lib/enterpriseStore'
import './EnterpriseApp.css'

const emptyOrder = () => ({ name: '', teamId: '', type: 'standard', startDate: '', endDate: '', assignments: [] })
const todayMonth = () => new Date().toISOString().slice(0, 7)
const statusLabel = { draft: '草稿', published: '已发布', locked: '已锁定' }

function downloadCsv(month, rows) {
  const file = new Blob([reportRowsToCsv(rows)], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(file)
  const link = document.createElement('a')
  link.href = url
  link.download = `计划占用人天-${month}.csv`
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

export default function EnterpriseApp() {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [tab, setTab] = useState('orders')
  const [form, setForm] = useState(null)
  const [selected, setSelected] = useState(null)
  const [reason, setReason] = useState('')
  const [overrideReason, setOverrideReason] = useState('')
  const [ruleForm, setRuleForm] = useState({ teamId: '', tradeId: '', minimumCount: 0 })
  const [teamForm, setTeamForm] = useState({ id: '', name: '' })
  const [tradeForm, setTradeForm] = useState({ id: '', name: '' })
  const [memberForm, setMemberForm] = useState({ userId: '', role: 'worker', teamId: '', personId: '' })
  const [reportMonth, setReportMonth] = useState(todayMonth)
  const [report, setReport] = useState(null)
  const [importRow, setImportRow] = useState({ employeeNo: '', alias: '', tradeId: '', teamId: '', category: 'worker' })
  const [batchText, setBatchText] = useState('')
  const [mergeTargetByRow, setMergeTargetByRow] = useState({})
  const [changeForm, setChangeForm] = useState({ assignmentId: '', kind: 'exit_days', exitStart: '', exitEnd: '', newPersonId: '' })

  const refresh = useCallback(async () => {
    const result = parseEnterpriseWorkspace(await enterpriseRequest('read'))
    setData(result)
    setSelected((current) => current ? result.orders.find((order) => order.id === current.id) || null : null)
    return result
  }, [])

  useEffect(() => {
    let active = true
    enterpriseRequest('read').then(parseEnterpriseWorkspace).then((result) => {
      if (active) setData(result)
    }).catch((failure) => { if (active) setError(failure.message) })
    return () => { active = false }
  }, [])

  const run = async (action, payload, success) => {
    setBusy(true)
    setError('')
    try {
      const result = await enterpriseRequest(action, payload)
      if (success) success(result)
      await refresh()
      return result
    } catch (failure) {
      setError(failure.code === 'STAFFING_WARNING'
        ? `人数预警：${failure.warnings?.length || 0} 个日期和工种低于要求。填写放行原因后重新发布。`
        : failure.message)
      return null
    } finally {
      setBusy(false)
    }
  }

  const openDraft = (order = null) => {
    const base = order || emptyOrder()
    setForm({ id: order?.id, name: base.name, teamId: base.teamId || '', type: base.type || 'standard', startDate: base.startDate || '', endDate: base.endDate || '', assignments: (base.assignments || []).map((assignment) => ({ ...assignment })) , revision: order?.revision })
    setTab('orders')
  }

  const saveDraft = async (event) => {
    event.preventDefault()
    if (!form.name.trim() || !form.teamId || !form.startDate || !form.endDate) { setError('请填写工单名称、班组和日期。'); return }
    if (form.startDate > form.endDate) { setError('结束日期不能早于开始日期。'); return }
    const order = { ...form, id: form.id || crypto.randomUUID(), assignments: form.assignments.map(({ id, personId, role, tradeId, startDate, endDate }) => ({ id, personId, role, tradeId: tradeId || null, startDate, endDate })) }
    delete order.revision
    await run('save_draft', { order, expectedRevision: form.revision ?? null }, () => setForm(null))
  }

  const publish = async (order) => {
    if (!window.confirm(`发布工单「${order.name}」并占用人员？`)) return
    await run('publish', { orderId: order.id, expectedRevision: order.revision, overrideReason: overrideReason.trim() || undefined }, (result) => {
      setOverrideReason('')
      if (result.warnings?.length) window.alert(result.warnings.join('\n'))
    })
  }

  const submitChange = async (event) => {
    event.preventDefault()
    if (!selected || !reason.trim()) { setError('请选择工单并填写变更原因。'); return }
    const original = selected.assignments?.find((assignment) => assignment.id === changeForm.assignmentId)
    if (!original) { setError('请选择原分段。'); return }
    const payload = { orderId: selected.id, assignmentId: changeForm.assignmentId, kind: changeForm.kind, reason: reason.trim(), expectedRevision: selected.revision }
    if (changeForm.kind === 'exit_days') { payload.startDate = changeForm.exitStart; payload.endDate = changeForm.exitEnd }
    else { payload.startDate = original.startDate; payload.endDate = original.endDate; payload.newPersonId = changeForm.newPersonId }
    await run('request_change', payload, () => { setReason(''); setChangeForm({ assignmentId: '', kind: 'exit_days', exitStart: '', exitEnd: '', newPersonId: '' }) })
  }

  const importPerson = async (event) => {
    event.preventDefault()
    await run('import_roster', { rows: [{ ...importRow, employeeNo: importRow.employeeNo.trim() || null }] }, () => {
      setImportRow({ employeeNo: '', alias: '', tradeId: '', teamId: '', category: 'worker' })
      setTab('people')
    })
  }

  const importBatch = async (event) => {
    event.preventDefault()
    try {
      const rows = parseRosterTsv(batchText)
      await run('import_roster', { rows }, () => setBatchText(''))
    } catch (failure) { setError(failure.message) }
  }

  const resolveRow = async (row, decision) => {
    const payload = { batchId: row.batchId, rowNo: row.rowNo, decision }
    if (decision === 'create') {
      const employeeNo = window.prompt('输入已核实的企业员工编号。留空则取消。', row.employeeNo || '')
      if (!employeeNo?.trim()) return
      payload.employeeNo = employeeNo.trim()
      if (!row.teamId) {
        const teamId = window.prompt('输入已核实的班组 ID。留空则取消。')
        if (!teamId?.trim()) return
        payload.teamId = teamId.trim()
      }
      if (!row.tradeId && row.category === 'worker') {
        const tradeId = window.prompt('输入已核实的工种 ID。留空则取消。')
        if (!tradeId?.trim()) return
        payload.tradeId = tradeId.trim()
      }
    }
    if (decision === 'merge') {
      const personId = mergeTargetByRow[`${row.batchId}:${row.rowNo}`]
      if (!personId) { setError('请先选择要合并到的正式人员。'); return }
      payload.personId = personId
    }
    if (decision === 'reject' && !window.confirm('确认拒绝此条待确认人员？')) return
    await run('resolve_import', payload)
  }

  const readReport = async () => {
    setBusy(true)
    setError('')
    try {
      const result = await enterpriseRequest('report', { month: reportMonth })
      if (!Array.isArray(result.rows)) throw new Error('报表数据无效。')
      setReport(result)
    } catch (failure) { setError(failure.message) }
    finally { setBusy(false) }
  }

  const capabilities = data?.capabilities || {}
  const orders = data?.orders || []
  const people = data?.people || []
  const teams = data?.teams || []
  const trades = data?.trades || []
  const selectedOrder = selected && orders.find((order) => order.id === selected.id)

  return <main className="enterprise-shell">
    <header className="enterprise-header">
      <div><p className="enterprise-kicker">WORK CALENDAR · 企业版</p><h1>工程排班与计划人天</h1><p>发布前核对人员；变更留下原因；月底按已发布安排对账。</p></div>
      <span className="enterprise-role">{capabilities.role || '正在读取权限'}</span>
    </header>
    {error && <div className="enterprise-error" role="alert">{error}</div>}
    <nav className="enterprise-tabs" aria-label="企业版功能">
      <button type="button" className={tab === 'orders' ? 'active' : ''} onClick={() => setTab('orders')}>工单排班</button>
      {capabilities.canManageRoster && <button type="button" className={tab === 'people' ? 'active' : ''} onClick={() => setTab('people')}>人员与待确认</button>}
      {capabilities.canViewReports && <button type="button" className={tab === 'report' ? 'active' : ''} onClick={() => setTab('report')}>计划人天</button>}
    </nav>
    {!data && !error && <p role="status">正在读取企业排班…</p>}
    {data && tab === 'orders' && <div className="enterprise-columns">
      <section className="enterprise-panel">
        <div className="enterprise-section-head"><h2>工单</h2>{capabilities.canSchedule && <button type="button" onClick={() => openDraft()}>新建草稿</button>}</div>
        {orders.length === 0 && <p className="enterprise-muted">暂无工单</p>}
        <div className="enterprise-list">{orders.map((order) => <button key={order.id} type="button" className={`enterprise-order ${selectedOrder?.id === order.id ? 'selected' : ''}`} onClick={() => setSelected(order)}>
          <span><strong>{order.name}</strong><small>{order.startDate} 至 {order.endDate}</small></span><em>{statusLabel[order.status] || order.status}</em>
        </button>)}</div>
        {capabilities.canApproveChange && <div><h3>待审批变更</h3>{data.changeRequests.filter((item) => item.status === 'pending').length === 0 ? <p className="enterprise-muted">暂无待审批变更</p> : <ul className="enterprise-shifts">{data.changeRequests.filter((item) => item.status === 'pending').map((item) => <li key={item.id}><span><strong>{orders.find((order) => order.id === item.orderId)?.name || item.orderId}</strong><small>{item.reason}</small></span><button type="button" disabled={busy} onClick={() => { if (window.confirm('批准这项变更？')) void run('approve_change', { changeId: item.id }) }}>批准</button></li>)}</ul>}</div>}
      </section>
      <section className="enterprise-panel">
        {form ? <form onSubmit={saveDraft} className="enterprise-form"><div className="enterprise-section-head"><h2>{form.id ? '编辑草稿' : '新建草稿'}</h2><button type="button" onClick={() => setForm(null)}>关闭</button></div>
          <label>工单名称<input required value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
          <label>班组<select required value={form.teamId} onChange={(event) => setForm({ ...form, teamId: event.target.value })}><option value="">选择班组</option>{teams.map((team) => <option key={team.id} value={team.id}>{team.name}</option>)}</select></label>
          <label>工单类型<select value={form.type} onChange={(event) => setForm({ ...form, type: event.target.value })}><option value="standard">普通工单</option><option value="csi_inspection">CSI 检验工单</option></select></label>
          <div className="enterprise-grid"><label>开始日期<input type="date" required value={form.startDate} onChange={(event) => setForm({ ...form, startDate: event.target.value })} /></label><label>结束日期<input type="date" required value={form.endDate} onChange={(event) => setForm({ ...form, endDate: event.target.value })} /></label></div>
          <h3>人员分段</h3>{form.assignments.map((row, index) => <div className="enterprise-assignment" key={row.id || index}>
            <select aria-label="人员" required value={row.personId || ''} onChange={(event) => setForm({ ...form, assignments: form.assignments.map((item, i) => i === index ? { ...item, personId: event.target.value } : item) })}><option value="">选择人员</option>{people.filter((person) => person.teamId === form.teamId).map((person) => <option key={person.personId} value={person.personId}>{person.alias} · {person.trade}</option>)}</select>
            <select aria-label="分段角色" value={row.role} onChange={(event) => setForm({ ...form, assignments: form.assignments.map((item, i) => i === index ? { ...item, role: event.target.value } : item) })}><option value="worker">工人</option><option value="manager">管理人员</option></select>
            <select aria-label="工种" value={row.tradeId || ''} onChange={(event) => setForm({ ...form, assignments: form.assignments.map((item, i) => i === index ? { ...item, tradeId: event.target.value } : item) })}><option value="">无工种</option>{trades.map((trade) => <option key={trade.id} value={trade.id}>{trade.name}</option>)}</select>
            <input aria-label="分段开始" type="date" required value={row.startDate || ''} onChange={(event) => setForm({ ...form, assignments: form.assignments.map((item, i) => i === index ? { ...item, startDate: event.target.value } : item) })} />
            <input aria-label="分段结束" type="date" required value={row.endDate || ''} onChange={(event) => setForm({ ...form, assignments: form.assignments.map((item, i) => i === index ? { ...item, endDate: event.target.value } : item) })} />
            <button type="button" onClick={() => setForm({ ...form, assignments: form.assignments.filter((_, i) => i !== index) })}>移除</button>
          </div>)}
          <div className="enterprise-actions"><button type="button" onClick={() => setForm({ ...form, assignments: [...form.assignments, { id: crypto.randomUUID(), personId: '', role: 'worker', tradeId: '', startDate: form.startDate, endDate: form.endDate }] })}>添加人员分段</button><button type="submit" disabled={busy}>保存草稿</button></div>
        </form> : selectedOrder ? <div>
          <div className="enterprise-section-head"><h2>{selectedOrder.name}</h2><span className="enterprise-status">{statusLabel[selectedOrder.status] || selectedOrder.status}</span></div>
          <p className="enterprise-muted">{selectedOrder.startDate} 至 {selectedOrder.endDate} · {teams.find((team) => team.id === selectedOrder.teamId)?.name || selectedOrder.teamId}</p>
          <h3>人员安排</h3><ul className="enterprise-shifts">{(selectedOrder.assignments || []).map((assignment) => <li key={assignment.id}><strong>{people.find((person) => person.personId === assignment.personId)?.alias || assignment.personId}</strong><span>{assignment.startDate} 至 {assignment.endDate}</span><small>{assignment.role === 'manager' ? '管理人员' : trades.find((trade) => trade.id === assignment.tradeId)?.name || '未分类'}</small></li>)}</ul>
          {capabilities.canSchedule && selectedOrder.status === 'draft' && <div className="enterprise-actions"><button type="button" onClick={() => openDraft(selectedOrder)}>编辑草稿</button>{capabilities.canPublish && <button type="button" disabled={busy} onClick={() => publish(selectedOrder)}>检查并发布</button>}</div>}
          {capabilities.canPublish && selectedOrder.status === 'draft' && <label className="enterprise-note">预警放行原因（仅在发布时有预警才需要）<input value={overrideReason} onChange={(event) => setOverrideReason(event.target.value)} /></label>}
          {['supervisor', 'worker'].includes(capabilities.role) && selectedOrder.status === 'published' && <form className="enterprise-form" onSubmit={submitChange}><h3>申请变更</h3>
            <label>原分段<select required value={changeForm.assignmentId} onChange={(event) => setChangeForm({ ...changeForm, assignmentId: event.target.value })}><option value="">选择分段</option>{(selectedOrder.assignments || []).map((item) => <option key={item.id} value={item.id}>{people.find((person) => person.personId === item.personId)?.alias || item.personId} · {item.startDate} 至 {item.endDate}</option>)}</select></label>
            {capabilities.role === 'supervisor' && <label>变更类型<select value={changeForm.kind} onChange={(event) => setChangeForm({ ...changeForm, kind: event.target.value })}><option value="exit_days">退出指定日期</option><option value="reassign">改派人员</option></select></label>}
            {changeForm.kind === 'exit_days' ? <div className="enterprise-grid"><label>退出开始<input type="date" required value={changeForm.exitStart} onChange={(event) => setChangeForm({ ...changeForm, exitStart: event.target.value })} /></label><label>退出结束<input type="date" required value={changeForm.exitEnd} onChange={(event) => setChangeForm({ ...changeForm, exitEnd: event.target.value })} /></label></div> : <label>新人员<select required value={changeForm.newPersonId} onChange={(event) => setChangeForm({ ...changeForm, newPersonId: event.target.value })}><option value="">选择人员</option>{people.filter((person) => person.teamId === selectedOrder.teamId).map((person) => <option key={person.personId} value={person.personId}>{person.alias}</option>)}</select></label>}
            <label>变更原因<textarea required value={reason} onChange={(event) => setReason(event.target.value)} /></label><button type="submit" disabled={busy}>提交变更申请</button>
          </form>}
          {capabilities.canLock && selectedOrder.status === 'published' && <button type="button" disabled={busy} onClick={() => { if (window.confirm('确认全部异常已处理？锁定后不能修改排班。')) void run('lock', { orderId: selectedOrder.id, expectedRevision: selectedOrder.revision, confirm: true }) }}>锁定工单</button>}
          {capabilities.canLock && selectedOrder.status === 'locked' && <button type="button" disabled={busy} onClick={() => { const note = window.prompt('锁定后备注（不会改变计划人天）'); if (note?.trim()) void run('lock_note', { orderId: selectedOrder.id, note: note.trim() }) }}>添加锁定后备注</button>}
        </div> : <p className="enterprise-muted">选择一张工单查看详情</p>}
      </section>
    </div>}
    {data && tab === 'people' && capabilities.canManageRoster && <div className="enterprise-columns">
      <section className="enterprise-panel"><h2>录入人员</h2><p className="enterprise-muted">企业编号用于匹配；无法确认的记录会进入待确认清单，不能用于排班。</p><form className="enterprise-form" onSubmit={importPerson}>
        <label>员工编号<input value={importRow.employeeNo} onChange={(event) => setImportRow({ ...importRow, employeeNo: event.target.value })} /></label><label>化名<input required value={importRow.alias} onChange={(event) => setImportRow({ ...importRow, alias: event.target.value })} /></label><label>工种<select value={importRow.tradeId} onChange={(event) => setImportRow({ ...importRow, tradeId: event.target.value })}><option value="">无工种</option>{trades.map((trade) => <option key={trade.id} value={trade.id}>{trade.name}</option>)}</select></label>
        <label>班组<select required value={importRow.teamId} onChange={(event) => setImportRow({ ...importRow, teamId: event.target.value })}><option value="">选择班组</option>{teams.map((team) => <option key={team.id} value={team.id}>{team.name}</option>)}</select></label><label>类别<select value={importRow.category} onChange={(event) => setImportRow({ ...importRow, category: event.target.value })}><option value="worker">工人</option><option value="manager">管理人员</option></select></label><button type="submit" disabled={busy}>提交人员记录</button>
      </form><h3>批量粘贴导入</h3><p className="enterprise-muted">从表格复制五列：员工编号、化名、工种ID、班组ID、类别。类别填写 worker 或 manager；无编号留空后进入待确认清单。每批最多 200 人。</p><form className="enterprise-form" onSubmit={importBatch}><textarea aria-label="批量名单" value={batchText} onChange={(event) => setBatchText(event.target.value)} placeholder={'员工编号\t化名\t工种ID\t班组ID\t类别\n1001\t青山\twelding\tteam-1\tworker'} required rows={7} /><button type="submit" disabled={busy}>导入这一批</button></form></section>
      <section className="enterprise-panel"><h2>待确认清单</h2>{data.quarantine.length === 0 ? <p className="enterprise-muted">暂无待确认记录</p> : <ul className="enterprise-shifts">{data.quarantine.map((row) => <li key={`${row.batchId}:${row.rowNo}`}><strong>{row.alias}</strong><span>{row.reason || '身份待确认'}</span><div className="enterprise-actions"><button type="button" disabled={busy} onClick={() => resolveRow(row, 'create')}>确认新人员</button><select aria-label={`合并 ${row.alias} 至人员`} value={mergeTargetByRow[`${row.batchId}:${row.rowNo}`] || ''} onChange={(event) => setMergeTargetByRow({ ...mergeTargetByRow, [`${row.batchId}:${row.rowNo}`]: event.target.value })}><option value="">选择既有人员</option>{people.map((person) => <option key={person.personId} value={person.personId}>{person.alias} · {person.employeeNo}</option>)}</select><button type="button" disabled={busy} onClick={() => resolveRow(row, 'merge')}>合并</button><button type="button" disabled={busy} onClick={() => resolveRow(row, 'reject')}>拒绝</button></div></li>)}</ul>}</section>
    </div>}
    {data && tab === 'people' && capabilities.role === 'system_admin' && <section className="enterprise-panel"><h2>班组、工种与账号</h2><p className="enterprise-muted">账号 UID 从 Supabase Auth 已预建用户中复制；人员身份确认后才能绑定现场工人。</p><div className="enterprise-columns"><form className="enterprise-form" onSubmit={(event) => { event.preventDefault(); void run('provision_team', teamForm, () => setTeamForm({ id: '', name: '' })) }}><h3>班组</h3><label>班组 ID<input required value={teamForm.id} onChange={(event) => setTeamForm({ ...teamForm, id: event.target.value })} /></label><label>名称<input required value={teamForm.name} onChange={(event) => setTeamForm({ ...teamForm, name: event.target.value })} /></label><button type="submit" disabled={busy}>保存班组</button></form><form className="enterprise-form" onSubmit={(event) => { event.preventDefault(); void run('provision_trade', tradeForm, () => setTradeForm({ id: '', name: '' })) }}><h3>工种</h3><label>工种 ID<input required value={tradeForm.id} onChange={(event) => setTradeForm({ ...tradeForm, id: event.target.value })} /></label><label>名称<input required value={tradeForm.name} onChange={(event) => setTradeForm({ ...tradeForm, name: event.target.value })} /></label><button type="submit" disabled={busy}>保存工种</button></form></div><form className="enterprise-form" onSubmit={(event) => { event.preventDefault(); void run('provision_member', memberForm, () => setMemberForm({ userId: '', role: 'worker', teamId: '', personId: '' })) }}><h3>成员权限</h3><label>Auth 用户 UID<input required value={memberForm.userId} onChange={(event) => setMemberForm({ ...memberForm, userId: event.target.value })} /></label><label>角色<select value={memberForm.role} onChange={(event) => setMemberForm({ ...memberForm, role: event.target.value })}><option value="worker">现场工人</option><option value="supervisor">施工主管</option><option value="project_manager">项目负责人</option><option value="system_admin">系统管理员</option></select></label>{memberForm.role === 'supervisor' && <label>班组<select required value={memberForm.teamId} onChange={(event) => setMemberForm({ ...memberForm, teamId: event.target.value })}><option value="">选择班组</option>{teams.map((team) => <option key={team.id} value={team.id}>{team.name}</option>)}</select></label>}{memberForm.role === 'worker' && <label>正式人员<select required value={memberForm.personId} onChange={(event) => setMemberForm({ ...memberForm, personId: event.target.value })}><option value="">选择人员</option>{people.filter((person) => person.category === 'worker').map((person) => <option key={person.personId} value={person.personId}>{person.alias} · {person.employeeNo}</option>)}</select></label>}<button type="submit" disabled={busy}>保存成员</button></form><h3>已授权成员</h3><ul className="enterprise-shifts">{data.members.map((member) => <li key={member.userId}><span>{member.userId}</span><strong>{member.role}{member.isActive ? '' : '（已停用）'}</strong>{member.isActive && member.userId !== capabilities.userId && <button type="button" disabled={busy} onClick={() => { if (window.confirm('确认停用此账号的企业版权限？')) void run('deactivate_member', { userId: member.userId }) }}>停用</button>}</li>)}</ul></section>}
    {data && tab === 'report' && capabilities.canViewReports && <section className="enterprise-panel"><h2>计划占用人天</h2><p className="enterprise-muted">仅用于排班分析与对账参考，不代表实际出勤或付款金额。</p><div className="enterprise-actions"><input aria-label="报表月份" type="month" value={reportMonth} onChange={(event) => { setReportMonth(event.target.value); setReport(null) }} /><button type="button" disabled={busy} onClick={readReport}>生成报表</button>{report && <button type="button" onClick={() => downloadCsv(reportMonth, report.rows)}>下载 CSV</button>}</div>
      {report && <><table className="enterprise-table"><thead><tr><th>人员</th><th>工单</th><th>工种</th><th>人天</th></tr></thead><tbody>{report.rows.map((row, index) => <tr key={`${row.personId}:${row.projectId}:${row.trade}:${index}`}><td>{row.alias}</td><td>{row.projectId}</td><td>{row.trade}</td><td>{row.days}</td></tr>)}</tbody></table><h3>各工种汇总</h3><table className="enterprise-table"><thead><tr><th>工种</th><th>人天</th></tr></thead><tbody>{report.summaryByTrade?.map((row) => <tr key={row.trade}><td>{row.trade}</td><td>{row.days}</td></tr>)}</tbody></table></>}</section>}
    {data && tab === 'report' && capabilities.role === 'project_manager' && <section className="enterprise-panel"><h2>人数预警阈值</h2><p className="enterprise-muted">低于阈值时发布需填写原因；日期冲突和 CSI 管理覆盖仍不可放行。</p><form className="enterprise-actions" onSubmit={(event) => { event.preventDefault(); void run('set_staffing_rule', ruleForm) }}><select aria-label="规则班组" required value={ruleForm.teamId} onChange={(event) => setRuleForm({ ...ruleForm, teamId: event.target.value })}><option value="">选择班组</option>{teams.map((team) => <option key={team.id} value={team.id}>{team.name}</option>)}</select><select aria-label="规则工种" required value={ruleForm.tradeId} onChange={(event) => setRuleForm({ ...ruleForm, tradeId: event.target.value })}><option value="">选择工种</option>{trades.map((trade) => <option key={trade.id} value={trade.id}>{trade.name}</option>)}</select><input aria-label="每日最低人数" type="number" min="0" max="100" value={ruleForm.minimumCount} onChange={(event) => setRuleForm({ ...ruleForm, minimumCount: Number(event.target.value) })} /><button type="submit" disabled={busy}>保存阈值</button></form><ul className="enterprise-shifts">{data.staffingRules.map((rule) => <li key={`${rule.teamId}:${rule.tradeId}`}>{teams.find((team) => team.id === rule.teamId)?.name || rule.teamId} · {trades.find((trade) => trade.id === rule.tradeId)?.name || rule.tradeId}：每日 {rule.minimumCount} 人</li>)}</ul></section>}
  </main>
}
