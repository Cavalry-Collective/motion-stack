/*
 * The drawn subject of the README recording: one invented rubber duck, so the
 * dataset grid looks like a dataset of one character turned, relit and
 * reframed. No photo and no real person. It takes the same pose fields as
 * portraits.mjs, so the planner's slot labels map onto it unchanged.
 */

const BODY = '#f6c938'
const BODY_SHADE = '#e0ad1f'
const BEAK = '#f08a24'
const BEAK_SHADE = '#cf6d14'
const EYE = '#241c1a'
const SCARF = '#3a2a24'

/**
 * @param {object} pose
 * @param {number} [pose.hue]       background hue
 * @param {number} [pose.turn]      -1 (profile left) … 0 (front) … 1 (profile right)
 * @param {number} [pose.smile]     0 neutral … 1 happy (eyes close to arcs)
 * @param {'even'|'window'|'overhead'} [pose.light]
 * @param {number} [pose.scale]     framing: above 1 crops in, below 1 pulls back
 * @param {number} [pose.lean]      degrees
 * @param {number} [pose.lift]      pixels the gaze rises
 * @param {boolean} [pose.hairBack] wears its sailor cap
 * @param {string} [pose.hair]      scarf colour, the duck's identifying feature
 */
export function duck ({
  hue = 210, turn = 0, smile = 0, light = 'even', scale = 1, lean = 0,
  lift = 0, hairBack = false, hair = SCARF,
} = {}) {
  const near = turn >= 0 ? 1 : -1
  const side = Math.abs(turn)
  const headX = 256 + turn * 26
  const headY = 196 - lift
  const beakX = headX + turn * 58
  const beakWidth = 30 + side * 26          // seen side-on, the beak is longer
  const beakHeight = 22 - side * 6
  const farEye = Math.max(0, 1 - side * 1.2)
  const eye = (x, squash) => {
    if (squash <= 0.1) return ''
    return smile > 0.5
      ? `<path d="M${x - 11 * squash} ${headY - 18} q${11 * squash} -12 ${22 * squash} 0" stroke="${EYE}" stroke-width="6" fill="none" stroke-linecap="round"/>`
      : `<ellipse cx="${x}" cy="${headY - 18}" rx="${(9 * squash).toFixed(1)}" ry="12" fill="${EYE}"/>
         <circle cx="${x + 3 * squash}" cy="${headY - 22}" r="3" fill="#fff"/>`
  }
  const nearEyeX = headX + near * (30 - side * 4) + turn * 14
  const farEyeX = headX - near * 30 * farEye + turn * 14
  const cap = hairBack
    ? `<path d="M${headX - 66} ${headY - 58} q66 -58 132 0 z" fill="#f4f1ea"/>
       <rect x="${headX - 70}" y="${headY - 62}" width="140" height="14" rx="7" fill="#2c4a7a"/>`
    : ''
  const backdrop = {
    even: '',
    window: `<rect x="34" y="60" width="54" height="92" fill="#fff" opacity=".55"/>
      <rect x="96" y="60" width="54" height="92" fill="#fff" opacity=".55"/>
      <rect x="34" y="160" width="54" height="92" fill="#fff" opacity=".55"/>
      <rect x="96" y="160" width="54" height="92" fill="#fff" opacity=".55"/>`,
    overhead: `<ellipse cx="256" cy="0" rx="190" ry="70" fill="#fff" opacity=".6"/>`,
  }[light]
  const shade = light === 'window' ? `<rect x="256" width="256" height="512" fill="#1b1530" opacity=".12"/>` : ''

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <rect width="512" height="512" fill="hsl(${hue} 36% 86%)"/>
  ${backdrop}
  <g transform="translate(256 260) scale(${scale}) rotate(${lean}) translate(-256 -260)">
    <ellipse cx="256" cy="470" rx="190" ry="22" fill="#1b1530" opacity=".12"/>
    <path d="M${256 - near * 150} 330 q${-near * 40} -40 ${-near * 10} -70 q${near * 40} 30 ${near * 50} 60 z" fill="${BODY_SHADE}"/>
    <ellipse cx="256" cy="372" rx="160" ry="104" fill="${BODY}"/>
    <path d="M${256 - 60 + turn * 20} 360 q70 40 140 -6" stroke="${BODY_SHADE}" stroke-width="10" fill="none" stroke-linecap="round"/>
    <path d="M${headX - 62} ${headY + 70} q62 34 124 0 l-6 26 q-56 26 -112 0 z" fill="${hair}"/>
    <path d="M${headX + near * 40} ${headY + 92} l${near * 22} 54 l${near * 18} -8 l${-near * 10} -50 z" fill="${hair}"/>
    <circle cx="${headX}" cy="${headY}" r="88" fill="${BODY}"/>
    ${cap}
    ${eye(nearEyeX, 1 - side * 0.2)}
    ${eye(farEyeX, farEye)}
    <ellipse cx="${beakX}" cy="${headY + 18}" rx="${beakWidth}" ry="${beakHeight}" fill="${BEAK}"/>
    <path d="M${beakX - beakWidth + 6} ${headY + 22} q${beakWidth - 6} ${10 + smile * 8} ${2 * beakWidth - 12} 0" stroke="${BEAK_SHADE}" stroke-width="4" fill="none" stroke-linecap="round"/>
    <circle cx="${nearEyeX + near * 14}" cy="${headY + 12}" r="12" fill="#f0846e" opacity=".25"/>
  </g>
  ${shade}
</svg>`
}
