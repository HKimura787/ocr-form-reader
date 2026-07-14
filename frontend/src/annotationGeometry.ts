export type Point = { x: number; y: number }
export type NormalizedBox = { x: number; y: number; width: number; height: number }
export type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'

export const MIN_REGION_SIZE = 0.005

export function clamp(value: number, min = 0, max = 1): number {
  return Math.min(max, Math.max(min, value))
}

export function clientToNormalized(
  point: Point,
  surface: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
): Point {
  if (surface.width <= 0 || surface.height <= 0) return { x: 0, y: 0 }
  return {
    x: clamp((point.x - surface.left) / surface.width),
    y: clamp((point.y - surface.top) / surface.height),
  }
}

export function normalizedToPage(point: Point, page: { width: number; height: number }): Point {
  return { x: point.x * page.width, y: point.y * page.height }
}

export function boxFromPoints(a: Point, b: Point, minSize = MIN_REGION_SIZE): NormalizedBox {
  const left = clamp(Math.min(a.x, b.x))
  const top = clamp(Math.min(a.y, b.y))
  const right = clamp(Math.max(a.x, b.x))
  const bottom = clamp(Math.max(a.y, b.y))
  return {
    x: left,
    y: top,
    width: Math.max(Math.min(minSize, 1 - left), right - left),
    height: Math.max(Math.min(minSize, 1 - top), bottom - top),
  }
}

export function moveBox(box: NormalizedBox, delta: Point): NormalizedBox {
  return {
    ...box,
    x: clamp(box.x + delta.x, 0, 1 - box.width),
    y: clamp(box.y + delta.y, 0, 1 - box.height),
  }
}

export function resizeBox(
  box: NormalizedBox,
  handle: ResizeHandle,
  delta: Point,
  minSize = MIN_REGION_SIZE,
): NormalizedBox {
  let left = box.x
  let top = box.y
  let right = box.x + box.width
  let bottom = box.y + box.height
  if (handle.includes('w')) left = clamp(left + delta.x, 0, right - minSize)
  if (handle.includes('e')) right = clamp(right + delta.x, left + minSize, 1)
  if (handle.includes('n')) top = clamp(top + delta.y, 0, bottom - minSize)
  if (handle.includes('s')) bottom = clamp(bottom + delta.y, top + minSize, 1)
  return { x: left, y: top, width: right - left, height: bottom - top }
}

export function validateTableGuides(
  bodyTop: number,
  columns: number[],
  minGap = 0.01,
): string[] {
  const errors: string[] = []
  if (!(bodyTop > 0 && bodyTop < 1)) errors.push('データ開始線は領域内に配置してください。')
  const sorted = [...columns].sort((a, b) => a - b)
  if (columns.some((value) => value <= 0 || value >= 1)) errors.push('列境界は領域内に配置してください。')
  if (sorted.some((value, index) => index > 0 && value - sorted[index - 1] < minGap)) {
    errors.push('列の幅が狭すぎるか、境界が重複しています。')
  }
  if (columns.some((value, index) => value !== sorted[index])) errors.push('列境界の順序が正しくありません。')
  return errors
}
