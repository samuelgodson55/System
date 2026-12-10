// jsPDF can optionally load html2canvas, dompurify and canvg, but only for doc.html() / doc.svg(),
// which this app never calls (PDF exports are built from plain tables). vite.config.js points those
// three packages here so ~400 kB of never-used code stays out of the build. If a future feature needs
// doc.html() or doc.svg(), delete the matching alias in vite.config.js.
const unavailable = () => {
  throw new Error('This optional PDF feature is not bundled in this build')
}
export default unavailable
