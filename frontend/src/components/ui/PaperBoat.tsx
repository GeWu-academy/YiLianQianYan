/** Folded paper mark shared by the desktop and the conversation start page. */
export default function PaperBoat({ size = 36 }: { size?: number }) {
  return <svg width={size} height={size} aria-hidden="true" viewBox="0 0 64 64" fill="none">
    <path d="M10 35 31 6l4 33Z" fill="#b19aff"/>
    <path d="m31 6 17 22-13 11Z" fill="#8054eb"/>
    <path d="m3 29 28 9 30-16-13 27-27 5Z" fill="#6941d9"/>
    <path d="m3 29 28 9-10 16Z" fill="#9069fa"/>
    <path d="m61 22-13 27-27 5Z" fill="#7456ef"/>
    <path d="m31 38 30-16-40 32Z" fill="#b79aff"/>
    <path d="m3 29 28 9 30-16-30 19Z" fill="#f8e9ff"/>
    <path d="m50 3 1.9 5.1L57 10l-5.1 1.9L50 17l-1.9-5.1L43 10l5.1-1.9Z" fill="#ef93c3"/>
  </svg>;
}
