import express from 'express'
import healthRouter from './routes/health.js'
import categoriesRouter from './routes/categories.js'
import arrondissementsRouter from './routes/arrondissements.js'
import locateRouter from './routes/locate.js'

const app = express()

app.use(express.json())

app.use('/api', healthRouter)
app.use('/api', categoriesRouter)
app.use('/api', arrondissementsRouter)
app.use('/api', locateRouter)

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
