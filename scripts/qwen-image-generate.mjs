#!/usr/bin/env node
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

const DEFAULT_MODEL = 'qwen-image-2.0-pro'
const DEFAULT_SIZE = '512*512'
const DEFAULT_OUTPUT_DIR = '.tmp/qwen-images'

function usage() {
  return `Usage:
  node scripts/qwen-image-generate.mjs --prompt "..." [options]

Options:
  --prompt <text>       Text prompt. If omitted, stdin is used when piped.
  --model <id>          Image model. Default: ${DEFAULT_MODEL}
  --size <WxH>          Output size. Default: ${DEFAULT_SIZE}
  --n <number>          Number of images. Default: 1
  --out <dir>           Output directory. Default: ${DEFAULT_OUTPUT_DIR}
  --negative <text>     Negative prompt.
  --no-prompt-extend    Disable prompt extension.
  --watermark           Enable watermark.
  --json                Print JSON summary.

Environment overrides:
  QWEN_IMAGE_API_KEY    API key. Defaults to ~/.qwen/settings.json env.BAILIAN_TOKEN_PLAN_API_KEY.
  QWEN_IMAGE_BASE_URL   API base URL. Defaults to Token Plan provider host from ~/.qwen/settings.json.
`
}

function parseArgs(argv) {
  const args = {
    model: DEFAULT_MODEL,
    size: DEFAULT_SIZE,
    n: 1,
    out: DEFAULT_OUTPUT_DIR,
    promptExtend: true,
    watermark: false,
    json: false,
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = () => {
      const value = argv[i + 1]
      if (!value || value.startsWith('--')) {
        throw new Error(`${arg} requires a value`)
      }
      i += 1
      return value
    }

    switch (arg) {
      case '--prompt':
        args.prompt = next()
        break
      case '--model':
        args.model = next()
        break
      case '--size':
        args.size = next()
        break
      case '--n':
        args.n = Number.parseInt(next(), 10)
        break
      case '--out':
        args.out = next()
        break
      case '--negative':
        args.negative = next()
        break
      case '--no-prompt-extend':
        args.promptExtend = false
        break
      case '--watermark':
        args.watermark = true
        break
      case '--json':
        args.json = true
        break
      case '--help':
      case '-h':
        console.log(usage())
        process.exit(0)
        break
      default:
        throw new Error(`Unknown argument: ${arg}`)
    }
  }

  if (!Number.isInteger(args.n) || args.n < 1 || args.n > 6) {
    throw new Error('--n must be an integer from 1 to 6')
  }
  if (!/^\d+\*\d+$/.test(args.size)) {
    throw new Error('--size must use WxH format, for example 1024*1024')
  }

  return args
}

async function readStdinIfPiped() {
  if (process.stdin.isTTY) return ''
  const chunks = []
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.from(chunk))
  }
  return Buffer.concat(chunks).toString('utf8').trim()
}

async function loadQwenSettings() {
  const settingsPath = path.join(process.env.HOME || '', '.qwen', 'settings.json')
  if (!existsSync(settingsPath)) return {}
  try {
    return JSON.parse(await readFile(settingsPath, 'utf8'))
  } catch (error) {
    throw new Error(`Failed to parse ${settingsPath}: ${error.message}`)
  }
}

function resolveApiKey(settings) {
  return (
    process.env.QWEN_IMAGE_API_KEY ||
    settings?.env?.BAILIAN_TOKEN_PLAN_API_KEY ||
    process.env.BAILIAN_TOKEN_PLAN_API_KEY ||
    ''
  )
}

function normalizeBaseUrl(url) {
  return String(url || '').replace(/\/compatible-mode\/v1\/?$/, '').replace(/\/api\/v1\/?$/, '').replace(/\/$/, '')
}

function resolveBaseUrl(settings) {
  if (process.env.QWEN_IMAGE_BASE_URL) return normalizeBaseUrl(process.env.QWEN_IMAGE_BASE_URL)

  const tokenPlanProvider = (settings?.modelProviders?.openai || []).find((provider) => {
    return provider?.envKey === 'BAILIAN_TOKEN_PLAN_API_KEY' && /maas\.aliyuncs\.com/.test(provider?.baseUrl || '')
  })
  if (tokenPlanProvider?.baseUrl) return normalizeBaseUrl(tokenPlanProvider.baseUrl)

  return 'https://token-plan.ap-southeast-1.maas.aliyuncs.com'
}

function buildImageEndpoint(baseUrl) {
  return `${baseUrl}/api/v1/services/aigc/multimodal-generation/generation`
}

function collectImageUrls(responseJson) {
  const content = responseJson?.output?.choices?.[0]?.message?.content
  if (!Array.isArray(content)) return []
  return content
    .map((part) => part?.image || part?.url)
    .filter((url) => typeof url === 'string' && url.length > 0)
}

function makeSafeStem(prompt) {
  const ascii = prompt
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 48)
  return ascii || 'qwen-image'
}

async function downloadImage(url, destination) {
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`Image download failed (${response.status}): ${url}`)
  }
  const buffer = Buffer.from(await response.arrayBuffer())
  await writeFile(destination, buffer)
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const stdinPrompt = await readStdinIfPiped()
  const prompt = (args.prompt || stdinPrompt).trim()
  if (!prompt) {
    throw new Error('A prompt is required.\n\n' + usage())
  }

  const settings = await loadQwenSettings()
  const apiKey = resolveApiKey(settings)
  if (!apiKey) {
    throw new Error('Missing Qwen image API key. Set QWEN_IMAGE_API_KEY or ~/.qwen/settings.json env.BAILIAN_TOKEN_PLAN_API_KEY.')
  }

  const baseUrl = resolveBaseUrl(settings)
  const endpoint = buildImageEndpoint(baseUrl)
  const payload = {
    model: args.model,
    input: {
      messages: [
        {
          role: 'user',
          content: [{ text: prompt }],
        },
      ],
    },
    parameters: {
      n: args.n,
      size: args.size,
      prompt_extend: args.promptExtend,
      watermark: args.watermark,
    },
  }
  if (args.negative) {
    payload.parameters.negative_prompt = args.negative
  }

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  })
  const responseText = await response.text()
  let responseJson
  try {
    responseJson = JSON.parse(responseText)
  } catch {
    throw new Error(`Image API returned non-JSON response (${response.status}): ${responseText.slice(0, 500)}`)
  }

  if (!response.ok || responseJson.code) {
    throw new Error(`Image API failed (${response.status}): ${responseJson.code || 'HTTP_ERROR'} ${responseJson.message || responseText}`)
  }

  const imageUrls = collectImageUrls(responseJson)
  if (imageUrls.length === 0) {
    throw new Error(`Image API did not return image URLs: ${JSON.stringify(responseJson).slice(0, 1000)}`)
  }

  const outputDir = path.resolve(process.cwd(), args.out)
  await mkdir(outputDir, { recursive: true })
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
  const safeStem = makeSafeStem(prompt)
  const files = []
  for (let index = 0; index < imageUrls.length; index += 1) {
    const filename = `${timestamp}-${safeStem}-${index + 1}.png`
    const destination = path.join(outputDir, filename)
    await downloadImage(imageUrls[index], destination)
    files.push(destination)
  }

  const summary = {
    model: args.model,
    size: args.size,
    count: files.length,
    outputDir,
    files,
    requestId: responseJson.request_id,
    usage: responseJson.usage,
  }

  if (args.json) {
    console.log(JSON.stringify(summary, null, 2))
  } else {
    console.log(`Generated ${files.length} image(s) with ${args.model}`)
    for (const file of files) console.log(file)
  }
}

main().catch((error) => {
  console.error(`qwen-image-generate: ${error.message}`)
  process.exitCode = 1
})
