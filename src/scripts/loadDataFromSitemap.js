const fs = require('fs')
const http = require('http')
const path = require('path')

const axios = require('axios')
const xml2js = require('xml2js')
const { PrismaClient } = require('@prisma/client')
const express = require('express')
const { Server } = require('socket.io')

const prisma = new PrismaClient()

const SKIP_RATE_LIMIT = 10

const HEADLESS_MODE = process.env.HEADLESS === 'true'

let app, server, io
const logs = []

// --- Run lock + status file (read by /api/admin/scraper/*) ---
const LOG_DIR = process.env.SCRAPER_LOG_DIR || path.join(process.cwd(), 'logs')
const LOCK_FILE = path.join(LOG_DIR, 'scraper.lock')
const STATUS_FILE = path.join(LOG_DIR, 'scraper-status.json')
const STATUS_EVERY = 25
const MAX_LAST_ERRORS = 20

const runStatus = {
  state: 'running',
  pid: process.pid,
  source: process.env.SCRAPER_SOURCE || 'cron',
  startedAt: new Date().toISOString(),
  updatedAt: null,
  finishedAt: null,
  totalUrls: 0,
  processed: 0,
  newProducts: 0,
  updatedProducts: 0,
  updatedPrices: 0,
  deletedProducts: 0,
  invalidUrls: 0,
  errorCount: 0,
  lastErrors: [],
  error: null
}

const writeStatus = () => {
  try {
    runStatus.updatedAt = new Date().toISOString()
    const tmp = `${STATUS_FILE}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(runStatus, null, 2))
    fs.renameSync(tmp, STATUS_FILE)
  } catch (error) {
    console.error('Error writing scraper status:', error.message)
  }
}

const recordError = (message) => {
  runStatus.errorCount++
  runStatus.lastErrors.push(`${new Date().toISOString()} ${message}`)
  if (runStatus.lastErrors.length > MAX_LAST_ERRORS)
    runStatus.lastErrors.shift()
}

const isPidAlive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

// Returns false if another live run holds the lock.
const acquireLock = () => {
  fs.mkdirSync(LOG_DIR, { recursive: true })
  const content = JSON.stringify({
    pid: process.pid,
    startedAt: runStatus.startedAt,
    source: runStatus.source
  })

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(LOCK_FILE, content, { flag: 'wx' })
      return true
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      let holder = null
      try {
        holder = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'))
      } catch {}
      if (holder && holder.pid !== process.pid && isPidAlive(holder.pid)) {
        return false
      }
      fs.rmSync(LOCK_FILE, { force: true }) // stale lock
    }
  }
  return false
}

const releaseLock = () => {
  try {
    const holder = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'))
    if (holder.pid === process.pid) fs.rmSync(LOCK_FILE, { force: true })
  } catch {}
}

if (!acquireLock()) {
  console.log('⏭️ Another scraper run is in progress. Exiting.')
  process.exit(0)
}

process.on('exit', () => {
  if (runStatus.state === 'running') {
    runStatus.state = 'failed'
    runStatus.error = runStatus.error || 'process exited unexpectedly'
    runStatus.finishedAt = new Date().toISOString()
    writeStatus()
  }
  releaseLock()
})
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    runStatus.error = `killed by ${signal}`
    process.exit(1)
  })
}
writeStatus()

if (!HEADLESS_MODE) {
  app = express()
  server = http.createServer(app)
  io = new Server(server)

  const originalConsoleLog = console.log
  console.log = (...args) => {
    const message = `[${new Date().toISOString()}] ` + args.join(' ')
    logs.push(message)
    if (logs.length > 500) logs.shift()

    originalConsoleLog(...args)
    io.emit('new_log', message)
  }

  app.get('/logs', (req, res) => {
    res.sendFile(__dirname + '/logs.html')
  })

  app.get('/logs-data', (req, res) => {
    res.json(logs)
  })

  io.on('connection', (socket) => {
    console.log('🟢 Client connected to WebSockets')
    socket.emit('logs', logs)
  })

  server.listen(3001, () =>
    console.log('📡 Logs server in http://localhost:3001/logs')
  )
} else {
  console.log('🤖 Running in HEADLESS mode (no WebSocket server)')
}

const saveToErrorLog = async (message) => {
  const date = new Date().toISOString()
  try {
    await fs.appendFileSync('error.log', `${date}: ${message}\n`, 'utf8')
  } catch (error) {
    console.error('Error saving in error.log:', error.message)
  }
}

const sendTelegramMessage = async (message) => {
  const url = `https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`

  try {
    await axios.post(url, {
      chat_id: process.env.TELEGRAM_CHAT_ID,
      text: message,
      parse_mode: 'Markdown'
    })
  } catch (error) {
    await saveToErrorLog(`Error sending telegram message: ${error.message}`)
  }
}

const fetchUrls = async (url) => {
  let xmlData

  if (url.startsWith('http://') || url.startsWith('https://')) {
    const response = await axios.get(url)
    xmlData = response.data
  } else {
    xmlData = fs.readFileSync(url, 'utf8')
  }

  const parser = new xml2js.Parser()
  const result = await parser.parseStringPromise(xmlData)

  const urls = result.urlset.url
    .map((entry) => entry.loc[0])
    .filter((url) =>
      /^https:\/\/tienda.mercadona.es\/product\/[0-9]+/.test(url)
    )

  return urls
}

const fetchProduct = async (productIdMatch) => {
  const productId = productIdMatch[0]
  const fetchUrl = `https://tienda.mercadona.es/api/products/${productId}`
  let response
  let skipRateLimit = SKIP_RATE_LIMIT

  try {
    response = await axios.get(fetchUrl)
  } catch (error) {
    if (error.response?.status === 404) {
      throw error
    } else {
      const whs = await prisma.warehouse.findMany()

      for (const wh of whs) {
        try {
          response = await axios.get(`${fetchUrl}/?lang=es&wh=${wh.externalId}`)

          console.log('🏬 Product fetched with warehouse:', wh.externalId)
          await saveToErrorLog(
            `Product fetched with warehouse: ${wh.externalId}`
          )

          if (skipRateLimit === 0) {
            console.log(
              '\n⚠️ --- Waiting 10 seconds to avoid rate limit --- ⚠️\n'
            )
            await new Promise((resolve) => setTimeout(resolve, 10000))
            skipRateLimit = SKIP_RATE_LIMIT
          }

          skipRateLimit--

          break
          // eslint-disable-next-line @typescript-eslint/no-unused-vars
        } catch (e) {}
      }
    }
  }

  const product = response.data

  return product
}

const readSitemap = async (urlOrPath) => {
  const invalidUrlErrors = []
  const saveErrors = []
  let newProducts = 0
  let updatedProducts = 0
  let updatedPrices = 0

  const startTime = Date.now()

  await sendTelegramMessage('🚀 Starting products update...')

  try {
    const urls = await fetchUrls(urlOrPath)

    console.log(`🌐 URls found in sitemap: ${urls.length}`)
    runStatus.totalUrls = urls.length
    writeStatus()

    let skipRateLimit = SKIP_RATE_LIMIT

    for (const url of urls) {
      const productIdMatch = url.match(/[0-9]+(?:\.[0-9]+)?/)

      if (productIdMatch) {
        try {
          const product = await fetchProduct(productIdMatch)
          const image = product.photos[0]?.regular || product.thumbnail

          let existProductInDB = await prisma.product.findUnique({
            where: { externalId: product.id }
          })

          // If product does not exist in DB, create it
          if (!existProductInDB) {
            existProductInDB = await prisma.product.create({
              data: {
                externalId: product.id,
                displayName: product.display_name,
                image: image || '',
                referenceFormat: product.price_instructions.reference_format
              }
            })

            console.log('💾 Product saved:', product.display_name)

            newProducts++
            runStatus.newProducts = newProducts
            // If product exists in DB but display name is different, update it
          } else if (existProductInDB.displayName !== product.display_name) {
            existProductInDB = await prisma.product.update({
              where: { id: existProductInDB.id },
              data: { displayName: product.display_name }
            })

            console.log('🔄 Product updated:', product.display_name)

            updatedProducts++
            runStatus.updatedProducts = updatedProducts
          } else if (image && existProductInDB.image !== image) {
            existProductInDB = await prisma.product.update({
              where: { id: existProductInDB.id },
              data: { image }
            })

            console.log('🔄 Product image updated:', product.display_name)
          } else if (
            product.price_instructions.reference_format !==
            existProductInDB.referenceFormat
          ) {
            existProductInDB = await prisma.product.update({
              where: { id: existProductInDB.id },
              data: {
                referenceFormat: product.price_instructions.reference_format
              }
            })

            console.log(
              '🔄 Product reference format updated:',
              product.display_name
            )
          }

          const currentUnitPrice = parseFloat(
            product.price_instructions.unit_price || 0
          )

          const currentBulkPrice = parseFloat(
            product.price_instructions.bulk_price || 0
          )

          // Get last price entry for the product
          const lastPriceEntry = await prisma.priceHistory.findFirst({
            where: { productId: existProductInDB?.id || product.id },
            orderBy: { recordedAt: 'desc' }
          })

          // If there is no last price entry or the price has changed, save the new price
          if (
            !lastPriceEntry ||
            lastPriceEntry.unitPrice !== currentUnitPrice ||
            lastPriceEntry.bulkPrice !== currentBulkPrice
          ) {
            await prisma.priceHistory.create({
              data: {
                productId: existProductInDB?.id || product.id,
                unitPrice: currentUnitPrice,
                bulkPrice: currentBulkPrice
              }
            })
            console.log(
              `💰 New price saved for: ${product.display_name}: ${currentUnitPrice}`
            )
            updatedPrices++
            runStatus.updatedPrices = updatedPrices
          }

          if (skipRateLimit === 0) {
            console.log(
              '\n⚠️ --- Waiting 10 seconds to avoid rate limit --- ⚠️\n'
            )
            await new Promise((resolve) => setTimeout(resolve, 10000))
            skipRateLimit = SKIP_RATE_LIMIT
          }

          console.log('🔢 Remaining products', urls.length - urls.indexOf(url))
          skipRateLimit--
        } catch (error) {
          if (error.response?.status === 404) {
            const productId = productIdMatch[0]

            const existingProduct = await prisma.product.findUnique({
              where: { externalId: productId }
            })

            if (existingProduct) {
              await prisma.product.update({
                where: { externalId: productId },
                data: { deletedAt: new Date() }
              })

              console.log(`❌ Product not found. Deleted: ${productId}`)
              await saveToErrorLog(`Product not found. Deleted: ${productId}`)
              saveErrors.push(`Product not found. Deleted: ${productId}`)
              runStatus.deletedProducts++
            } else {
              console.log(
                `⚠️ Product not found in API and doesn't exist in DB: ${productId}`
              )
              await saveToErrorLog(
                `Product not found in API and doesn't exist in DB: ${productId}`
              )
            }
          } else {
            const message = `Error processing product ${productIdMatch[0]}: ${error.message}`
            console.log(`⚠️ ${message}`)
            await saveToErrorLog(message)
            recordError(message)
          }
        }
      } else {
        console.log('‼️ Invalid URL:', url)
        await saveToErrorLog(`Invalid URL: ${url}`)
        invalidUrlErrors.push(url)
        runStatus.invalidUrls++
      }

      runStatus.processed++
      if (runStatus.processed % STATUS_EVERY === 0) writeStatus()
    }

    console.log('🔍 URLs found:', urls.length)

    const endTime = Date.now()
    const executionTimeMs = endTime - startTime
    const executionTimeSec = (executionTimeMs / 1000).toFixed(2)
    const executionTimeMin = (executionTimeMs / 60000).toFixed(2)

    const telegramMessage = `
      🚀 *Script execution finished* 🚀

      📊 *Results*:
      🔹 URLs processed: *${urls.length}*
      ✅ Checked products: *${urls.length - saveErrors.length - invalidUrlErrors.length}*
      🥑 New products: *${newProducts}*
      🔄 Updated products: *${updatedProducts}*
      🤑 Updated prices: *${updatedPrices}*
      ⚠️ Product with errors: *${saveErrors.length}*
      ❌ Invalid URLs: *${invalidUrlErrors.length}*

      ${saveErrors.length > 0 ? `🛑 *Products with errors*: \n${saveErrors.slice(0, 5).join('\n')}\n\n` : ''}
      ${invalidUrlErrors.length > 0 ? `⚠️ *Invalid URLs*: \n${invalidUrlErrors.slice(0, 5).join('\n')}\n\n` : ''}

      ⏳ *Execution time:* ${executionTimeMin} min (${executionTimeSec} secs)
      📅 *Execution date:* ${new Date().toLocaleString()}
    `

    await sendTelegramMessage(telegramMessage)

    runStatus.state = 'success'
    runStatus.finishedAt = new Date().toISOString()
    writeStatus()

    if (!HEADLESS_MODE && server) {
      server.close()
    }

    process.exit(0)
  } catch (error) {
    await saveToErrorLog(`Error reading sitemap: ${error.message}`)
    await sendTelegramMessage(`Error reading sitemap: ${error.message}`)

    runStatus.state = 'failed'
    runStatus.error = error.message
    runStatus.finishedAt = new Date().toISOString()
    recordError(`Error reading sitemap: ${error.message}`)
    writeStatus()
    process.exit(1)
  }
}

readSitemap('https://tienda.mercadona.es/sitemap.xml')
