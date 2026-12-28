# CodeSync Live — Engineering Rules & Architecture

## Language & Module System
- Use plain JavaScript (ESM, `"type": "module"`) across both `server/` and `client/`.
- Never add TypeScript (`.ts`, `.tsx`, `tsconfig.json`) anywhere in the repository.

## Backend (`server/`)
- **Express 5 (`express@5.x`)**:
  - Async route handlers and middleware forward rejected promises automatically to Express error handlers—do not add `express-async-handler` or manual `try/catch` boilerplate unless performing local error translation.
  - Never use deprecated Express 4 signatures such as `res.json(status, obj)` or `res.redirect('back')`; use `res.status(status).json(obj)` and explicit redirect targets.
  - Never use regex wildcards in routes (e.g., `*`); Express 5 uses `path-to-regexp` v8 syntax such as `/{*splat}` when catch-all routes are needed.
  - Keep `express.urlencoded({ extended: false })`.
- **Database (`mongoose@9.x`)**:
  - Use Mongoose 9 for all MongoDB access via `server/src/config/db.js` and `server/src/models/`.
  - Never commit `.env` or `.env.local` files or hardcode secrets; only commit `.env.example`.

## Frontend (`client/`)
- **React 19 + Vite + Tailwind CSS v4**:
  - Use Tailwind CSS v4 CSS-first configuration only (`@import "tailwindcss";` and `@theme` in `client/src/index.css`) paired with `@tailwindcss/vite` in `client/vite.config.js`.
  - Never create `tailwind.config.js`, `postcss.config.js`, or use `@tailwind` v3 directives.
  - Keep `client/vercel.json` configured with SPA fallback rewrites to `/index.html`.

## Real-Time Collaboration Engine
- Use `yjs` (`13.x`) + `y-monaco` + `y-websocket@3.1.0` on the client and `yjs` (`13.x`) + `ws` + `@y/websocket-server` (`0.1.1`) on the server.
- Import server Yjs helpers strictly from `@y/websocket-server/utils` (`setupWSConnection`, `setPersistence`) — never import from `y-websocket/bin/utils`.

## Cross-Origin Auth & Security
- Production runs cross-origin (Vercel frontend communicating with a Cloudflare Tunnel backend):
  - Authenticate REST requests with Bearer JWTs in the `Authorization` header (never rely on third-party cookies across domains).
  - Authenticate WebSocket upgrades using short-lived, single-use WS tickets issued over authenticated REST endpoints.

## Modularity & Phase 2 Readiness
- Keep server logic separated into `config/`, `models/`, `middleware/`, `routes/`, `controllers/`, `ws/`, and `utils/`, and client code into `api/`, `components/`, `context/`, and `pages/` so Phase 2 features (multi-file trees, room roles, chat, and code execution) integrate cleanly without refactoring core boundaries.

## Verification Discipline
- Always run a verification command after edits (e.g., `npm run build` in `client/`, syntax/import checks or tests in `server/`) and report exact observed output.
