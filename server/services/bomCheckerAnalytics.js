import prisma from '../lib/prisma.js'

const SGT_OFFSET_MS = 8 * 60 * 60 * 1000 // Pecko operates in Singapore time.

export async function logBomCheck({ userId, username, product = '', peckoFile, customerFile, drawingFile, discrepancies = 0, reviews = 0, success, error }) {
  await prisma.bomCheckLog.create({
    data: { userId: userId || null, username: username || 'Unknown', product, peckoFile, customerFile, drawingFile, discrepancies, reviews, success, error: error || null },
  })
}

function startOfTodaySGT() {
  const sgt = new Date(Date.now() + SGT_OFFSET_MS)
  const midnightSgtAsUtc = Date.UTC(sgt.getUTCFullYear(), sgt.getUTCMonth(), sgt.getUTCDate())
  return new Date(midnightSgtAsUtc - SGT_OFFSET_MS)
}

export async function getBomCheckStats() {
  const today = startOfTodaySGT()
  const [runsToday, runsTotal, failedTotal, sums, todayUsers, byUser, recent] = await Promise.all([
    prisma.bomCheckLog.count({ where: { createdAt: { gte: today } } }),
    prisma.bomCheckLog.count(),
    prisma.bomCheckLog.count({ where: { success: false } }),
    prisma.bomCheckLog.aggregate({ _sum: { discrepancies: true } }),
    prisma.bomCheckLog.findMany({ where: { createdAt: { gte: today } }, distinct: ['username'], select: { username: true } }),
    prisma.bomCheckLog.groupBy({
      by: ['username'],
      _count: { _all: true },
      _sum: { discrepancies: true },
      _max: { createdAt: true },
      orderBy: { _count: { username: 'desc' } },
    }),
    prisma.bomCheckLog.findMany({
      orderBy: { createdAt: 'desc' }, take: 50,
      select: { id: true, username: true, product: true, peckoFile: true, customerFile: true, drawingFile: true, discrepancies: true, reviews: true, success: true, error: true, createdAt: true },
    }),
  ])
  return {
    runsToday,
    usersToday: todayUsers.length,
    runsTotal,
    failedTotal,
    totalUsers: byUser.length,
    discrepanciesTotal: sums._sum.discrepancies || 0,
    users: byUser.map(u => ({ username: u.username, runs: u._count._all, discrepancies: u._sum.discrepancies || 0, lastUsed: u._max.createdAt })),
    recent,
  }
}
