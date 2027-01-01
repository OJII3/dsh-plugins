import { useCallback, useEffect, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { testOutcomeFor, type PushSnapshot, type TestResult } from './state.ts'

export interface PushRowProps {
  t: (key: string) => string
  getSnapshot: () => PushSnapshot
  subscribe: (listener: () => void) => () => void
  setEnabled: (enabled: boolean) => Promise<void>
  testNow: () => Promise<TestResult>
}

const rowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '24px',
  padding: '16px 0',
  borderBottom: '0.5px solid var(--dsw-alias-border-l2)',
}
const textStyle: CSSProperties = { minWidth: 0 }
const titleStyle: CSSProperties = { fontSize: '14px', lineHeight: '20px' }
const descriptionStyle: CSSProperties = {
  marginTop: '4px',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: '12px',
  lineHeight: '18px',
}
const hintStyle: CSSProperties = {
  marginTop: '4px',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: '12px',
  lineHeight: '18px',
}
const errorStyle: CSSProperties = {
  marginTop: '4px',
  color: 'var(--dsw-alias-label-error)',
  fontSize: '12px',
  lineHeight: '18px',
}
const buttonStyle: CSSProperties = {
  marginTop: '8px',
  border: '0.5px solid var(--dsw-alias-border-l2)',
  borderRadius: '6px',
  padding: '4px 10px',
  background: 'transparent',
  color: 'inherit',
  font: 'inherit',
  fontSize: '12px',
  cursor: 'pointer',
}
const switchStyle: CSSProperties = {
  boxSizing: 'border-box',
  position: 'relative',
  flex: '0 0 auto',
  width: '36px',
  height: '20px',
  padding: '2px',
  border: 0,
  borderRadius: '999px',
  cursor: 'pointer',
}
const thumbStyle: CSSProperties = {
  display: 'block',
  width: '16px',
  height: '16px',
  borderRadius: '50%',
  background: 'var(--dsw-alias-label-primary-foreground)',
  transition: 'transform 120ms ease',
}

function Switch({ checked, disabled, label, onChange }: {
  checked: boolean
  disabled: boolean
  label: string
  onChange: (next: boolean) => void
}) {
  return <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    disabled={disabled}
    className="dsh-pwa-push-switch"
    style={{
      ...switchStyle,
      background: checked ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l3)',
      opacity: disabled ? 0.5 : 1,
      cursor: disabled ? 'default' : 'pointer',
    }}
    onClick={() => { onChange(!checked) }}
  >
    <span style={{ ...thumbStyle, transform: checked ? 'translateX(16px)' : 'none' }} />
  </button>
}

export function PushRow({ t, getSnapshot, subscribe, setEnabled, testNow }: PushRowProps) {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot)
  const [testState, setTestState] = useState<'idle' | 'testing' | 'sent' | 'partial' | 'none' | 'failed'>('idle')
  const changeEnabled = useCallback((next: boolean): void => {
    setTestState('idle')
    void setEnabled(next)
  }, [setEnabled])
  useEffect(() => {
    if (snapshot.state !== 'active') setTestState('idle')
  }, [snapshot.state])
  const sendTest = useCallback((): void => {
    setTestState('testing')
    void testNow().then(
      ({ sent, total }) => {
        setTestState(testOutcomeFor({ sent, total }))
      },
      () => { setTestState('failed') },
    )
  }, [testNow])
  const checked = snapshot.preference && snapshot.permission === 'granted'
  const disabled = !snapshot.supported || snapshot.requesting || snapshot.permission === 'denied'
  const hints: Array<{ text: string; error: boolean }> = []
  if (!snapshot.supported) {
    if (!snapshot.installHint) hints.push({ text: t('settings.unsupported'), error: true })
  } else if (snapshot.permission === 'denied') {
    hints.push({ text: t('settings.blocked'), error: true })
  } else if (snapshot.state === 'active') {
    hints.push({ text: t('settings.active'), error: false })
    if (snapshot.hub && snapshot.hosts > 0) {
      hints.push({ text: `${t('settings.remoteHosts')} (${snapshot.hosts})`, error: false })
    }
    if (snapshot.subscriptions > 1) {
      hints.push({ text: `${t('settings.devices')} (${snapshot.subscriptions})`, error: false })
    }
  } else if (snapshot.state === 'syncing') {
    hints.push({ text: t('settings.syncing'), error: false })
  } else if (snapshot.state === 'retrying') {
    hints.push({ text: t('settings.retrying'), error: false })
  } else if (snapshot.state === 'error') {
    hints.push({ text: t('settings.error'), error: true })
  } else if (snapshot.permission === 'default') {
    hints.push({ text: t('settings.permission'), error: false })
  } else if (!snapshot.preference) {
    hints.push({ text: t('settings.inactive'), error: false })
  }
  if (snapshot.installHint) hints.push({ text: t('settings.install'), error: false })
  if (testState === 'sent') hints.push({ text: t('settings.testSent'), error: false })
  if (testState === 'partial') hints.push({ text: t('settings.testPartial'), error: false })
  if (testState === 'none') hints.push({ text: t('settings.testNone'), error: false })
  if (testState === 'failed') hints.push({ text: t('settings.testFailed'), error: true })
  return <div style={rowStyle}>
    <style>{'.dsh-pwa-push-switch:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: 2px; }'}</style>
    <div style={textStyle}>
      <div style={titleStyle}>{t('settings.title')}</div>
      <div style={descriptionStyle}>{t('settings.description')}</div>
      {hints.map((hint, index) => <div key={index} style={hint.error ? errorStyle : hintStyle} role={hint.error ? 'alert' : undefined}>{hint.text}</div>)}
      {snapshot.state === 'active' && <button type="button" style={buttonStyle} disabled={testState === 'testing'} onClick={sendTest}>
        {testState === 'testing' ? t('settings.testing') : t('settings.test')}
      </button>}
    </div>
    <Switch checked={checked} disabled={disabled} label={t('settings.title')} onChange={changeEnabled} />
  </div>
}
