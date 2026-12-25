// BOM Checker (PEI): reads the two Excel files — Pecko's Odoo BOM export and the
// customer's original BOM — plus the shared part-number and unit helpers.
import xlsx from 'xlsx'
import ExcelJS from 'exceljs'

export function httpError(message, status = 400) {
  const err = new Error(message)
  err.status = status
  return err
}

const norm = v => String(v ?? '').trim().replace(/\s+/g, ' ').toLowerCase()

// ---------- units ----------
const UNITS = {
  length: { m: 1000, mt: 1000, mtr: 1000, mtrs: 1000, meter: 1000, metre: 1000, meters: 1000, metres: 1000, cm: 10, mm: 1, ft: 304.8, feet: 304.8, in: 25.4, inch: 25.4 },
  count: { pcs: 1, pc: 1, ea: 1, each: 1, unit: 1, units: 1, piece: 1, pieces: 1, nos: 1 },
  volume: { ml: 1, l: 1000, oz: 29.5735, 'fl oz': 29.5735 }, // adhesives: OZ is read as fluid ounces
  weight: { g: 1, kg: 1000 },
}

// qty in `from` units → `to` units, or null when they can't be reconciled
export function convertQty(qty, from, to) {
  const f = norm(from).replace(/\.$/, '')
  const t = norm(to).replace(/\.$/, '')
  if (f === t) return qty
  for (const table of Object.values(UNITS)) {
    if (table[f] && table[t]) return Math.round((qty * table[f] / table[t]) * 10000) / 10000
  }
  return null
}

// 2% covers rounding in either file (0.2957 ml keyed as 0.3) without hiding real differences
export const sameQty = (a, b) => Math.abs(a - b) <= Math.max(Math.abs(a), Math.abs(b)) * 0.02 + 1e-9

// ---------- part numbers ----------
const squash = v => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')

// "794611-1(L)" and "E-20HP / 29314 50ML" both have to match the customer's plain number:
// packing suffixes in brackets are dropped, and any whitespace-separated token may match.
export function samePart(peckoMpn, customerMpn) {
  const want = squash(customerMpn)
  if (!want) return false
  const text = String(peckoMpn ?? '').replace(/\([^)]*\)/g, ' ')
  return squash(text) === want || text.split(/\s+/).some(token => squash(token) === want)
}

// ---------- Pecko BOM (Odoo export) ----------
const PECKO_HEADERS = {
  bomId: 'ID',
  productRef: 'Product/Internal Reference',
  productPart: 'Product/MPN/Customer/Supplier Part No',
  lineId: 'BoM Lines/ID',
  position: 'BoM Lines/Position',
  lineRef: 'BoM Lines/Product Template/Internal Reference',
  lineMpn: 'BoM Lines/Product Template/MPN/Customer/Supplier Part No',
  lineDesc: 'BoM Lines/Product Template/Description',
  lineMfr: 'BoM Lines/Product Template/Manufacturer/Customer Name',
  lineUom: 'BoM Lines/Product Template/Unit of Measure',
  lineQty: 'BoM Lines/Quantity',
  opId: 'Operations/ID',
  opName: 'Operations/Operation',
  opCentre: 'Operations/Work Center',
  opDesc: 'Operations/Description',
  opMode: 'Operations/Duration Computation',
  opTime: 'Operations/Duration',
}
const PECKO_REQUIRED = ['productPart', 'position', 'lineRef', 'lineMpn', 'lineUom', 'lineQty', 'opName', 'opCentre', 'opDesc']

const cellText = cell => {
  const v = cell?.value
  if (v == null) return ''
  if (typeof v === 'object') return String(v.richText ? v.richText.map(r => r.text).join('') : v.result ?? v.text ?? '').trim()
  return String(v).trim()
}

// → { workbook, sheet, col, product, lines, ops }. The ExcelJS workbook is kept so the
// corrected file is the uploaded one with cells changed, not a rebuilt lookalike.
export async function readPeckoBom(buffer) {
  const workbook = new ExcelJS.Workbook()
  try {
    // ExcelJS can't open old .xls; round-trip anything that isn't a zip through SheetJS
    const isXlsx = buffer[0] === 0x50 && buffer[1] === 0x4b
    await workbook.xlsx.load(isXlsx ? buffer : xlsx.write(xlsx.read(buffer, { type: 'buffer' }), { type: 'buffer', bookType: 'xlsx' }))
  } catch {
    throw httpError('The Pecko BOM could not be opened. Upload the Excel file exported from Odoo.')
  }
  const sheet = workbook.worksheets[0]
  const headers = {}
  sheet?.getRow(1).eachCell((c, n) => { headers[norm(cellText(c))] ??= n })
  const col = Object.fromEntries(Object.entries(PECKO_HEADERS).map(([k, name]) => [k, headers[norm(name)] ?? null]))
  const missing = PECKO_REQUIRED.filter(k => !col[k]).map(k => `"${PECKO_HEADERS[k]}"`)
  if (missing.length) {
    throw httpError(`The Pecko BOM file is missing column${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}. Check you uploaded the Odoo BOM export in the first slot.`)
  }

  const lines = []
  const ops = []
  const products = []
  for (let r = 2; r <= sheet.rowCount; r++) {
    const get = k => (col[k] ? cellText(sheet.getRow(r).getCell(col[k])) : '')
    if (get('productPart') || get('productRef')) products.push({ ref: get('productRef'), text: get('productPart'), row: r })
    if (get('lineMpn') || get('lineRef')) {
      lines.push({ row: r, pos: Number(get('position')) || null, ref: get('lineRef'), mpn: get('lineMpn'), desc: get('lineDesc'), mfr: get('lineMfr'), uom: get('lineUom'), qty: Number(get('lineQty')) || 0 })
    }
    if (get('opName')) ops.push({ row: r, name: get('opName'), centre: get('opCentre'), desc: get('opDesc') })
  }
  if (!products.length || !lines.length) throw httpError('The Pecko BOM file has no product or no BoM lines.')
  if (products.length > 1) throw httpError(`The Pecko BOM file has ${products.length} products. Export and check one BOM at a time.`)

  const [product] = products
  product.part = product.text.replace(/\s+REV\.?\s*\S+\s*$/i, '')
  product.rev = product.text.match(/\sREV\.?\s*(\S+)\s*$/i)?.[1] || ''
  return { workbook, sheet, col, product, lines, ops }
}

// ---------- customer BOM ----------
const CUSTOMER_HEADERS = {
  action: ['action'],
  seq: ['item seq', 'find no', 'find no.', 'item no', 'item no.', 'position', 'pos'],
  item: ['item number', 'item id', 'part number', 'part no', 'part no.'],
  desc: ['item description', 'item name', 'description'],
  qty: ['qty', 'quantity'],
  uom: ['uom', 'unit', 'unit of measure'],
  mfr: ['mfr name', 'manufacturer', 'mfr'],
  mpn: ['mfr pn', 'mfg part no', 'manufacturer part no', 'manufacturer part number', 'mpn'],
  refDes: ['ref designator'],
  itemType: ['item type'],
}
const real = v => (/^(undefined|n\/?a|none|-)?$/i.test(v) ? '' : v)

function readCustomerSheet(rows) {
  const headerAt = rows.findIndex(r => {
    const cells = r.map(norm)
    return CUSTOMER_HEADERS.seq.some(h => cells.includes(h)) && CUSTOMER_HEADERS.qty.some(h => cells.includes(h))
  })
  if (headerAt === -1) return null
  const cells = rows[headerAt].map(norm)
  const col = Object.fromEntries(Object.entries(CUSTOMER_HEADERS).map(([k, names]) => [k, cells.findIndex(c => names.includes(c))]))

  const above = label => {
    const row = rows.slice(0, headerAt).find(r => norm(r[0]).startsWith(label))
    return row ? String(row.slice(1).find(v => String(v ?? '').trim()) ?? '').trim() : ''
  }
  const items = []
  for (const row of rows.slice(headerAt + 1)) {
    const get = k => (col[k] === -1 ? '' : String(row[col[k]] ?? '').trim())
    const seq = Number(get('seq'))
    if (!seq || !(get('item') || get('desc'))) continue
    items.push({
      seq,
      action: get('action').toUpperCase(),
      item: get('item'),
      desc: get('desc'),
      qty: Number(get('qty').replace(/,/g, '')) || 0,
      uom: get('uom'),
      // K&S files put the maker and its part number under "Ref Designator"/"Item Type"
      // and leave the real Mfr columns as "Undefined".
      mfr: real(get('mfr')) || real(get('refDes')),
      mpn: real(get('mpn')) || (/\d/.test(get('itemType')) ? get('itemType') : ''),
    })
  }
  return { part: above('part no'), rev: above('revision'), title: above('description'), items }
}

// → one entry per sheet that holds a BOM: { part, rev, title, items, deleted }
export function readCustomerBom(buffer) {
  let wb
  try {
    wb = xlsx.read(buffer, { type: 'buffer' })
  } catch {
    throw httpError("The customer's BOM could not be opened. Upload the original Excel file.")
  }
  const boms = wb.SheetNames.flatMap(name => {
    const bom = readCustomerSheet(xlsx.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '' }))
    if (!bom?.items.length) return []
    const isDeleted = i => /^(DELETE|REMOVE)/.test(i.action)
    return [{ ...bom, part: bom.part || name, items: bom.items.filter(i => !isDeleted(i)), deleted: bom.items.filter(isDeleted) }]
  })
  if (!boms.length) {
    throw httpError('No BOM table found in the customer\'s BOM. It needs a header row with "Item Seq" (or "Find No") and "Qty".')
  }
  return boms
}
