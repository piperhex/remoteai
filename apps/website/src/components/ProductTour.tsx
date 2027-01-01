import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { ArrowUpRight, FileText, Play } from 'lucide-react';
import { tour } from '@remoteai/i18n/website-content/tour';
import type { Language } from '@remoteai/i18n/website-content/types';
import { languageNames } from '@remoteai/i18n/website-content/ui-text';
import { asset, href, languages, languageTags } from '../lib/site';
import { chapters, movie, poster, timecode, tourDuration, webm } from '../lib/tour';

interface TourProps {
  language: Language;
  standalone?: boolean;
}

function playAt(player: HTMLVideoElement, time: number) {
  player.currentTime = time;
  // Browsers can require another gesture. Native controls remain available.
  void player.play().catch(() => player.focus({ preventScroll: true }));
}

function useTourPlayer(standalone: boolean) {
  const video = useRef<HTMLVideoElement>(null);
  const [current, setCurrent] = useState<number | null>(null);
  // Keep native controls in pre-rendered HTML for playback before hydration and without scripts.
  const [cover, setCover] = useState(false);

  function play(time: number) {
    if (!video.current) return;
    setCover(false);
    playAt(video.current, time);
  }

  useEffect(() => {
    const player = video.current;
    if (!player) return;
    // WebKit can leave every track disabled on a silent video. Set the initial
    // choice once so later seeks and replays respect the viewer's controls.
    const initial = player.querySelector<HTMLTrackElement>('track[default]');
    if (initial && !player.currentTime && !Array.from(player.textTracks).some(track => track.mode === 'showing')) {
      initial.track.mode = 'showing';
    }
    setCover(player.paused && !player.currentTime);
    if (!standalone) return;
    const seek = () => {
      const time = new URLSearchParams(window.location.search).get('t');
      if (time === null || !video.current) return;
      const seconds = Number(time);
      if (Number.isFinite(seconds) && seconds >= 0 && seconds < tourDuration) play(seconds);
    };
    seek();
    window.addEventListener('popstate', seek);
    return () => window.removeEventListener('popstate', seek);
  }, [standalone]);

  function jump(event: MouseEvent<HTMLAnchorElement>, time: number) {
    if (!video.current || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (standalone) window.history.replaceState(null, '', event.currentTarget.href);
    play(time);
    const { top, bottom } = video.current.getBoundingClientRect();
    if (top < 80 || bottom > window.innerHeight) video.current.scrollIntoView({ block: 'center' });
  }

  return { video, current, setCurrent, jump, play, cover, setCover };
}

export function ProductTour({ language, standalone = false }: TourProps) {
  const t = tour(language);
  const { video, current, setCurrent, jump, play, cover, setCover } = useTourPlayer(standalone);
  const Heading = standalone ? 'h1' : 'h2';
  const page = href(language, 'demo/');
  return (
    <section className={`tour${standalone ? ' watch' : ''}`} id="demo" aria-labelledby="tour-title">
      <div className="shell">
        <div className="tour-heading">
          <p className="eyebrow"><Play size={14} fill="currentColor" /> {t.nav} · {timecode(tourDuration)}</p>
          <Heading id="tour-title">{t.title}</Heading>
          {standalone && <p>{t.description}</p>}
        </div>
        <div className="tour-grid">
          <figure>
            <div className="tour-player">
              <video ref={video} aria-label={t.title} controls={!cover} muted playsInline preload="none" poster={poster}
                width={1920} height={1080}
                onTimeUpdate={event => setCurrent(Math.floor(event.currentTarget.currentTime))}
                onPlay={() => setCover(false)} onEnded={() => setCurrent(null)}>
                <source src={movie} type='video/mp4; codecs="avc1.640028"' />
                <source src={webm} type='video/webm; codecs="vp9"' />
                {languages.map(locale => (
                  <track key={locale} kind="captions" srcLang={languageTags[locale]} label={languageNames[locale]}
                    src={asset(`tour-${locale}.vtt`)} default={locale === language} />
                ))}
                <a href={movie}>{t.download}</a>
              </video>
              {cover && (
                <button type="button" className="tour-play" aria-label={t.watch}
                  onClick={() => { play(0); video.current?.focus({ preventScroll: true }); }}>
                  <Play size={30} fill="currentColor" aria-hidden="true" />
                </button>
              )}
            </div>
            <figcaption>{t.recording}</figcaption>
          </figure>
          <nav className="chapters" aria-label={t.chaptersLabel}>
            {chapters(language).map(({ start, end, title, first, second }) => (
              <a key={start} href={`${page}?t=${start}`} onClick={event => jump(event, start)}
                aria-current={current !== null && current >= start && current < end ? 'time' : undefined}>
                <span>{timecode(start)}</span>
                <strong>{title}</strong>
                {standalone && <p>{first} {second}</p>}
              </a>
            ))}
            {standalone ? (
              <a className="text-link" href={movie} download><ArrowUpRight size={16} /> {t.download} · MP4</a>
            ) : (
              <a className="text-link" href={page}><FileText size={16} /> {t.transcript}</a>
            )}
          </nav>
        </div>
      </div>
    </section>
  );
}
