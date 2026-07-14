import { useCallback, useEffect, useRef, useState } from 'react'
type Identified = { id: string }

export function useAnnotationEditor<T extends Identified>(initial: T[], save: (regions: T[]) => Promise<void>, resetKey: string, enabled = true) {
  const [regions, setRegions] = useState(initial)
  const [selectedId, setSelectedId] = useState<string>()
  const undo = useRef<T[][]>([])
  const redo = useRef<T[][]>([])
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const regionsRef = useRef(regions)
  const dirty = useRef(false)
  const version = useRef(0)
  regionsRef.current = regions

  useEffect(() => { clearTimeout(saveTimer.current); dirty.current = false; version.current += 1; setRegions(initial); undo.current = []; redo.current = []; setSelectedId(undefined) }, [resetKey])
  useEffect(() => {
    if (!dirty.current || !regions.length) return
    clearTimeout(saveTimer.current)
    const scheduledVersion = version.current
    saveTimer.current = setTimeout(() => { void save(regions).then(() => { if (version.current === scheduledVersion) dirty.current = false }).catch(() => undefined) }, 400)
    return () => clearTimeout(saveTimer.current)
  }, [regions, save])

  const commit = useCallback((update: (current: T[]) => T[]) => {
    setRegions((current) => {
      const next = update(current)
      if (next === current) return current
      dirty.current = true
      version.current += 1
      undo.current.push(structuredClone(current))
      if (undo.current.length > 100) undo.current.shift()
      redo.current = []
      return next
    })
  }, [])
  const change = useCallback((id: string, patch: Partial<T>) => commit((current) => current.map((region) => region.id === id ? { ...region, ...patch } : region)), [commit])
  const remove = useCallback((id: string) => { commit((current) => current.filter((region) => region.id !== id)); setSelectedId(undefined) }, [commit])
  const add = useCallback((region: T) => { commit((current) => [...current, region]); setSelectedId(region.id) }, [commit])
  const replace = useCallback((value: T[] | ((current: T[]) => T[])) => commit((current) => typeof value === 'function' ? value(current) : value), [commit])
  const undoOnce = useCallback(() => {
    const previous = undo.current.pop(); if (!previous) return
    dirty.current = true; version.current += 1
    redo.current.push(structuredClone(regionsRef.current)); setRegions(previous)
  }, [])
  const redoOnce = useCallback(() => {
    const next = redo.current.pop(); if (!next) return
    dirty.current = true; version.current += 1
    undo.current.push(structuredClone(regionsRef.current)); setRegions(next)
  }, [])
  const cancelAutosave = useCallback(() => { clearTimeout(saveTimer.current); saveTimer.current = undefined; dirty.current = false; version.current += 1 }, [])

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (!enabled) return
      if (event.isComposing || event.keyCode === 229 || (event.target as HTMLElement)?.matches('input,textarea,select,[contenteditable="true"]')) return
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); event.shiftKey ? redoOnce() : undoOnce() }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') { event.preventDefault(); redoOnce() }
    }
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key)
  }, [enabled, redoOnce, undoOnce])

  return { regions, selectedId, setSelectedId, setRegions: replace, add, change, remove, undo: undoOnce, redo: redoOnce, cancelAutosave }
}
