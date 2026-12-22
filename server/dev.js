import dotenv from 'dotenv'
import app from './app.js'

dotenv.config({ path: '.env.local' })
dotenv.config()

const port = Number(process.env.PORT) || 3000

app.listen(port, () => {
  console.log(`API listening on http://localhost:${port}`)
})
