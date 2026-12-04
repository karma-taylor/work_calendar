const MS_PER_DAY = 24 * 60 * 60 * 1000

export function toInputDate(date) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function buildMonthDays(year, month) {
  const firstDay = new Date(year, month, 1)
  const firstWeekday = (firstDay.getDay() + 6) % 7
  const startDate = new Date(year, month, 1 - firstWeekday)
  return Array.from({ length: 42 }, (_, offset) => {
    const date = new Date(startDate)
    date.setDate(startDate.getDate() + offset)
    return { key: toInputDate(date), date, inCurrentMonth: date.getMonth() === month }
  })
}

export const toDayStart = (value) => { const date = new Date(value); return new Date(date.getFullYear(), date.getMonth(), date.getDate()) }
export const dayDiff = (a, b) => Math.round((toDayStart(a) - toDayStart(b)) / MS_PER_DAY)
export const hasDateOverlap = (startA, endA, startB, endB) => toDayStart(startA) <= toDayStart(endB) && toDayStart(startB) <= toDayStart(endA)

const PROJECT_PALETTE = [
  { bg: '#e4f4ed', fg: '#176b51', border: '#bfe1cf' },
  { bg: '#e4f2f8', fg: '#286778', border: '#bfdae6' },
  { bg: '#e9f5df', fg: '#4e7530', border: '#cee4b9' },
  { bg: '#efeafa', fg: '#66528d', border: '#d8cbed' },
  { bg: '#f9e8ee', fg: '#93516a', border: '#ebc6d4' },
  { bg: '#fff3d9', fg: '#90651d', border: '#f0dcae' },
  { bg: '#e2f5f0', fg: '#237768', border: '#bde2d8' },
  { bg: '#fbe8e4', fg: '#9b5545', border: '#efc9bf' },
]

export function getProjectColor(projectId) {
  if (!projectId) return PROJECT_PALETTE[0]
  let hash = 0
  for (let index = 0; index < projectId.length; index += 1) {
    hash = (hash * 31 + projectId.charCodeAt(index)) >>> 0
  }
  return PROJECT_PALETTE[hash % PROJECT_PALETTE.length]
}
