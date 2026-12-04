import { readFile } from 'node:fs/promises'
import pg from 'pg'

const connectionString = process.env.WORK_CALENDAR_TEST_DATABASE_URL
if (!connectionString) throw new Error('必须设置 WORK_CALENDAR_TEST_DATABASE_URL，且只能连接本机临时数据库。')

const url = new URL(connectionString)
if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.hostname !== '127.0.0.1' || !['54322', '54323'].includes(url.port) || url.pathname !== '/postgres' || url.username !== 'postgres' || url.search || url.hash) {
  throw new Error('数据库测试只允许连接本机 54322 或 54323 端口的 postgres。')
}

const client = new pg.Client({ connectionString })
let connected = false
try {
  await client.connect()
  connected = true
  const sql = await readFile(new URL('./database-atomic.sql', import.meta.url), 'utf8')
  await client.query('begin')
  await client.query(sql)
  console.log('database atomic checks passed')
} finally {
  if (connected) {
    await client.query('rollback')
    await client.end()
  }
}
