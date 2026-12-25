import { Router } from 'express'
import path from 'path'
import { z } from 'zod'
import { requireAuth } from '../middleware/auth.js'
import { requireCompany } from '../middleware/companyOnly.js'
import { requireAdmin } from '../middleware/adminOnly.js'
import { bomCheckUpload } from '../middleware/upload.js'
import { checkBom, publicReport, buildCorrectedBom } from '../services/bomChecker.js'
import { logBomCheck, getBomCheckStats } from '../services/bomCheckerAnalytics.js'

const router = Router()
router.use(requireAuth, requireCompany('PEI'))

const FIELDS = ['pecko', 'customer', 'drawing']
const uploadAll = bomCheckUpload.fields(FIELDS.map(name => ({ name, maxCount: 1 })))

function buffersOf(req) {
  if (FIELDS.some(f => !req.files?.[f]?.[0])) {
    const err = new Error("Upload all three files: Pecko's BOM, the customer's BOM and the customer's drawing.")
    err.status = 400
    throw err
  }
  return Object.fromEntries(FIELDS.map(f => [f, req.files[f][0].buffer]))
}

// POST /api/bom-checker/process — multipart `pecko` + `customer` (Excel) + `drawing` (PDF).
// Stateless; returns the comparison, workflow with QC checkpoints, and proposed fixes.
router.post('/process', uploadAll, async (req, res, next) => {
  const name = f => req.files?.[f]?.[0]?.originalname || ''
  const log = { userId: req.user.id, username: req.user.username, peckoFile: name('pecko'), customerFile: name('customer'), drawingFile: name('drawing') }
  try {
    const report = await checkBom(buffersOf(req))
    await logBomCheck({ ...log, product: report.product.part, discrepancies: report.counts.discrepancies, reviews: report.counts.reviews, success: true })
    res.json(publicReport(report))
  } catch (err) {
    if (FIELDS.every(name)) await logBomCheck({ ...log, success: false, error: err.message }).catch(() => {})
    if (err.status) return res.status(err.status).json({ error: err.message })
    next(err)
  }
})

// { "<fix id>": { ref?, name?, duration? } } — the fixes the user ticked
const choicesSchema = z.record(z.object({
  ref: z.string().max(100).optional(),
  name: z.string().max(200).optional(),
  duration: z.union([z.string().max(20), z.number()]).optional(),
}))

// POST /api/bom-checker/download — the same files + `choices` → the corrected Pecko BOM.
router.post('/download', uploadAll, async (req, res, next) => {
  try {
    let raw
    try { raw = JSON.parse(req.body.choices || '{}') } catch { raw = null }
    const choices = choicesSchema.parse(raw)
    const file = await buildCorrectedBom(await checkBom(buffersOf(req)), choices)
    const name = `${path.parse(req.files.pecko[0].originalname).name}-corrected.xlsx`
    res.set('Content-Disposition', `attachment; filename="${name.replace(/[^\x20-\x7e]|["\\]/g, '')}"`)
    res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(file)
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    next(err)
  }
})

// GET /api/bom-checker/stats — usage analytics for the dashboard (admins only)
router.get('/stats', requireAdmin, async (req, res, next) => {
  try {
    res.json(await getBomCheckStats())
  } catch (err) {
    next(err)
  }
})

export default router
