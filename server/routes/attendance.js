import { Router } from 'express'
import path from 'path'
import { requireAuth } from '../middleware/auth.js'
import { requireCompany } from '../middleware/companyOnly.js'
import { requireAdmin } from '../middleware/adminOnly.js'
import { importUpload } from '../middleware/upload.js'
import { buildAttendanceReport, buildAttendanceWorkbook } from '../services/attendance.js'
import { logAttendanceRun, getAttendanceStats } from '../services/attendanceAnalytics.js'

const router = Router()
router.use(requireAuth, requireCompany('PM'))

// POST /api/attendance/process — multipart `file` (raw attendance export).
// Stateless: returns the converted report for display + the Final-report .xlsx (base64).
router.post('/process', importUpload.single('file'), async (req, res, next) => {
  const log = { userId: req.user.id, username: req.user.username, filename: req.file?.originalname || '' }
  try {
    if (!req.file) return res.status(400).json({ error: 'No file received' })
    const report = buildAttendanceReport(req.file.buffer)
    const file = await buildAttendanceWorkbook(report)
    await logAttendanceRun({
      ...log, employees: report.employees.length, days: report.dates.length,
      periodFrom: report.dates[0], periodTo: report.dates.at(-1), notes: report.notes.length, success: true,
    })
    res.json({
      ...report,
      filename: `${path.parse(req.file.originalname).name}-final-report.xlsx`,
      fileBase64: file.toString('base64'),
    })
  } catch (err) {
    if (req.file) await logAttendanceRun({ ...log, success: false, error: err.message }).catch(() => {})
    if (err.status) return res.status(err.status).json({ error: err.message })
    next(err)
  }
})

// GET /api/attendance/stats — usage analytics for the dashboard (admins only)
router.get('/stats', requireAdmin, async (req, res, next) => {
  try {
    res.json(await getAttendanceStats())
  } catch (err) {
    next(err)
  }
})

export default router
