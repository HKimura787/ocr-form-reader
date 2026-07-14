import { describe, expect, it } from 'vitest'
import { boxFromPoints, clientToNormalized, moveBox, resizeBox, validateTableGuides } from './annotationGeometry'
import type { ResizeHandle } from './annotationGeometry'

describe('annotation geometry', () => {
  it('uses the rendered page surface as the coordinate source', () => {
    expect(clientToNormalized({ x: 150, y: 100 }, { left: 100, top: 50, width: 200, height: 100 })).toEqual({ x: .25, y: .5 })
  })

  it('normalizes reverse drawing and clamps to the page', () => {
    const box = boxFromPoints({ x: .8, y: .7 }, { x: -.2, y: 1.2 })
    expect(box).toMatchObject({ x: 0, y: .7, width: .8 })
    expect(box.height).toBeCloseTo(.3)
  })

  it('keeps moved and resized regions inside the page', () => {
    const box = { x: .2, y: .2, width: .3, height: .3 }
    expect(moveBox(box, { x: 1, y: -1 })).toEqual({ x: .7, y: 0, width: .3, height: .3 })
    const resized = resizeBox(box, 'nw', { x: .5, y: .5 })
    expect(resized.x).toBeCloseTo(.495)
    expect(resized.y).toBeCloseTo(.495)
    expect(resized.width).toBeCloseTo(.005)
    expect(resized.height).toBeCloseTo(.005)
  })

  it.each(['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as ResizeHandle[])('resizes from the %s handle without leaving the page', (handle) => {
    const resized = resizeBox({ x: .25, y: .25, width: .5, height: .5 }, handle, { x: -.9, y: .9 })
    expect(resized.x).toBeGreaterThanOrEqual(0)
    expect(resized.y).toBeGreaterThanOrEqual(0)
    expect(resized.x + resized.width).toBeLessThanOrEqual(1)
    expect(resized.y + resized.height).toBeLessThanOrEqual(1)
    expect(resized.width).toBeGreaterThanOrEqual(.005)
    expect(resized.height).toBeGreaterThanOrEqual(.005)
  })

  it('clamps client coordinates and drawing at every page edge', () => {
    const rect = { left: 10, top: 20, width: 100, height: 200 }
    expect(clientToNormalized({ x: -100, y: 500 }, rect)).toEqual({ x: 0, y: 1 })
    expect(boxFromPoints({ x: -1, y: -1 }, { x: 2, y: 2 })).toEqual({ x: 0, y: 0, width: 1, height: 1 })
  })

  it('rejects invalid table guides', () => {
    expect(validateTableGuides(0, [.5])).toHaveLength(1)
    expect(validateTableGuides(1, [.5])).toHaveLength(1)
    expect(validateTableGuides(.2, [.5, .505]).length).toBeGreaterThan(0)
    expect(validateTableGuides(.2, [-.1, .5]).length).toBeGreaterThan(0)
    expect(validateTableGuides(.2, [.75, .25]).length).toBeGreaterThan(0)
    expect(validateTableGuides(.2, [.25, .75])).toEqual([])
  })
})
