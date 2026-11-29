import prisma from '../lib/prisma.js'

const SGT_OFFSET_MS = 8 * 60 * 60 * 1000 // Pecko operates in Singapore time.

export async function logAttendanceRun({ userId, username, filename, employees = 0, days = 0, periodFrom, periodTo, notes = 0, success, error }) {
  await prisma.attendanceLog.create({
    data: {
      userId: userId || null, username: username || 'Unknown', filename, employees, days,
      periodFrom: periodFrom || null, periodTo: periodTo || null, notes, success, error: error || null,
    },
  })
}

function startOfTodaySGT() {
  const sgt = new Date(Date.now() + SGT_OFFSET_MS)
  const midnightSgtAsUtc = Date.UTC(sgt.getUTCFullYear(), sgt.getUTCMonth(), sgt.getUTCDate())
  return new Date(midnightSgtAsUtc - SGT_OFFSET_MS)
}

export async function getAttendanceStats() {
  const today = startOfTodaySGT()
  const [runsToday, runsTotal, failedTotal, todayUsers, byUser, recent] = await Promise.all([
    prisma.attendanceLog.count({ where: { createdAt: { gte: today } } }),
    prisma.attendanceLog.count(),
    prisma.attendanceLog.count({ where: { success: false } }),
    prisma.attendanceLog.findMany({ where: { createdAt: { gte: today } }, distinct: ['username'], select: { username: true } }),
    prisma.attendanceLog.groupBy({
      by: ['username'],
      _count: { _all: true },
      _max: { createdAt: true },
      orderBy: { _count: { username: 'desc' } },
    }),
    prisma.attendanceLog.findMany({
      orderBy: { createdAt: 'desc' }, take: 50,
      select: { id: true, username: true, filename: true, employees: true, days: true, periodFrom: true, periodTo: true, notes: true, success: true, error: true, createdAt: true },
    }),
  ])
  const lastSuccess = recent.find(r => r.success)
  return {
    runsToday,
    usersToday: todayUsers.length,
    runsTotal,
    failedTotal,
    totalUsers: byUser.length,
    lastPeriod: lastSuccess ? { from: lastSuccess.periodFrom, to: lastSuccess.periodTo, employees: lastSuccess.employees } : null,
    users: byUser.map(u => ({ username: u.username, runs: u._count._all, lastUsed: u._max.createdAt })),
    recent,
  }
}
