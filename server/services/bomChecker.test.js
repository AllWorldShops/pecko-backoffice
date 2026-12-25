import xlsx from 'xlsx'
import ExcelJS from 'exceljs'
import { interpretDrawing } from './drawingParser.js'
import { readPeckoBom, readCustomerBom, convertQty, samePart } from './bomCheckerFiles.js'
import { compare, buildCorrectedBom, htmlToText, PART_PLACEHOLDER } from './bomChecker.js'

// Made-up cable: 2-pair cable, 3 wires used (Yellow is spare), 3 terminals at P2.
const sheet = rows => xlsx.utils.aoa_to_sheet(rows)
const book = sheets => {
  const wb = xlsx.utils.book_new()
  Object.entries(sheets).forEach(([n, rows]) => xlsx.utils.book_append_sheet(wb, sheet(rows), n))
  return xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' })
}

const HEAD = ['Action', 'Item Seq', 'Item Number', 'Item Description', 'Qty', 'UOM', 'Ref Designator', 'Item Type', 'Mfr PN']
const customerSheet = (part, rows) => [['Part No:', '', part], ['Revision:', '', 'B'], HEAD, ...rows]
const CUSTOMER = [
  ['DELETE', '10', 'C-OLD', 'CABLE OLD', '1.5', 'MT', '', '', 'Undefined'],
  ['ADD', 10, 'C-1', 'CBL_2 PAIRS OF 26AWG', '1.5', 'MT', 'ACME', 'CAB-2', 'Undefined'],
  ['', 20, 'C-2', 'CONN RCPT HSG 4POS', 1, 'EA', 'ACME', 'HSG-4', 'Undefined'],
  ['', 30, 'C-3', 'CONT_SOCKET_26-30AWG', 3, 'EA', 'ACME', 'TERM-1', 'Undefined'],
  ['', 60, 'C-6', 'TBG,SHRINK', 20, 'mm', 'ACME', 'TUBE-1', 'Undefined'],
  ['', 70, 'C-7', 'ADHESIVE_EPOXY', 0.01, 'OZ', 'GLUECO', '29999', 'Undefined'],
]
const customer = (rows = CUSTOMER, part = 'X-100-A00-00') => readCustomerBom(book({ [part]: customerSheet(part, rows) }))

const PECKO_HEAD = ['ID', 'Product/Internal Reference', 'Product/MPN/Customer/Supplier Part No', 'BoM Lines/ID', 'BoM Lines/Position', 'BoM Lines/Product Template/Internal Reference', 'BoM Lines/Product Template/MPN/Customer/Supplier Part No', 'BoM Lines/Product Template/Description', 'BoM Lines/Product Template/Manufacturer/Customer Name', 'BoM Lines/Product Template/Unit of Measure', 'BoM Lines/Quantity', 'Operations/ID', 'Operations/Operation', 'Operations/Work Center', 'Operations/Description', 'Operations/Duration Computation', 'Operations/Duration']
const LINES = [
  ['L1', '10', 'P-OLD', 'CAB-OLD', 'OLD CABLE', 'ACME', 'm', 1.5],
  ['L2', '20', 'P-HSG', 'HSG-4', 'HOUSING', 'ACME', 'pcs', 1],
  ['L3', '30', 'P-T-R', 'TERM-9(R)', 'TERM', 'ACME', 'pcs', 3],
  ['L4', '30', 'P-T-L', 'TERM-1(L)', 'TERM', 'ACME', 'pcs', 0],
  ['L5', '60', 'P-TUBE', 'TUBE-1', 'TUBE', 'ACME', 'm', 0.02],
  ['L6', '70', 'P-GLUE', 'G5 / 29999 50ML', 'EPOXY', 'GLUECO', 'ml', 0.1],
]
const OPS = [
  ['Cable Cutting', 'Cable Cutting', '<p>CABLE CUT &amp; STRIP :&nbsp;1400 {5} MM</p><p>UNUSED WIRE : RED</p>'],
  ['Tube Cutting', 'Auto Cut & Crimp', '<p>(60) TUBE LENGTH : 10&nbsp;MM X 2&nbsp;PER</p>'],
  ['Strip outer', 'Manual Job', ''], ['Strip Inner', 'Manual Job', ''], ['Crimp Terminal', 'Crimping', ''],
  ['Check Crimp Height', 'Quality Control Work Center', ''], ['Insert Tube and Shrink', 'Insertion', ''], ['Insert Housing', 'Insertion', ''],
  ['Testing', 'Testing', ''], ['OQC', 'Quality Control Work Center', ''], ['Packing', 'Packing', ''],
]
const peckoRows = (lines = LINES, ops = OPS) => {
  const body = Array.from({ length: lines.length + ops.length - 1 }, () => Array(17).fill(''))
  lines.forEach((l, i) => body[i].splice(3, 8, ...l))
  ops.forEach(([name, centre, desc], i) => body[i === 0 ? 0 : lines.length + i - 1].splice(11, 6, `op${i}`, name, centre, desc, 'Set duration manually', 0.5))
  body[0].splice(0, 3, '1', 'P-100', 'X-100-A00-00 REV A')
  return [PECKO_HEAD, ...body]
}
const pecko = (lines, ops) => readPeckoBom(book({ Sheet1: peckoRows(lines, ops) }))

// Drawing strings as [text, x, y, width]
const ROW = (x, y, pin, to, color) => [[pin, x, y, 3], ...(to ? [['NET', x + 12, y, 8], [to, x + 60, y, 12], [`${color} AWG 26`, x + 100, y, 40]] : [])]
const TABLE = (x, name, pins) => [
  ['DEVICE:', x, 22, 18], [`-${name}`, x + 19, 22, 7], ['PIN NET INFORMATION', x, 29, 52], ['STATION TO', x + 59, 29, 26], ['COLOR', x + 99, 29, 16],
  ...pins.flatMap((p, i) => ROW(x, 37 + i * 7, String(i + 1), ...p)),
]
const DRAWING = [
  ...TABLE(20, 'P1', [['-P2:1', 'White'], ['-P2:2', 'Brown'], ['-P2:3', 'Green'], []]),
  ...TABLE(200, 'P2', [['-P1:1', 'White'], ['-P1:2', 'Brown'], ['-P1:3', 'Green'], []]),
  ['PART NUMBER', 400, 26, 26], ['P1 LABEL TEXT', 440, 26, 26], ["DIM 'A'", 500, 26, 11], ['REMARKS', 530, 26, 18],
  ['X-100-A00-XX', 398, 34, 30], ['X-100-A00-XX', 438, 32, 30], ['P1 TO LEFT', 440, 36, 24], ['1500 MM', 500, 34, 15],
  ['X-100-B00-XX', 398, 43, 30], ['X-100-B00-XX', 438, 41, 30], ['P1 TO RIGHT', 440, 45, 24], ['1800 MM', 500, 43, 15],
  ['NOTES:', 400, 500, 20], ['1. CUT OFF JACKET', 400, 507, 60], ['WHERE SHOWN.', 400, 513, 40], ['2. APPLY ITEM INTO HOUSING.', 400, 520, 80], ['3. RoHS REQUIRED.', 400, 527, 60],
  ['10', 100, 270, 6], ['20', 300, 270, 6], ['30', 330, 270, 6], ['60', 200, 300, 6], ['70', 260, 300, 6], ['2', 267, 305, 3],
  ['20.0', 198, 260, 9], ['+/-5', 207, 259, 5], ['DIM "A"', 150, 240, 16], ['+/-25', 166, 240, 7],
  ['DWG No:', 700, 575, 12], ['X-100-000', 715, 581, 30], ['REV', 800, 576, 4], ['B', 800, 581, 3],
].map(([str, x, y, w]) => ({ str, x, y, w }))
const drawing = interpretDrawing(DRAWING)

const run = async (p = pecko(), c = customer(), d = drawing) => {
  const file = await p
  return { ...compare(file, c, d), pecko: file }
}
const fix = (r, id) => r.fixes.find(f => f.id === id)
const reload = async buf => {
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(buf)
  return wb
}

test('drawing: pin tables, variants, notes, balloons and tolerances are read by position', () => {
  expect(drawing).toMatchObject({ drawingNo: 'X-100-000', rev: 'B' })
  expect(drawing.connectors.map(c => c.name)).toEqual(['P1', 'P2'])
  expect(drawing.connectors[1].pins[2]).toEqual({ pin: '3', net: 'NET', to: ['P1:3'], colors: ['Green'], awg: 26 })
  expect(drawing.connectors[1].pins[3].to).toEqual([]) // unused position
  expect(drawing.variants).toEqual([
    { part: 'X-100-A00-XX', labels: { P1: ['X-100-A00-XX', 'P1 TO LEFT'] }, lengthMm: 1500, remarks: '' },
    { part: 'X-100-B00-XX', labels: { P1: ['X-100-B00-XX', 'P1 TO RIGHT'] }, lengthMm: 1800, remarks: '' },
  ])
  expect(drawing.notes[0]).toEqual({ no: 1, text: 'CUT OFF JACKET WHERE SHOWN.' })
  expect(drawing.balloons.find(b => b.item === 70).flag).toBe(2)
  expect(drawing.dimensions.map(d => [d.value, d.tolerance])).toEqual(expect.arrayContaining([['20.0', 5], ['DIM A', 25]]))
})

test('units and part numbers', () => {
  expect(convertQty(20, 'mm', 'm')).toBe(0.02)
  expect(convertQty(2.05, 'MT', 'm')).toBe(2.05)
  expect(convertQty(0.01, 'OZ', 'ml')).toBe(0.2957)
  expect(convertQty(1, 'EA', 'm')).toBeNull()
  expect(samePart('TERM-1(L)', 'TERM-1')).toBe(true)
  expect(samePart('G5 / 29999 50ML', '29999')).toBe(true)
  expect(samePart('TERM-10', 'TERM-1')).toBe(false)
  expect(samePart('ANY', '')).toBe(false)
})

test('parts: superseded, alternate, quantity and matching lines', async () => {
  const r = await run()
  const at = pos => r.parts.filter(p => p.pos === pos).map(p => p.status)
  expect(at(10)).toEqual(['fix'])
  expect(fix(r, 'part-10')).toMatchObject({ needsRef: true, to: 'CAB-2, ACME' })
  expect(at(20)).toEqual(['ok'])
  expect(at(30)).toEqual(['alternate', 'alternate']) // customer part at 0, alternate carries the quantity
  expect(at(60)).toEqual(['ok'])
  expect(fix(r, 'qty-70').to).toBe('0.2957 ml')
  expect(fix(r, 'rev').to).toBe('X-100-A00-00 REV B')
})

test('a different part with no customer change record is offered, not ticked', async () => {
  const r = await run(pecko(LINES.map(l => (l[1] === '20' ? ['L2', '20', 'P-X', 'OTHER-4', 'HOUSING', 'X', 'pcs', 1] : l))))
  expect(fix(r, 'part-20').on).toBe(false)
  expect(fix(r, 'part-10').on).toBe(true)
})

test('a line the customer added is inserted; one they deleted goes to quantity 0', async () => {
  const rows = [...CUSTOMER.filter(r => r[1] !== 20), ['DELETE', 20, 'C-2', 'CONN RCPT HSG 4POS', 1, 'EA', '', '', ''], ['', 90, 'C-9', 'CABLE TIE', 2, 'EA', 'ACME', 'TIE-1', '']]
  const r = await run(pecko(), customer(rows))
  expect(r.fixes.find(f => f.id.startsWith('del-')).from).toBe('1 pcs')
  const wb = await reload(await buildCorrectedBom(r, { 'add-90': { ref: 'P-TIE' } }))
  const row = wb.worksheets[0].getRow(8)
  expect([5, 6, 7, 10, 11].map(c => row.getCell(c).value)).toEqual(['90', 'P-TIE', 'TIE-1', 'pcs', 2])
})

test('operations: missing step, wrong length, wrong unused wire; tube 10 mm × 2 equals 20 mm', async () => {
  const r = await run()
  expect(fix(r, 'op-glue').to).toContain('after "Insert Housing"')
  expect(fix(r, 'desc-length')).toMatchObject({ from: '1400 MM', to: '1500 MM' })
  expect(fix(r, 'desc-tube-60')).toBeUndefined()
  // 4 cores, 3 used: one wire must be cut away, colour can't be named for a 4-core cable
  expect(fix(r, 'op-cutWire')).toBeDefined()
})

test('QC checkpoints carry the precision, and say when a value is not in the documents', async () => {
  const r = await run()
  const qc = key => r.workflow.find(w => w.key === key).qc
  expect(qc('oqc')[0]).toMatchObject({ what: 'Finished overall length', spec: '1500 ±25 mm', basis: 'customer' })
  expect(qc('tubeCut')[0].spec).toBe('20 ±5 mm')
  expect(qc('housing')[0].spec).toBe('1 White, 2 Brown, 3 Green')
  expect(qc('crimpHeight')[0].basis).toBe('missing')
  expect(qc('oqc').some(q => q.spec === 'RoHS REQUIRED.')).toBe(true) // a note no step claims still gets checked
})

test('an operation out of sequence is reported, not moved', async () => {
  const late = [...OPS.filter(o => o[0] !== 'Check Crimp Height'), OPS[5]]
  const r = await run(pecko(LINES, late))
  expect(r.reviews.filter(v => /out of sequence/.test(v.title)).map(v => v.title)).toEqual(['"Check Crimp Height" is out of sequence'])
})

test('corrected file: only ticked fixes applied, IDs kept, new operation sequenced; re-check is clean', async () => {
  const r = await run()
  const choices = Object.fromEntries(r.fixes.filter(f => f.on).map(f => [f.id, f.needsRef ? { ref: 'P-NEW' } : f.needsOp ? { duration: '0.5' } : {}]))
  const buf = await buildCorrectedBom(r, choices)
  const ws = (await reload(buf)).worksheets[0]
  expect(ws.getCell('D2').value).toBe('L1')
  expect(ws.getCell('F2').value).toBe('P-NEW')
  expect(ws.getCell('R1').value).toBe('Operations/Sequence')
  const ops = []
  for (let i = 2; i <= ws.rowCount; i++) if (ws.getCell(`M${i}`).value) ops.push([ws.getCell(`M${i}`).value, ws.getCell(`L${i}`).value, ws.getCell(`R${i}`).value])
  const at = ops.findIndex(o => /Epoxy/.test(o[0]))
  expect(ops[at - 1][0]).toBe('Insert Housing')
  expect(ops[at][1]).toBeNull() // new: no Odoo ID
  expect(ops.map(o => o[2])).toEqual(ops.map((_, i) => (i + 1) * 10))
  expect(htmlToText(ws.getCell('O2').value)).toContain('CABLE CUT & STRIP : 1500 {5} MM')

  const again = await run(readPeckoBom(buf))
  expect(again.fixes).toEqual([])
})

test('unticked fixes leave the file alone; a missing Pecko P/N is marked, not guessed', async () => {
  const none = (await reload(await buildCorrectedBom(await run(), {}))).worksheets[0]
  expect(none.getCell('G2').value).toBe('CAB-OLD')
  expect(none.columnCount).toBe(17)
  const noRef = (await reload(await buildCorrectedBom(await run(), { 'part-10': {} }))).worksheets[0]
  expect(noRef.getCell('F2').value).toBe(PART_PLACEHOLDER)
})

test('files that do not belong together, and unreadable drawings, are called out', async () => {
  await expect(run(pecko(), customer(CUSTOMER, 'Z-999'))).rejects.toThrow('is for X-100-A00-00')
  const r = await run(pecko(), customer(), interpretDrawing([]))
  expect(r.reviews.some(v => v.title === 'The drawing could not be read')).toBe(true)
  await expect(readPeckoBom(book({ S: [['Wrong', 'File']] }))).rejects.toThrow('missing column')
})
