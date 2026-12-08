import QRCode from "qrcode";

/**
 * The enrolment QR code as an SVG document. Rendered here rather than in the browser so
 * the SPA bundle does not carry a QR encoder for a screen seen once per phone.
 *
 * @param {string} text
 * @returns {Promise<string>}
 */
export function renderQrCodeSvg(text) {
  return QRCode.toString(text, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
}
