import xlsx from 'xlsx'
import ExcelJS from 'exceljs'
import { buildAttendanceReport, buildAttendanceWorkbook, dayHours, RULES_TEXT } from './attendance.js'

const HEADER = ['Name', 'ID', 'Date', 'Week', 'Check-In Time', 'Check-Out Time', 'Duration']
function buffer(rows, header = HEADER) {
  const wb = xlsx.utils.book_new()
  xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet([header, ...rows]), 'Sheet1')
  return xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' })
}
const row = (name, id, date, inT, outT) => [name, id, date, '', inT, outT, '']

test('normal hours: 07:00–19:00 window, rounded to the nearest hour; OT: full hours after 19:30', () => {
  expect(dayHours('06:58', '22:33')).toEqual({ normal: 12, ot: 3 })
  expect(dayHours('06:50', '18:05')).toEqual({ normal: 11, ot: 0 })
  expect(dayHours('15:11', '21:35')).toEqual({ normal: 4, ot: 2 }) //   3h49 → 4
  expect(dayHours('09:40', '20:34')).toEqual({ normal: 9, ot: 1 }) //   9h20 → 9
  expect(dayHours('07:01', '19:04')).toEqual({ normal: 12, ot: 0 }) //  break, no OT
  expect(dayHours('07:00', '20:29')).toEqual({ normal: 12, ot: 0 }) // 20:30 not reached
  expect(dayHours('07:00', '20:30')).toEqual({ normal: 12, ot: 1 })
  expect(dayHours('', '21:36')).toBeNull()
  expect(dayHours('06:55', '')).toBeNull()
})

const FILE = buffer([
  row('ALPHA ONE', '111', '2026-11-19', '06:58', '21:35'),
  row('ALPHA ONE', '111', '2026-11-18', '06:58', '16:01'),
  row('BETA TWO', '222', '2026-11-18', '-', '21:36'),
  row('BETA TWO', '333', '2026-11-19', '06:55', '-'), // same name, another card
  row('GAMMA', '444', '2026-11-20', '06:50', '20:31'),
])

test('one row per employee (first-appearance order), dates ascending, notes per person then date', () => {
  const r = buildAttendanceReport(FILE)
  expect(r.dates).toEqual(['2026-11-18', '2026-11-19', '2026-11-20'])
  expect(r.employees.map(e => e.id)).toEqual(['111', '222', '333', '444'])
  expect(r.employees[0].cells).toEqual([
    { in: '06:58', out: '16:01', normal: 9, ot: 0 },
    { in: '06:58', out: '21:35', normal: 12, ot: 2 },
    null,
  ])
  expect(r.employees[1].cells[0]).toEqual({ in: '', out: '21:36', normal: null, ot: null })
  expect(r.notes.map(n => [n.id, n.date, n.in, n.out, n.note])).toEqual([
    ['111', '2026-11-18', '06:58', '16:01', 'Normal hours 9 (less than 12)'],
    ['222', '2026-11-18', '-', '21:36', 'Missing punch - hours not calculated'],
    ['333', '2026-11-19', '06:55', '-', 'Missing punch - hours not calculated'],
  ])
  expect(r.totals).toEqual({ normal: 33, ot: 3, days: 5, shortDays: 1, missingPunch: 2 })
  expect(r.duplicateNames).toEqual([{ name: 'BETA TWO', ids: ['222', '333'] }])
})

test('workbook follows the Final-report layout', async () => {
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(await buildAttendanceWorkbook(buildAttendanceReport(FILE)))
  const ws = wb.getWorksheet('Sheet1')
  expect(ws.getCell('A1').value).toBe(RULES_TEXT)
  expect(ws.model.merges).toEqual(expect.arrayContaining(['A1:F1', 'C3:F3', 'G3:J3', 'K3:N3']))
  expect([ws.getCell('A3').value, ws.getCell('B3').value, ws.getCell('C3').numFmt]).toEqual(['Name', 'ID', 'd-mmm'])
  expect(ws.getCell('C3').value.toISOString()).toBe('2026-11-18T00:00:00.000Z')
  expect(ws.getRow(4).values.slice(1, 10)).toEqual(['ALPHA ONE', '111', '06:58', '16:01', 9, 0, '06:58', '21:35', 12])
  expect(ws.getRow(5).values.slice(1, 6)).toEqual(['BETA TWO', '222', undefined, '21:36', undefined])
  const notes = wb.getWorksheet('Notes')
  expect(notes.getRow(1).values.slice(1)).toEqual(['Name', 'ID', 'Date', 'Check-In', 'Check-Out', 'Note'])
  expect(notes.getRow(2).values.slice(1)).toEqual(['ALPHA ONE', '111', '18-Nov', '06:58', '16:01', 'Normal hours 9 (less than 12)'])
})

test('reads Excel date/time cells and gives clear errors', () => {
  const typed = buffer([['DELTA', '555', 46345, '', 0.2916666667, 0.8125, '']]) // 2026-11-20, 07:00, 19:30
  expect(buildAttendanceReport(typed).employees[0].cells[0]).toEqual({ in: '07:00', out: '19:30', normal: 12, ot: 0 })
  expect(() => buildAttendanceReport(buffer([], ['Name', 'Date']))).toThrow(/missing columns: "ID", "Check-In Time", "Check-Out Time"/)
  expect(() => buildAttendanceReport(buffer([row('X', '1', 'someday', '07:00', '19:00')]))).toThrow(/Row 2 has a date that can't be read/)
})
