import { useEffect, useState } from 'react'
import { getCloudAuthClient, getCloudConfigurationError, isCloudEnabled, resetCloudState } from './lib/cloudStore'

export default function AuthGate({ children }) {
  const configurationError = getCloudConfigurationError()
  const [session, setSession] = useState(undefined)
  const [email, setEmail] = useState('')
  const [message, setMessage] = useState('')
  const [sending, setSending] = useState(false)

  useEffect(() => {
    if (!isCloudEnabled() || configurationError) return undefined
    const client = getCloudAuthClient()
    client.auth.getSession().then(({ data, error }) => {
      if (error) setMessage('登录状态读取失败，请检查网络后重试。')
      setSession(error ? null : data.session)
    }).catch(() => {
      setMessage('登录状态读取失败，请检查网络后重试。')
      setSession(null)
    })
    const { data: listener } = client.auth.onAuthStateChange((_event, nextSession) => {
      if (!nextSession) resetCloudState()
      setSession(nextSession)
    })
    return () => listener.subscription.unsubscribe()
  }, [configurationError])

  if (configurationError) return <main className="auth-screen"><p role="alert">{configurationError}</p></main>
  if (!isCloudEnabled() || session) return children
  if (session === undefined) return <main className="auth-screen"><p role="status">正在检查登录状态…</p></main>
  const signIn = async (event) => {
    event.preventDefault()
    if (sending) return
    setSending(true)
    setMessage('')
    try {
      await getCloudAuthClient().auth.signInWithOtp({
        email,
        options: { emailRedirectTo: window.location.origin, shouldCreateUser: false },
      })
      setMessage('如果该邮箱已获授权，请在邮箱中查看登录链接。')
    } catch {
      setMessage('登录链接发送失败，请检查网络后重试。')
    } finally {
      setSending(false)
    }
  }
  return (
    <main className="auth-screen">
      <section className="auth-card" aria-labelledby="auth-title">
        <div className="auth-mark" aria-hidden="true">日</div>
        <p className="auth-kicker">WORK CALENDAR</p>
        <h1 id="auth-title">登录排班日历</h1>
        <p className="auth-description">请输入已加入白名单的邮箱，我们会发送一个一次性登录链接。</p>
        <form className="auth-form" onSubmit={signIn}>
          <label htmlFor="email">工作邮箱</label>
          <input id="email" type="email" autoComplete="email" placeholder="name@company.com" required value={email} onChange={(event) => setEmail(event.target.value)} />
          <button className="auth-submit" type="submit" disabled={sending}>{sending ? '正在发送…' : '发送登录链接'}</button>
        </form>
        {message && <p className="auth-message" role="status">{message}</p>}
        <p className="auth-note">仅限已获授权的团队成员访问</p>
      </section>
    </main>
  )
}
