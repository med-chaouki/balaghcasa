import './env.js'
import express from 'express'
import cookieParser from 'cookie-parser'
import healthRouter from './routes/health.js'
import categoriesRouter from './routes/categories.js'
import arrondissementsRouter from './routes/arrondissements.js'
import locateRouter from './routes/locate.js'
import authRouter from './routes/auth.js'
import uploadsRouter from './routes/uploads.js'
import reportsRouter from './routes/reports.js'
import dashboardRouter from './routes/dashboard.js'
import myReportsRouter from './routes/myReports.js'

const app = express()

app.set('trust proxy', 1)
app.use(express.json())
app.use(cookieParser())

app.use('/api', healthRouter)
app.use('/api', categoriesRouter)
app.use('/api', arrondissementsRouter)
app.use('/api', locateRouter)
app.use('/api', authRouter)
app.use('/api', uploadsRouter)
app.use('/api', reportsRouter)
app.use('/api', dashboardRouter)
app.use('/api', myReportsRouter)

app.use((_req, res) => {
  res.status(404).json({ error: 'Not found' })
})

app.use((err, _req, res, _next) => {
  const status =
    typeof err?.status === 'number' && err.status >= 400 && err.status < 600
      ? err.status
      : 500
  const message =
    status >= 500 ? 'Internal server error' : err?.message || 'Request failed'
  console.error('[API Error]', { status, code: err?.code })
  res.status(status).json({ error: message })
})

export default app
