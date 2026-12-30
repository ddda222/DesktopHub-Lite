/**
 * 极轻静态产物 HTTP 服务（内置 Node http，<20ms 秒起）与可选 Vite dev server 启动器。
 * 默认直连构建产物目录（HUB_LITE_OUT_DIR 或 D:/codex/DesktopHub-work/desktophub-lite-dist），
 * 零外部依赖、零 C 盘写入。
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'

const DEFAULT_DIST_DIR = 'D:/codex/DesktopHub-work/desktophub-lite-dist'

const MIME_BY_EXT = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm'
}

/**
 * 启动指向静态 dist 目录的本地回环 HTTP 服务，返回 { url, close, mode, distDir }。
 */
export async function startStaticDistServer(options = {}) {
  const distDir = path.resolve(options.distDir || process.env.HUB_LITE_OUT_DIR || DEFAULT_DIST_DIR)
  const indexPath = path.join(distDir, 'index.html')
  if (!fs.existsSync(indexPath)) {
    throw new Error(`未找到前端构建产物入口：${indexPath}（请先运行 pnpm build 或传 --vite）`)
  }

  const server = http.createServer((req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1')
      let relPath = decodeURIComponent(reqUrl.pathname)
      if (relPath === '/' || relPath === '') relPath = '/index.html'
      // 防止路径穿越
      const normalized = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '')
      let filePath = path.join(distDir, normalized)
      if (!filePath.startsWith(distDir)) {
        res.writeHead(403)
        res.end('Forbidden')
        return
      }
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        // SPA/多窗口回退到 index.html
        if (!path.extname(relPath)) {
          filePath = indexPath
        } else {
          res.writeHead(404)
          res.end('Not Found')
          return
        }
      }
      const ext = path.extname(filePath).toLowerCase()
      const contentType = MIME_BY_EXT[ext] || 'application/octet-stream'
      res.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=3600'
      })
      fs.createReadStream(filePath).pipe(res)
    } catch (err) {
      res.writeHead(500)
      res.end(String(err))
    }
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })

  const addr = server.address()
  const url = `http://127.0.0.1:${addr.port}`
  return {
    mode: 'dist',
    distDir,
    url,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve())
      })
  }
}

/**
 * 按需启动 Vite dev server（仅在传入 --vite 时调用）。
 */
export async function startViteDevServer(options = {}) {
  const { createServer } = await import('vite')
  const root = options.root || process.cwd()
  const server = await createServer({
    root,
    configFile: path.join(root, 'vite.config.ts'),
    server: {
      host: '127.0.0.1',
      port: 0,
      strictPort: false,
      hmr: false
    },
    logLevel: 'error'
  })
  await server.listen()
  const addr = server.httpServer?.address()
  const port = typeof addr === 'object' && addr ? addr.port : 4317
  return {
    mode: 'vite',
    distDir: root,
    url: `http://127.0.0.1:${port}`,
    close: async () => {
      await server.close()
    }
  }
}

/**
 * 统一入口：默认秒起静态 dist 服务，传 useVite=true 时起 Vite dev server。
 */
export async function startAppServer(options = {}) {
  return options.useVite ? startViteDevServer(options) : startStaticDistServer(options)
}
