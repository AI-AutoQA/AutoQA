/**
 * Animated cosmic backdrop. Mounts once at the app root and stays behind every
 * route. The static nebula+star fallback in global.css (body::before / ::after)
 * still paints by itself if this component is ever absent.
 */
export default function BackgroundCanvas() {
  return (
    <>
      <div className="nebula" aria-hidden>
        <span className="blob b1" />
        <span className="blob b2" />
        <span className="blob b3" />
        <span className="blob b4" />
        <span className="blob b5" />
        <span className="blob b6" />
        <span className="blob b7" />
      </div>
      <div className="grain" aria-hidden />
    </>
  )
}