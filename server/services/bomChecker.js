// BOM Checker (PEI): checks Pecko's Odoo BOM against the customer's BOM + drawing and
// writes a corrected copy for re-import.
//
// checkBom() returns the comparison plus a list of `fixes`. A fix is a proposed change to
// the Pecko file; the user ticks which ones to apply, and buildCorrectedBom() applies them
// to the uploaded workbook itself, so IDs, column order and untouched cells stay as exported.
//
// Pecko conventions relied on here:
//  - two lines at one position with one at quantity 0 = an approved alternate, not an error
//  - quantity 0 "removes" a line (an Odoo import can't delete lines by leaving them out)
import { parseDrawing } from './drawingParser.js'
import { readPeckoBom, readCustomerBom, convertQty, sameQty, samePart, httpError } from './bomCheckerFiles.js'
import { STEPS, buildContext, buildWorkflow, categoryOf, fillPartNo, usedPins } from './bomWorkflow.js'

export const PART_PLACEHOLDER = 'PECKO P/N NEEDED'
const same = (a, b) => String(a).trim().toUpperCase() === String(b).trim().toUpperCase()

// ---------- Operations/Description is HTML ----------
export const htmlToText = html => String(html || '')
  .replace(/<br\s*\/?>|<\/(p|div|li)>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
  .replace(/[ \t]+/g, ' ').split('\n').map(l => l.trim()).filter(Boolean).join('\n')
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const para = s => `<p>${esc(s)}</p>`
const SP = '(?:&nbsp;|\\s|<[^>]+>)*' // spacing or tags between two words in the HTML

// A value the documents don't give becomes a blank to fill in on the work instruction.
export const qcLine = q => `- ${q.what}: ${q.basis === 'missing' ? `__________ (${q.source})` : q.spec}`

// Longest increasing run: the operations already in the expected order; the rest are out of place.
function inOrder(ranks) {
  const best = ranks.map((r, i) => ({ len: 1, prev: -1, i }))
  ranks.forEach((r, i) => {
    for (let j = 0; j < i; j++) if (ranks[j] <= r && best[j].len + 1 > best[i].len) Object.assign(best[i], { len: best[j].len + 1, prev: j })
  })
  const keep = new Set()
  let at = best.reduce((a, b) => (b.len > a.len ? b : a), { len: 0, i: -1 }).i
  while (at >= 0) { keep.add(at); at = best[at].prev }
  return keep
}

export async function checkBom({ pecko: peckoBuffer, customer: customerBuffer, drawing: drawingBuffer }) {
  const pecko = await readPeckoBom(peckoBuffer)
  const boms = readCustomerBom(customerBuffer)
  const drawing = await parseDrawing(drawingBuffer)
  return { ...compare(pecko, boms, drawing), pecko }
}

export function compare(pecko, boms, drawing) {
  const { product, lines, ops } = pecko
  const bom = boms.find(b => same(b.part, product.part))
  if (!bom) {
    throw httpError(`The Pecko BOM is for ${product.part || '(no part number)'}, but the customer's BOM is for ${boms.map(b => b.part).join(', ')}. Check the files belong together.`)
  }

  const fixes = []
  const reviews = []
  const passed = []
  const review = (area, title, detail) => reviews.push({ area, title, detail })

  // ---------- do the documents belong together? ----------
  const variant = drawing.variants.find(v => same(fillPartNo(v.part, product.part), product.part)) || null
  if (!drawing.hasText) {
    review('Drawing', 'The drawing could not be read', 'This PDF has no readable text (it is probably a scan), so pins, labels, lengths and tolerances were NOT checked. Ask the customer for the original PDF.')
  } else if (!variant) {
    review('Drawing', `${product.part} was not found on the drawing`, `The drawing${drawing.drawingNo ? ` (${drawing.drawingNo})` : ''} has no variable data row for this part, so its cable length and label texts were not checked. Make sure it is the right drawing.`)
  } else passed.push(`Drawing ${drawing.drawingNo} lists ${product.part}${variant.remarks ? ` (${variant.remarks})` : ''}`)

  if (bom.rev && drawing.rev) {
    if (same(bom.rev, drawing.rev)) passed.push(`Customer BOM and drawing are both Rev ${bom.rev}`)
    else review('Revision', 'Customer BOM and drawing revisions differ', `The customer's BOM is Rev ${bom.rev} but the drawing is Rev ${drawing.rev}. Ask the customer for a matching set.`)
  }
  if (bom.rev && product.rev && !same(bom.rev, product.rev)) {
    fixes.push({
      id: 'rev', area: 'Revision', on: true, title: `Pecko BOM is Rev ${product.rev}, customer is Rev ${bom.rev}`,
      from: product.text, to: `${product.part} REV ${bom.rev}`, source: 'Customer BOM, Revision',
      edits: [{ row: product.row, col: 'productPart', value: `${product.part} REV ${bom.rev}` }],
    })
  } else if (bom.rev && product.rev) passed.push(`Pecko BOM revision matches (Rev ${bom.rev})`)

  // ---------- parts ----------
  const ballooned = seq => drawing.balloons.filter(b => b.item === seq).length
  const items = bom.items.map(i => ({ ...i }))
  // Items the drawing and a sister variant's BOM (or Pecko) have, but this BOM leaves out
  const siblings = boms.filter(b => b !== bom).flatMap(b => b.items.map(i => ({ ...i, from: b.part })))
  for (const seq of new Set(drawing.balloons.map(b => b.item))) {
    if (items.some(i => i.seq === seq)) continue
    if (bom.deleted.some(d => d.seq === seq)) {
      review('Drawing', `Deleted item ${seq} is still on the drawing`, `The customer's BOM deletes item ${seq}, but the drawing still shows it. Ask the customer to confirm.`)
      continue
    }
    const sister = siblings.find(i => i.seq === seq)
    const line = lines.find(l => l.pos === seq)
    if (!sister && !line) continue
    items.push({ ...(sister || { seq, item: '', desc: line.desc, qty: line.qty, uom: line.uom, mfr: line.mfr, mpn: line.mpn }), omitted: true })
    review('Customer BOM', `Item ${seq} is missing from the customer's BOM`, `The drawing shows item ${seq} (× ${ballooned(seq)})${sister ? `, and the customer's BOM for ${sister.from} lists it (${sister.mpn || sister.item}, qty ${sister.qty} ${sister.uom})` : ''}, but the BOM for ${bom.part} does not. Pecko's line was kept. Ask the customer to confirm.`)
  }
  items.sort((a, b) => a.seq - b.seq)
  for (const i of items) {
    i.cat = categoryOf(i)
    i.lengthMm = convertQty(i.qty, i.uom, 'mm')
  }

  const parts = []
  const seen = new Set()
  const row = (item, line, status, note, fix) => {
    if (line) seen.add(line)
    parts.push({
      pos: item?.seq ?? line?.pos,
      customer: item && { item: item.item, mpn: item.mpn, desc: item.desc, qty: item.qty, uom: item.uom, omitted: !!item.omitted },
      pecko: line && { ref: line.ref, mpn: line.mpn, desc: line.desc, qty: line.qty, uom: line.uom },
      status, note: note || '', fixId: fix?.id || null,
    })
    if (fix) fixes.push(fix)
  }

  for (const item of items) {
    const group = lines.filter(l => l.pos === item.seq)
    const customerPart = item.mpn || item.item
    const match = group.find(l => samePart(l.mpn, customerPart)) || lines.find(l => !seen.has(l) && samePart(l.mpn, customerPart))
    const expected = line => convertQty(item.qty, item.uom, line.uom)
    const source = `Customer BOM item ${item.seq}`
    const asCustomer = `${item.qty} ${item.uom}`

    if (match) {
      const alternates = group.filter(l => l !== match && l.qty > 0)
      const target = match.qty > 0 || !alternates.length ? match : alternates[0]
      const total = (match.qty > 0 ? [match, ...alternates] : alternates.length ? alternates : [match]).reduce((s, l) => s + l.qty, 0)
      const want = expected(target)
      const moved = match.pos !== item.seq ? `Listed at position ${match.pos} in Pecko's BOM. ` : ''
      if (alternates.length && match.qty === 0) item.alternate = alternates.map(l => l.mpn).join(' / ')
      if (want == null) {
        review('Parts', `Position ${item.seq}: units can't be compared`, `Customer: ${asCustomer}. Pecko: ${match.qty} ${match.uom}. Check the quantity by hand.`)
        row(item, match, 'review', `${moved}Customer unit ${item.uom} can't be converted to ${match.uom}`)
      } else if (!sameQty(total, want)) {
        const oz = /oz/i.test(item.uom) ? ' (OZ read as fluid ounces)' : ''
        row(item, match, 'fix', `${moved}Quantity should be ${want} ${target.uom}${oz}`, {
          id: `qty-${item.seq}`, area: 'Quantity', on: true, title: `Position ${item.seq} ${target.mpn}: wrong quantity`,
          from: `${target.qty} ${target.uom}`, to: `${want} ${target.uom}`, source: `${source}: ${asCustomer}${oz}`,
          edits: [{ row: target.row, col: 'lineQty', value: want }],
        })
      } else if (target !== match) {
        row(item, match, 'alternate', `${moved}Customer's part is at quantity 0; ${alternates.map(l => `${l.mpn} × ${l.qty}`).join(', ')} is used instead`)
        review('Parts', `Position ${item.seq}: alternate part in use`, `The customer asks for ${customerPart}. Pecko's BOM has it at quantity 0 and uses ${alternates.map(l => `${l.mpn} (${l.ref})`).join(', ')}. Quantity is correct. Confirm the alternate is approved.`)
      } else row(item, match, moved ? 'review' : 'ok', moved.trim())
      alternates.forEach(l => row(item, l, 'alternate', `Alternate for ${customerPart}`))
      group.filter(l => !seen.has(l)).forEach(l => row(item, l, 'info', 'Extra line at quantity 0'))
      continue
    }

    if (item.omitted) {
      // Not in this variant's BOM: only the quantity can be judged, against the drawing
      const line = group.find(l => l.qty > 0) || group[0]
      const count = item.cat === 'label' ? ballooned(item.seq) : null
      if (line && line.mpn !== item.mpn) item.alternate = line.mpn
      if (!line) row(item, null, 'review', "On the drawing but in neither the customer's BOM nor Pecko's")
      else if (count && line.qty !== count) {
        row(item, line, 'fix', `Drawing shows ${count}`, {
          id: `qty-${item.seq}`, area: 'Quantity', on: true, title: `Position ${item.seq} ${line.mpn}: wrong quantity`,
          from: `${line.qty} ${line.uom}`, to: `${count} ${line.uom}`, source: `Drawing, item ${item.seq} shown ${count} times`,
          edits: [{ row: line.row, col: 'lineQty', value: count }],
        })
      } else row(item, line, 'review', `Not in the customer's BOM for this part, but on the drawing${count ? ` × ${count}` : ''}. Part differs from ${customerPart}`)
      group.filter(l => !seen.has(l)).forEach(l => row(item, l, 'info', 'Second line at this position'))
      continue
    }

    const line = group.find(l => l.qty > 0) || group[0]
    const values = { lineMpn: customerPart, lineDesc: item.desc, lineMfr: item.mfr }
    if (line) {
      const old = bom.deleted.find(d => d.seq === item.seq)
      const want = expected(line)
      const qtyWrong = want != null && !sameQty(want, line.qty)
      if (want == null) review('Parts', `Position ${item.seq}: units can't be compared`, `Customer: ${asCustomer}. Pecko: ${line.qty} ${line.uom}. Check the quantity by hand.`)
      row(item, line, 'fix', old ? `Customer replaced ${old.mpn || old.item} with ${customerPart}` : `Customer specifies ${customerPart}`, {
        // Without a customer change record the difference may be an approved equivalent: user decides
        id: `part-${item.seq}`, area: 'Part number', on: !!old, needsRef: true,
        title: `Position ${item.seq}: ${old ? 'superseded part' : 'different part (tick only if it is not an approved alternate)'}`,
        from: `${line.mpn} (${line.ref})`, to: `${customerPart}${item.mfr ? `, ${item.mfr}` : ''}${qtyWrong ? `, ${want} ${line.uom}` : ''}`,
        source: `${source}${old ? ' (DELETE + ADD)' : ''}: ${item.item} ${item.desc}`,
        edits: [
          { row: line.row, col: 'lineRef', value: PART_PLACEHOLDER },
          ...Object.entries(values).map(([col, value]) => ({ row: line.row, col, value })),
          ...(qtyWrong ? [{ row: line.row, col: 'lineQty', value: want }] : []),
        ],
      })
      if (item.cat === 'cable' || item.cat === 'plug' || item.cat === 'terminal') {
        review('Process', `Position ${item.seq}: re-check settings for the new ${item.cat === 'plug' ? 'connector' : item.cat}`, `${line.mpn} is replaced by ${customerPart}. ${item.cat === 'cable' ? 'Strip lengths, blade and crimp settings in the operations were set for the old cable' : 'Crimp tooling and settings were set for the old part'}; verify them on a first piece.`)
      }
      group.filter(l => !seen.has(l)).forEach(l => row(item, l, 'info', 'Second line at this position'))
    } else {
      const unit = item.lengthMm != null ? 'm' : convertQty(1, item.uom, 'pcs') != null ? 'pcs' : item.uom
      const qty = convertQty(item.qty, item.uom, unit)
      row(item, null, 'fix', "Missing from Pecko's BOM", {
        id: `add-${item.seq}`, area: 'Part number', on: true, needsRef: true, title: `Position ${item.seq}: part missing`,
        from: '(not in Pecko BOM)', to: `${customerPart}, ${qty} ${unit}`, source: `${source}: ${item.item} ${item.desc}`,
        insert: { after: Math.max(...lines.map(l => l.row)), values: { position: String(item.seq), lineRef: PART_PLACEHOLDER, ...values, lineUom: unit, lineQty: qty } },
      })
    }
  }
  for (const line of lines.filter(l => !seen.has(l))) {
    const deleted = bom.deleted.find(d => d.seq === line.pos || samePart(line.mpn, d.mpn))
    if (deleted && line.qty > 0) {
      row(null, line, 'fix', 'Deleted by the customer', {
        id: `del-${line.row}`, area: 'Part number', on: true, title: `Position ${line.pos} ${line.mpn}: deleted by the customer`,
        from: `${line.qty} ${line.uom}`, to: `0 ${line.uom} (delete the line in Odoo after import)`, source: `Customer BOM item ${deleted.seq} (DELETE)`,
        edits: [{ row: line.row, col: 'lineQty', value: 0 }],
      })
    } else row(null, line, 'info', "Pecko-only line (not in the customer's BOM or on the drawing), kept")
  }

  for (const i of bom.items) {
    if (drawing.balloons.length && !ballooned(i.seq)) review('Drawing', `Item ${i.seq} is not on the drawing`, `${i.mpn || i.item} is in the customer's BOM but no balloon ${i.seq} was found on the drawing.`)
  }

  // ---------- the customer's own documents against each other ----------
  const ctx = buildContext({ items, drawing, variant, partNo: product.part, rev: bom.rev })
  const { cable } = ctx
  if (variant?.lengthMm && cable?.lengthMm) {
    if (sameQty(variant.lengthMm, cable.lengthMm)) passed.push(`Cable length agrees: ${cable.qty} ${cable.uom} in the BOM, ${variant.lengthMm} mm on the drawing`)
    else review('Drawing', 'Cable length differs between BOM and drawing', `The customer's BOM has ${cable.qty} ${cable.uom}; the drawing says ${variant.lengthMm} mm.`)
  }
  const cableAwg = Number(cable?.desc.match(/(\d+)\s*AWG/i)?.[1]) || null
  if (cableAwg && ctx.awg) {
    if (cableAwg === ctx.awg) passed.push(`Wire gauge agrees: AWG ${ctx.awg} in the BOM and on the drawing`)
    else review('Drawing', 'Wire gauge differs between BOM and drawing', `The cable in the customer's BOM is AWG ${cableAwg}; the drawing says AWG ${ctx.awg}.`)
  }
  for (const t of ctx.terminals) {
    const range = t.desc.match(/(\d+)\s*[-~]\s*(\d+)\s*AWG/i)
    if (range && ctx.awg) {
      const [lo, hi] = [Number(range[1]), Number(range[2])].sort((a, b) => a - b)
      if (ctx.awg >= lo && ctx.awg <= hi) passed.push(`Terminal ${t.mpn || t.item} takes AWG ${lo}–${hi}; the drawing uses AWG ${ctx.awg}`)
      else review('Parts', `Terminal ${t.mpn || t.item} does not fit the wire`, `It takes AWG ${lo}–${hi} but the drawing uses AWG ${ctx.awg}.`)
    }
  }
  if (ctx.terminals.length && ctx.connectors.length) {
    const pins = ctx.connectors.map(c => usedPins(c).length)
    if (ctx.housingEnd) passed.push(`Terminal quantity (${ctx.terminalQty}) equals the pins used at ${ctx.housingEnd.name}`)
    else if (pins.includes(ctx.terminalQty) || pins.reduce((a, b) => a + b, 0) === ctx.terminalQty) passed.push(`Terminal quantity (${ctx.terminalQty}) fits the pins used on the drawing`)
    else review('Drawing', 'Terminal quantity does not fit the pins used', `The customer's BOM has ${ctx.terminalQty} terminals; pins used on the drawing: ${ctx.connectors.map(c => `${c.name} ${usedPins(c).length}`).join(', ')}.`)
  }
  for (const end of ctx.terminals.length ? ctx.housingEnds : []) {
    for (const p of usedPins(end).filter(x => x.colors.length > 1)) {
      review('Process', `${end.name} pin ${p.pin} takes ${p.colors.length} wires in one terminal`, `${p.colors.join(' + ')}${ctx.awg ? ` (each AWG ${ctx.awg})` : ''} share one terminal. Confirm the terminal and crimp setting are approved for ${p.colors.length} wires together.`)
    }
  }
  // Every connection should appear in both pin tables
  const links = new Set(ctx.connectors.flatMap(c => c.pins.flatMap(p => p.to.map(to => `${c.name}:${p.pin}>${to}`))))
  const names = new Set(ctx.connectors.map(c => c.name))
  const oneWay = [...links].filter(l => { const [a, b] = l.split('>'); return names.has(b.split(':')[0]) && !links.has(`${b}>${a}`) })
  if (oneWay.length) review('Drawing', 'Pin tables disagree', `These connections appear in only one of the two tables: ${oneWay.map(l => l.replace('>', ' → ')).join(', ')}.`)
  else if (links.size) passed.push('Both pin tables on the drawing agree with each other')

  // ---------- operations ----------
  const workflow = buildWorkflow(ctx)
  const stepOf = op => STEPS.find(s => s.match.test(op.name))
  const matched = ops.map(op => ({ op, step: stepOf(op) }))
  const known = matched.filter(m => m.step)
  const keep = inOrder(known.map(m => STEPS.indexOf(m.step)))
  const settled = known.filter((_, i) => keep.has(i))
  known.filter((_, i) => !keep.has(i)).forEach(({ op, step }) => {
    const before = [...workflow].slice(0, workflow.findIndex(w => w.key === step.key)).pop()
    review('Process', `"${op.name}" is out of sequence`, `In Pecko's BOM it is operation ${ops.indexOf(op) + 1}. It normally comes right after "${before?.name || 'the start'}"${step.key === 'crimpHeight' ? ', because a bad crimp can\'t be reworked once the terminals are inserted and glued' : ''}. The order was not changed.`)
  })

  const findOp = key => matched.find(m => m.step?.key === key)?.op
  for (const w of workflow) {
    const op = findOp(w.key)
    w.status = op ? 'ok' : 'missing'
    w.pecko = op ? { name: op.name, centre: op.centre, desc: htmlToText(op.desc), no: ops.indexOf(op) + 1 } : null
    if (op) {
      if (!same(op.centre, w.centre)) {
        w.status = 'review'
        fixes.push({
          id: `centre-${w.key}`, area: 'Work center', on: false, title: `"${op.name}": different work center`, from: op.centre || '(blank)', to: w.centre,
          source: 'Usual work center for this operation', edits: [{ row: op.row, col: 'opCentre', value: w.centre }],
        })
      }
      continue
    }
    const earlier = STEPS.slice(0, STEPS.findIndex(s => s.key === w.key)).map(s => s.key)
    const anchor = settled.filter(m => earlier.includes(m.step.key)).at(-1)?.op
    fixes.push({
      id: `op-${w.key}`, area: 'Operation', on: true, needsOp: true, title: `Operation missing: ${w.name}`,
      from: '(not in Pecko BOM)', to: `${w.name} at ${w.centre}, ${anchor ? `after "${anchor.name}"` : 'at the start'}`, name: w.name,
      source: w.items.length ? `Needed for item ${w.items.map(i => i.seq).join(', ')}${w.spec.length ? `: ${w.spec.join('; ')}` : ''}` : w.spec.join('; ') || 'Standard process step',
      insert: {
        after: anchor?.row ?? 1, op: true,
        values: { opName: w.name, opCentre: w.centre, opDesc: w.spec.map(para).join(''), opMode: 'Set duration manually' },
      },
    })
  }
  const extraOps = matched.filter(m => !m.step || !workflow.some(w => w.key === m.step.key)).map(m => ({ no: ops.indexOf(m.op) + 1, name: m.op.name, centre: m.op.centre }))
  if (extraOps.length) review('Process', 'Operations not derived from the customer documents', `${extraOps.map(o => `"${o.name}"`).join(', ')}. Kept as they are.`)

  // ---------- Operations/Description against the documents ----------
  const describe = (id, op, title, from, to, source, transform) => {
    fixes.push({ id, area: 'Description', on: true, title: `"${op.name}": ${title}`, from, to, source, edits: [{ row: op.row, col: 'opDesc', transform }] })
    workflow.find(w => w.pecko?.no === ops.indexOf(op) + 1).status = 'fix'
  }

  const cut = findOp('cableCut')
  if (cut && ctx.lengthMm) {
    const text = htmlToText(cut.desc)
    const found = text.match(/CABLE CUT[^:]*:\s*([\d.]+)/i)
    if (!found) describe('desc-length', cut, 'cut length missing', '(none)', `${ctx.lengthMm} MM`, 'Drawing / customer BOM cable length', html => html + para(`CABLE CUT : ${ctx.lengthMm} MM`))
    else if (Number(found[1]) !== ctx.lengthMm) {
      describe('desc-length', cut, 'wrong cut length', `${found[1]} MM`, `${ctx.lengthMm} MM`, "Drawing DIM 'A' / customer BOM cable length",
        html => html.replace(new RegExp(`(CABLE${SP}CUT[^:]*:${SP})[\\d.]+`, 'i'), `$1${ctx.lengthMm}`))
    } else passed.push(`Cable cut length in the operation is correct (${ctx.lengthMm} mm)`)
    if (ctx.unusedColors.length) {
      const want = ctx.unusedColors.join(', ')
      const wire = text.match(/UNUSED WIRES?\s*:\s*([^\n]*)/i)
      if (!wire) describe('desc-unused', cut, 'unused wire not stated', '(none)', want, 'Cable cores not used in the pin tables (DIN 47100 colours)', html => html + para(`UNUSED WIRE : ${want}`))
      else if (!ctx.unusedColors.every(c => wire[1].toUpperCase().includes(c)) || ctx.colors.some(c => wire[1].toUpperCase().includes(c))) {
        describe('desc-unused', cut, 'wrong unused wire', wire[1], want, 'Cable cores not used in the pin tables (DIN 47100 colours)',
          html => html.replace(new RegExp(`(UNUSED${SP}WIRES?${SP}:${SP})[^<]*`, 'i'), `$1${want}`))
      } else passed.push(`Unused wire is correct (${want})`)
    }
  }

  const tubeOp = findOp('tubeCut')
  for (const tube of tubeOp ? ctx.of('tube').filter(t => t.lengthMm) : []) {
    const m = htmlToText(tubeOp.desc).match(new RegExp(`\\(${tube.seq}\\)[^\\n:]*:\\s*([\\d.]+)\\s*MM(?:\\s*X\\s*([\\d.]+))?`, 'i'))
    const source = `Customer BOM item ${tube.seq}: ${tube.qty} ${tube.uom}`
    if (!m) describe(`desc-tube-${tube.seq}`, tubeOp, `item ${tube.seq} length missing`, '(none)', `${tube.lengthMm} MM X 1 PER`, source, html => html + para(`(${tube.seq}) TUBE LENGTH : ${tube.lengthMm} MM X 1 PER`))
    else if (!sameQty(Number(m[1]) * Number(m[2] || 1), tube.lengthMm)) {
      const each = Math.round((tube.lengthMm / Number(m[2] || 1)) * 100) / 100
      describe(`desc-tube-${tube.seq}`, tubeOp, `item ${tube.seq} wrong length`, `${m[1]} MM X ${m[2] || 1}`, `${each} MM X ${m[2] || 1}`, source,
        html => html.replace(new RegExp(`(\\(${tube.seq}\\)[^:]*:${SP})[\\d.]+`), `$1${each}`))
    } else passed.push(`Tube item ${tube.seq} length is correct (${tube.lengthMm} mm)`)
  }

  const printOp = findOp('print')
  if (printOp) {
    const text = htmlToText(printOp.desc)
    for (const label of ctx.labels) {
      const [partText, ...rest] = label.lines
      const found = text.match(new RegExp(`${label.end} LABEL\\s*:\\s*(\\S+)`, 'i'))
      const route = rest.join(' ')
      const foundRoute = text.match(new RegExp(`${label.end} TO [^\\n]*`, 'i'))
      if (!found) {
        describe(`desc-label-${label.end}`, printOp, `${label.end} label text missing`, '(none)', label.lines.join(' / '), 'Drawing variable data table',
          html => html + para(`${label.end} LABEL : ${partText}`) + (route ? para(route) : ''))
        continue
      }
      const wrongPart = !same(found[1], partText)
      const wrongRoute = route && (!foundRoute || !same(foundRoute[0], route))
      if (wrongPart || wrongRoute) {
        describe(`desc-label-${label.end}`, printOp, `${label.end} label text differs`, [found[1], foundRoute?.[0]].filter(Boolean).join(' / '), label.lines.join(' / '), 'Drawing variable data table', html => {
          let out = html.replace(new RegExp(`(${label.end}${SP}LABEL${SP}:${SP})[^<\\s&]+`, 'i'), `$1${esc(partText)}`)
          if (wrongRoute) out = foundRoute ? out.replace(new RegExp(`${label.end}${SP}TO${SP}[^<]*`, 'i'), esc(route)) : out + para(route)
          return out
        })
      } else passed.push(`${label.end} label text is correct`)
    }
    const missing = ['VIN', 'LOT NO', 'DATE CODE', 'MADE IN'].filter(f => drawing.dataLabel.some(s => s.toUpperCase().includes(f)) && !text.toUpperCase().includes(f))
    if (missing.length) review('Process', `"${printOp.name}": label fields missing`, `The drawing asks for ${missing.join(', ')} on the manufacturing data label, but the operation does not mention ${missing.length > 1 ? 'them' : 'it'}.`)
    else if (drawing.dataLabel.length) passed.push('Manufacturing data label has every field the drawing asks for')
  }

  // ---------- QC checkpoints into the operations ----------
  for (const w of workflow) {
    if (!w.qc.length) continue
    const op = findOp(w.key)
    if (!op) { // travels with the "operation missing" fix
      fixes.find(f => f.id === `op-${w.key}`).insert.values.opDesc += para('QC CHECK:') + w.qc.map(q => para(qcLine(q))).join('')
      continue
    }
    const have = htmlToText(op.desc)
    // A blank may have been filled in since, so for those only the check itself is looked for
    const add = w.qc.filter(q => !have.includes(q.basis === 'missing' ? `- ${q.what}:` : htmlToText(esc(qcLine(q)))))
    if (!add.length) continue
    fixes.push({
      id: `qc-${w.key}`, area: 'QC checkpoints', on: true, title: `"${op.name}": add ${add.length} QC checkpoint${add.length > 1 ? 's' : ''}`,
      from: 'Not in the operation description', to: add.map(qcLine).join('\n'), source: [...new Set(add.map(q => q.source))].join('; '),
      edits: [{ row: op.row, col: 'opDesc', transform: html => html + (/QC CHECK:/.test(html) ? '' : para('QC CHECK:')) + add.map(q => para(qcLine(q))).join('') }],
    })
  }

  const discrepancies = fixes.filter(f => f.area !== 'QC checkpoints').length
  const qc = workflow.flatMap(w => w.qc)
  return {
    product: {
      ref: product.ref, part: product.part, rev: product.rev, title: drawing.title || bom.title, remarks: variant?.remarks || '',
      customerRev: bom.rev, drawingNo: drawing.drawingNo, drawingRev: drawing.rev,
    },
    counts: { discrepancies, reviews: reviews.length, steps: workflow.length, qc: qc.length, qcMissing: qc.filter(q => q.basis === 'missing').length, parts: parts.length },
    parts, workflow, extraOps, fixes, reviews, passed,
    drawing: { hasText: drawing.hasText, connectors: drawing.connectors, notes: drawing.notes },
  }
}

// What the browser gets: everything except the edit instructions (they hold functions).
export function publicReport({ pecko: _pecko, ...report }) {
  return { ...report, fixes: report.fixes.map(({ edits: _e, insert: _i, ...f }) => f) }
}

// ---------- corrected workbook ----------
const fill = argb => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } })
const CHANGED = fill('FFFFF2CC')
const TODO = fill('FFF8CBAD')
const HEAD = fill('FF1F3864')

function addSheet(workbook, name, columns, rows) {
  const old = workbook.getWorksheet(name) // re-checking an already corrected file
  if (old) workbook.removeWorksheet(old.id)
  const ws = workbook.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] })
  ws.columns = columns.map(([header, width]) => ({ header, width }))
  ws.getRow(1).eachCell(c => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = HEAD })
  rows.forEach(r => ws.addRow(r))
  ws.eachRow(r => r.eachCell(c => { c.alignment = { wrapText: true, vertical: 'top' } }))
  return ws
}

// choices: { [fixId]: { ref?, name?, duration? } } — only the listed fixes are applied.
export async function buildCorrectedBom(report, choices) {
  const { workbook, sheet, col } = report.pecko
  const applied = report.fixes.filter(f => Object.hasOwn(choices, f.id))
  const refFor = f => String(choices[f.id]?.ref || '').trim() || PART_PLACEHOLDER
  const write = (row, key, value, todo) => {
    if (!col[key]) return // optional column not in this export
    const cell = sheet.getRow(row).getCell(col[key])
    cell.value = value
    cell.style = { ...cell.style, fill: todo ? TODO : CHANGED }
  }

  for (const f of applied) {
    for (const e of f.edits || []) {
      const value = e.col === 'lineRef' ? refFor(f) : e.transform ? e.transform(String(sheet.getRow(e.row).getCell(col[e.col]).value ?? '')) : e.value
      write(e.row, e.col, value, value === PART_PLACEHOLDER)
    }
  }

  // Bottom-up, so earlier row numbers stay valid. Same anchor: reversed, to keep their order.
  const inserts = applied.filter(f => f.insert).map((f, i) => ({ f, i })).sort((a, b) => b.f.insert.after - a.f.insert.after || b.i - a.i)
  for (const { f } of inserts) {
    const at = f.insert.after + 1
    sheet.insertRow(at, [])
    const values = { ...f.insert.values }
    if (values.lineRef) values.lineRef = refFor(f)
    if (f.insert.op) {
      const { name, duration } = choices[f.id] || {}
      if (String(name || '').trim()) values.opName = String(name).trim()
      values.opTime = Number(duration) > 0 ? Number(duration) : null
    }
    for (const [key, value] of Object.entries(values)) write(at, key, value, value === PART_PLACEHOLDER || value === null)
  }

  // Odoo orders operations by Sequence, not by row: without it a new operation lands last.
  if (inserts.some(({ f }) => f.insert.op)) {
    let seqCol = 0
    sheet.getRow(1).eachCell((c, n) => { if (/^operations\/sequence$/i.test(String(c.value).trim())) seqCol = n })
    if (!seqCol) {
      seqCol = sheet.columnCount + 1
      const head = sheet.getRow(1).getCell(seqCol)
      head.value = 'Operations/Sequence'
      head.style = { ...sheet.getRow(1).getCell(col.opName).style }
    }
    let n = 0
    for (let r = 2; r <= sheet.rowCount; r++) {
      if (sheet.getRow(r).getCell(col.opName).value) sheet.getRow(r).getCell(seqCol).value = (n += 10)
    }
  }

  addSheet(workbook, 'Changes', [['Applied', 10], ['Area', 16], ['Finding', 46], ['Was', 40], ['Now', 60], ['Source', 50]], [
    ...report.fixes.map(f => {
      const yes = Object.hasOwn(choices, f.id)
      const ref = f.needsRef && yes ? `\nPecko P/N: ${refFor(f)}` : ''
      return [yes ? 'Yes' : 'No', f.area, f.title, f.from, f.to + ref, f.source]
    }),
    ...report.reviews.map(r => ['To confirm', r.area, r.title, '', r.detail, '']),
  ])
  addSheet(workbook, 'Parts Check', [['Position', 10], ['Customer Item', 20], ['Customer MPN', 22], ['Customer Qty', 14], ['Pecko P/N', 24], ['Pecko MPN', 26], ['Pecko Qty (before)', 18], ['Result', 12], ['Remarks', 60]],
    report.parts.map(p => [p.pos, p.customer?.item || '', p.customer?.mpn || '', p.customer ? `${p.customer.qty} ${p.customer.uom}` : '', p.pecko?.ref || '', p.pecko?.mpn || '', p.pecko ? `${p.pecko.qty} ${p.pecko.uom}` : '', p.status.toUpperCase(), p.note]))
  const BASIS = { customer: 'Customer document', standard: 'Standard workmanship', missing: 'VALUE NEEDED' }
  const pmp = addSheet(workbook, 'Workflow & QC', [['Step', 7], ['Operation', 34], ['Work Center', 22], ['In Pecko BOM', 14], ['Parts', 28], ['Process requirement', 46], ['QC: what to check', 36], ['Specification / precision', 56], ['How to check', 34], ['Source', 32], ['Basis', 20]],
    report.workflow.flatMap((w, i) => (w.qc.length ? w.qc : [{}]).map((q, j) => [
      ...(j === 0 ? [i + 1, w.name, w.centre, w.pecko ? 'Yes' : 'MISSING', w.items.map(x => `(${x.seq}) ${x.part}`).join('\n'), w.spec.join('\n')] : ['', '', '', '', '', '']),
      q.what || '', q.spec || '', q.method || '', q.source || '', BASIS[q.basis] || '',
    ])))
  pmp.eachRow(r => {
    if (r.getCell(11).value === BASIS.missing) for (const c of [7, 8, 9, 10, 11]) r.getCell(c).fill = TODO
    if (r.getCell(4).value === 'MISSING') r.getCell(4).fill = TODO
  })

  workbook.views = [{ activeTab: 0 }]
  return Buffer.from(await workbook.xlsx.writeBuffer())
}
