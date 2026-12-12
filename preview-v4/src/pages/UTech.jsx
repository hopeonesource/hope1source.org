import { useEffect, useRef, useState } from 'react'
import UTechAdmissions from './UTechAdmissions.jsx'
import { playCue } from './utechChime.mjs'
import Seo from '../components/Seo.jsx'
import { publicUrl } from '../lib/links.js'
import './utech.css'
import photo0Small from '../assets/utech/applied-ai-240.webp'
import photo0Large from '../assets/utech/applied-ai-720.webp'
import veteranSmall from '../assets/utech/veteran-vr-720.jpg'
import veteranLarge from '../assets/utech/veteran-vr-1440.jpg'
import photo2Small from '../assets/utech/industrial-training-240.webp'
import photo2Large from '../assets/utech/industrial-training-720.webp'

function EnrollmentBanner() {
  const windowRef = useRef(null)
  const textRef = useRef(null)
  const [paused, setPaused] = useState(false)
  const [motion, setMotion] = useState(null)

  useEffect(() => {
    if (paused) return
    const measure = () => {
      const width = windowRef.current.clientWidth
      const textWidth = textRef.current.offsetWidth
      // Travel right to left at 28 pixels per second, beginning with the message in view.
      setMotion({
        '--ut-banner-distance': `${width}px`,
        '--ut-banner-duration': `${(width + textWidth) / 28}s`,
        '--ut-banner-delay': `${-width / 28}s`,
      })
    }
    const observer = new ResizeObserver(measure)
    observer.observe(windowRef.current)
    observer.observe(textRef.current)
    measure()
    return () => observer.disconnect()
  }, [paused])

  return <div className="ut-enrollment" data-ready={Boolean(motion)} data-moving={Boolean(motion) && !paused} style={motion}>
    <div className="ut-enrollment-window" ref={windowRef}>
      <p className="ut-enrollment-text" ref={textRef}>Now enrolling for January–June 2027</p>
    </div>
    <button className="ut-enrollment-control" type="button" onClick={() => setPaused(value => !value)} aria-label={paused ? 'Resume banner movement' : 'Pause banner movement'} title={paused ? 'Resume banner movement' : 'Pause banner movement'}>
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">
        {paused ? <path d="M7 4v16l13-8z" fill="currentColor" /> : <path d="M6 4h4v16H6zm8 0h4v16h-4z" fill="currentColor" />}
      </svg>
    </button>
  </div>
}

export default function UTech() {
  const [soundMessage, setSoundMessage] = useState('')
  return (<>
    <Seo title="UTech" description="Hands-on technology learning in Portsmouth, Virginia." />
    <div className="ut">
      <EnrollmentBanner />
      <section className="ut-hero" aria-labelledby="utech-title">
        <div className="ut-wrap ut-hero-grid">
          <div className="ut-hero-copy">
            <p className="ut-kicker">An initiative of Hope With Love</p>
            <h1 className="ut-title" id="utech-title"><img className="ut-mark" src={publicUrl('logo-mark.png')} alt="" width="512" height="512" />UTech</h1>
            <div className="ut-signature" aria-hidden="true"><span></span><span></span><span></span></div>
            <p className="ut-location">Portsmouth, Virginia</p>
            <p className="ut-lede">Build technology that helps people.</p>
            <p>Learn AI and automation through hands-on projects and on-the-job training.</p>
          </div>
          <figure className="ut-hero-art">
            <img src={veteranSmall} srcSet={`${veteranSmall} 720w, ${veteranLarge} 1440w`} sizes="(min-width: 68rem) 450px, (min-width: 48rem) 44vw, 92vw" width="1440" height="960" alt="Illustration of a 28-year-old military veteran in civilian clothes practicing with a VR headset and controllers" decoding="async" loading="eager" fetchPriority="high" />
            <figcaption>VR practice · AI-generated illustrative photo</figcaption>
          </figure>
        </div>
      </section>
      <div className="ut-wrap">
        <section className="ut-block" aria-labelledby="utech-learning">
          <h2 id="utech-learning">Learn by doing</h2>
          <p>Build AI agents and configure robotics, adding projects to your portfolio. Through 2030, the first cohorts will focus on wellness for older adults and caregivers.</p>
          <p><strong>Planned tracks:</strong> digital marketing, project management, robotics, and skilled trades.</p>
          <ul className="ut-grid" aria-label="Illustrative training scenes">
            <li><figure className="ut-exhibit"><picture><source media="(min-width: 44em)" srcSet={photo0Large} /><img src={photo0Small} width="240" height="160" loading="lazy" decoding="async" alt="Hands using a laptop and tablet at a workstation" /></picture><figcaption>Applied AI</figcaption></figure></li>
            <li><figure className="ut-exhibit"><picture><source media="(min-width: 44em)" srcSet={photo2Large} /><img src={photo2Small} width="240" height="160" loading="lazy" decoding="async" alt="Worker using a virtual reality headset in an industrial space" /></picture><figcaption>Skilled trades</figcaption></figure></li>
          </ul>
          <p className="ut-small">Illustrative training scenes.</p>
        </section>
        <section className="ut-block" aria-labelledby="utech-funding">
          <h2 id="utech-funding">Program and support</h2>
          <p>Plans include short modules and 12- to 24-month pathways.</p>
          <p>Full-tuition scholarships for income-eligible learners, housing, and meals depend on funding and availability.</p>
        </section>
        <section className="ut-block" aria-labelledby="utech-scheduled">
          <div className="ut-status">
            <h2 id="utech-scheduled">Key dates</h2>
            <dl className="ut-timeline">
              <div><dt>January 26, 2027 <span>Confirmed</span></dt><dd>New School Orientation with Virginia’s State Council of Higher Education (SCHEV).</dd></div>
              <div><dt>Q1 2027 <span>Target</span></dt><dd>Remote classes depend on Virginia authorization and a confirmed schedule.</dd></div>
            </dl>
          </div>
        </section>
        <section className="ut-block" aria-labelledby="utech-community-title">
          <h2 id="utech-community-title">Built for our neighbors</h2>
          <p>Listen first. Build with people in Portsmouth. Follow up.</p>
          <details className="ut-help ut-signal"><summary>Hear the UTech chime</summary><button type="button" onClick={async () => setSoundMessage(await playCue() ? 'Chime played.' : 'Sound is unavailable on this device.')}>Play the three-note chime</button><p role="status">{soundMessage}</p></details>
          <a className="ut-hero-link" href="#utech-admissions-section">Start your application</a>
        </section>
        <UTechAdmissions />
      </div>
    </div>
  </>)
}
