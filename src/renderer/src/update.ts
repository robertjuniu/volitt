import { useEffect, useState } from 'react'
import { api } from './state'

type UpdateStatus = Awaited<ReturnType<typeof api.updateStatus>>

/** Estado da atualização do app (vem do processo principal e muda sozinho). */
export function useUpdate() {
  const [s, setS] = useState<UpdateStatus>({ state: 'idle' })
  useEffect(() => { api.updateStatus().then(setS); return api.onUpdate(setS) }, [])
  return s
}
