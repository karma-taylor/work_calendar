import { parseSafeRosterWorkbook } from './rosterDomain'

export const supportsFilePicker = () => typeof window !== 'undefined' && 'showOpenFilePicker' in window

export const readFileWithProgress = (file, onProgress) => new Promise((resolve, reject) => {
  const reader = new FileReader()
  reader.onload = () => resolve(reader.result)
  reader.onerror = () => reject(new Error('文件读取失败'))
  reader.onprogress = (event) => {
    if (event.lengthComputable && typeof onProgress === 'function') {
      onProgress(Math.min(95, Math.round((event.loaded / event.total) * 95)))
    }
  }
  reader.readAsArrayBuffer(file)
})

export async function parseStaffBuffer(buffer) {
  const xlsxMod = await import('xlsx')
  const XLSX = xlsxMod.default ?? xlsxMod
  return parseSafeRosterWorkbook(XLSX.read(buffer, { type: 'array' }), XLSX)
}
