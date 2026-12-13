import type { MpbApi } from '../../shared/types'
declare global {
  interface Window {
    mpb: MpbApi
  }
}
export {}
