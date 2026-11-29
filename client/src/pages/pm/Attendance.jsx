import { useMemo, useRef, useState } from 'react'
import api from '@/lib/api'
import { useLang } from '@/i18n/LanguageContext'
import { cn } from '@/lib/utils'
import { Upload, Download, Loader2, AlertCircle, AlertTriangle, FileSpreadsheet, CheckCircle2, Clock, Search } from 'lucide-react'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const dayLabel = iso => `${Number(iso.slice(8, 10))}-${MONTHS[Number(iso.slice(5, 7)) - 1]}`
const weekday = iso => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-SG', { weekday: 'short', timeZone: 'UTC' })

function downloadBase64(base64, filename) {
  const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0))
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

function Stat({ label, value, sub, tone }) {
  return (
    <div className="bg-navy-900 border border-navy-700 rounded-xl p-4">
      <p className="text-slate-400 text-xs font-medium uppercase tracking-wide">{label}</p>
      <p className={cn('text-2xl font-bold font-mono mt-1', tone || 'text-slate-100')}>{value}</p>
      {sub && <p className="text-xs text-slate-500 mt-0.5">{sub}</p>}
    </div>
  )
}

export default function Attendance() {
  const { t } = useLang()
  const ref = useRef(null)
  const [file, setFile] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)
  const [tab, setTab] = useState('grid')
  const [search, setSearch] = useState('')

  async function run(f) {
    setFile(f)
    setLoading(true)
    setError('')
    try {
      const form = new FormData()
      form.append('file', f)
      const { data } = await api.post('/attendance/process', form)
      setResult(data)
    } catch (err) {
      setResult(null)
      setError(err.response?.data?.error || t('att.failed'))
    } finally {
      setLoading(false)
    }
  }

  const q = search.trim().toLowerCase()
  const employees = useMemo(() => (result ? result.employees.filter(e => !q || e.name.toLowerCase().includes(q) || e.id.includes(q)) : []), [result, q])
  const notes = useMemo(() => (result ? result.notes.filter(n => !q || n.name.toLowerCase().includes(q) || n.id.includes(q)) : []), [result, q])
  const tot = result?.totals

  return (
    <div className="space-y-5">
      <p className="text-sm text-slate-400 max-w-4xl">{t('att.intro')}</p>

      <div className="bg-navy-900 border border-navy-700 rounded-xl p-5 flex flex-wrap items-center gap-4">
        <div className={cn('w-11 h-11 rounded-lg flex items-center justify-center shrink-0', file ? 'bg-emerald-500/15 text-emerald-300' : 'bg-navy-700 text-slate-400')}>
          {file ? <CheckCircle2 size={20} /> : <FileSpreadsheet size={20} />}
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-slate-100 font-medium">{t('att.file')}</p>
          <p className="text-xs text-slate-400 truncate" title={file?.name}>{file ? file.name : t('att.fileHint')}</p>
        </div>
        <input ref={ref} type="file" accept=".xlsx,.xls,.csv" className="hidden"
          onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) run(f) }} />
        <button onClick={() => ref.current?.click()} disabled={loading}
          className="flex items-center gap-2 bg-navy-700 hover:bg-navy-600 disabled:opacity-60 text-slate-100 px-3 py-2 rounded-lg text-sm font-medium transition-colors">
          {loading ? <Loader2 size={15} className="animate-spin" /> : <Upload size={15} />} {file ? t('att.change') : t('att.upload')}
        </button>
        {result && (
          <button onClick={() => downloadBase64(result.fileBase64, result.filename)}
            className="flex items-center gap-2 bg-electric-500 hover:bg-electric-400 text-white px-4 py-2 rounded-lg text-sm font-medium transition-colors">
            <Download size={16} /> {t('att.download')}
          </button>
        )}
      </div>

      {error && (
        <div className="flex items-center gap-2 bg-red-500/10 border border-red-500/30 text-red-300 rounded-xl px-4 py-3 text-sm">
          <AlertCircle size={16} className="shrink-0" /> {error}
        </div>
      )}

      {!result && !error && !loading && (
        <div className="bg-navy-900 border border-navy-700 rounded-xl p-12 text-center">
          <Clock size={36} className="mx-auto text-slate-600 mb-3" />
          <p className="text-slate-400">{t('att.empty')}</p>
          <p className="text-xs text-slate-500 mt-2 max-w-xl mx-auto">{t('att.rules')}</p>
        </div>
      )}

      {result && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
            <Stat label={t('att.statEmployees')} value={result.employees.length} />
            <Stat label={t('att.statPeriod')} value={result.dates.length}
              sub={`${dayLabel(result.dates[0])} → ${dayLabel(result.dates.at(-1))}`} />
            <Stat label={t('att.statNormal')} value={tot.normal.toLocaleString('en-SG')} tone="text-emerald-300" />
            <Stat label={t('att.statOt')} value={tot.ot.toLocaleString('en-SG')} tone="text-sky-300" />
            <Stat label={t('att.statNotes')} value={result.notes.length} tone="text-amber-300"
              sub={t('att.notesSub', { short: tot.shortDays, missing: tot.missingPunch })} />
          </div>

          {result.duplicateNames.length > 0 && (
            <div className="flex items-start gap-2 bg-amber-500/10 border border-amber-500/30 text-amber-200 rounded-xl px-4 py-3 text-sm">
              <AlertTriangle size={16} className="shrink-0 mt-0.5" />
              <div>
                <p>{t('att.duplicates')}</p>
                <ul className="text-xs text-amber-300/80 mt-1 font-mono">
                  {result.duplicateNames.map(d => <li key={d.name}>{d.name}: {d.ids.join(', ')}</li>)}
                </ul>
              </div>
            </div>
          )}

          <div className="bg-navy-900 border border-navy-700 rounded-xl overflow-hidden">
            <div className="flex flex-wrap items-center gap-3 p-4 border-b border-navy-700">
              <div className="flex rounded-lg bg-navy-800 p-0.5 text-sm">
                {[['grid', t('att.tabGrid')], ['notes', t('att.tabNotes', { n: result.notes.length })]].map(([k, label]) => (
                  <button key={k} onClick={() => setTab(k)}
                    className={cn('px-3 py-1.5 rounded-md transition-colors', tab === k ? 'bg-navy-600 text-slate-100' : 'text-slate-400 hover:text-slate-200')}>{label}</button>
                ))}
              </div>
              <div className="relative ml-auto">
                <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
                <input value={search} onChange={e => setSearch(e.target.value)} placeholder={t('att.search')}
                  className="w-64 bg-navy-800 border border-navy-600 rounded-lg pl-9 pr-3 py-1.5 text-sm text-slate-100 focus:outline-none focus:border-electric-500" />
              </div>
            </div>

            <div className="overflow-x-auto">
              {tab === 'grid' ? (
                <table className="text-sm border-collapse">
                  <thead>
                    <tr className="bg-navy-800">
                      <th rowSpan={2} className="sticky left-0 z-10 bg-navy-800 text-left px-3 py-2 text-slate-400 font-medium text-xs uppercase tracking-wide border-b border-r border-navy-700 min-w-56">{t('att.colName')}</th>
                      <th rowSpan={2} className="text-left px-3 py-2 text-slate-400 font-medium text-xs uppercase tracking-wide border-b border-r border-navy-700">{t('att.colId')}</th>
                      {result.dates.map(d => (
                        <th key={d} colSpan={4} className="px-3 py-2 text-slate-200 font-semibold text-xs text-center border-r border-navy-700 whitespace-nowrap">
                          {dayLabel(d)} <span className="text-slate-500 font-normal">{weekday(d)}</span>
                        </th>
                      ))}
                      <th colSpan={2} className="px-3 py-2 text-slate-200 font-semibold text-xs text-center">{t('att.colTotal')}</th>
                    </tr>
                    <tr className="bg-navy-800 border-b border-navy-700">
                      {result.dates.map(d => [t('att.colIn'), t('att.colOut'), t('att.colN'), t('att.colOt')].map((h, i) => (
                        <th key={d + h} className={cn('px-2 py-1.5 text-slate-500 font-medium text-[11px] uppercase text-center', i === 3 && 'border-r border-navy-700')}>{h}</th>
                      )))}
                      <th className="px-2 py-1.5 text-slate-500 font-medium text-[11px] uppercase text-center">{t('att.colN')}</th>
                      <th className="px-2 py-1.5 text-slate-500 font-medium text-[11px] uppercase text-center">{t('att.colOt')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {employees.map((e, i) => (
                      <tr key={e.id + e.name} className={i % 2 === 0 ? 'bg-navy-900' : 'bg-navy-800/50'}>
                        <td className={cn('sticky left-0 z-10 px-3 py-2 text-slate-100 whitespace-nowrap border-r border-navy-700', i % 2 === 0 ? 'bg-navy-900' : 'bg-navy-800')}>{e.name}</td>
                        <td className="px-3 py-2 font-mono text-xs text-slate-400 border-r border-navy-700">{e.id}</td>
                        {e.cells.map((c, j) => {
                          const missing = c && c.normal == null
                          const short = c && c.normal != null && c.normal < 12
                          return [
                            <td key={j + 'i'} className={cn('px-2 py-2 font-mono text-xs text-center', missing && !c.in ? 'text-red-300' : 'text-slate-300')}>{c ? c.in || '—' : ''}</td>,
                            <td key={j + 'o'} className={cn('px-2 py-2 font-mono text-xs text-center', missing && !c.out ? 'text-red-300' : 'text-slate-300')}>{c ? c.out || '—' : ''}</td>,
                            <td key={j + 'n'} className={cn('px-2 py-2 font-mono text-center', short ? 'text-amber-300 font-semibold' : 'text-slate-200')}>{c?.normal ?? ''}</td>,
                            <td key={j + 't'} className={cn('px-2 py-2 font-mono text-center border-r border-navy-700', c?.ot ? 'text-sky-300' : 'text-slate-500')}>{c?.ot ?? ''}</td>,
                          ]
                        })}
                        <td className="px-2 py-2 font-mono text-center text-emerald-300 font-semibold">{e.normal}</td>
                        <td className="px-2 py-2 font-mono text-center text-sky-300 font-semibold">{e.ot}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-navy-800 border-b border-navy-700">
                      {[t('att.colName'), t('att.colId'), t('att.colDate'), t('att.colIn'), t('att.colOut'), t('att.colNote')].map(h => (
                        <th key={h} className="text-left px-4 py-3 text-slate-400 font-medium text-xs uppercase tracking-wide whitespace-nowrap">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {notes.map((n, i) => (
                      <tr key={i} className={i % 2 === 0 ? 'bg-navy-900' : 'bg-navy-800/50'}>
                        <td className="px-4 py-2.5 text-slate-100 whitespace-nowrap">{n.name}</td>
                        <td className="px-4 py-2.5 font-mono text-xs text-slate-400">{n.id}</td>
                        <td className="px-4 py-2.5 font-mono text-slate-300 whitespace-nowrap">{dayLabel(n.date)}</td>
                        <td className="px-4 py-2.5 font-mono text-slate-300">{n.in}</td>
                        <td className="px-4 py-2.5 font-mono text-slate-300">{n.out}</td>
                        <td className={cn('px-4 py-2.5', n.note.startsWith('Normal') ? 'text-amber-300' : 'text-red-300')}>{n.note}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {(tab === 'grid' ? employees : notes).length === 0 && <p className="p-8 text-center text-sm text-slate-500">{t('att.noMatches')}</p>}
            </div>
          </div>
        </>
      )}
    </div>
  )
}
