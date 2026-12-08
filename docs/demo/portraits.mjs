/*
 * Drawn placeholder portraits for the README recording. The seeded sample ships
 * plain silhouettes, which read as "image missing" in a GIF. These are flat
 * illustrations of one invented subject, so the dataset grid looks like a
 * dataset: the same face turned, relit and reframed. No photo, no real person.
 */

const SKIN = '#e6bc9c'
const SKIN_SHADE = '#d4a486'
const HAIR = '#3a2a24'
const EYES = '#2a211e'
const LIPS = '#b4625a'

/**
 * @param {object} pose
 * @param {number} [pose.hue]       background and sweater hue
 * @param {number} [pose.turn]      -1 (profile left) … 0 (front) … 1 (profile right)
 * @param {number} [pose.smile]     0 neutral … 1 soft smile
 * @param {'even'|'window'|'overhead'} [pose.light]
 * @param {number} [pose.scale]     framing: above 1 crops in, below 1 pulls back
 * @param {number} [pose.lean]      degrees
 * @param {number} [pose.lift]      pixels the gaze rises
 * @param {boolean} [pose.hairBack]
 * @param {string} [pose.hair]      hair colour
 */
export function portrait ({
  hue = 210, turn = 0, smile = 0, light = 'even', scale = 1, lean = 0,
  lift = 0, hairBack = false, hair = HAIR,
} = {}) {
  const cx = 256 + turn * 12
  const fx = 256 + turn * 34          // where the features sit on the turned face
  const fy = 214 - lift
  const width = 78 - Math.abs(turn) * 10
  const near = turn >= 0 ? 1 : -1      // the side the face is turned towards
  const farEyeScale = Math.max(0, 1 - Math.abs(turn) * 0.6)
  const eye = (x, squash) => squash <= 0.15 ? '' :
    `<ellipse cx="${x}" cy="${fy}" rx="${(7 * squash).toFixed(1)}" ry="8.5" fill="${EYES}"/>
     <path d="M${x - 13 * squash} ${fy - 19} q${13 * squash} -7 ${26 * squash} 0" stroke="${hair}" stroke-width="4" fill="none" stroke-linecap="round"/>`
  const nearEyeX = fx + near * 24 * (1 - Math.abs(turn) * 0.2)
  const farEyeX = fx - near * 24 * farEyeScale
  const mouthWidth = 17 * (1 - Math.abs(turn) * 0.35)
  const mouthX = fx + turn * 6
  const ear = Math.abs(turn) > 0.25
    ? `<ellipse cx="${cx - near * (width - 6)}" cy="${fy + 8}" rx="11" ry="17" fill="${SKIN_SHADE}"/>`
    : ''
  const hairBehind = hairBack
    ? `<ellipse cx="${cx}" cy="198" rx="${width + 10}" ry="104" fill="${hair}"/>
       <circle cx="${cx - near * (width + 6)}" cy="176" r="30" fill="${hair}"/>`
    : `<path d="M${cx - width - 24} 330 C ${cx - width - 34} 150, ${cx - 40} 104, ${cx} 104
         C ${cx + 40} 104, ${cx + width + 34} 150, ${cx + width + 24} 330 Z" fill="${hair}"/>`
  const fringe = hairBack
    ? `<path d="M${cx - width + 4} 176 C ${cx - 50} 90, ${cx + 50} 90, ${cx + width - 4} 176
         C ${cx + 30} 146, ${cx - 30} 146, ${cx - width + 4} 176 Z" fill="${hair}"/>`
    : `<path d="M${cx - width - 2} 214 C ${cx - width - 4} 80, ${cx + width + 4} 80, ${cx + width + 2} 200
         C ${cx + 20 + turn * 30} 150, ${cx - 30 + turn * 30} 146, ${cx - width - 2} 214 Z" fill="${hair}"/>`
  /* Light is drawn as flat shapes, not gradients: a GIF has one 256-colour
     palette, and a dozen gradients band visibly in it. */
  const backdrop = {
    even: '',
    window: `<rect x="34" y="60" width="54" height="92" fill="#fff" opacity=".55"/>
      <rect x="96" y="60" width="54" height="92" fill="#fff" opacity=".55"/>
      <rect x="34" y="160" width="54" height="92" fill="#fff" opacity=".55"/>
      <rect x="96" y="160" width="54" height="92" fill="#fff" opacity=".55"/>`,
    overhead: `<ellipse cx="256" cy="0" rx="190" ry="70" fill="#fff" opacity=".6"/>`,
  }[light]
  const shade = {
    even: '',
    window: `<rect x="256" width="256" height="512" fill="#1b1530" opacity=".12"/>`,
    overhead: '',
  }[light]

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <rect width="512" height="512" fill="hsl(${hue} 36% 86%)"/>
  ${backdrop}
  <g transform="translate(256 240) scale(${scale}) rotate(${lean}) translate(-256 -240)">
    ${hairBehind}
    <path d="M86 560 C 96 410, 176 372, 256 370 C 336 372, 416 410, 426 560 Z" fill="hsl(${hue} 30% 46%)"/>
    <rect x="228" y="282" width="56" height="100" rx="24" fill="${SKIN_SHADE}"/>
    ${ear}
    <ellipse cx="${cx}" cy="214" rx="${width}" ry="96" fill="${SKIN}"/>
    ${fringe}
    ${eye(nearEyeX, 1 - Math.abs(turn) * 0.25)}
    ${eye(farEyeX, farEyeScale)}
    <path d="M${fx + turn * 4} ${fy + 12} l${4 + turn * 10} 24 l${-8 - turn * 4} 2" stroke="${SKIN_SHADE}" stroke-width="4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="${nearEyeX + near * 6}" cy="${fy + 38}" r="13" fill="#e58f86" opacity=".22"/>
    <path d="M${mouthX - mouthWidth} ${fy + 56} Q ${mouthX} ${fy + 58 + smile * 12} ${mouthX + mouthWidth} ${fy + 56}" stroke="${LIPS}" stroke-width="4.5" fill="none" stroke-linecap="round"/>
  </g>
  ${shade}
</svg>`
}

/** One pose per slot of the seeded sample plan, keyed by the slot's label. */
export const SLOT_POSES = {
  'three-quarter left': { turn: -0.5 },
  'profile right': { turn: 1 },
  'looking up': { lift: 12 },
  'soft smile': { smile: 1 },
  'overhead light': { light: 'overhead' },
  'window light': { light: 'window' },
  'close crop': { scale: 1.5 },
  'wide framing': { scale: 0.7 },
  'hair back': { hairBack: true },
  'side lean': { lean: 7, turn: 0.2 },
  'low angle': { lift: 8, scale: 1.08, turn: -0.15 },
  'neutral base': {},
}

/** The three reference photos, keyed by their label. */
export const REFERENCE_POSES = {
  front: { hue: 265 },
  'three-quarter': { hue: 265, turn: 0.5 },
  profile: { hue: 265, turn: -1 },
}

/** A weight sweep: the lower the weight, the less of the subject comes through. */
export function previewPose (weight) {
  const hair = weight >= 1 ? HAIR : weight >= 0.8 ? '#5a4236' : '#7a5c48'
  return { hue: 150, light: 'window', turn: 0.3, smile: weight, hair }
}

const VIEWPOINT_TURNS = {
  front: 0, '3/4 left': -0.5, '3/4 right': 0.5, 'profile left': -1, 'profile right': 1,
}
const SHOT_SCALES = { face: 1.3, bust: 0.9, 'full body': 0.62 }
const SETTING_LIGHTS = { studio: 'even', indoor: 'window', outdoor: 'overhead' }

/**
 * A pose for one slot of a planned dataset, read from the slot's label, which
 * the planner writes as `axis: value` pairs ("shot distance: bust · viewpoint:
 * 3/4 left · setting: outdoor"). The position varies the backdrop.
 */
export function planPose (label, position) {
  const attributes = Object.fromEntries(label.split(' · ').map(pair => pair.split(': ')))
  const viewpoint = attributes.viewpoint ?? 'front'
  return {
    hue: 188 + position * 11,
    turn: VIEWPOINT_TURNS[viewpoint] ?? 0,
    lift: viewpoint === 'high angle' ? 12 : 0,
    scale: SHOT_SCALES[attributes['shot distance']] ?? 1,
    light: SETTING_LIGHTS[attributes.setting] ?? 'even',
    smile: attributes.expression === 'smiling' ? 1 : 0,
    lean: attributes.pose === 'walking' ? 5 : 0,
  }
}
