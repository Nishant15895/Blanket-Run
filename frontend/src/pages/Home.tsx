import { ArrowDown, ArrowRight, ArrowUpRight, Heart, MapPin, PackageCheck, ShieldCheck, Snowflake, Users } from 'lucide-react'
import heroImage from '../assets/blanket-hero.svg'

const categories = [
  { icon: '01', title: 'Blankets', description: 'A warm layer can turn a cold night into a safe one.' },
  { icon: '02', title: 'Jackets', description: 'Help someone step into winter with confidence.' },
  { icon: '03', title: 'Sweaters & more', description: 'Every useful winter essential has a place here.' },
]

export default function Home({ navigate }: { navigate: (path: string) => void }) {
  return (
    <main>
      <section className="hero-section">
        <div className="hero-copy">
          <div className="hero-kicker"><span className="kicker-line" /> A COMMUNITY THAT SHOWS UP</div>
          <h1>Warmth for Everyone.<br /><span>Every Winter.</span></h1>
          <p>Connecting generous hearts, dedicated volunteers and communities to ensure winter essentials reach those who need them most.</p>
          <div className="hero-actions">
            <button className="button button-primary button-large" type="button" onClick={() => navigate('/signup')}>Get started <ArrowRight size={17} /></button>
            <button className="button button-secondary button-large" type="button" onClick={() => navigate('/login')}>Log in</button>
            <button className="hero-join-link" type="button" onClick={() => navigate('/signup')}>Join Blanket Run <ArrowRight size={15} /></button>
          </div>
          <div className="hero-note"><span className="avatar-stack"><i>R</i><i>A</i><i>M</i></span><span><strong>1,240+</strong> neighbours making a difference</span></div>
        </div>
        <div className="hero-art">
          <div className="hero-photo-wrap"><img src={heroImage} alt="A folded winter blanket packed for a neighbourhood donation" /></div>
          <div className="hero-sticker"><Snowflake size={20} /><span>Small acts.<br /><strong>Warmer nights.</strong></span></div>
          <div className="hero-photo-caption"><span><MapPin size={14} /> Bengaluru, India</span><span>Winter ’26</span></div>
        </div>
        <a className="scroll-cue" href="#how-it-works"><ArrowDown size={15} /> SCROLL TO EXPLORE</a>
        <div className="hero-side-note">A LITTLE WARMTH GOES A LONG WAY <span>— BLANKET RUN</span></div>
      </section>

      <section className="impact-strip" id="our-impact">
        <div className="impact-intro"><span className="eyebrow">A SAMPLE OF THIS WINTER’S IMPACT</span><strong>Because every<br />little thing adds up.</strong><small>Illustrative preview numbers</small></div>
        <div className="impact-stat"><strong>2,840<span>+</span></strong><span>Essentials shared</span></div>
        <div className="impact-stat"><strong>1,240</strong><span>Community members</span></div>
        <div className="impact-stat"><strong>18</strong><span>Local collection hubs</span></div>
        <div className="impact-stat"><strong>96<span>%</span></strong><span>Requests fulfilled</span></div>
      </section>

      <section className="story-section section-wrap" id="how-it-works">
        <div className="story-heading">
          <span className="eyebrow">HOW BLANKET RUN WORKS</span>
          <h2>Warmth should never<br />be hard to find.</h2>
        </div>
        <div className="story-content">
          <p>We bring a neighbourhood together around one simple idea: getting winter essentials to the people who need them, with care and dignity.</p>
          <div className="steps-row">
            <article><span className="step-num">01</span><Heart size={20} /><h3>Give what you can</h3><p>Share blankets, jackets or other essentials in good condition.</p></article>
            <article><span className="step-num">02</span><PackageCheck size={20} /><h3>We get it moving</h3><p>Local hubs and volunteers coordinate every pickup and delivery.</p></article>
            <article><span className="step-num">03</span><Users size={20} /><h3>Warmth finds its way</h3><p>Shelters request what they need and track each delivery.</p></article>
          </div>
        </div>
      </section>

      <section className="categories-section">
        <div className="section-wrap">
          <div className="section-heading">
            <div><span className="eyebrow">PASS IT ON</span><h2>What can you share?</h2><p className="section-description">A thoughtful donation goes a long way. Start with what you have.</p></div>
            <button className="text-link" type="button" onClick={() => navigate('/needs')}>See what shelters need <ArrowUpRight size={15} /></button>
          </div>
          <div className="category-grid">{categories.map((category) => <article className="category-card" key={category.title}><span>{category.icon}</span><div><h3>{category.title}</h3><p>{category.description}</p></div><ArrowUpRight size={16} /></article>)}</div>
        </div>
      </section>

      <section className="mission-section section-wrap">
        <div className="mission-art"><div className="mission-orbit orbit-one" /><div className="mission-orbit orbit-two" /><div className="mission-sun"><Snowflake size={41} /></div><div className="mission-note">made of<br /><strong>many hands</strong></div></div>
        <div className="mission-copy"><span className="eyebrow">A WARMER WINTER, TOGETHER</span><h2>More than a donation.<br /><span>A promise to show up.</span></h2><p>Blanket Run makes the journey from your doorstep to someone’s winter a little more human. We connect donors, volunteers, collection centres and local organisations so good intentions become real warmth.</p><div className="mission-points"><span><ShieldCheck size={17} /> Trusted community partners</span><span><MapPin size={17} /> Local, thoughtful distribution</span></div><button className="button button-primary" type="button" onClick={() => navigate('/signup')}>Join our community <ArrowRight size={16} /></button></div>
      </section>

      <section className="volunteer-banner section-wrap"><div><span className="eyebrow">YOUR TIME CAN CHANGE A DAY</span><h2>Be the reason warmth<br />gets there on time.</h2></div><div><p>Pick up a donation. Deliver a bundle. Meet your neighbours. Every task moves warmth forward.</p><button className="button button-light" type="button" onClick={() => navigate('/board')}>Find your first pickup <ArrowRight size={16} /></button></div><span className="banner-spark">✳</span></section>
    </main>
  )
}
