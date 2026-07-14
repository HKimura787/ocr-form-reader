import { PointerEvent, ReactNode, WheelEvent, useCallback, useEffect, useRef, useState } from 'react'
import { AnnotationOverlay, AnnotationRegion, AnnotationTool } from './AnnotationOverlay'

export function PreviewViewport(props: {
  page: number
  pageCount: number
  media: ReactNode
  regions: AnnotationRegion[]
  selectedId?: string
  onPageChange: (page: number) => void
  onSelect: (id?: string) => void
  onCreate: Parameters<typeof AnnotationOverlay>[0]['onCreate']
  onChange: Parameters<typeof AnnotationOverlay>[0]['onChange']
  onDelete: Parameters<typeof AnnotationOverlay>[0]['onDelete']
}) {
  const viewport = useRef<HTMLDivElement>(null)
  const [tool, setTool] = useState<AnnotationTool>(props.regions.length ? 'select' : 'scalar')
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [space, setSpace] = useState(false)
  const panStart = useRef<{ x: number; y: number; panX: number; panY: number } | undefined>(undefined)

  const fit = useCallback(() => { setZoom(1); setPan({ x: 0, y: 0 }) }, [])
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229 || (event.target as HTMLElement)?.matches('input,textarea,select,[contenteditable="true"]')) return
      if (event.code === 'Space') { event.preventDefault(); setSpace(true) }
      if (event.key === 'v') setTool('select')
      if (event.key === 'r') setTool('scalar')
      if (event.key === 't') setTool('table')
      if (event.key === '0') fit()
    }
    const up = (event: KeyboardEvent) => { if (event.code === 'Space') setSpace(false) }
    window.addEventListener('keydown', down); window.addEventListener('keyup', up)
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up) }
  }, [fit])

  const wheel = (event: WheelEvent) => {
    event.preventDefault()
    const factor = event.deltaY < 0 ? 1.1 : .9
    setZoom((value) => Math.min(8, Math.max(.25, value * factor)))
  }
  const pointerDown = (event: PointerEvent) => {
    if (!(space || tool === 'pan')) return
    event.currentTarget.setPointerCapture(event.pointerId)
    panStart.current = { x: event.clientX, y: event.clientY, panX: pan.x, panY: pan.y }
  }
  const pointerMove = (event: PointerEvent) => {
    if (!panStart.current) return
    setPan({ x: panStart.current.panX + event.clientX - panStart.current.x, y: panStart.current.panY + event.clientY - panStart.current.y })
  }
  const pointerUp = (event: PointerEvent) => {
    panStart.current = undefined
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }

  return <div className="preview-shell">
    <div className="annotation-toolbar" role="toolbar" aria-label="アノテーションツール">
      {(['select', 'scalar', 'table', 'pan'] as AnnotationTool[]).map((value) => <button key={value} className={tool === value ? 'active' : ''} onClick={() => setTool(value)}>{({ select: '選択', scalar: '項目', table: '表', pan: '移動' })[value]}</button>)}
      <button onClick={() => setZoom((value) => Math.max(.25, value / 1.1))} aria-label="縮小">−</button>
      <span>{Math.round(zoom * 100)}%</span>
      <button onClick={() => setZoom((value) => Math.min(8, value * 1.1))} aria-label="拡大">＋</button>
      <button onClick={fit}>全体表示</button>
      {props.pageCount > 1 && <><button disabled={props.page <= 1} onClick={() => props.onPageChange(props.page - 1)}>前頁</button><span>{props.page}/{props.pageCount}</span><button disabled={props.page >= props.pageCount} onClick={() => props.onPageChange(props.page + 1)}>次頁</button></>}
    </div>
    {!props.regions.length && <div className="annotation-guide">画像上をドラッグして最初の項目を作成</div>}
    <div ref={viewport} className={`preview-viewport ${(space || tool === 'pan') ? 'is-panning' : ''}`} onWheel={wheel} onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={pointerUp}>
      <div className="page-surface" style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}>
        {props.media}
        <AnnotationOverlay {...props} tool={space ? 'pan' : tool} />
      </div>
    </div>
  </div>
}
