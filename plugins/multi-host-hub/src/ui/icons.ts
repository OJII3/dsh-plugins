import { h } from './react.js'

function svgProps(size: number): Record<string, any> {
  return {
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': true,
    focusable: false,
  }
}

export function HubIcon(props: { size?: number }) {
  const size = typeof props.size === 'number' ? props.size : 16
  return h('svg', {
    width: size,
    height: size,
    viewBox: '0 0 36 36',
    fill: 'none',
    'aria-hidden': true,
    focusable: false,
  },
  h('circle', { cx: 18, cy: 18, r: 3.2, fill: 'currentColor' }),
  h('circle', { cx: 8.5, cy: 10, r: 2.4, stroke: 'currentColor', strokeWidth: 1.6 }),
  h('circle', { cx: 27.5, cy: 10, r: 2.4, stroke: 'currentColor', strokeWidth: 1.6 }),
  h('circle', { cx: 8.5, cy: 26, r: 2.4, stroke: 'currentColor', strokeWidth: 1.6 }),
  h('circle', { cx: 27.5, cy: 26, r: 2.4, stroke: 'currentColor', strokeWidth: 1.6 }),
  h('path', {
    d: 'M10.4 11.3 15.6 15.7M25.6 11.3 20.4 15.7M10.4 24.7 15.6 20.3M25.6 24.7 20.4 20.3',
    stroke: 'currentColor',
    strokeWidth: 1.4,
    strokeLinecap: 'round',
  }))
}

export function PlusIcon(props: { size?: number }) {
  const size = typeof props.size === 'number' ? props.size : 16
  return h('svg', svgProps(size),
    h('path', { d: 'M8 3v10M3 8h10', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' }))
}

export function RefreshIcon(props: { size?: number }) {
  const size = typeof props.size === 'number' ? props.size : 16
  return h('svg', svgProps(size),
    h('path', {
      d: 'M12.5 8a4.5 4.5 0 1 1-1.3-3.2M12.5 3v2.5H10',
      stroke: 'currentColor',
      strokeWidth: 1.4,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    }))
}

export function HostIcon(props: { size?: number }) {
  const size = typeof props.size === 'number' ? props.size : 14
  return h('svg', svgProps(size),
    h('rect', {
      x: 2.5,
      y: 3,
      width: 11,
      height: 4,
      rx: 1,
      stroke: 'currentColor',
      strokeWidth: 1.2,
    }),
    h('rect', {
      x: 2.5,
      y: 9,
      width: 11,
      height: 4,
      rx: 1,
      stroke: 'currentColor',
      strokeWidth: 1.2,
    }),
    h('path', { d: 'M5 5h.01M5 11h.01', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' }))
}

export function ChevronIcon(props: { size?: number; open?: boolean }) {
  const size = typeof props.size === 'number' ? props.size : 12
  return h('svg', { ...svgProps(size), className: props.open === true ? 'mhs-chevron mhs-chevron-open' : 'mhs-chevron' },
    h('path', { d: 'M6 4l4 4-4 4', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' }))
}

export function FolderCloseIcon(props: { size?: number }) {
  const size = typeof props.size === 'number' ? props.size : 14
  return h('svg', svgProps(size),
    h('path', {
      d: 'M2 4.5A1.5 1.5 0 0 1 3.5 3h2.6l1.4 1.5h5A1.5 1.5 0 0 1 14 6v5.5A1.5 1.5 0 0 1 12.5 13h-9A1.5 1.5 0 0 1 2 11.5v-7z',
      stroke: 'currentColor',
      strokeWidth: 1.2,
      strokeLinejoin: 'round',
    }))
}

export function FolderOpenIcon(props: { size?: number }) {
  const size = typeof props.size === 'number' ? props.size : 14
  return h('svg', svgProps(size),
    h('path', {
      d: 'M2 4.5A1.5 1.5 0 0 1 3.5 3h2.6l1.4 1.5h5A1.5 1.5 0 0 1 14 6v.5H4.2L2.6 12H2V4.5z',
      stroke: 'currentColor',
      strokeWidth: 1.2,
      strokeLinejoin: 'round',
    }),
    h('path', {
      d: 'M4.2 6.5H14l-1.4 5.5H2.6L4.2 6.5z',
      stroke: 'currentColor',
      strokeWidth: 1.2,
      strokeLinejoin: 'round',
    }))
}

export function NewSessionIcon(props: { size?: number }) {
  const size = typeof props.size === 'number' ? props.size : 14
  return h('svg', svgProps(size),
    h('path', {
      d: 'M3.5 3h9a.5.5 0 0 1 .5.5v9a.5.5 0 0 1-.5.5h-9a.5.5 0 0 1-.5-.5v-9A.5.5 0 0 1 3.5 3z',
      stroke: 'currentColor',
      strokeWidth: 1.2,
      strokeLinejoin: 'round',
    }),
    h('path', { d: 'M8 5.5v5M5.5 8h5', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round' }))
}

export function EditIcon(props: { size?: number }) {
  const size = typeof props.size === 'number' ? props.size : 14
  return h('svg', svgProps(size),
    h('path', {
      d: 'M10.5 2.5l3 3L6 13H3v-3l7.5-7.5z',
      stroke: 'currentColor',
      strokeWidth: 1.2,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    }))
}

export function DeleteIcon(props: { size?: number }) {
  const size = typeof props.size === 'number' ? props.size : 14
  return h('svg', svgProps(size),
    h('path', {
      d: 'M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5M6.8 7v4M9.2 7v4',
      stroke: 'currentColor',
      strokeWidth: 1.2,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    }))
}
