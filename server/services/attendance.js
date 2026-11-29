// Production Team Attendance (PM): converts the raw attendance export (one row per
// employee per day) into the PM "Final report": one row per employee, and per date four
// columns — Check-In, Check-Out, Normal hours, OT — plus a Notes sheet.
//
// Rules (derived from PM's hand-made Final report; matches it cell-for-cell):
//   Normal hours = time between max(check-in, 07:00) and min(check-out, 19:00),
//                  rounded to the nearest hour (12 = a full day).
//   Break        = 19:00–19:30, not counted.
//   OT           = completed hours after 19:30 (left 20:30 → 1, 21:30 → 2, 22:30 → 3).
//   A missing check-in or check-out ("-") → times shown, hours left blank, noted.
// Columns are located by HEADER NAME.
import xlsx from 'xlsx'
import ExcelJS from 'exceljs'

export const DAY_START = 7 * 60
export const DAY_END = 19 * 60
export const OT_START = 19 * 60 + 30
export const FULL_DAY_HOURS = 12

export const RULES_TEXT = 'Normal working hours - 7am to 7pm ( 7 to 19) which calculate as 12\n'
  + 'Break - 7pm to 7.30pm ( 19 TO 19.30)\n'
  + 'OT starts from 7.30pm (19.30)… after this OT may extend until 8.30pm, 9.30pm, 10.30pm which calculate as 1,2,3,4'

const HEADERS = {
  name: ['Name'],
  id: ['ID'],
  date: ['Date'],
  in: ['Check-In Time', 'Check-In', 'Check In'],
  out: ['Check-Out Time', 'Check-Out', 'Check Out'],
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const norm = v => String(v ?? '').trim().replace(/\s+/g, ' ').toLowerCase()
const pad = n => String(n).padStart(2, '0')

function httpError(message, status = 400) {
  const err = new Error(message)
  err.status = status
  return err
}

// "2026-11-24" / "24/11/2026" / an Excel date serial → "2026-11-24" (or '' if unreadable).
function isoDate(cell) {
  if (cell == null) return ''
  if (typeof cell.v === 'number') {
    const d = xlsx.SSF.parse_date_code(cell.v)
    return d ? `${d.y}-${pad(d.m)}-${pad(d.d)}` : ''
  }
  const s = String(cell.v).trim()
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/)
  if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/) // dd/mm/yyyy (Singapore)
  return m ? `${m[3]}-${pad(m[2])}-${pad(m[1])}` : ''
}

// "06:58" / an Excel time fraction → "06:58"; "-" or blank → '' (missing punch).
function hhmm(cell) {
  if (cell == null) return ''
  if (typeof cell.v === 'number') {
    const mins = Math.round((cell.v % 1) * 24 * 60)
    return `${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`
  }
  const m = String(cell.v).trim().match(/^(\d{1,2}):(\d{2})/)
  return m ? `${pad(m[1])}:${m[2]}` : ''
}

const minutes = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))

// → { normal, ot } in hours, or null when the day can't be calculated.
export function dayHours(checkIn, checkOut) {
  if (!checkIn || !checkOut) return null
  const inM = minutes(checkIn)
  const outM = minutes(checkOut)
  if (outM <= inM) return null
  const worked = Math.min(outM, DAY_END) - Math.max(inM, DAY_START)
  return {
    normal: Math.max(0, Math.round(worked / 60)),
    ot: Math.max(0, Math.floor((outM - OT_START) / 60)),
  }
}

export function dateLabel(iso) {
  return `${Number(iso.slice(8, 10))}-${MONTHS[Number(iso.slice(5, 7)) - 1]}`
}

function readRows(buffer) {
  const wb = xlsx.read(buffer, { type: 'buffer' })
  const ws = wb.Sheets[wb.SheetNames[0]]
  if (!ws?.['!ref']) throw httpError('The attendance file is empty.')
  const range = xlsx.utils.decode_range(ws['!ref'])
  const cellAt = (r, c) => ws[xlsx.utils.encode_cell({ r, c })]

  const header = []
  for (let c = range.s.c; c <= range.e.c; c++) header.push(norm(cellAt(range.s.r, c)?.v))
  const col = Object.fromEntries(Object.entries(HEADERS).map(([k, names]) => [k, names.map(n => header.indexOf(norm(n))).find(i => i !== -1) ?? -1]))
  const missing = Object.keys(HEADERS).filter(k => col[k] === -1).map(k => `"${HEADERS[k][0]}"`)
  if (missing.length) {
    throw httpError(`The attendance file is missing column${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}. Check you uploaded the raw attendance export and its first row is the header.`)
  }

  const rows = []
  for (let r = range.s.r + 1; r <= range.e.r; r++) {
    const get = k => cellAt(r, range.s.c + col[k])
    const name = String(get('name')?.v ?? '').trim()
    const id = String(get('id')?.w ?? get('id')?.v ?? '').trim()
    if (!name && !id) continue
    rows.push({ name, id, date: isoDate(get('date')), in: hhmm(get('in')), out: hhmm(get('out')), row: r + 1 })
  }
  return rows
}

export function buildAttendanceReport(buffer) {
  const rows = readRows(buffer)
  const badDates = rows.filter(r => !r.date)
  if (badDates.length) throw httpError(`Row ${badDates[0].row} has a date that can't be read ("Date" column). Expected e.g. 2026-11-24.`)

  // Employees in the order they first appear (keyed by ID, as the Final report does).
  const people = new Map()
  for (const r of rows) {
    const key = r.id || r.name
    if (!people.has(key)) people.set(key, { name: r.name, id: r.id, days: {} })
    people.get(key).days[r.date] = { in: r.in, out: r.out }
  }
  const dates = [...new Set(rows.map(r => r.date))].sort()

  const notes = []
  const totals = { normal: 0, ot: 0, days: 0, shortDays: 0, missingPunch: 0 }
  const employees = [...people.values()].map(p => {
    const cells = dates.map(date => {
      const d = p.days[date]
      if (!d) return null // absent / no record that day
      const hours = dayHours(d.in, d.out)
      totals.days++
      if (!hours) {
        totals.missingPunch++
        const reason = !d.in || !d.out ? 'Missing punch - hours not calculated' : 'Check-out before check-in - hours not calculated'
        notes.push({ name: p.name, id: p.id, date, in: d.in || '-', out: d.out || '-', note: reason })
        return { in: d.in, out: d.out, normal: null, ot: null }
      }
      totals.normal += hours.normal
      totals.ot += hours.ot
      if (hours.normal < FULL_DAY_HOURS) {
        totals.shortDays++
        notes.push({ name: p.name, id: p.id, date, in: d.in, out: d.out, note: `Normal hours ${hours.normal} (less than ${FULL_DAY_HOURS})` })
      }
      return { in: d.in, out: d.out, ...hours }
    })
    const worked = cells.filter(c => c?.normal != null)
    return {
      name: p.name, id: p.id, cells,
      normal: worked.reduce((s, c) => s + c.normal, 0),
      ot: worked.reduce((s, c) => s + c.ot, 0),
      daysPresent: cells.filter(Boolean).length,
    }
  })

  // Same name under more than one ID (e.g. punching in on one card and out on another).
  const idsByName = new Map()
  for (const e of employees) idsByName.set(norm(e.name), [...(idsByName.get(norm(e.name)) || []), e.id])
  const duplicateNames = employees
    .filter((e, i) => idsByName.get(norm(e.name)).length > 1 && employees.findIndex(x => norm(x.name) === norm(e.name)) === i)
    .map(e => ({ name: e.name, ids: idsByName.get(norm(e.name)) }))

  return { dates, employees, notes, totals, duplicateNames }
}

// Workbook in the PM Final-report layout: rules text (A1:F1), a blank row, a header row with
// each date merged over its 4 columns, then one bordered row per employee; plus "Notes".
export async function buildAttendanceWorkbook(report) {
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('Sheet1')
  const font = { size: 12 }
  const thin = { style: 'thin' }
  const border = { top: thin, left: thin, bottom: thin, right: thin }
  const center = { horizontal: 'center', vertical: 'middle' }

  ws.columns = [{ width: 28 }, { width: 13 }, ...report.dates.flatMap(() => [{ width: 7 }, { width: 7 }, { width: 5 }, { width: 5 }])]

  ws.mergeCells(1, 1, 1, 6)
  const rules = ws.getCell(1, 1)
  rules.value = RULES_TEXT
  rules.font = font
  rules.alignment = { horizontal: 'left', vertical: 'top', wrapText: true }
  ws.getRow(1).height = 68

  const header = ws.getRow(3)
  for (const [c, v] of [[1, 'Name'], [2, 'ID']]) Object.assign(header.getCell(c), { value: v })
  report.dates.forEach((iso, i) => {
    const c = 3 + i * 4
    ws.mergeCells(3, c, 3, c + 3)
    const cell = header.getCell(c)
    cell.value = new Date(`${iso}T00:00:00Z`)
    cell.numFmt = 'd-mmm'
  })
  for (let c = 1; c <= 2 + report.dates.length * 4; c++) {
    const cell = header.getCell(c)
    cell.font = font
    cell.border = border
    if (c > 2) cell.alignment = center
  }

  report.employees.forEach((e, i) => {
    const row = ws.getRow(4 + i)
    const values = [e.name, e.id, ...e.cells.flatMap(d => (d ? [d.in || '', d.out || '', d.normal ?? '', d.ot ?? ''] : ['', '', '', '']))]
    values.forEach((v, j) => {
      const cell = row.getCell(j + 1)
      cell.value = v === '' ? null : v
      cell.font = font
      cell.border = border
      cell.alignment = j < 2 ? { vertical: 'middle' } : center
    })
  })

  const ns = wb.addWorksheet('Notes')
  ns.columns = [
    { header: 'Name', key: 'name', width: 28 }, { header: 'ID', key: 'id', width: 14 }, { header: 'Date', key: 'date', width: 9 },
    { header: 'Check-In', key: 'in', width: 10 }, { header: 'Check-Out', key: 'out', width: 10 }, { header: 'Note', key: 'note', width: 40 },
  ]
  for (const n of report.notes) ns.addRow({ ...n, date: dateLabel(n.date) })
  ns.eachRow((row, r) => { row.font = { size: 12, bold: r === 1 } })

  return Buffer.from(await wb.xlsx.writeBuffer())
}
