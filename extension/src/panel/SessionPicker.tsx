import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { t } from './i18n.ts'
import type { SessionListItem } from './sessions.ts'

interface SessionPickerProps {
  sessions: SessionListItem[]
  currentId: string | null
  onSelect: (id: string) => void
  onCreate: () => void
}

/** Keep the filter local: typing never re-renders message history or opens a new stream. */
export function SessionPicker({ sessions, currentId, onSelect, onCreate }: SessionPickerProps): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [highlight, setHighlight] = useState(currentId)
  const search = useRef<HTMLInputElement>(null)
  const listId = useId()
  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return needle === '' ? sessions : sessions.filter(({ title }) => title.toLowerCase().includes(needle))
  }, [sessions, query])
  const index = Math.max(0, matches.findIndex((s) => s.sessionId === highlight))
  const active = matches[index]
  const optionId = (i: number): string => `${listId}-${i}`
  const activeId = active === undefined ? undefined : optionId(index)
  useEffect(() => {
    if (activeId !== undefined) document.getElementById(activeId)?.scrollIntoView?.({ block: 'nearest' })
  }, [activeId, query])

  function filter(value: string): void {
    setQuery(value)
    setHighlight(value.trim() === '' ? currentId : null)
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>): void {
    if (event.nativeEvent.isComposing || active === undefined) return
    if (event.key === 'Enter') {
      event.preventDefault()
      onSelect(active.sessionId)
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setHighlight(matches[(index + step + matches.length) % matches.length]!.sessionId)
    }
  }

  return (
    <div className="session-picker" role="dialog" aria-label={t('session.switch')}>
      <div className="session-search">
        <input ref={search} autoFocus role="combobox" autoComplete="off" value={query}
          aria-label={t('session.search')} placeholder={t('session.search')}
          aria-autocomplete="list" aria-expanded="true" aria-controls={listId} aria-activedescendant={activeId}
          onChange={(e) => filter(e.target.value)} onKeyDown={onKeyDown} />
        {query !== '' && (
          <button className="session-clear" aria-label={t('session.clearSearch')} title={t('session.clearSearch')}
            onClick={() => { filter(''); search.current?.focus() }}>×</button>
        )}
      </div>
      <button className="session-picker-new" onClick={onCreate}>{t('session.new')}</button>
      <div className="session-options" role="listbox" id={listId} aria-label={t('session.list')}>
        {matches.map((s, i) => (
          <button key={s.sessionId} id={optionId(i)} role="option" tabIndex={-1} title={s.title}
            aria-selected={s.sessionId === currentId} className={i === index ? 'highlight' : ''}
            onClick={() => onSelect(s.sessionId)}>{s.title}</button>
        ))}
      </div>
      {matches.length === 0 && (
        <span className="session-picker-empty" role="status">{t(sessions.length === 0 ? 'session.empty' : 'session.noMatches')}</span>
      )}
    </div>
  )
}
