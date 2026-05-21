/**
 * Animated cosmic backdrop. Mounts once at the app root and stays behind every
 * route. Layers (back→front):
 *   1. body::before / body::after  — static fallback (global.css)
 *   2. .nebula                     — 7 floating colored blobs
 *   3. .cosmos                     — full prototype SVG with orbits, gears,
 *                                     radars, data-flow streams and scan line
 *   4. .grain                      — film grain overlay
 * All layers use pointer-events:none so app interaction is unaffected.
 *
 * The cosmos SVG is a faithful port of qa_platform's prototype — same
 * coordinate system (1600×900) and same SMIL animations (animate /
 * animateTransform / animateMotion). Tweak with care; positions are tuned
 * to fill empty space around centered hero content without colliding.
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

      <div className="cosmos" aria-hidden>
        <svg
          viewBox="0 0 1600 900"
          preserveAspectRatio="xMidYMid slice"
          xmlns="http://www.w3.org/2000/svg"
        >
          <defs>
            <linearGradient id="scanGrad" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="white" stopOpacity="0" />
              <stop offset="50%" stopColor="white" stopOpacity="0.12" />
              <stop offset="100%" stopColor="white" stopOpacity="0" />
            </linearGradient>
            <path id="flow1" d="M -50 180 Q 400 -40 800 280 T 1700 500" fill="none" />
            <path id="flow2" d="M 1700 100 Q 1200 300 800 600 T -50 780" fill="none" />
          </defs>

          {/* Constellation connections */}
          <g stroke="rgba(255,255,255,0.08)" strokeWidth="0.7" fill="none">
            <line x1="180" y1="130" x2="320" y2="205" />
            <line x1="320" y1="205" x2="440" y2="155" />
            <line x1="440" y1="155" x2="510" y2="260" />
            <line x1="510" y1="260" x2="620" y2="200" />
            <line x1="1050" y1="640" x2="1180" y2="710" />
            <line x1="1180" y1="710" x2="1270" y2="640" />
            <line x1="1270" y1="640" x2="1350" y2="740" />
          </g>
          <g fill="rgba(255,255,255,0.85)">
            <circle cx="180" cy="130" r="1.8" />
            <circle cx="320" cy="205" r="2.2" />
            <circle cx="440" cy="155" r="1.6" />
            <circle cx="510" cy="260" r="1.8" />
            <circle cx="620" cy="200" r="1.5" />
            <circle cx="1050" cy="640" r="1.6" />
            <circle cx="1180" cy="710" r="2" />
            <circle cx="1270" cy="640" r="1.5" />
            <circle cx="1350" cy="740" r="1.8" />
          </g>

          {/* Data flow streams */}
          <use href="#flow1" stroke="rgba(255,255,255,0.04)" strokeWidth="1" strokeDasharray="2 8" />
          <use href="#flow2" stroke="rgba(255,255,255,0.04)" strokeWidth="1" strokeDasharray="2 8" />
          <circle r="2.5" fill="rgba(255,255,255,0.9)">
            <animateMotion dur="14s" repeatCount="indefinite">
              <mpath href="#flow1" />
            </animateMotion>
          </circle>
          <circle r="2" fill="rgba(255,255,255,0.55)">
            <animateMotion dur="14s" begin="4.5s" repeatCount="indefinite">
              <mpath href="#flow1" />
            </animateMotion>
          </circle>
          <circle r="1.5" fill="rgba(255,255,255,0.3)">
            <animateMotion dur="14s" begin="9s" repeatCount="indefinite">
              <mpath href="#flow1" />
            </animateMotion>
          </circle>
          <circle r="2.5" fill="rgba(255,255,255,0.85)">
            <animateMotion dur="16s" repeatCount="indefinite">
              <mpath href="#flow2" />
            </animateMotion>
          </circle>
          <circle r="1.8" fill="rgba(255,255,255,0.5)">
            <animateMotion dur="16s" begin="5.5s" repeatCount="indefinite">
              <mpath href="#flow2" />
            </animateMotion>
          </circle>

          {/* Pulsing radar — mid-left */}
          <g transform="translate(90 430)">
            <circle cx="0" cy="0" r="3" fill="rgba(255,255,255,0.6)" />
            <circle cx="0" cy="0" r="3" fill="none" stroke="rgba(255,255,255,0.35)" strokeWidth="1">
              <animate attributeName="r" values="3;65" dur="4.5s" repeatCount="indefinite" />
              <animate attributeName="opacity" values="0.5;0" dur="4.5s" repeatCount="indefinite" />
            </circle>
            <circle cx="0" cy="0" r="3" fill="none" stroke="rgba(255,255,255,0.35)" strokeWidth="1">
              <animate attributeName="r" values="3;65" dur="4.5s" begin="1.5s" repeatCount="indefinite" />
              <animate attributeName="opacity" values="0.5;0" dur="4.5s" begin="1.5s" repeatCount="indefinite" />
            </circle>
            <circle cx="0" cy="0" r="3" fill="none" stroke="rgba(255,255,255,0.35)" strokeWidth="1">
              <animate attributeName="r" values="3;65" dur="4.5s" begin="3s" repeatCount="indefinite" />
              <animate attributeName="opacity" values="0.5;0" dur="4.5s" begin="3s" repeatCount="indefinite" />
            </circle>
          </g>

          {/* Pulsing radar — lower-right */}
          <g transform="translate(1500 810)">
            <circle cx="0" cy="0" r="3" fill="rgba(255,255,255,0.55)" />
            <circle cx="0" cy="0" r="3" fill="none" stroke="rgba(255,255,255,0.3)" strokeWidth="1">
              <animate attributeName="r" values="3;55" dur="5.2s" repeatCount="indefinite" />
              <animate attributeName="opacity" values="0.45;0" dur="5.2s" repeatCount="indefinite" />
            </circle>
            <circle cx="0" cy="0" r="3" fill="none" stroke="rgba(255,255,255,0.3)" strokeWidth="1">
              <animate attributeName="r" values="3;55" dur="5.2s" begin="2.6s" repeatCount="indefinite" />
              <animate attributeName="opacity" values="0.45;0" dur="5.2s" begin="2.6s" repeatCount="indefinite" />
            </circle>
          </g>

          {/* Pulsing radar — upper-center */}
          <g transform="translate(990 90)">
            <circle cx="0" cy="0" r="2.5" fill="rgba(255,255,255,0.5)" />
            <circle cx="0" cy="0" r="2.5" fill="none" stroke="rgba(255,255,255,0.25)" strokeWidth="1">
              <animate attributeName="r" values="2.5;42" dur="3.8s" repeatCount="indefinite" />
              <animate attributeName="opacity" values="0.4;0" dur="3.8s" repeatCount="indefinite" />
            </circle>
            <circle cx="0" cy="0" r="2.5" fill="none" stroke="rgba(255,255,255,0.25)" strokeWidth="1">
              <animate attributeName="r" values="2.5;42" dur="3.8s" begin="1.9s" repeatCount="indefinite" />
              <animate attributeName="opacity" values="0.4;0" dur="3.8s" begin="1.9s" repeatCount="indefinite" />
            </circle>
          </g>

          {/* Compass rose — top-center */}
          <g transform="translate(800 155)">
            <g>
              <animateTransform
                attributeName="transform"
                type="rotate"
                from="0 0 0"
                to="360 0 0"
                dur="160s"
                repeatCount="indefinite"
              />
              <g stroke="rgba(255,255,255,0.22)" strokeWidth="1" fill="none">
                <line x1="50" y1="0" x2="60" y2="0" />
                <line x1="46.19" y1="19.13" x2="55.43" y2="22.96" />
                <line x1="35.36" y1="35.36" x2="42.43" y2="42.43" />
                <line x1="19.13" y1="46.19" x2="22.96" y2="55.43" />
                <line x1="0" y1="50" x2="0" y2="60" />
                <line x1="-19.13" y1="46.19" x2="-22.96" y2="55.43" />
                <line x1="-35.36" y1="35.36" x2="-42.43" y2="42.43" />
                <line x1="-46.19" y1="19.13" x2="-55.43" y2="22.96" />
                <line x1="-50" y1="0" x2="-60" y2="0" />
                <line x1="-46.19" y1="-19.13" x2="-55.43" y2="-22.96" />
                <line x1="-35.36" y1="-35.36" x2="-42.43" y2="-42.43" />
                <line x1="-19.13" y1="-46.19" x2="-22.96" y2="-55.43" />
                <line x1="0" y1="-50" x2="0" y2="-60" />
                <line x1="19.13" y1="-46.19" x2="22.96" y2="-55.43" />
                <line x1="35.36" y1="-35.36" x2="42.43" y2="-42.43" />
                <line x1="46.19" y1="-19.13" x2="55.43" y2="-22.96" />
              </g>
              <circle r="50" fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="1" strokeDasharray="2 4" />
              <circle cx="50" cy="0" r="2.2" fill="rgba(255,255,255,0.6)" />
            </g>
            <circle r="32" fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth="1" />
            <circle r="3" fill="rgba(255,255,255,0.4)" />
          </g>

          {/* Main orbital system — right */}
          <g transform="translate(1220 450)">
            <g>
              <animateTransform
                attributeName="transform"
                type="rotate"
                from="0 0 0"
                to="360 0 0"
                dur="200s"
                repeatCount="indefinite"
              />
              <circle r="400" fill="none" stroke="rgba(255,255,255,0.05)" strokeWidth="1" strokeDasharray="2 9" />
              <circle r="400" fill="none" stroke="rgba(255,255,255,0.22)" strokeWidth="1" strokeDasharray="90 2422" />
              <circle cx="400" cy="0" r="3.5" fill="rgba(255,255,255,0.75)" />
              <circle cx="-400" cy="0" r="1.5" fill="rgba(255,255,255,0.35)" />
            </g>
            <g>
              <animateTransform
                attributeName="transform"
                type="rotate"
                from="0 0 0"
                to="-360 0 0"
                dur="115s"
                repeatCount="indefinite"
              />
              <circle r="295" fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="1" />
              <circle r="295" fill="none" stroke="rgba(255,255,255,0.28)" strokeWidth="1" strokeDasharray="160 1700" />
              <circle cx="295" cy="0" r="4.5" fill="rgba(255,255,255,0.85)" />
              <circle cx="0" cy="-295" r="2" fill="rgba(255,255,255,0.45)" />
            </g>
            <g>
              <animateTransform
                attributeName="transform"
                type="rotate"
                from="0 0 0"
                to="360 0 0"
                dur="62s"
                repeatCount="indefinite"
              />
              <circle r="190" fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth="1" strokeDasharray="4 6" />
              <circle r="190" fill="none" stroke="rgba(255,255,255,0.3)" strokeWidth="1" strokeDasharray="45 1148" />
              <circle cx="190" cy="0" r="3" fill="rgba(255,255,255,0.65)" />
            </g>
            <circle r="110" fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="1" />
            <circle r="55" fill="none" stroke="rgba(255,255,255,0.05)" strokeWidth="1" />
            <circle r="25" fill="none" stroke="rgba(255,255,255,0.12)" strokeWidth="1" />
            <circle r="4" fill="rgba(255,255,255,0.55)" />
            <g>
              <animateTransform
                attributeName="transform"
                type="rotate"
                from="0 0 0"
                to="-360 0 0"
                dur="170s"
                repeatCount="indefinite"
              />
              <line x1="340" y1="0" x2="358" y2="0" stroke="rgba(255,255,255,0.3)" strokeWidth="1" />
              <line x1="-340" y1="0" x2="-358" y2="0" stroke="rgba(255,255,255,0.2)" strokeWidth="1" />
              <line x1="0" y1="340" x2="0" y2="358" stroke="rgba(255,255,255,0.22)" strokeWidth="1" />
              <line x1="0" y1="-340" x2="0" y2="-358" stroke="rgba(255,255,255,0.22)" strokeWidth="1" />
            </g>
          </g>

          {/* Big gear — bottom-left */}
          <g transform="translate(190 720)">
            <g>
              <animateTransform
                attributeName="transform"
                type="rotate"
                from="0 0 0"
                to="360 0 0"
                dur="42s"
                repeatCount="indefinite"
              />
              <polygon
                points="52,0 38.43,15.92 36.77,36.77 15.92,38.43 0,52 -15.92,38.43 -36.77,36.77 -38.43,15.92 -52,0 -38.43,-15.92 -36.77,-36.77 -15.92,-38.43 0,-52 15.92,-38.43 36.77,-36.77 38.43,-15.92"
                fill="none"
                stroke="rgba(255,255,255,0.13)"
                strokeWidth="1.5"
                strokeLinejoin="round"
              />
              <circle r="30" fill="none" stroke="rgba(255,255,255,0.1)" strokeWidth="1" />
              <circle r="8" fill="rgba(255,255,255,0.1)" />
              <line x1="0" y1="-30" x2="0" y2="-8" stroke="rgba(255,255,255,0.12)" strokeWidth="1" />
              <line x1="0" y1="30" x2="0" y2="8" stroke="rgba(255,255,255,0.12)" strokeWidth="1" />
              <line x1="-30" y1="0" x2="-8" y2="0" stroke="rgba(255,255,255,0.12)" strokeWidth="1" />
              <line x1="30" y1="0" x2="8" y2="0" stroke="rgba(255,255,255,0.12)" strokeWidth="1" />
            </g>
          </g>

          {/* Small gear — top-left */}
          <g transform="translate(275 195)">
            <g>
              <animateTransform
                attributeName="transform"
                type="rotate"
                from="0 0 0"
                to="-360 0 0"
                dur="24s"
                repeatCount="indefinite"
              />
              <polygon
                points="28,0 17.32,10 14,24.25 0,20 -14,24.25 -17.32,10 -28,0 -17.32,-10 -14,-24.25 0,-20 14,-24.25 17.32,-10"
                fill="none"
                stroke="rgba(255,255,255,0.12)"
                strokeWidth="1.2"
                strokeLinejoin="round"
              />
              <circle r="15" fill="none" stroke="rgba(255,255,255,0.1)" strokeWidth="1" />
              <circle r="4" fill="rgba(255,255,255,0.1)" />
            </g>
          </g>

          {/* Tiny meshing gear */}
          <g transform="translate(340 135)">
            <g>
              <animateTransform
                attributeName="transform"
                type="rotate"
                from="0 0 0"
                to="360 0 0"
                dur="15s"
                repeatCount="indefinite"
              />
              <polygon
                points="16,0 11.31,4.6 8,13.86 0,12 -8,13.86 -11.31,4.6 -16,0 -11.31,-4.6 -8,-13.86 0,-12 8,-13.86 11.31,-4.6"
                fill="none"
                stroke="rgba(255,255,255,0.12)"
                strokeWidth="1"
                strokeLinejoin="round"
              />
              <circle r="5" fill="none" stroke="rgba(255,255,255,0.1)" strokeWidth="1" />
              <circle r="1.5" fill="rgba(255,255,255,0.2)" />
            </g>
          </g>

          {/* Progress indicator — mid-left */}
          <g transform="translate(460 470)">
            <g>
              <animateTransform
                attributeName="transform"
                type="rotate"
                from="0 0 0"
                to="-360 0 0"
                dur="85s"
                repeatCount="indefinite"
              />
              <circle r="86" fill="none" stroke="rgba(255,255,255,0.05)" strokeWidth="1" strokeDasharray="3 5" />
              <circle r="86" fill="none" stroke="rgba(255,255,255,0.24)" strokeWidth="1" strokeDasharray="45 495" />
            </g>
            <circle r="70" fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="1" />
            <circle r="55" fill="none" stroke="rgba(255,255,255,0.04)" strokeWidth="1" strokeDasharray="1 3" />
            <g>
              <animateTransform
                attributeName="transform"
                type="rotate"
                from="0 0 0"
                to="360 0 0"
                dur="35s"
                repeatCount="indefinite"
              />
              <circle cx="55" cy="0" r="2.2" fill="rgba(255,255,255,0.5)" />
            </g>
            <circle r="3" fill="rgba(255,255,255,0.4)" />
          </g>

          {/* Mid-bottom gear */}
          <g transform="translate(700 820)">
            <g>
              <animateTransform
                attributeName="transform"
                type="rotate"
                from="0 0 0"
                to="360 0 0"
                dur="55s"
                repeatCount="indefinite"
              />
              <polygon
                points="38,0 30.76,10 23.51,22.36 7.27,22.36 0,38 -7.27,22.36 -23.51,22.36 -30.76,10 -38,0 -30.76,-10 -23.51,-22.36 -7.27,-22.36 0,-38 7.27,-22.36 23.51,-22.36 30.76,-10"
                fill="none"
                stroke="rgba(255,255,255,0.1)"
                strokeWidth="1.2"
                strokeLinejoin="round"
              />
              <circle r="22" fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth="1" />
              <circle r="5" fill="rgba(255,255,255,0.08)" />
            </g>
          </g>

          {/* Diagnostic gauge — center-ish */}
          <g transform="translate(720 250)">
            <g>
              <animateTransform
                attributeName="transform"
                type="rotate"
                from="0 0 0"
                to="360 0 0"
                dur="28s"
                repeatCount="indefinite"
              />
              <circle r="32" fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="1" />
              <path d="M -32 0 A 32 32 0 0 1 32 0" fill="none" stroke="rgba(255,255,255,0.22)" strokeWidth="1.5" />
            </g>
            <circle r="20" fill="none" stroke="rgba(255,255,255,0.05)" strokeWidth="1" strokeDasharray="2 3" />
            <circle r="2" fill="rgba(255,255,255,0.3)" />
          </g>

          {/* Mini progress bars — bottom-center */}
          <g transform="translate(540 860)">
            <rect x="0" y="0" width="120" height="2" fill="rgba(255,255,255,0.05)" rx="1" />
            <rect x="0" y="0" width="78" height="2" fill="rgba(255,255,255,0.3)" rx="1">
              <animate attributeName="width" values="78;96;78" dur="6s" repeatCount="indefinite" />
            </rect>
            <rect x="0" y="6" width="120" height="2" fill="rgba(255,255,255,0.05)" rx="1" />
            <rect x="0" y="6" width="42" height="2" fill="rgba(255,255,255,0.22)" rx="1">
              <animate attributeName="width" values="42;58;42" dur="4.2s" repeatCount="indefinite" />
            </rect>
            <rect x="0" y="12" width="120" height="2" fill="rgba(255,255,255,0.05)" rx="1" />
            <rect x="0" y="12" width="96" height="2" fill="rgba(255,255,255,0.28)" rx="1">
              <animate attributeName="width" values="96;110;96" dur="5s" repeatCount="indefinite" />
            </rect>
          </g>

          {/* Horizontal scan line sweeping the screen */}
          <rect x="0" y="0" width="1600" height="2" fill="url(#scanGrad)">
            <animate attributeName="y" values="-2;902" dur="22s" repeatCount="indefinite" />
          </rect>
        </svg>
      </div>

      <div className="grain" aria-hidden />
    </>
  )
}
