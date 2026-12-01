import { useState, useEffect, useRef } from 'react';
import { Play, Pause } from 'lucide-react';
import { formatDuration, getPlaybackUrl } from '../utils/fileHelpers';
import './VoiceMessage.css';

// Keep only one voice message playing at a time across the chat
let currentlyPlaying = null;

const SPEEDS = [1, 1.5, 2];
const BAR_COUNT = 36;

// Map 40-sample waveform into BAR_COUNT organic heights (4..24px)
const getWaveBarHeight = (bars, idx) => {
  if (!bars) {
    // Fallback organic curve when waveform metadata is absent
    const wave = 0.5 + 0.35 * Math.sin(idx * 0.72) + 0.15 * Math.cos(idx * 1.45);
    return Math.round(5 + wave * 15);
  }
  const srcIdx = Math.min(bars.length - 1, Math.floor((idx * bars.length) / BAR_COUNT));
  const raw = Math.min(100, Math.max(0, Number(bars[srcIdx]) || 0));
  // Add gentle organic variation to quiet floor bars while preserving real speech peaks
  const floorLift = raw <= 12 ? (Math.sin(idx * 0.95) * 0.5 + 0.5) * 4 : 0;
  return Math.min(24, Math.max(4, Math.round(4 + (raw / 100) * 19 + floorLift)));
};

// Audio bubble with flat play button, clickable waveform, time, and speed pill
function VoiceMessage({ attachment, isMine }) {
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [speedIndex, setSpeedIndex] = useState(0);
  const [canPlayError, setCanPlayError] = useState(false);

  const audioRef = useRef(null);
  const triedFallbackRef = useRef(false);
  const playingRef = useRef(false);
  const speed = SPEEDS[speedIndex];
  const duration = Math.max(1, Number(attachment?.duration) || 1);

  const primaryUrl = getPlaybackUrl(attachment);
  const rawUrl = attachment?.url || '';

  useEffect(() => {
    playingRef.current = isPlaying;
  }, [isPlaying]);

  // Create and manage one Audio instance per attachment url
  useEffect(() => {
    if (!primaryUrl && !rawUrl) return undefined;

    const audio = new Audio(primaryUrl || rawUrl);
    audio.preload = 'none';
    audioRef.current = audio;
    triedFallbackRef.current = false;

    const handleTimeUpdate = () => {
      setCurrentTime(audio.currentTime || 0);
    };

    const handleEnded = () => {
      audio.currentTime = 0;
      setCurrentTime(0);
      setIsPlaying(false);
      if (currentlyPlaying?.audio === audio) {
        currentlyPlaying = null;
      }
    };

    const handleError = () => {
      if (!triedFallbackRef.current && rawUrl && audio.src !== rawUrl) {
        triedFallbackRef.current = true;
        audio.src = rawUrl;
        if (playingRef.current) {
          audio.play().catch(() => {
            setIsPlaying(false);
            setCanPlayError(true);
          });
        }
        return;
      }
      setIsPlaying(false);
      setCanPlayError(true);
      if (currentlyPlaying?.audio === audio) {
        currentlyPlaying = null;
      }
    };

    audio.addEventListener('timeupdate', handleTimeUpdate);
    audio.addEventListener('ended', handleEnded);
    audio.addEventListener('error', handleError);

    return () => {
      audio.pause();
      audio.removeEventListener('timeupdate', handleTimeUpdate);
      audio.removeEventListener('ended', handleEnded);
      audio.removeEventListener('error', handleError);
      audio.src = '';
      if (currentlyPlaying?.audio === audio) {
        currentlyPlaying = null;
      }
      audioRef.current = null;
    };
  }, [primaryUrl, rawUrl]);

  const togglePlay = async (e) => {
    e.stopPropagation();
    const audio = audioRef.current;
    if (!audio || canPlayError) return;

    if (isPlaying) {
      audio.pause();
      setIsPlaying(false);
      if (currentlyPlaying?.audio === audio) {
        currentlyPlaying = null;
      }
      return;
    }

    if (currentlyPlaying && currentlyPlaying.audio !== audio) {
      currentlyPlaying.pause();
    }

    audio.playbackRate = speed;
    currentlyPlaying = {
      audio,
      pause: () => {
        audio.pause();
        setIsPlaying(false);
      },
    };
    setIsPlaying(true);

    try {
      await audio.play();
    } catch {
      // Wait for error fallback if triggered, otherwise clear playing state
      if (!triedFallbackRef.current) {
        setIsPlaying(false);
        if (currentlyPlaying?.audio === audio) {
          currentlyPlaying = null;
        }
      }
    }
  };

  const handleWaveformClick = (e) => {
    e.stopPropagation();
    const audio = audioRef.current;
    if (!audio || canPlayError) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const targetTime = ratio * duration;
    audio.currentTime = targetTime;
    setCurrentTime(targetTime);
  };

  const handleCycleSpeed = (e) => {
    e.stopPropagation();
    const nextIdx = (speedIndex + 1) % SPEEDS.length;
    setSpeedIndex(nextIdx);
    if (audioRef.current) {
      audioRef.current.playbackRate = SPEEDS[nextIdx];
    }
  };

  const handleWaveformKeyDown = (e) => {
    const audio = audioRef.current;
    if (!audio || canPlayError) return;
    let nextTime = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      nextTime = Math.min(duration, currentTime + 5);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      nextTime = Math.max(0, currentTime - 5);
    } else if (e.key === 'Home') {
      nextTime = 0;
    } else if (e.key === 'End') {
      nextTime = duration;
    }
    if (nextTime === null) return;
    e.preventDefault();
    e.stopPropagation();
    audio.currentTime = nextTime;
    setCurrentTime(nextTime);
  };

  const bars =
    Array.isArray(attachment?.waveform) && attachment.waveform.length === 40
      ? attachment.waveform
      : null;

  const progressRatio = Math.min(1, Math.max(0, currentTime / duration));
  const playedCount = Math.floor(progressRatio * BAR_COUNT);
  const displayTime = canPlayError
    ? "Can't play"
    : isPlaying || currentTime > 0
      ? formatDuration(currentTime)
      : formatDuration(duration);

  return (
    <div
      className={`voice-message ${isMine ? 'is-mine' : 'is-other'} ${isPlaying ? 'is-playing' : ''}`}
    >
      <button
        type="button"
        className="voice-play-btn"
        onClick={togglePlay}
        disabled={canPlayError}
        aria-label={isPlaying ? 'Pause voice message' : 'Play voice message'}
      >
        {isPlaying ? (
          <Pause size={15} strokeWidth={2.2} fill="currentColor" />
        ) : (
          <Play size={15} strokeWidth={2.2} fill="currentColor" className="voice-play-icon" />
        )}
      </button>

      <div className="voice-body">
        <div
          className="voice-waveform"
          onClick={handleWaveformClick}
          onKeyDown={handleWaveformKeyDown}
          tabIndex={canPlayError ? -1 : 0}
          role="slider"
          aria-label="Audio playback progress"
          aria-valuemin={0}
          aria-valuemax={duration}
          aria-valuenow={Math.round(currentTime)}
          aria-valuetext={`${displayTime} of ${formatDuration(duration)}`}
        >
          {Array.from({ length: BAR_COUNT }, (_, idx) => {
            const height = getWaveBarHeight(bars, idx);
            const isPlayed = idx < playedCount;
            return (
              <span
                key={idx}
                className={`voice-wave-bar ${isPlayed ? 'is-played' : ''}`}
                style={{ height: `${height}px` }}
              />
            );
          })}
        </div>

        <div className="voice-meta-row">
          <span className={`voice-time-text ${canPlayError ? 'is-error' : ''}`}>
            {displayTime}
          </span>

          <button
            type="button"
            className="voice-speed-pill"
            onClick={handleCycleSpeed}
            aria-label={`Playback speed ${speed}x`}
          >
            {speed}x
          </button>
        </div>
      </div>
    </div>
  );
}

export default VoiceMessage;
