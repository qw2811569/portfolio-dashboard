/// <reference types="vite/client" />

declare module '*.css'
declare module '*.scss'
declare module '*.svg' {
  const content: string
  export default content
}
declare module '*.png'
declare module '*.jpg'
declare module '*.jpeg'

interface ImportMetaEnv {
  readonly DEV: boolean
  readonly PROD: boolean
  readonly MODE: string
  readonly BASE_URL: string
  readonly SSR: boolean
  readonly [key: `VITE_${string}`]: string | undefined
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

interface Window {
  __PORTFOLIO_RUNTIME_MONITORING__?: unknown
  __PORTFOLIO_RUNTIME_DIAGNOSTICS__?: unknown
}
