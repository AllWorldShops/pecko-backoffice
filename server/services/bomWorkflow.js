// BOM Checker (PEI): derives the process a cable needs — workflow, PMP and QC checkpoints —
// from the customer's BOM items and drawing.
//
// Every QC check says where its value comes from:
//   'customer' — stated in the customer's BOM or drawing
//   'standard' — normal workmanship for the step; no number claimed
//   'missing'  — a value QC needs that the customer documents do not give (e.g. crimp
//                height). Shown as a gap to fill, never guessed.

const words = s => String(s || '').replace(/_/g, ' ').toUpperCase()

export function categoryOf(item) {
  const d = words(item.desc)
  if (/\bLABEL|\bLBL\b/.test(d)) return 'label'
  if (/\b(TBG|TUBE|TUBING|SLEEV\w*|SHRINK|SHK|HEATSHRINK)\b/.test(d)) return 'tube'
  if (/ADHESIVE|EPOXY|GLUE/.test(d)) return 'adhesive'
  if (/\bTIE\b/.test(d)) return 'other'
  if (/\bRJ-?\d\d|MODULAR|\bMOD\b.*(PLUG|ETHERNET)/.test(d)) return 'plug'
  if (/\bHSG\b|HOUSING/.test(d)) return 'housing'
  if (/\bCONT\b|CONTACT|\bTERM(INAL)?S?\b|\bSOCKET\b|FERRULE|\bLUG\b/.test(d)) return 'terminal'
  if (/\bCONN\b|CONNECTOR|\bRCPT\b/.test(d)) return 'housing'
  if (/\b(CABLE|CBL|WIRE)\b/.test(d)) return 'cable'
  return 'other'
}

// DIN 47100 order; used only to name the unused cores of an 8-core cable
const DIN_COLORS = ['WHITE', 'BROWN', 'GREEN', 'YELLOW', 'GREY', 'PINK', 'BLUE', 'RED']

export function coreCount(desc) {
  const d = words(desc)
  const pairs = d.match(/(\d+)\s*(?:PR|PAIRS?)\b/) || d.match(/(\d+)\s*X\s*2\s*COND/)
  if (pairs) return Number(pairs[1]) * 2
  const cores = d.match(/(\d+)\s*(?:CORES?|COND|C)\b/)
  return cores ? Number(cores[1]) : null
}
const isShield = c => /SHLD|SHIELD|DRAIN/i.test(c)
export const usedPins = connector => connector.pins.filter(p => p.to.length || p.colors.length)

const num = n => String(Math.round(n * 100) / 100)
const mm = (value, tol) => `${num(value)}${tol != null ? ` ±${num(tol)}` : ''} mm`

// Everything the steps need to know, worked out once.
export function buildContext({ items, drawing, variant, partNo, rev }) {
  const of = cat => items.filter(i => i.cat === cat)
  const terminals = of('terminal')
  const terminalQty = terminals.reduce((s, i) => s + i.qty, 0)
  const cable = of('cable')[0]
  const connectors = drawing.connectors
  // The housing end is the one whose used pins equal the terminal quantity.
  const sameCount = connectors.filter(c => terminalQty && usedPins(c).length === terminalQty)
  const housingEnd = sameCount.length === 1 ? sameCount[0] : null
  const plugEnd = housingEnd && connectors.length === 2 && of('plug').length ? connectors.find(c => c !== housingEnd) : null
  // Ends to check at each step. When it isn't clear which end is which (same pin count at
  // both), every end is checked at the housing step, so no pin table goes unchecked.
  const hasHousing = of('housing').length > 0
  const housingEnds = !hasHousing ? [] : plugEnd ? [housingEnd] : connectors
  const plugEnds = plugEnd ? [plugEnd] : hasHousing ? [] : connectors

  const colors = [...new Set(connectors.flatMap(c => c.pins.flatMap(p => p.colors)).filter(c => !isShield(c)).map(c => c.toUpperCase()))]
  const cores = cable ? coreCount(cable.desc) : null
  const unusedCount = cores && colors.length ? cores - colors.length : null
  const unusedColors = unusedCount > 0 && cores === 8 && colors.every(c => DIN_COLORS.includes(c))
    ? DIN_COLORS.filter(c => !colors.includes(c)) : []
  const awg = connectors.flatMap(c => c.pins.map(p => p.awg)).find(Boolean) || null

  // Drawing dimensions → features. A tube's dimension equals its BOM length and is the
  // nearest such dimension to its balloon; what is left near a label balloon is label spacing.
  const at = seq => drawing.balloons.filter(b => b.item === seq)
  const free = drawing.dimensions.filter(d => /^[\d.]+$/.test(d.value))
  const tubeDims = new Map()
  for (const tube of of('tube')) {
    const near = d => Math.min(...at(tube.seq).map(b => Math.abs(b.x - d.x)))
    const best = free.filter(d => Number(d.value) === tube.lengthMm).sort((a, b) => near(a) - near(b))[0]
    if (best && at(tube.seq).length) {
      tubeDims.set(tube.seq, best)
      free.splice(free.indexOf(best), 1)
    }
  }
  const labelSeqs = of('label').map(i => i.seq)
  const others = drawing.balloons.filter(b => items.some(i => i.seq === b.item && i.cat !== 'cable'))
  const labelDims = free.filter(d => {
    const nearest = others.map(b => ({ b, d: Math.abs(b.x - d.x) })).sort((a, b) => a.d - b.d)[0]
    return nearest && labelSeqs.includes(nearest.b.item)
  }).sort((a, b) => a.x - b.x)

  const lengthTol = drawing.dimensions.find(d => /^DIM/i.test(d.value))?.tolerance ?? null
  const lengthMm = variant?.lengthMm ?? cable?.lengthMm ?? null
  const labels = Object.entries(variant?.labels || {}).map(([end, lines]) => ({
    end, lines: lines.map(l => fillPartNo(l, partNo)),
  }))
  return { items, of, drawing, partNo, rev, cable, terminals, terminalQty, connectors, housingEnd, plugEnd, housingEnds, plugEnds, colors, cores, unusedCount, unusedColors, awg, tubeDims, labelDims, lengthTol, lengthMm, labels }
}

// "12345-A00-XX" on the drawing means this part's own suffix
export function fillPartNo(text, partNo) {
  const m = text.match(/^(.+-)XX$/i)
  return m && partNo.toUpperCase().startsWith(m[1].toUpperCase()) ? partNo : text
}

const check = (what, spec, method, source, basis = 'customer') => ({ what, spec, method, source, basis })
const bomItem = i => `Customer BOM item ${i.seq}`
// Pecko's approved alternate is named too — that is the part the operator will be holding.
const partName = i => `${i.mpn || i.item}${i.alternate ? ` (Pecko uses ${i.alternate})` : ''}`
const noteFor = (ctx, re) => ctx.drawing.notes.find(n => re.test(n.text))
const WORKMANSHIP = 'Workmanship'

const pinList = connector => usedPins(connector).map(p => `${p.pin} ${p.colors.join(' + ') || p.net}`).join(', ')
const sharedPins = connector => usedPins(connector).filter(p => p.colors.length > 1)
const emptyPins = connector => connector.pins.filter(p => !p.to.length && !p.colors.length).map(p => p.pin)

const pinChecks = (end, method) => [
  usedPins(end).length > 0 && check(`${end.name} wire position (pin: colour)`, pinList(end), method, `Drawing pin table ${end.name}`),
  emptyPins(end).length > 0 && check(`${end.name} empty positions`, `Pin ${emptyPins(end).join(', ')} left empty`, 'Visual, 100%', `Drawing pin table ${end.name}`),
]

const RE_LABEL = /\bLABEL/i
const RE_JACKET = /JACKET/i
const RE_APPLY = /\bAPPLY\b(?!.*\bLABEL)|ADHESIVE|EPOXY/i
const RE_PACK = /\bBAG\b|PACK(ING|AGE)/i

// In process order. `match` recognises Pecko's own operation names; `name`/`centre` are
// what a missing operation is added as.
export const STEPS = [
  {
    key: 'cableCut', name: 'Cable Cutting (剪线)', centre: 'Cable Cutting', match: /cable cutting|wire cutting|剪线/i,
    when: c => c.cable, items: c => [c.cable],
    spec: c => [`Cut ${partName(c.cable)} to ${c.lengthMm ? mm(c.lengthMm) : 'length'}`, c.unusedColors.length && `Unused wire: ${c.unusedColors.join(', ')}`],
    qc: c => [
      check('Cable part number and gauge', `${partName(c.cable)}${c.awg ? `, AWG ${c.awg}` : ''}`, 'Read cable print / reel label', `${bomItem(c.cable)}${c.awg ? ', drawing pin table' : ''}`),
      c.lengthMm && check('Cut length', `${num(c.lengthMm)} mm${c.lengthTol != null ? ` (finished length must be ${mm(c.lengthMm, c.lengthTol)})` : ''}`, 'Steel tape, first piece and in-process', "Drawing DIM 'A'"),
    ],
  },
  {
    key: 'tubeCut', name: 'Tube Cutting (剪套管)', centre: 'Auto Cut & Crimp', match: /tube cut|剪套管/i,
    when: c => c.of('tube').length, items: c => c.of('tube'),
    spec: c => c.of('tube').map(t => `Item ${t.seq} ${partName(t)}: ${t.lengthMm ? mm(t.lengthMm) : 'length not given'}`),
    qc: c => c.of('tube').map(t => {
      const dim = c.tubeDims.get(t.seq)
      if (!t.lengthMm) return check(`Tube item ${t.seq} length`, 'Length not in customer documents', 'Steel ruler', bomItem(t), 'missing')
      return check(`Tube item ${t.seq} length`, dim ? mm(t.lengthMm, dim.tolerance) : `${mm(t.lengthMm)} (no tolerance found on drawing)`, 'Steel ruler, first piece and in-process', `${bomItem(t)}${dim ? ', drawing dimension' : ''}`)
    }),
  },
  {
    key: 'stripOuter', name: 'Strip outer (剥外皮)', centre: 'Manual Job', match: /strip outer|剥外皮/i,
    when: c => c.cable && c.cores !== 1, items: c => [c.cable],
    spec: c => [noteFor(c, RE_JACKET)?.text],
    qc: c => {
      const note = noteFor(c, RE_JACKET)
      return [
        note && check('Jacket cut position', note.text, 'Visual against drawing', `Drawing note ${note.no}`),
        check('Core insulation and shield after stripping', 'No cuts, nicks or broken shield strands', 'Visual, 100%', WORKMANSHIP, 'standard'),
      ]
    },
  },
  {
    key: 'cutWire', name: 'Manual cut away wire (手动切除电线)', centre: 'Manual Job', match: /cut away|切除/i,
    when: c => c.unusedCount > 0, items: c => [c.cable],
    spec: c => [c.unusedColors.length ? `Cut away unused wire: ${c.unusedColors.join(', ')}` : `Cut away ${c.unusedCount} unused wire(s)`],
    qc: c => [check('Correct wire cut away', c.unusedColors.length
      ? `Only ${c.unusedColors.join(', ')} removed; ${c.colors.join(', ')} kept`
      : `Only the ${c.unusedCount} unused core(s) removed; ${c.colors.join(', ')} kept`, 'Visual, 100%', 'Drawing pin tables against cable core count')],
  },
  {
    key: 'stripInner', name: 'Strip Inner (剥内皮)', centre: 'Manual Job', match: /strip inner|剥内皮/i,
    when: c => c.terminals.length, items: c => [c.cable, ...c.terminals].filter(Boolean),
    spec: c => [`Strip cores for ${c.terminals.map(partName).join(', ')}`],
    qc: c => [
      check('Conductor strip length', `Not in customer documents — take from the maker's specification for ${c.terminals.map(partName).join(', ')}`, 'Steel ruler / caliper, first piece', 'Terminal maker specification', 'missing'),
      check('Conductor strands', 'No cut, nicked or missing strands', 'Visual with magnifier', WORKMANSHIP, 'standard'),
    ],
  },
  {
    key: 'crimpTerm', name: 'Crimp Terminal (压端)', centre: 'Crimping', match: /crimp terminal|压端/i,
    when: c => c.terminals.length, items: c => c.terminals,
    spec: c => c.terminals.map(t => `Item ${t.seq} ${partName(t)}: ${num(t.qty)} per cable${c.housingEnd ? ` at ${c.housingEnd.name}` : ''}`),
    qc: c => [
      check('Terminal part number and quantity', c.terminals.map(t => `${partName(t)} × ${num(t.qty)}`).join(', '), 'Count, 100%', c.terminals.map(bomItem).join(', ')),
      ...c.housingEnds.flatMap(end => sharedPins(end).map(p => check(`${end.name} pin ${p.pin}: ${p.colors.length} wires in one terminal`, `${p.colors.join(' + ')} crimped together, all strands inside the barrel`, 'Visual with magnifier, 100%', `Drawing pin table ${end.name}`))),
      check('Crimp pull force', `Not in customer documents — take from the maker's specification for ${c.terminals.map(partName).join(', ')}${c.awg ? ` at AWG ${c.awg}` : ''}`, 'Pull tester, set-up samples', 'Terminal maker specification', 'missing'),
      check('Crimp appearance', 'Conductor and insulation crimped in the right barrels, no loose strands', 'Visual with magnifier', WORKMANSHIP, 'standard'),
    ],
  },
  {
    key: 'crimpHeight', name: 'Check Crimp Height (检查压接高度)', centre: 'Quality Control Work Center', match: /crimp height|压接高度/i,
    when: c => c.terminals.length, items: c => c.terminals,
    spec: c => [`Measure crimp height of ${c.terminals.map(partName).join(', ')}`],
    qc: c => [check('Crimp height', `Not in customer documents — take from the maker's specification for ${c.terminals.map(partName).join(', ')}${c.awg ? ` at AWG ${c.awg}` : ''}`, 'Crimp-height micrometer; first piece, and after any tool or reel change', 'Terminal maker specification', 'missing')],
  },
  {
    key: 'shrink', name: 'Insert Tube and Shrink (插入套管并烘套管)', centre: 'Insertion', match: /shrink|烘套管/i,
    when: c => c.of('tube').length, items: c => c.of('tube'),
    spec: c => c.of('tube').map(t => `Item ${t.seq} ${partName(t)} positioned as on drawing`),
    qc: c => [
      ...c.of('tube').map(t => {
        const dim = c.tubeDims.get(t.seq)
        return check(`Tube item ${t.seq} position and shrunk length`, dim ? mm(Number(dim.value), dim.tolerance) : 'Position as shown on drawing', 'Steel ruler', dim ? `Drawing dimension nearest balloon ${t.seq}` : 'Drawing')
      }),
      check('Shrink result', 'Fully shrunk and tight; no splits, burns or exposed conductor', 'Visual, 100%', WORKMANSHIP, 'standard'),
    ],
  },
  {
    key: 'housing', name: 'Insert Housing (插入连接器)', centre: 'Insertion', match: /insert housing|插入连接器/i,
    when: c => c.of('housing').length, items: c => c.of('housing'),
    spec: c => c.of('housing').map(h => `Item ${h.seq} ${partName(h)}${c.housingEnd ? ` at ${c.housingEnd.name}` : ''}`),
    qc: c => [
      ...c.housingEnds.flatMap(end => pinChecks(end, 'Visual against pin table, 100%')),
      check('Terminal locking', 'Every terminal clicked in and does not back out when pulled lightly', 'Pull each wire by hand, 100%', WORKMANSHIP, 'standard'),
    ],
  },
  {
    key: 'glue', name: 'Apply Epoxy (涂环氧胶)', centre: 'Manual Job', match: /glue|epoxy|adhesive|环氧|点胶|涂胶/i,
    when: c => c.of('adhesive').length, items: c => c.of('adhesive'),
    spec: c => {
      const seq = c.of('adhesive').map(i => i.seq).join(', ')
      const note = noteFor(c, RE_APPLY)
      return [note ? note.text.replace(/\bITEM (?=INTO|ON|TO)/i, `ITEM (${seq}) `) : `Apply item ${seq} as shown on drawing`]
    },
    qc: c => {
      const note = noteFor(c, RE_APPLY)
      const [glue] = c.of('adhesive')
      return [
        check('Adhesive used', `${partName(glue)}, ${glue.qty} ${glue.uom} per cable, within expiry date`, 'Read the cartridge label', bomItem(glue)),
        note && check('Adhesive coverage', note.text.replace(/\bITEM (?=INTO|ON|TO)/i, `ITEM (${glue.seq}) `), 'Visual, 100%', `Drawing note ${note.no}`),
        check('Cure time before handling', `Not in customer documents — take from the data sheet for ${partName(glue)}`, 'Timer / batch record', 'Adhesive maker data sheet', 'missing'),
      ]
    },
  },
  {
    key: 'boot', name: 'Insert Grommet/Boot/Gland', centre: 'Insertion', match: /grommet|boot|gland/i,
    when: c => c.items.some(i => /BOOT|GROMMET|GLAND/.test(words(i.desc))), items: c => c.items.filter(i => /BOOT|GROMMET|GLAND/.test(words(i.desc))),
    spec: c => c.items.filter(i => /BOOT|GROMMET|GLAND/.test(words(i.desc))).map(i => `Boot of item ${i.seq} ${partName(i)}`),
    qc: () => [check('Boot on cable before crimping', 'Fitted, facing the connector', 'Visual, 100%', WORKMANSHIP, 'standard')],
  },
  {
    key: 'crimpConn', name: 'Crimp Connector (压接连接器)', centre: 'Crimping', match: /crimp connector|压接连接器/i,
    when: c => c.of('plug').length, items: c => c.of('plug'),
    spec: c => c.of('plug').map(p => `Item ${p.seq} ${partName(p)}${c.plugEnd ? ` at ${c.plugEnd.name}` : ''}`),
    qc: c => [
      check('Connector part number', c.of('plug').map(partName).join(', '), 'Read package label', c.of('plug').map(bomItem).join(', ')),
      ...c.plugEnds.flatMap(end => pinChecks(end, 'Visual through plug before and after crimping, 100%')),
      check('Plug crimp', 'All contacts pressed down evenly, wires reach the end of the plug, jacket and shield clamped', 'Visual with magnifier; plug gauge if available', WORKMANSHIP, 'standard'),
    ],
  },
  {
    key: 'print', name: 'Printing Label (印刷标签)', centre: 'Printing', match: /print(ing)? label|印刷标签/i,
    when: c => c.of('label').length, items: c => c.of('label'),
    spec: c => c.labels.map(l => `${l.end} label: ${l.lines.join(' / ')}`),
    qc: c => {
      const note = c.drawing.notes.find(n => RE_LABEL.test(n.text) && /MANUFACTUR|ORIGIN|DATE CODE/i.test(n.text))
      return [
        ...c.labels.map(l => check(`${l.end} label text`, l.lines.join(' / '), 'Compare with drawing, first print', 'Drawing variable data table')),
        c.drawing.dataLabel.length > 0 && check('Manufacturing data label', c.drawing.dataLabel.map(s => s.replace(/_+/g, '___')).join(' / '), 'All fields filled in and readable, first print', note ? `Drawing note ${note.no}` : 'Drawing'),
      ]
    },
  },
  {
    key: 'paste', name: 'Paste Label (粘贴标签)', centre: 'Paste Label', match: /paste label|粘贴标签/i,
    when: c => c.of('label').length, items: c => c.of('label'),
    spec: c => c.of('label').map(l => `Item ${l.seq}: ${num(l.qty)} labels per cable`),
    qc: c => [
      check('Label quantity', `${num(c.of('label').reduce((s, l) => s + l.qty, 0))} per cable`, 'Count, 100%', c.of('label').map(l => (l.omitted ? `Drawing balloon ${l.seq}` : bomItem(l))).join(', ')),
      c.labelDims.length
        ? check('Label position, left to right on drawing', c.labelDims.map(d => mm(Number(d.value), d.tolerance)).join(', then '), 'Steel ruler, first piece and in-process', 'Drawing dimensions near the label balloons')
        : check('Label position', 'As shown on drawing', 'Visual against drawing', 'Drawing'),
    ],
  },
  {
    key: 'test', name: 'Testing (测试)', centre: 'Testing', match: /^testing|测试/i,
    when: c => c.connectors.length || c.of('housing').length || c.of('plug').length, items: () => [],
    spec: c => [c.connectors.length ? 'Electrical test to the drawing pin tables' : 'Electrical test'],
    qc: c => {
      const [first] = c.connectors
      return [
        first && check('Continuity, 100%', usedPins(first).map(p => `${first.name}:${p.pin} – ${p.to.join(' + ')}`).join(', '), 'Cable tester', 'Drawing pin tables'),
        c.connectors.some(k => emptyPins(k).length) && check('Open pins', c.connectors.filter(k => emptyPins(k).length).map(k => `${k.name}:${emptyPins(k).join(', ')}`).join('; ') + ' not connected', 'Cable tester', 'Drawing pin tables'),
        check('Short circuits', 'None between different nets, or from any net to shield', 'Cable tester, 100%', WORKMANSHIP, 'standard'),
        check('Test voltage / insulation resistance', 'Not in customer documents — confirm whether the customer requires it', 'Cable tester', 'Customer to confirm', 'missing'),
      ]
    },
  },
  {
    key: 'oqc', name: 'OQC (OQC)', centre: 'Quality Control Work Center', match: /\boqc\b/i,
    when: () => true, items: () => [],
    spec: c => [`Final inspection to drawing ${c.drawing.drawingNo || ''} Rev ${c.drawing.rev || c.rev || '?'}`],
    qc: c => [
      c.lengthMm && check('Finished overall length', c.lengthTol != null ? mm(c.lengthMm, c.lengthTol) : `${mm(c.lengthMm)} (no tolerance found on drawing)`, 'Steel tape', "Drawing DIM 'A'"),
      check('Part number and revision', `${c.partNo} Rev ${c.rev || c.drawing.rev || '?'}`, 'Compare labels with work order', 'Customer BOM'),
      // Any drawing note no other step covers is checked here, so none is lost.
      ...c.drawing.notes.filter(n => ![RE_LABEL, RE_JACKET, RE_APPLY, RE_PACK].some(re => re.test(n.text))).map(n => check(`Drawing note ${n.no}`, n.text, 'Visual / document check', `Drawing note ${n.no}`)),
    ],
  },
  {
    key: 'pack', name: 'Packing (包装)', centre: 'Packing', match: /pack|包装/i,
    when: () => true, items: () => [],
    spec: c => [noteFor(c, RE_PACK)?.text],
    qc: c => {
      const note = noteFor(c, RE_PACK)
      return [
        note && check('Packing method', note.text, 'Visual, 100%', `Drawing note ${note.no}`),
        check('Quantity and packing label', 'Match the delivery order', 'Count', WORKMANSHIP, 'standard'),
      ]
    },
  },
]

export function buildWorkflow(ctx) {
  return STEPS.filter(s => s.when(ctx)).map(s => ({
    key: s.key,
    name: s.name,
    centre: s.centre,
    items: s.items(ctx).map(i => ({ seq: i.seq, part: partName(i) })),
    spec: s.spec(ctx).filter(Boolean),
    qc: s.qc(ctx).filter(Boolean),
  }))
}
