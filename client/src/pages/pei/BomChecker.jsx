import { useRef, useState } from 'react'
import api from '@/lib/api'
import { useLang } from '@/i18n/LanguageContext'
import { cn } from '@/lib/utils'
import { Upload, Download, Loader2, AlertCircle, AlertTriangle, FileSpreadsheet, FileText, CheckCircle2, ClipboardCheck } from 'lucide-react'

const SLOTS = [
  { key: 'pecko', accept: '.xlsx,.xls', icon: FileSpreadsheet },
  { key: 'customer', accept: '.xlsx,.xls', icon: FileSpreadsheet },
  { key: 'drawing', accept: '.pdf', icon: FileText },
]
const isQc = f => f.id.startsWith('qc-')

const PART_TONE = {
  ok: 'bg-emerald-500/15 text-emerald-300',
  fix: 'bg-red-500/15 text-red-300',
  alternate: 'bg-amber-500/15 text-amber-300',
  review: 'bg-amber-500/15 text-amber-300',
  info: 'bg-navy-700 text-slate-300',
}
const BASIS_TONE = { customer: 'text-emerald-300', standard: 'text-slate-400', missing: 'text-amber-300 font-medium' }

function Stat({ label, value, sub, tone }) {
  return (
    <div className="bg-navy-900 border border-navy-700 rounded-xl p-4">
      <p className="text-slate-400 text-xs font-medium uppercase tracking-wide">{label}</p>
      <p className={cn('text-2xl font-bold font-mono mt-1', tone || 'text-slate-100')}>{value}</p>
      {sub && <p className="text-xs text-slate-500 mt-0.5">{sub}</p>}
    </div>
  )
}

function FileSlot({ slot, step, file, busy, onPick }) {
  const { t } = useLang()
  const ref = useRef(null)
  const Icon = slot.icon
  return (
    <div className="bg-navy-900 border border-navy-700 rounded-xl p-4 flex items-center gap-3">
      <div className={cn('w-11 h-11 rounded-lg flex items-center justify-center shrink-0', file ? 'bg-emerald-500/15 text-emerald-300' : 'bg-navy-700 text-slate-400')}>
        {file ? <CheckCircle2 size={20} /> : <Icon size={20} />}
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-slate-100 font-medium text-sm">{step}. {t(`bc.${slot.key}`)}</p>
        <p className="text-xs text-slate-400 truncate" title={file?.name}>{file ? file.name : t(`bc.${slot.key}Hint`)}</p>
      </div>
      <input ref={ref} type="file" accept={slot.accept} aria-label={t(`bc.${slot.key}`)} className="hidden"
        onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onPick(f) }} />
      <button onClick={() => ref.current?.click()} disabled={busy}
        className="flex items-center gap-2 bg-navy-700 hover:bg-navy-600 disabled:opacity-60 text-slate-100 px-3 py-2 rounded-lg text-sm font-medium transition-colors shrink-0">
        <Upload size={15} /> {file ? t('bc.change') : t('bc.upload')}
      </button>
    </div>
  )
}

const inputClass = 'bg-navy-800 border border-navy-600 rounded-lg px-2.5 py-1.5 text-sm text-slate-100 focus:outline-none focus:border-electric-500'
const Th = ({ children }) => <th className="text-left px-4 py-3 text-slate-400 font-medium text-xs uppercase tracking-wide whitespace-nowrap">{children}</th>

export default function BomChecker() {
  const { t } = useLang()
  const [files, setFiles] = useState({})
  const [loading, setLoading] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [error, setError] = useState('')
  const [report, setReport] = useState(null)
  const [ticked, setTicked] = useState({}) // fix id → bool
  const [inputs, setInputs] = useState({}) // fix id → { ref, name, duration }
  const [tab, setTab] = useState('fixes')

  function formWith(all) {
    const form = new FormData()
    SLOTS.forEach(s => form.append(s.key, all[s.key]))
    return form
  }

  async function pick(key, file) {
    const all = { ...files, [key]: file }
    setFiles(all)
    setReport(null)
    setError('')
    if (SLOTS.some(s => !all[s.key])) return
    setLoading(true)
    try {
      const { data } = await api.post('/bom-checker/process', formWith(all))
      setReport(data)
      setTicked(Object.fromEntries(data.fixes.map(f => [f.id, f.on])))
      setInputs({})
      setTab('fixes')
    } catch (err) {
      setError(err.response?.data?.error || t('bc.failed'))
    } finally {
      setLoading(false)
    }
  }

  async function download() {
    setDownloading(true)
    setError('')
    try {
      const form = formWith(files)
      form.append('choices', JSON.stringify(Object.fromEntries(report.fixes.filter(f => ticked[f.id]).map(f => [f.id, inputs[f.id] || {}]))))
      const res = await api.post('/bom-checker/download', form, { responseType: 'blob' })
      const url = URL.createObjectURL(res.data)
      const a = document.createElement('a')
      a.href = url
      a.download = `${files.pecko.name.replace(/\.[^.]+$/, '')}-corrected.xlsx`
      a.click()
      URL.revokeObjectURL(url)
    } catch (err) {
      const text = await err.response?.data?.text?.().catch(() => '')
      let message = ''
      try { message = JSON.parse(text).error } catch { /* not JSON */ }
      setError(message || t('bc.downloadFailed'))
    } finally {
      setDownloading(false)
    }
  }

  const setInput = (id, key, value) => setInputs(s => ({ ...s, [id]: { ...s[id], [key]: value } }))
  const fixes = report?.fixes.filter(f => !isQc(f)) || []
  const qcFixes = report?.fixes.filter(isQc) || []
  const qcOn = qcFixes.length > 0 && qcFixes.every(f => ticked[f.id])
  const selected = fixes.filter(f => ticked[f.id])
  const refsMissing = selected.filter(f => f.needsRef && !inputs[f.id]?.ref?.trim()).length
  const p = report?.product

  return (
    <div className="space-y-5">
      <p className="text-sm text-slate-400 max-w-4xl">{t('bc.intro')}</p>

      <div className="grid lg:grid-cols-3 gap-4">
        {SLOTS.map((s, i) => <FileSlot key={s.key} slot={s} step={i + 1} file={files[s.key]} busy={loading || downloading} onPick={f => pick(s.key, f)} />)}
      </div>

      {error && (
        <div role="alert" className="flex items-center gap-2 bg-red-500/10 border border-red-500/30 text-red-300 rounded-xl px-4 py-3 text-sm">
          <AlertCircle size={16} className="shrink-0" /> {error}
        </div>
      )}

      {!report && !error && (
        <div className="bg-navy-900 border border-navy-700 rounded-xl p-12 text-center">
          {loading ? <Loader2 size={36} className="mx-auto text-electric-400 mb-3 animate-spin" /> : <ClipboardCheck size={36} className="mx-auto text-slate-600 mb-3" />}
          <p className="text-slate-400">{loading ? t('bc.processing') : t('bc.empty')}</p>
        </div>
      )}

      {report && (
        <>
          <div className="bg-navy-900 border border-navy-700 rounded-xl p-5 flex flex-wrap items-center gap-x-8 gap-y-4">
            <div className="min-w-0">
              <p className="text-lg font-semibold text-slate-100 font-mono">{p.part}</p>
              <p className="text-sm text-slate-400">{[p.title, p.remarks, p.ref].filter(Boolean).join(' · ')}</p>
            </div>
            <div className="text-sm text-slate-300 font-mono">
              {t('bc.revLine', { pecko: p.rev || '?', customer: p.customerRev || '?', drawing: p.drawingRev || '?' })}
            </div>
            <button onClick={download} disabled={downloading}
              className="ml-auto flex items-center gap-2 bg-electric-500 hover:bg-electric-400 disabled:opacity-60 text-white px-4 py-2 rounded-lg text-sm font-medium transition-colors">
              {downloading ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />} {t('bc.download')}
            </button>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
            <Stat label={t('bc.statFixes')} value={report.counts.discrepancies} tone={report.counts.discrepancies ? 'text-red-300' : 'text-emerald-300'} sub={t('bc.selected', { n: selected.length })} />
            <Stat label={t('bc.statReviews')} value={report.counts.reviews} tone="text-amber-300" />
            <Stat label={t('bc.statPassed')} value={report.passed.length} tone="text-emerald-300" />
            <Stat label={t('bc.statSteps')} value={report.counts.steps} />
            <Stat label={t('bc.statQc')} value={report.counts.qc} sub={t('bc.qcMissing', { n: report.counts.qcMissing })} />
          </div>

          {refsMissing > 0 && (
            <div className="flex items-start gap-2 bg-amber-500/10 border border-amber-500/30 text-amber-200 rounded-xl px-4 py-3 text-sm">
              <AlertTriangle size={16} className="shrink-0 mt-0.5" /> {t('bc.refsMissing', { n: refsMissing })}
            </div>
          )}

          <div className="bg-navy-900 border border-navy-700 rounded-xl overflow-hidden">
            <div className="p-4 border-b border-navy-700">
              <div className="inline-flex rounded-lg bg-navy-800 p-0.5 text-sm">
                {['fixes', 'workflow', 'parts'].map(k => (
                  <button key={k} onClick={() => setTab(k)}
                    className={cn('px-3 py-1.5 rounded-md transition-colors', tab === k ? 'bg-navy-600 text-slate-100' : 'text-slate-400 hover:text-slate-200')}>{t(`bc.tab_${k}`)}</button>
                ))}
              </div>
            </div>

            {tab === 'fixes' && (
              <div className="divide-y divide-navy-700">
                {fixes.length === 0 && <p className="p-5 text-sm text-emerald-300 flex items-center gap-2"><CheckCircle2 size={16} /> {t('bc.noFixes')}</p>}
                {fixes.map(f => (
                  <div key={f.id} className="p-4 flex gap-3">
                    <input id={f.id} type="checkbox" checked={!!ticked[f.id]} onChange={e => setTicked(s => ({ ...s, [f.id]: e.target.checked }))}
                      className="mt-1 w-4 h-4 accent-electric-500 shrink-0" />
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <label htmlFor={f.id} className="text-slate-100 font-medium text-sm cursor-pointer">
                        <span className="text-xs px-2 py-0.5 rounded-full bg-navy-700 text-slate-300 mr-2">{f.area}</span>{f.title}
                      </label>
                      <p className="text-sm font-mono break-words"><span className="text-red-300">{f.from}</span> <span className="text-slate-500">→</span> <span className="text-emerald-300">{f.to}</span></p>
                      <p className="text-xs text-slate-500">{t('bc.source')}: {f.source}</p>
                      {f.needsRef && ticked[f.id] && (
                        <label className="flex flex-wrap items-center gap-2 text-xs text-slate-400 pt-1">
                          {t('bc.peckoRef')}
                          <input value={inputs[f.id]?.ref || ''} onChange={e => setInput(f.id, 'ref', e.target.value)} placeholder="0000-0000000-00-0000"
                            className={cn(inputClass, 'w-60 font-mono', !inputs[f.id]?.ref?.trim() && 'border-amber-500/60')} />
                        </label>
                      )}
                      {f.needsOp && ticked[f.id] && (
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-400 pt-1">
                          <label className="flex items-center gap-2">{t('bc.opName')}
                            <input value={inputs[f.id]?.name ?? f.name} onChange={e => setInput(f.id, 'name', e.target.value)} className={cn(inputClass, 'w-64')} />
                          </label>
                          <label className="flex items-center gap-2">{t('bc.opDuration')}
                            <input type="number" min="0" step="0.01" value={inputs[f.id]?.duration || ''} onChange={e => setInput(f.id, 'duration', e.target.value)} className={cn(inputClass, 'w-24 font-mono', !inputs[f.id]?.duration && 'border-amber-500/60')} />
                          </label>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
                {qcFixes.length > 0 && (
                  <div className="p-4 flex gap-3 bg-navy-800/40">
                    <input id="qc-all" type="checkbox" checked={qcOn} onChange={e => setTicked(s => ({ ...s, ...Object.fromEntries(qcFixes.map(f => [f.id, e.target.checked])) }))}
                      className="mt-1 w-4 h-4 accent-electric-500 shrink-0" />
                    <div>
                      <label htmlFor="qc-all" className="text-slate-100 font-medium text-sm cursor-pointer">{t('bc.qcAll', { n: qcFixes.length })}</label>
                      <p className="text-xs text-slate-500 mt-1">{t('bc.qcAllHint')}</p>
                    </div>
                  </div>
                )}
                {report.reviews.length > 0 && (
                  <div className="p-4">
                    <h3 className="text-sm font-semibold text-amber-300 flex items-center gap-2 mb-3"><AlertTriangle size={15} /> {t('bc.reviews')}</h3>
                    <ul className="space-y-3">
                      {report.reviews.map((r, i) => (
                        <li key={i}>
                          <p className="text-sm text-slate-100"><span className="text-xs px-2 py-0.5 rounded-full bg-navy-700 text-slate-300 mr-2">{r.area}</span>{r.title}</p>
                          <p className="text-sm text-slate-400 mt-0.5 max-w-4xl">{r.detail}</p>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {report.passed.length > 0 && (
                  <div className="p-4">
                    <h3 className="text-sm font-semibold text-emerald-300 flex items-center gap-2 mb-2"><CheckCircle2 size={15} /> {t('bc.passed')}</h3>
                    <ul className="grid lg:grid-cols-2 gap-x-6 gap-y-1 text-sm text-slate-400">
                      {report.passed.map(s => <li key={s}>{s}</li>)}
                    </ul>
                  </div>
                )}
              </div>
            )}

            {tab === 'workflow' && (
              <>
                <p className="px-4 pt-4 text-xs text-slate-500">{t('bc.workflowHint')}</p>
                <ol className="divide-y divide-navy-700">
                  {report.workflow.map((w, i) => (
                    <li key={w.key} className="p-4 space-y-3">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span className="w-7 h-7 rounded-full bg-navy-700 text-slate-200 text-xs font-mono flex items-center justify-center shrink-0">{i + 1}</span>
                        <span className="text-slate-100 font-semibold">{w.name}</span>
                        <span className="text-xs text-slate-400">{w.centre}</span>
                        <span className={cn('text-xs px-2 py-0.5 rounded-full', w.status === 'missing' || w.status === 'fix' ? 'bg-red-500/15 text-red-300' : w.status === 'review' ? 'bg-amber-500/15 text-amber-300' : 'bg-emerald-500/15 text-emerald-300')}>
                          {w.pecko ? t(w.status === 'ok' ? 'bc.inPecko' : 'bc.differs', { n: w.pecko.no }) : t('bc.notInPecko')}
                        </span>
                      </div>
                      {(w.items.length > 0 || w.spec.length > 0) && (
                        <div className="pl-10 text-sm text-slate-300 space-y-0.5">
                          {w.items.length > 0 && <p className="text-xs text-slate-400">{t('bc.colParts')}: {w.items.map(x => `(${x.seq}) ${x.part}`).join(', ')}</p>}
                          {w.spec.map(s => <p key={s}>{s}</p>)}
                        </div>
                      )}
                      {w.qc.length > 0 && (
                        <div className="xl:pl-10 overflow-x-auto">
                          <table className="w-full text-sm min-w-[600px]">
                            <thead>
                              <tr className="text-left text-xs text-slate-500">
                                {['qcWhat', 'qcSpec', 'qcMethod', 'source'].map(h => <th key={h} className="font-medium pb-1.5 pr-4">{t(`bc.${h}`)}</th>)}
                              </tr>
                            </thead>
                            <tbody>
                              {w.qc.map((q, j) => (
                                <tr key={j} className="align-top border-t border-navy-800">
                                  <td className="py-2 pr-4 text-slate-200 w-[22%]">{q.what}</td>
                                  <td className={cn('py-2 pr-4 w-[38%]', q.basis === 'missing' ? 'text-amber-300' : 'text-slate-100')}>{q.spec}</td>
                                  <td className="py-2 pr-4 text-slate-400 w-[20%]">{q.method}</td>
                                  <td className="py-2 text-xs w-[20%]"><span className={BASIS_TONE[q.basis]}>{t(`bc.basis_${q.basis}`)}</span><br /><span className="text-slate-500">{q.source}</span></td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </li>
                  ))}
                </ol>
              </>
            )}

            {tab === 'parts' && (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-navy-800 border-b border-navy-700">
                      {['colPos', 'colCustomerPart', 'colCustomerQty', 'colPeckoRef', 'colPeckoPart', 'colPeckoQty', 'colResult', 'colRemarks'].map(h => <Th key={h}>{t(`bc.${h}`)}</Th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {report.parts.map((r, i) => (
                      <tr key={i} className={cn('align-top', i % 2 === 0 ? 'bg-navy-900' : 'bg-navy-800/50')}>
                        <td className="px-4 py-3 font-mono text-slate-200">{r.pos}</td>
                        <td className="px-4 py-3">{r.customer ? <><p className="font-mono text-slate-100 whitespace-nowrap">{r.customer.mpn || r.customer.item}</p><p className="text-xs text-slate-500">{r.customer.desc}</p></> : '—'}</td>
                        <td className="px-4 py-3 font-mono text-slate-300 whitespace-nowrap">{r.customer ? `${r.customer.qty} ${r.customer.uom}` : '—'}</td>
                        <td className="px-4 py-3 font-mono text-xs text-slate-400 whitespace-nowrap">{r.pecko?.ref || '—'}</td>
                        <td className="px-4 py-3">{r.pecko ? <><p className="font-mono text-slate-100 whitespace-nowrap">{r.pecko.mpn}</p><p className="text-xs text-slate-500">{r.pecko.desc}</p></> : '—'}</td>
                        <td className="px-4 py-3 font-mono text-slate-300 whitespace-nowrap">{r.pecko ? `${r.pecko.qty} ${r.pecko.uom}` : '—'}</td>
                        <td className="px-4 py-3"><span className={cn('text-xs px-2 py-0.5 rounded-full whitespace-nowrap', PART_TONE[r.status])}>{t(`bc.part_${r.status}`)}</span></td>
                        <td className="px-4 py-3 text-slate-400 min-w-60">{r.note}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          <p className="text-xs text-slate-500 max-w-4xl">{t('bc.importHint')}</p>
        </>
      )}
    </div>
  )
}
