import { useMemo, useRef, useState } from 'react'

export function MultiPeoplePicker({ options, selectedIds, onChange, placeholder }) {
  const detailsRef = useRef(null)
  const [keyword, setKeyword] = useState('')
  const [company, setCompany] = useState('全部')
  const selectedSet = useMemo(() => new Set(selectedIds || []), [selectedIds])
  const filteredOptions = useMemo(() => {
    const query = keyword.trim().toLowerCase()
    return options.filter((person) =>
      (company === '全部' || person.sourceSheet === company) &&
      (!query || person.name.toLowerCase().includes(query)),
    )
  }, [company, keyword, options])
  const companies = useMemo(
    () => ['全部', ...Array.from(new Set(options.map((person) => person.sourceSheet)))],
    [options],
  )

  const toggleId = (id) => {
    if (selectedSet.has(id)) onChange((selectedIds || []).filter((item) => item !== id))
    else onChange([...(selectedIds || []), id])
  }

  return (
    <details className="people-picker" ref={detailsRef}>
      <summary className="people-picker-summary">
        {selectedIds?.length > 0 ? `已选 ${selectedIds.length} 人` : placeholder || '选择人员'}
      </summary>
      <div className="people-picker-panel">
        <input className="people-picker-search" value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder="搜索姓名" />
        <div className="people-picker-actions">
          <div className="people-picker-companies">
            {companies.map((item) => (
              <button type="button" key={item} className={item === company ? 'secondary-btn small active' : 'secondary-btn small'} onClick={() => setCompany(item)}>{item}</button>
            ))}
          </div>
          <button type="button" className="secondary-btn small" onClick={() => onChange(Array.from(new Set([...(selectedIds || []), ...filteredOptions.map((item) => item.id)])))}>全选</button>
          <button type="button" className="secondary-btn small" onClick={() => onChange([])}>清空</button>
          <button type="button" className="secondary-btn small" onClick={() => detailsRef.current?.removeAttribute('open')}>关闭选项</button>
        </div>
        <div className="people-picker-list">
          {filteredOptions.length === 0 && <div className="people-picker-empty">无匹配人员</div>}
          {filteredOptions.map((person) => (
            <label key={person.id} className="people-picker-item">
              <input type="checkbox" checked={selectedSet.has(person.id)} onChange={() => toggleId(person.id)} />
              <span className="people-picker-label">{person.name}</span>
            </label>
          ))}
        </div>
      </div>
    </details>
  )
}
