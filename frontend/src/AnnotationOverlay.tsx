import { PointerEvent as ReactPointerEvent, useEffect, useMemo, useRef, useState } from 'react'
import {
  boxFromPoints,
  clientToNormalized,
  moveBox,
  NormalizedBox,
  Point,
  resizeBox,
  ResizeHandle,
  validateTableGuides,
} from './annotationGeometry'

export type AnnotationTool = 'select' | 'scalar' | 'table' | 'pan'
export type AnnotationRegion = {
  id: string
  kind: 'scalar' | 'table'
  page: number
  box: NormalizedBox
  label: string
  bodyTop?: number
  columns?: number[]
  markOptions?: Array<{ key: string; label: string; bbox: { x: number; y: number; w: number; h: number } }>
}

type Interaction =
  | { type: 'draw'; start: Point; kind: 'scalar' | 'table' }
  | { type: 'move'; start: Point; original: NormalizedBox; id: string }
  | { type: 'resize'; start: Point; original: NormalizedBox; id: string; handle: ResizeHandle }
  | { type: 'body'; id: string }
  | { type: 'column'; id: string; index: number }
  | null

const HANDLES: ResizeHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

export function AnnotationOverlay(props: {
  page: number
  tool: AnnotationTool
  regions: AnnotationRegion[]
  selectedId?: string
  disabled?: boolean
  onSelect: (id?: string) => void
  onCreate: (region: Omit<AnnotationRegion, 'id' | 'label'>) => void
  onChange: (id: string, patch: Partial<AnnotationRegion>) => void
  onDelete: (id: string) => void
}) {
  const svgRef = useRef<SVGSVGElement>(null)
  const [interaction, setInteraction] = useState<Interaction>(null)
  const [draft, setDraft] = useState<NormalizedBox>()
  const visible = useMemo(() => props.regions.filter((region) => region.page === props.page), [props.page, props.regions])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return
      const target = event.target as HTMLElement | null
      if (target?.matches('input, textarea, select, [contenteditable="true"]')) return
      if (event.key === 'Escape') { setInteraction(null); setDraft(undefined) }
      if ((event.key === 'Delete' || event.key === 'Backspace') && props.selectedId) props.onDelete(props.selectedId)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [props])

  const point = (event: ReactPointerEvent): Point => clientToNormalized({ x: event.clientX, y: event.clientY }, svgRef.current!.getBoundingClientRect())
  const start = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (props.disabled || event.button !== 0 || (props.tool === 'select' && event.target !== event.currentTarget)) return
    event.currentTarget.setPointerCapture(event.pointerId)
    const at = point(event)
    props.onSelect(undefined)
    if (props.tool === 'scalar' || props.tool === 'table') {
      setInteraction({ type: 'draw', start: at, kind: props.tool })
      setDraft(boxFromPoints(at, at))
    }
  }
  const move = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (!interaction) return
    const at = point(event)
    if (interaction.type === 'draw') setDraft(boxFromPoints(interaction.start, at))
    if (interaction.type === 'move') props.onChange(interaction.id, { box: moveBox(interaction.original, { x: at.x - interaction.start.x, y: at.y - interaction.start.y }) })
    if (interaction.type === 'resize') props.onChange(interaction.id, { box: resizeBox(interaction.original, interaction.handle, { x: at.x - interaction.start.x, y: at.y - interaction.start.y }) })
    if (interaction.type === 'body') {
      const region = props.regions.find((item) => item.id === interaction.id)
      if (region) props.onChange(interaction.id, { bodyTop: Math.min(.99, Math.max(.01, (at.y - region.box.y) / region.box.height)) })
    }
    if (interaction.type === 'column') {
      const region = props.regions.find((item) => item.id === interaction.id)
      if (!region) return
      const columns = [...(region.columns ?? [])]
      columns[interaction.index] = Math.min(.99, Math.max(.01, (at.x - region.box.x) / region.box.width))
      if (validateTableGuides(region.bodyTop ?? .2, columns).length === 0) props.onChange(region.id, { columns })
    }
  }
  const end = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    if (interaction?.type === 'draw' && draft && draft.width >= .005 && draft.height >= .005) {
      props.onCreate({ kind: interaction.kind, page: props.page, box: draft, ...(interaction.kind === 'table' ? { bodyTop: .2, columns: [.5] } : {}) })
    }
    setInteraction(null); setDraft(undefined)
  }

  return <svg ref={svgRef} className={`annotation-overlay tool-${props.tool}`} viewBox="0 0 1 1" preserveAspectRatio="none"
    onPointerDown={start} onPointerMove={move} onPointerUp={end} onPointerCancel={end} aria-label="アノテーション領域">
    {visible.map((region) => {
      const selected = props.selectedId === region.id
      return <g key={region.id} className={`annotation-region ${selected ? 'selected' : ''}`} onPointerDown={(event) => {
        if (props.tool !== 'select') return
        event.stopPropagation(); props.onSelect(region.id)
        event.currentTarget.setPointerCapture(event.pointerId)
        setInteraction({ type: 'move', start: point(event), original: region.box, id: region.id })
      }}>
        <rect {...region.box} vectorEffect="non-scaling-stroke" />
        <text x={region.box.x} y={Math.max(.015, region.box.y - .006)}>{region.label}</text>
        {selected && HANDLES.map((handle) => <circle key={handle} className={`resize-handle ${handle}`} r=".006"
          cx={handle.includes('w') ? region.box.x : handle.includes('e') ? region.box.x + region.box.width : region.box.x + region.box.width / 2}
          cy={handle.includes('n') ? region.box.y : handle.includes('s') ? region.box.y + region.box.height : region.box.y + region.box.height / 2}
          onPointerDown={(event) => { event.stopPropagation(); setInteraction({ type: 'resize', start: point(event), original: region.box, id: region.id, handle }) }} />)}
        {region.kind === 'table' && <>
          <line className="table-guide" x1={region.box.x} x2={region.box.x + region.box.width} y1={region.box.y + region.box.height * (region.bodyTop ?? .2)} y2={region.box.y + region.box.height * (region.bodyTop ?? .2)}
            onPointerDown={(event) => { event.stopPropagation(); setInteraction({ type: 'body', id: region.id }) }} />
          {(region.columns ?? []).map((column, index) => <line key={index} className="table-guide" y1={region.box.y} y2={region.box.y + region.box.height} x1={region.box.x + region.box.width * column} x2={region.box.x + region.box.width * column}
            onPointerDown={(event) => { event.stopPropagation(); setInteraction({ type: 'column', id: region.id, index }) }} />)}
        </>}
        {region.markOptions?.map((option) => <g key={option.key} className="mark-option-guide">
          <rect x={region.box.x + region.box.width * option.bbox.x} y={region.box.y + region.box.height * option.bbox.y}
            width={region.box.width * option.bbox.w} height={region.box.height * option.bbox.h} vectorEffect="non-scaling-stroke" />
          <text x={region.box.x + region.box.width * option.bbox.x} y={region.box.y + region.box.height * option.bbox.y + .012}>{option.label}</text>
        </g>)}
      </g>
    })}
    {draft && <rect className="annotation-draft" {...draft} vectorEffect="non-scaling-stroke" />}
  </svg>
}
