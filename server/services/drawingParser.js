// Reads a customer cable drawing (PDF with a text layer) into structured data — no AI.
//
// CAD PDFs keep every string with its position, so tables are rebuilt from coordinates:
// strings sharing a y are a row, and a cell belongs to the header it sits under. Written
// for the K&S drawing template (DEVICE pin tables, VARIABLE DATA TABLE, NOTES, title
// block). Anything a drawing doesn't have comes back empty; a scanned drawing has no
// text at all → hasText: false.
import pdfParse from 'pdf-parse/lib/pdf-parse.js'

const PAGE_STEP = 10000 // y offset per page, so positions never mix across pages
const EDGE = 12 //         zone letters/numbers sit within this distance of the page edge

async function readTextItems(buffer) {
  const items = []
  let page = 0
  await pdfParse(buffer, {
    pagerender: async p => {
      const vp = p.getViewport(1)
      const offset = PAGE_STEP * page++
      const [a, b, c, d, e, f] = vp.transform
      for (const it of (await p.getTextContent()).items) {
        const str = it.str.replace(/\s+/g, ' ').trim()
        const [, , , , tx, ty] = it.transform
        const x = a * tx + c * ty + e
        const y = b * tx + d * ty + f
        if (!str || x < EDGE || y < EDGE || x > vp.width - EDGE || y > vp.height - EDGE) continue
        items.push({ str, x, y: y + offset, w: it.width })
      }
      return ''
    },
  })
  return items
}

const byY = (a, b) => a.y - b.y || a.x - b.x
const mid = i => i.x + i.w / 2

// Groups items into rows of (nearly) equal y, each row left → right.
function toRows(items, tolerance = 2.5) {
  const rows = []
  for (const it of [...items].sort(byY)) {
    const last = rows.at(-1)
    if (last && it.y - last.y <= tolerance) last.items.push(it)
    else rows.push({ y: it.y, items: [it] })
  }
  rows.forEach(r => r.items.sort((a, b) => a.x - b.x))
  return rows
}

// "DEVICE: -P1" tables: PIN / NET INFORMATION / STATION TO / COLOR / CROSS SECTION
function readConnectors(items) {
  const devices = items.filter(i => /^DEVICE:/i.test(i.str))
  return devices.flatMap(dev => {
    const inline = dev.str.replace(/^DEVICE:\s*/i, '')
    const nameItem = items.filter(i => i !== dev && Math.abs(i.y - dev.y) < 3 && i.x > dev.x && i.x - dev.x < 60).sort((a, b) => a.x - b.x)[0]
    const name = (inline || nameItem?.str || '').replace(/^-/, '')
    const header = re => items.filter(i => re.test(i.str) && i.y > dev.y && i.y - dev.y < 15 && i.x > dev.x).sort((a, b) => a.x - b.x)[0]
    const station = header(/^STATION TO/i)
    const color = header(/^COLOU?R/i)
    if (!name || !station || !color) return []
    const next = devices.filter(d => Math.abs(d.y - dev.y) < 3 && d.x > dev.x).sort((a, b) => a.x - b.x)[0]
    const right = next ? next.x - 2 : color.x + 80

    const pins = []
    let lastY = station.y
    for (const row of toRows(items.filter(i => i.y > station.y + 3 && i.x >= dev.x - 3 && i.x < right && i.y - station.y < 600))) {
      if (row.y - lastY > 16) break // past the end of the table
      const first = row.items[0].str.match(/^(\d+)\b\s*(.*)$/)
      if (!first) break
      lastY = row.y
      const text = (from, to) => row.items.slice(1).filter(i => i.x >= from - 5 && i.x < to - 5).map(i => i.str).join(' ')
      const colorText = text(color.x, Infinity)
      pins.push({
        pin: first[1],
        net: [first[2], text(dev.x, station.x)].filter(Boolean).join(' '),
        to: text(station.x, color.x).split(',').map(s => s.trim().replace(/^-/, '')).filter(Boolean),
        colors: colorText.split(/AWG/i)[0].split(',').map(s => s.trim()).filter(Boolean),
        awg: Number(colorText.match(/AWG\s*(\d+)/i)?.[1]) || null,
      })
    }
    return [{ name, pins }]
  })
}

// VARIABLE DATA TABLE: one row per part number variant (label texts, DIM 'A', remarks)
function readVariants(items) {
  const part = items.find(i => /^PART NUMBER$/i.test(i.str))
  if (!part) return []
  const headers = items.filter(i => Math.abs(i.y - part.y) < 3 && /LABEL TEXT|DIM|REMARKS|PART NUMBER/i.test(i.str))
  if (headers.length < 2) return []
  const left = Math.min(...headers.map(h => h.x)) - 20
  const right = Math.max(...headers.map(h => h.x + h.w)) + 20
  const columnOf = it => headers.reduce((best, h) => (Math.abs(mid(h) - mid(it)) < Math.abs(mid(best) - mid(it)) ? h : best))

  const body = items.filter(i => i.y > part.y + 3 && i.y < part.y + 300 && i.x > left && i.x < right)
  const keys = body.filter(i => columnOf(i) === part && /^[\dA-Z]+(-[\dA-Z]+)+$/i.test(i.str)).sort(byY)
  return keys.map((key, n) => {
    const pitch = (keys[n + 1] ?? key).y - key.y || key.y - (keys[n - 1]?.y ?? key.y - 9)
    const cells = body.filter(i => Math.abs(i.y - key.y) < pitch / 2).sort(byY)
    const cell = re => cells.filter(i => re.test(columnOf(i).str)).map(i => i.str)
    const labels = {}
    for (const h of headers) {
      const end = h.str.match(/^(\S+) LABEL TEXT/i)
      if (end) labels[end[1].toUpperCase()] = cells.filter(i => columnOf(i) === h).map(i => i.str)
    }
    const dim = cell(/DIM/i).join(' ').match(/([\d.]+)\s*(MM|CM|M)\b/i)
    return {
      part: key.str,
      labels,
      lengthMm: dim ? Number(dim[1]) * { MM: 1, CM: 10, M: 1000 }[dim[2].toUpperCase()] : null,
      remarks: cell(/REMARKS/i).join(' '),
    }
  })
}

function readNotes(items) {
  const head = items.find(i => /^NOTES?:?$/i.test(i.str))
  if (!head) return []
  const notes = []
  let lastY = head.y
  for (const it of items.filter(i => i.y > head.y && Math.abs(i.x - head.x) < 8).sort(byY)) {
    if (it.y - lastY > 20) break
    lastY = it.y
    const m = it.str.match(/^(\d+)\.\s*(.+)$/)
    if (m) notes.push({ no: Number(m[1]), text: m[2] })
    else if (notes.length) notes.at(-1).text += ` ${it.str}`
  }
  return notes
}

// Numbers printed on their own away from the tables: item balloons ("50") and the small
// flag beside a balloon (a note number, or a quantity). Which of them are real item
// numbers is decided by the caller, who knows the BOM.
function readBalloons(items) {
  const numbers = items.filter(i => /^\d{1,3}$/.test(i.str))
  const flags = numbers.filter(i => i.str.length === 1)
  const balloons = numbers.filter(i => i.str.length > 1).map(i => ({ item: Number(i.str), x: i.x, y: i.y, flag: null }))
  for (const f of flags) {
    const near = balloons
      .map(b => ({ b, d: Math.hypot(b.x - f.x, b.y - f.y) }))
      .filter(n => n.d < 12)
      .sort((a, b) => a.d - b.d)[0]
    if (near && near.b.flag == null) near.b.flag = Number(f.str)
  }
  return balloons
}

// "20.0" with "+/-5" right beside it
function readDimensions(items) {
  return items.filter(i => /^\+\/-\s*[\d.]+$/.test(i.str)).flatMap(tol => {
    const value = items
      .filter(i => i !== tol && Math.abs(i.y - tol.y) < 4 && Math.abs(i.x + i.w - tol.x) < 6)
      .sort((a, b) => b.x - a.x)[0]
    return value ? [{ value: value.str.replace(/"/g, ''), tolerance: Number(tol.str.replace(/[^\d.]/g, '')), x: mid(value), y: value.y }] : []
  })
}

// Title-block value printed just below its small caption
function readTitleBlock(items) {
  const firstPage = items.filter(i => i.y < PAGE_STEP)
  const below = re => {
    const caption = firstPage.filter(i => re.test(i.str)).sort((a, b) => b.y - a.y)[0]
    if (!caption) return ''
    return firstPage
      .filter(i => i.y > caption.y + 1 && i.y - caption.y < 10 && i.x >= caption.x - 4 && i.x - caption.x < 40 && !/:$/.test(i.str))
      .sort((a, b) => Math.hypot(a.x - caption.x, a.y - caption.y) - Math.hypot(b.x - caption.x, b.y - caption.y))[0]?.str || ''
  }
  return { drawingNo: below(/^DWG No/i), rev: below(/^REV$/i), title: below(/^TITLE 1/i) }
}

// Pure part of the parser: positioned strings → drawing data (exported for tests).
export function interpretDrawing(items) {
  return {
    hasText: items.length > 0,
    ...readTitleBlock(items),
    connectors: readConnectors(items),
    variants: readVariants(items),
    notes: readNotes(items),
    balloons: readBalloons(items),
    dimensions: readDimensions(items),
    dataLabel: items.filter(i => /^(VIN|DATE CODE|MADE IN|LOT NO)\b/i.test(i.str)).sort(byY).map(i => i.str),
  }
}

export async function parseDrawing(buffer) {
  let items
  try {
    items = await readTextItems(buffer)
  } catch {
    const err = new Error('The drawing could not be read. Upload the original PDF drawing (not password-protected).')
    err.status = 400
    throw err
  }
  return interpretDrawing(items)
}
